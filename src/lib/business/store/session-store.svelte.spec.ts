import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from 'vitest-browser-svelte';
import { flushSync } from 'svelte';
import Harness from '#lib/business/store/session-store.test-harness.svelte';
import { mockPage } from '#lib/business/store/session-store.test-utils.svelte.ts';
import * as sessionHistory from '#lib/business/session-history.ts';
import * as sessionRepository from '#lib/data/repository/session-repository.ts';
import * as routineRepository from '#lib/data/repository/routine-repository.ts';
import * as flowObservationRepository from '#lib/data/repository/flow-observation-repository.ts';
import type { SessionStore } from '#lib/business/store/session-store.svelte.ts';
import { AUTOSAVE_DEBOUNCE_MS } from '#lib/business/store/debounced-write.svelte.ts';
// `toISODate` because the store's "today" is the LOCAL wall clock (`liveToday`
// → `toISODate()`), and a spec that dates its own fixtures with
// `new Date().toISOString()` is using UTC instead. The two disagree between
// local and UTC midnight, which made the tests below pass in CI and fail
// for two hours every night east of Greenwich — the exact off-by-one
// `utils/date.ts` exists to prevent.
import { addDays, toISODate } from '#lib/business/utils/date.ts';
import { DEFAULT_CAPACITY_POOLS, DEFAULT_USER_CONSTANTS } from '#lib/business/model/zenith.ts';
import type { StorageStatusStore } from '#lib/business/store/storage-status.svelte.ts';
import { setTabHidden } from '#lib/business/store/tab-visibility.test-utils.ts';
import type { DailySession, SavedRoutine } from '#lib/business/type/index.ts';
import type { TitleRating } from '#lib/business/model/title-memory.ts';
import { openingFor, rememberDays } from '#lib/business/model/day-opening.ts';

vi.mock('#lib/business/session-history.ts', () => ({
	initializeStorage: vi.fn(async () => {}),
	readHistoryPrefills: vi.fn(),
}));

vi.mock('#lib/data/repository/session-repository.ts', () => ({
	$updateSession: vi.fn(async () => {}),
	$deleteSession: vi.fn(async () => {}),
	$readSessionByDate: vi.fn(async () => null),
	$readSessionsByDateRange: vi.fn(async () => []),
}));

vi.mock('#lib/data/repository/routine-repository.ts', () => ({
	$updateRoutine: vi.fn(async () => {}),
	$deleteRoutine: vi.fn(async () => {}),
	$readAllRoutines: vi.fn(async () => []),
}));

vi.mock('#lib/data/repository/flow-observation-repository.ts', () => ({
	$createOrUpdateFlowObservation: vi.fn(async () => {}),
	$updateFlowObservation: vi.fn(async () => {}),
	$deleteFlowObservation: vi.fn(async () => {}),
	$restoreFlowObservation: vi.fn(async () => {}),
	$deleteAllFlowObservations: vi.fn(async () => {}),
	$readAllFlowObservations: vi.fn(async () => []),
}));

const initializeStorageMock = vi.mocked(sessionHistory.initializeStorage);
const readHistoryPrefillsMock = vi.mocked(sessionHistory.readHistoryPrefills);
const updateSessionMock = vi.mocked(sessionRepository.$updateSession);
const deleteSessionMock = vi.mocked(sessionRepository.$deleteSession);
const readSessionByDateMock = vi.mocked(sessionRepository.$readSessionByDate);
const updateRoutineMock = vi.mocked(routineRepository.$updateRoutine);
const readAllRoutinesMock = vi.mocked(routineRepository.$readAllRoutines);
const readSessionsByDateRangeMock = vi.mocked(sessionRepository.$readSessionsByDateRange);

/** What the boot read answers before any day has been budgeted or rated. */
const noPrefills = () => ({
	titleRatings: new Map<string, TitleRating>(),
	days: rememberDays([]),
	tags: [],
});

const createOrUpdateFlowObservationMock = vi.mocked(
	flowObservationRepository.$createOrUpdateFlowObservation,
);

const updateFlowObservationMock = vi.mocked(flowObservationRepository.$updateFlowObservation);
const readAllFlowObservationsMock = vi.mocked(flowObservationRepository.$readAllFlowObservations);

// Installed here rather than in the mock factory, which is hoisted above the
// imports and so cannot call the fold that defines an empty history.
beforeEach(() => {
	readHistoryPrefillsMock.mockImplementation(async () => noPrefills());
	updateSessionMock.mockImplementation(async () => {});
});

/** Every write one day got: a move saves the day it leaves as well as tomorrow. */
const writesTo = (date: string) =>
	updateSessionMock.mock.calls.map(([session]) => session).filter((s) => s.date === date);

/** Fail one day's writes and land every other's. */
function failWritesTo(date: string) {
	updateSessionMock.mockImplementation(async (session) => {
		if (session.date === date) throw new Error('QuotaExceededError');
	});
}

/**
 * Mount the store in a component context and wait for the initial load. The
 * banner comes back too: the store reports failures into `StorageStatusStore`
 * rather than owning the flag, so that is where a spec reads them.
 */
async function setup(): Promise<{ store: SessionStore; status: StorageStatusStore }> {
	let store!: SessionStore;
	let status!: StorageStatusStore;

	render(Harness, {
		onstore: (s: SessionStore) => (store = s),
		onstatus: (s: StorageStatusStore) => (status = s),
	});

	await vi.waitFor(() => expect(store.isLoading).toBe(false));
	vi.clearAllMocks(); // drop the initial-load calls; tests assert deltas

	return {
		store,
		status,
	};
}

function useFakeTimers() {
	vi.useFakeTimers({
		toFake: ['setTimeout', 'clearTimeout', 'Date'],
	});
}

describe('SessionStore persistence', () => {
	beforeEach(() => {
		mockPage.url = new URL('http://localhost/');
	});

	afterEach(() => {
		vi.useRealTimers();
		delete (document as { hidden?: boolean }).hidden; // restore prototype getter
		// clearAllMocks keeps implementations, so tests that install a failing or
		// canned read must not leak it into the next one.
		readSessionByDateMock.mockImplementation(async () => null);
		// Reset, because a queued rejection nothing consumed outlives `clearAllMocks` too.
		readAllFlowObservationsMock.mockReset().mockResolvedValue([]);
	});

	// The field reports every digit and bounds the number only once it is left, so a tab
	// closed on it, or a midnight that takes it away, would keep what was half typed.
	it.each([
		['availableHours', 30, 24],
		['availableHours', -3, 0],
		['switchCost', 10, 1],
		['cognitivePool', 160, 16],
		['physicalPool', 160, 16],
	] as const)('holds and saves %s, typed as %d, at %d', async (field, typed, held) => {
		const { store } = await setup();
		useFakeTimers();

		store.availableHours = 8;
		flushSync();
		await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
		store[field] = typed;
		flushSync();

		expect(store[field]).toBe(held);

		await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock).toHaveBeenCalledTimes(2);

		expect(updateSessionMock.mock.lastCall![0]).toMatchObject({
			[field]: held,
		});
	});

	it('debounces autosave: a burst of edits collapses to one put with the last value', async () => {
		const { store } = await setup();
		useFakeTimers();

		store.availableHours = 4;
		flushSync();
		store.availableHours = 6;
		flushSync();
		expect(updateSessionMock).not.toHaveBeenCalled();

		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS - 1);
		expect(updateSessionMock).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1);
		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: store.today,
			availableHours: 6,
		});
	});

	// Undoing the first edit of an unseen day cancels its save, so the same edit
	// made again has to be scheduled again, not read as already on its way.
	it('saves an edit made again after its undo cancelled the pending save', async () => {
		const { store } = await setup();
		useFakeTimers();

		for (const hours of [4, 0, 4]) {
			store.availableHours = hours;
			flushSync();
		}

		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: store.today,
			availableHours: 4,
		});
	});

	// The payload from before the undo is still pending, and leaving the day would
	// write it.
	it('writes nothing for a day whose only task was taken off again before its save', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		store.removeTask(store.tasks[0].id);
		flushSync();
		store.flushPendingEdit();

		expect(updateSessionMock).not.toHaveBeenCalled();
	});

	it('flushes the pending save immediately when the tab hides', async () => {
		const { store } = await setup();
		useFakeTimers();

		store.availableHours = 3;
		flushSync();
		expect(updateSessionMock).not.toHaveBeenCalled();

		setTabHidden(true);
		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			availableHours: 3,
		});
	});

	it('re-reads the selected date on becoming visible, picking up another tab’s write', async () => {
		const { store } = await setup();

		const otherTabSession: DailySession = {
			date: store.today,
			tasks: [],
			availableHours: 9,
			switchCost: 0.25,
			updatedAt: Date.now(),
		};

		readSessionByDateMock.mockResolvedValueOnce(otherTabSession);

		setTabHidden(true); // nothing pending: no write
		expect(updateSessionMock).not.toHaveBeenCalled();
		setTabHidden(false);

		await vi.waitFor(() => expect(store.availableHours).toBe(9));
		expect(readSessionByDateMock).toHaveBeenCalledWith(store.today);
	});

	// The other half of that handler, and the half the shared autosave writer made
	// a cross-module question — the store asks the writer whether anything is
	// still queued. Reachable in the wild: a hidden tab that rolls over midnight
	// re-loads the day and re-arms the autosave, so a return can land with a write
	// pending. Re-reading then would overwrite the unlanded edit with the stored
	// day, which is the edit the user just typed.
	it('does not re-read on becoming visible while a write is still pending', async () => {
		const { store } = await setup();
		useFakeTimers();

		store.availableHours = 4;
		flushSync();

		const stored: DailySession = {
			date: store.today,
			tasks: [],
			availableHours: 9,
			switchCost: 0.25,
			updatedAt: Date.now(),
		};

		readSessionByDateMock.mockResolvedValue(stored);
		setTabHidden(false); // still inside the debounce: the edit has not landed

		expect(readSessionByDateMock).not.toHaveBeenCalled();
		expect(store.availableHours).toBe(4);
	});

	it('flushes the pending save before loading a newly selected date', async () => {
		const { store } = await setup();
		const today = store.today;
		useFakeTimers();

		store.availableHours = 5;
		flushSync();
		expect(updateSessionMock).not.toHaveBeenCalled();

		mockPage.url = new URL('http://localhost/?date=2099-01-01');
		flushSync(); // date-change reload flushes the pending edit first

		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: today,
			availableHours: 5,
		});
	});

	it('reports a failed save into the banner store, which clears it on demand', async () => {
		const { store, status } = await setup();
		updateSessionMock.mockRejectedValueOnce(new Error('QuotaExceededError'));
		useFakeTimers();

		store.availableHours = 2;
		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
		vi.useRealTimers();

		await vi.waitFor(() => expect(status.error).toBe('save-failed'));
		status.clear();
		expect(status.error).toBeNull();
	});

	it('stamps the ⚡ badge only when the flow write succeeds', async () => {
		const { store, status } = await setup();

		store.addTask({
			title: 'deep work',
			physicalDifficulty: 2,
			mentalDifficulty: 8,
			enjoyment: 6,
		});

		flushSync();
		const id = store.tasks[0].id;

		createOrUpdateFlowObservationMock.mockRejectedValueOnce(new Error('write failed'));
		await store.logFlow(id, 25);
		expect(store.flowMinutesOn(store.today).get(id)).toBeUndefined();
		expect(status.error).toBe('save-failed');

		status.clear();

		readAllFlowObservationsMock.mockResolvedValue([
			{
				...flowLog(store.today),
				taskId: id,
				phiHours: 25 / 60,
			},
		]);

		await store.logFlow(id, 25);
		expect(store.flowMinutesOn(store.today).get(id)).toBe(25);
		expect(status.error).toBeNull();
	});

	// The row's own ⚡ editor drops the measurement it opened on, so it addresses the
	// log the only way a row can — by its task — where the budget panel's list has a
	// record id to hand. Both land on the same delete, badge clearing included.
	it('clears a task’s ⚡ measurement without its record id', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'deep work',
			physicalDifficulty: 2,
			mentalDifficulty: 8,
			enjoyment: 6,
		});

		flushSync();
		const id = store.tasks[0].id;

		readAllFlowObservationsMock.mockResolvedValue([
			{
				id: 77,
				date: toISODate(),
				taskId: id,
				taskTitle: 'deep work',
				difficulty: 5,
				enjoyment: 6,
				E: 3,
				beta: 1.5,
				phiHours: 0.4,
				createdAt: 0,
			},
		]);

		await store.logFlow(id, 24);
		expect(store.flowMinutesOn(store.today).get(id)).toBe(24);

		readAllFlowObservationsMock.mockResolvedValue([]);
		await store.clearFlowLog(id);

		expect(vi.mocked(flowObservationRepository.$deleteFlowObservation)).toHaveBeenCalledWith(77);
		expect(store.flowMinutesOn(store.today).get(id)).toBeUndefined();
	});

	/* A dropped measurement is offered back for as long as its toast lives, the way a
	   deleted task is (`removeTaskWithUndo`). The undo is a closure because only the
	   store knows what putting it back means: the whole record, under the id and stamp
	   it was dropped with — a re-log would be a second measurement. */
	it('hands back an undo that puts a dropped ⚡ measurement back', async () => {
		const record = {
			...flowLog(toISODate()),
			id: 77,
			taskId: 5,
		};

		readAllFlowObservationsMock.mockResolvedValue([record]);

		const { store } = await setup();

		readAllFlowObservationsMock.mockResolvedValue([]);
		const undo = await store.deleteFlowLog(77);

		expect(vi.mocked(flowObservationRepository.$deleteFlowObservation)).toHaveBeenCalledWith(77);
		expect(store.flowMinutesOn(toISODate()).get(5)).toBeUndefined();

		readAllFlowObservationsMock.mockResolvedValue([record]);
		await undo?.();

		expect(vi.mocked(flowObservationRepository.$restoreFlowObservation)).toHaveBeenCalledWith(
			record,
		);

		expect(store.flowMinutesOn(toISODate()).get(5)).toBe(240);
	});

	/* The row addresses its ⚡ by TASK — it has no record id — and the 🗑 in its editor
	   drops the same measurement the analytics ✕ does, so it must offer the same window.
	   Forwarding the undo is what lets one helper cover both addresses. */
	it('hands the row’s by-task delete the same undo', async () => {
		const record = {
			...flowLog(toISODate()),
			id: 77,
			taskId: 5,
		};

		readAllFlowObservationsMock.mockResolvedValue([record]);

		const { store } = await setup();

		readAllFlowObservationsMock.mockResolvedValue([]);
		const undo = await store.clearFlowLog(5);

		expect(vi.mocked(flowObservationRepository.$deleteFlowObservation)).toHaveBeenCalledWith(77);

		readAllFlowObservationsMock.mockResolvedValue([record]);
		await undo?.();

		expect(store.flowMinutesOn(toISODate()).get(5)).toBe(240);
	});

	/** One ⚡ measurement held, under the id 77. */
	async function setupWithFlowLog() {
		readAllFlowObservationsMock.mockResolvedValue([
			{
				...flowLog(toISODate()),
				id: 77,
				taskId: 5,
			},
		]);

		return setup();
	}

	// The delete is what the user asked for, so its landing alone decides whether the
	// row goes and an undo is offered; a read that would fail after it decides nothing.
	it('drops a ⚡ measurement while the logs cannot be read', async () => {
		const { store, status } = await setupWithFlowLog();
		readAllFlowObservationsMock.mockRejectedValueOnce(new Error('IndexedDB unavailable'));

		expect(await store.deleteFlowLog(77)).toBeTypeOf('function');
		expect(store.flowObservations).toEqual([]);
		expect(status.error).toBeNull();
	});

	it('empties the ⚡ log on a reset', async () => {
		const { store } = await setupWithFlowLog();

		await store.resetFlowLogs();

		expect(store.flowObservations).toEqual([]);
	});

	it.each([
		{
			write: 'delete',
			refused: vi.mocked(flowObservationRepository.$deleteFlowObservation),
			run: (store: SessionStore) => store.deleteFlowLog(77),
		},
		{
			write: 'reset',
			refused: vi.mocked(flowObservationRepository.$deleteAllFlowObservations),
			run: (store: SessionStore) => store.resetFlowLogs(),
		},
	])('reports a ⚡ $write that failed and keeps the measurement', async ({ refused, run }) => {
		const { store, status } = await setupWithFlowLog();
		refused.mockRejectedValueOnce(new Error('QuotaExceededError'));

		expect(await run(store)).toBeUndefined();

		expect(status.error).toBe('save-failed');
		expect(store.flowObservations).toHaveLength(1);
	});

	it('reports a ⚡ undo that failed and leaves the measurement dropped', async () => {
		const { store, status } = await setupWithFlowLog();

		vi.mocked(flowObservationRepository.$restoreFlowObservation).mockRejectedValueOnce(
			new Error('QuotaExceededError'),
		);

		const undo = await store.deleteFlowLog(77);
		await undo?.();

		expect(status.error).toBe('save-failed');
		expect(store.flowObservations).toEqual([]);
	});

	// A double-click on ✕: the second one addresses a record the store no longer holds,
	// and must neither delete blind nor raise a toast offering to restore nothing.
	it('drops nothing and offers no undo for a ⚡ record it does not hold', async () => {
		const { store } = await setup();

		expect(await store.deleteFlowLog(4242)).toBeUndefined();
		expect(vi.mocked(flowObservationRepository.$deleteFlowObservation)).not.toHaveBeenCalled();
	});

	/* ⚡ became correctable on a past day on 2026-08-10. It could not be before, because
	   the badge read a `flowMinutes` field stamped on the day's session and the auto-save
	   then never rewrote a past day — an amended one came back on the next load.
	   The badge now reads the day's own observation, which is the only record a correction
	   has to touch, and these three tests are that rule from its three sides. */
	const pastDay = (date: string): DailySession => ({
		date,
		tasks: [
			{
				id: 3,
				title: 'a slow one',
				physicalDifficulty: 2,
				mentalDifficulty: 8,
				enjoyment: 5,
				createdAt: '2000-01-01',
				completed: false,
			},
		],
		availableHours: 8,
		switchCost: 0.25,
		updatedAt: 0,
	});

	const viewing = async (date: string) => {
		readSessionByDateMock.mockResolvedValue(pastDay(date));

		const { store } = await setup();

		mockPage.url = new URL(`http://localhost/?date=${date}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(date));
		createOrUpdateFlowObservationMock.mockClear();

		return store;
	};

	it('corrects a past day’s ⚡ reading, on that day', async () => {
		const past = '2000-01-01';

		readAllFlowObservationsMock.mockResolvedValue([
			{
				...flowLog(past),
				taskId: 3,
				phiHours: 0.5,
			},
		]);

		const store = await viewing(past);

		// What the row's badge shows, read off the observation and not the session.
		expect(store.flowMinutesOn(past).get(3)).toBe(30);

		await store.logFlow(3, 25);

		expect(createOrUpdateFlowObservationMock).toHaveBeenCalledWith(
			expect.objectContaining({
				date: past,
				taskId: 3,
				phiHours: 25 / 60,
			}),
		);
	});

	// The row's ✎ is a correction too, and the rule is about the correction and
	// not about the address it arrived by: the covariates on the record were captured when
	// the measurement was taken, so the task as it is NOW must not reach them. Without
	// this, raising a task's difficulty on Friday and then fixing Monday's reading
	// re-prices Monday's data point in the ϕ fit (MATH.md §5) — and so does re-saving the
	// same number.
	it('keeps the captured (E, β) when the row corrects a reading', async () => {
		const past = '2000-01-01';

		readAllFlowObservationsMock.mockResolvedValue([
			{
				...flowLog(past),
				taskId: 3,
				difficulty: 3,
				enjoyment: 9,
				E: 2,
				beta: 1.8,
			},
		]);

		const store = await viewing(past);

		// The day's task reads 8/5 — nothing like the 3/9 the measurement was taken under.
		await store.logFlow(3, 25);

		expect(createOrUpdateFlowObservationMock).toHaveBeenCalledWith(
			expect.objectContaining({
				difficulty: 3,
				enjoyment: 9,
				E: 2,
				beta: 1.8,
				phiHours: 25 / 60,
			}),
		);
	});

	// The same freeze, reached from the task's side: a past task is correctable now
	// (docs/features/the-day-you-could-not-correct.md), and the record it was measured
	// under must not follow the correction.
	it('keeps a ⚡ record’s frozen covariates when the past task is corrected', async () => {
		const past = '2000-01-01';

		readAllFlowObservationsMock.mockResolvedValue([
			{
				...flowLog(past),
				taskId: 3,
				difficulty: 3,
				E: 2,
			},
		]);

		const store = await viewing(past);

		store.updateTask(3, {
			mentalDifficulty: 10,
		});

		flushSync();
		expect(store.tasks[0].mentalDifficulty).toBe(10);

		expect(store.flowObservations[0]).toMatchObject({
			difficulty: 3,
			E: 2,
		});

		expect(createOrUpdateFlowObservationMock).not.toHaveBeenCalled();
	});

	// The other side: a FIRST measurement has no record to read covariates off, so it is
	// the one write that derives them — that is the moment they are being observed.
	it('derives (E, β) from the task when the measurement is new', async () => {
		readAllFlowObservationsMock.mockResolvedValue([]);

		const { store } = await setup();

		store.addTask({
			title: 'deep work',
			physicalDifficulty: 2,
			mentalDifficulty: 8,
			enjoyment: 6,
		});

		flushSync();

		await store.logFlow(store.tasks[0].id, 25);

		// 8.6, not the raw 8: `getEffectiveDifficulty` blends the physical channel in, and
		// the whole point of freezing it is that it is derived rather than stored anywhere.
		expect(createOrUpdateFlowObservationMock).toHaveBeenCalledWith(
			expect.objectContaining({
				difficulty: 8.6,
				enjoyment: 6,
			}),
		);
	});

	// A first measurement on a past day is one taken late, not one nobody took: it is
	// stamped with the viewed day and derives (E, β) from that day's task, so it enters
	// every plan dated after it at once. Refused only ahead of today — a day nobody has
	// worked yet — and here rather than only in the UI, because the date is the store's.
	it('stamps a first ⚡ on a past day with that day', async () => {
		readAllFlowObservationsMock.mockResolvedValue([]);

		const store = await viewing('2000-01-01');

		await store.logFlow(3, 25);

		expect(createOrUpdateFlowObservationMock).toHaveBeenCalledWith(
			expect.objectContaining({
				date: '2000-01-01',
				taskId: 3,
				taskTitle: 'a slow one',
				phiHours: 25 / 60,
			}),
		);
	});

	it('refuses a first ⚡ on a day ahead', async () => {
		readAllFlowObservationsMock.mockResolvedValue([]);

		const store = await viewing('2999-01-01');

		await store.logFlow(3, 25);

		expect(createOrUpdateFlowObservationMock).not.toHaveBeenCalled();
	});

	/* `logFlow` above is the ROW's verb: it reads the viewed day and that day's task,
	   which is what lets it derive (E, β) for a first measurement and what confines it
	   to a day the page is showing. `editFlowLog` is the same correction addressed the
	   only other way a caller can address it — by the record — for the analytics
	   history, which shows every day at once and so views none of them.

	   It goes through the repository's edit-by-id rather than the row's upsert with the
	   record spread back in. The two differ exactly when the record is already gone: the
	   upsert's not-found branch would INSERT it again under its own id with a fresh
	   `createdAt`, resurrecting a dropped measurement into the ϕ fit. */
	it('corrects a ⚡ measurement by its record, with no day in view', async () => {
		const { store } = await setup();

		await store.editFlowLog(77, 25);

		// Only the measured quantity. Everything that identifies the record — its day, its
		// task, its captured (E, β) and its log moment — is the repository's to keep, and
		// the payload type is what says so.
		expect(updateFlowObservationMock).toHaveBeenCalledWith(77, {
			phiHours: 25 / 60,
		});

		expect(createOrUpdateFlowObservationMock).not.toHaveBeenCalled();
	});

	it('reports a failed ⚡ correction as save-failed', async () => {
		const { store, status } = await setup();
		updateFlowObservationMock.mockRejectedValueOnce(new Error('write failed'));

		await store.editFlowLog(77, 25);

		expect(status.error).toBe('save-failed');
	});

	it('drops the ⚡ reading a past day shows', async () => {
		const past = '2000-01-01';

		readAllFlowObservationsMock.mockResolvedValue([
			{
				...flowLog(past),
				id: 77,
				taskId: 3,
			},
		]);

		const store = await viewing(past);

		await store.clearFlowLog(3);

		expect(vi.mocked(flowObservationRepository.$deleteFlowObservation)).toHaveBeenCalledWith(77);
	});

	// Nothing to delete is not a failure: the ⚡ editor is open on an unmeasured task,
	// which is the ordinary case of logging one for the first time.
	it('clears nothing when the task has no ⚡ measurement', async () => {
		const { store } = await setup();

		await store.clearFlowLog(4242);

		expect(vi.mocked(flowObservationRepository.$deleteFlowObservation)).not.toHaveBeenCalled();
	});

	// Stored JSON is user-reachable (devtools, a hand-edited backup, an older
	// build), and nothing downstream defends itself: Math.max('abc', 3) is NaN,
	// and the auto-save would then write that NaN straight back.
	it('repairs a corrupt persisted day instead of feeding the model NaN', async () => {
		readSessionByDateMock.mockImplementation(
			async (date: string) =>
				({
					date,
					tasks: [
						{
							id: 1,
							title: 'write',
							physicalDifficulty: 3,
							mentalDifficulty: 'abc',
							enjoyment: 5,
							createdAt: date,
							completed: false,
						},
						{
							title: 'unaddressable, no id',
						},
					],
					availableHours: 'eight',
					switchCost: 0.25,
					updatedAt: 0,
				}) as unknown as DailySession,
		);

		const { store } = await setup();

		expect(store.tasks).toHaveLength(1); // the id-less task can't be kept
		expect(store.tasks[0].title).toBe('write'); // …but the user's writing is
		expect(store.tasks[0].mentalDifficulty).not.toBeNaN();
		expect(store.availableHours).toBe(0);
		expect(store.userConstants.c1).not.toBeNaN();
	});

	const flowLog = (date: string) => ({
		id: 1,
		date,
		taskId: 1,
		taskTitle: 'a slow one',
		difficulty: 5,
		enjoyment: 5,
		E: 3,
		beta: 1.5,
		phiHours: 4,
		createdAt: 0,
	});

	// The store feeds the main page's allocator, so this is where a missing
	// `ageDays` would do the most damage — and it would do it silently: the fit
	// still succeeds, just over the person the user was a decade ago. Measured
	// from age 1, the freshest a counted log can now be.
	it('ages ⚡ logs against the planned day, so a decade-old log no longer personalizes the plan', async () => {
		const constantsFrom = async (ageDays: number) => {
			const today = toISODate();
			readAllFlowObservationsMock.mockResolvedValue([flowLog(addDays(today, -ageDays))]);
			const { store } = await setup();
			const { c1, c2, c3 } = store.userConstants;

			cleanup();

			return c1 * 3 + c2 * 1.5 + c3;
		};

		const fresh = await constantsFrom(1);
		const ancient = await constantsFrom(3650);

		expect(fresh).toBeGreaterThan(ancient + 1);
	});

	/* A plan for day D is fitted from logs dated STRICTLY BEFORE D.
	   The constants are global, so one ⚡ re-times every task on the page — 33% on
	   a task the user never logged, most of it on the very first log. Landing that
	   on the day already in flight is what made a plan reshuffle under someone
	   halfway through running it. */
	it('keeps the viewed day out of its own fit, and counts the log from the next day', async () => {
		const today = toISODate();

		readAllFlowObservationsMock.mockResolvedValue([flowLog(today)]);
		const sameDay = await setup();

		expect(sameDay.store.pendingFlowLogCount).toBe(1);
		expect(sameDay.store.constantsFit.fitted).toBe(false);
		expect(sameDay.store.userConstants).toEqual(DEFAULT_USER_CONSTANTS);

		cleanup();

		readAllFlowObservationsMock.mockResolvedValue([flowLog(addDays(today, -1))]);
		const dayAfter = await setup();

		expect(dayAfter.store.pendingFlowLogCount).toBe(0);
		expect(dayAfter.store.constantsFit.fitted).toBe(true);
		// The same log, one day older, is the whole difference.
		expect(dayAfter.store.userConstants).not.toEqual(DEFAULT_USER_CONSTANTS);
	});

	// The rule is "before the day being PLANNED", not "before today" — so a day
	// the user is previewing already carries every log made so far, and only the
	// day in flight defers.
	it("counts today's ⚡ when the viewed day is tomorrow", async () => {
		const today = toISODate();

		readAllFlowObservationsMock.mockResolvedValue([flowLog(today)]);
		const { store } = await setup();

		expect(store.constantsFit.fitted).toBe(false);

		mockPage.url = new URL(`http://localhost/?date=${addDays(today, 1)}`);
		await vi.waitFor(() => expect(store.selectedDate).toBe(addDays(today, 1)));

		expect(store.pendingFlowLogCount).toBe(0);
		expect(store.constantsFit.fitted).toBe(true);
	});

	it('gives every task its own integer id, even added in the same millisecond', async () => {
		const { store } = await setup();
		useFakeTimers(); // freezes Date.now(), which alone used to be the id

		const draft = {
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		};

		store.addTask(draft);
		flushSync();
		store.addTask(draft);
		flushSync();
		store.importTasks([draft, draft]); // the path that used to add a fraction
		flushSync();

		const ids = store.tasks.map((t) => t.id);
		expect(new Set(ids).size).toBe(4);
		expect(ids.every(Number.isInteger)).toBe(true);
	});

	it('restamps an imported task’s createdAt to the day in view', async () => {
		const { store } = await setup();
		const tomorrow = addDays(store.today, 1);

		mockPage.url = new URL(`http://localhost/?date=${tomorrow}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(tomorrow));

		store.importTasks([
			{
				title: 'Tax return',
				physicalDifficulty: 2,
				mentalDifficulty: 10,
				enjoyment: 1,
			},
		]);

		flushSync();

		// The honest limit the slide badge states: a copy is a new task on the day it
		// lands, so age accrues along the deliberate "To tomorrow" path alone.
		expect(store.tasks[0].createdAt).toBe(tomorrow);
	});

	it('imports the definition alone: importance travels, mustDoToday stays behind', async () => {
		const { store } = await setup();

		store.importTasks([
			{
				title: 'Tax return',
				physicalDifficulty: 2,
				mentalDifficulty: 10,
				enjoyment: 1,
				importance: 'high',
				mustDoToday: true,
				tags: ['admin'],
			},
		]);

		flushSync();

		expect(store.tasks[0].importance).toBe('high');
		expect(store.tasks[0].tags).toEqual(['admin']);
		expect(store.tasks[0].mustDoToday).toBeUndefined();
	});

	it('surfaces a failed load instead of silently never saving again', async () => {
		readSessionByDateMock.mockRejectedValue(new Error('IndexedDB unavailable'));
		let store!: SessionStore;
		let status!: StorageStatusStore;

		render(Harness, {
			onstore: (s: SessionStore) => (store = s),
			onstatus: (s: StorageStatusStore) => (status = s),
		});

		await vi.waitFor(() => expect(status.error).toBe('load-failed'));

		// …and the failure is recoverable: retrying re-reads the day, which both
		// clears the banner and unblocks the auto-save guard.
		readSessionByDateMock.mockImplementation(async () => ({
			date: store.today,
			tasks: [],
			availableHours: 7,
			switchCost: 0.25,
			updatedAt: Date.now(),
		}));

		// Through the banner's own action rather than the store's method: the
		// store registered itself, and that registration is what the layout
		// relies on instead of naming every store it has to retry.
		status.retry();

		await vi.waitFor(() => {
			expect(status.error).toBeNull();
			expect(store.availableHours).toBe(7);
		});
	});

	it('ignores a task toggle while a date change is still loading', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		const id = store.tasks[0].id;

		// A read that never settles: the viewed date is already the past day while
		// the in-memory tasks still belong to today.
		readSessionByDateMock.mockImplementationOnce(() => new Promise(() => {}));
		mockPage.url = new URL('http://localhost/?date=2000-01-01');
		flushSync();
		expect(store.isViewingPast).toBe(true);

		await store.toggleTask(id);

		expect(store.tasks[0].completed).toBe(false);

		expect(updateSessionMock).not.toHaveBeenCalledWith(
			expect.objectContaining({
				date: '2000-01-01',
			}),
		);
	});

	it('flushes the pending save when the component is destroyed', async () => {
		const { store } = await setup();
		useFakeTimers();

		store.availableHours = 8;
		flushSync();
		expect(updateSessionMock).not.toHaveBeenCalled();

		cleanup(); // what a locale switch does: the layout re-keys its subtree

		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			availableHours: 8,
		});
	});

	it('moves a task to tomorrow, leaving today-only facts behind', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'Tax return',
			physicalDifficulty: 2,
			mentalDifficulty: 10,
			enjoyment: 1,
		});

		flushSync();
		const id = store.tasks[0].id;
		const { createdAt } = store.tasks[0];
		await store.logFlow(id, 25); // a measurement keyed to today, which must NOT travel
		vi.clearAllMocks();
		useFakeTimers();

		expect(await store.moveTaskToTomorrow(id)).toBeTypeOf('function');

		// The row LEAVES. The carry records an unfinished day, so its row stays marked;
		// the advisor's move edits a day still being planned, and has nothing to record.
		expect(store.tasks).toHaveLength(0);

		const [write] = writesTo(addDays(store.today, 1));
		expect(write.tasks).toHaveLength(1);

		expect(write.tasks[0]).toMatchObject({
			title: 'Tax return',
			completed: false,
		});

		// A statement about today stays behind, and so does the measurement: it is keyed
		// by (task, date) in its own store, and the move gives the task a fresh id in
		// tomorrow's id space, so tomorrow reads no ⚡ for it.
		expect(write.tasks[0].mustDoToday).toBeUndefined();
		expect(store.flowMinutesOn(addDays(store.today, 1)).size).toBe(0);

		// …but the day it was added travels verbatim, which is the whole reason the
		// slide badge can count at all: a restamp here would reset the age on the
		// exact gesture the badge exists to report.
		expect(write.tasks[0].createdAt).toBe(createdAt);
	});

	it('appends to tomorrow’s existing plan instead of replacing it', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'Migrate the database',
			physicalDifficulty: 1,
			mentalDifficulty: 9,
			enjoyment: 2,
		});

		flushSync();
		const id = store.tasks[0].id;
		const tomorrow = addDays(store.today, 1);

		readSessionByDateMock.mockImplementation(async (date: string) =>
			date === tomorrow
				? {
						date,
						tasks: [
							{
								id: 1,
								title: 'already planned',
								physicalDifficulty: 3,
								mentalDifficulty: 3,
								enjoyment: 5,
								createdAt: tomorrow,
								completed: false,
							},
						],
						availableHours: 5,
						switchCost: 0.5,
						updatedAt: 1,
					}
				: null,
		);

		useFakeTimers();

		expect(await store.moveTaskToTomorrow(id)).toBeTypeOf('function');

		const [write] = writesTo(addDays(store.today, 1));
		expect(write.tasks.map((t) => t.title)).toEqual(['Migrate the database', 'already planned']);
		expect(new Set(write.tasks.map((t) => t.id)).size).toBe(2);

		// Tomorrow's own budget survives the append.
		expect(write).toMatchObject({
			availableHours: 5,
			switchCost: 0.5,
		});
	});

	// Destination write first, removal after: the failure mode must be a visible
	// duplicate, never a vanished task.
	it('keeps the task and raises the banner when the destination write fails', async () => {
		const { store, status } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		useFakeTimers();
		failWritesTo(addDays(store.today, 1));

		expect(await store.moveTaskToTomorrow(store.tasks[0].id)).toBeUndefined();
		expect(store.tasks).toHaveLength(1);
		expect(status.error).toBe('save-failed');
	});

	it('carries nothing and raises the banner when tomorrow’s write fails', async () => {
		const { store, status } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		store.addTask({
			title: 'write it up',
			physicalDifficulty: 1,
			mentalDifficulty: 6,
			enjoyment: 4,
		});

		flushSync();
		useFakeTimers();
		failWritesTo(addDays(store.today, 1));

		expect(await store.carryUnfinishedToTomorrow()).toBeUndefined();
		expect(store.tasks).toHaveLength(2);
		expect(status.error).toBe('save-failed');
	});

	/* Not a loop over the single move: its latch refuses every call after the first, and
	   two overlapping read-modify-writes on tomorrow drop a task. */
	it('lands every carried task in one write to tomorrow, each under its own id', async () => {
		const { store } = await setup();

		for (const title of ['ship it', 'write it up', 'file the return']) {
			store.addTask({
				title,
				physicalDifficulty: 3,
				mentalDifficulty: 5,
				enjoyment: 5,
			});
		}

		flushSync();
		expect(store.carryableCount).toBe(3);
		useFakeTimers();

		expect(await store.carryUnfinishedToTomorrow()).toBeTypeOf('function');
		expect(store.tasks).toHaveLength(3);
		expect(store.carryableCount).toBe(0);

		const writes = writesTo(addDays(store.today, 1));
		expect(writes).toHaveLength(1);
		expect(writesTo(store.today)).toHaveLength(1);
		const [write] = writes;
		expect(write.tasks.map((t) => t.title)).toEqual(['file the return', 'write it up', 'ship it']);
		expect(new Set(write.tasks.map((t) => t.id)).size).toBe(3);
	});

	// The row stays, so the count is no longer emptied by the move itself: without this
	// the control keeps offering the carry, and a second press duplicates tomorrow.
	it('stops counting a task it has already carried', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		useFakeTimers();

		expect(await store.carryUnfinishedToTomorrow()).toBeTypeOf('function');

		flushSync();

		expect(store.carryableCount).toBe(0);
	});

	// The two moves are no longer the same gesture: the carry COPIES the row it sends
	// on, the single move DROPS it. Both write tomorrow's copy through
	// `#toCarriedTask`, so only the source day differs.
	it('drops the one row the single move carried', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		useFakeTimers();

		expect(await store.moveTaskToTomorrow(store.tasks[0].id)).toBeTypeOf('function');

		expect(store.tasks.map((t) => t.title)).toEqual([]);
	});

	/* A dropped row comes back where it was: `removeTask`'s undo re-splices at its
	   index, and the single move's must too, or the way back re-orders the day it is
	   undoing. Newest-first (business/AGENTS.md), so this is the order on screen. */
	it('puts an undone move back in the row’s old place', async () => {
		const { store } = await setup();
		const tomorrow = addDays(store.today, 1);

		for (const title of ['third', 'second', 'first']) {
			store.addTask({
				title,
				physicalDifficulty: 3,
				mentalDifficulty: 5,
				enjoyment: 5,
			});

			flushSync();
		}

		useFakeTimers();

		const undo = await store.moveTaskToTomorrow(store.tasks[1].id);

		expect(undo).toBeTypeOf('function');

		// Tomorrow now holds what the move wrote, so the undo can read it back.
		readSessionByDateMock.mockImplementation(async (date) =>
			date === tomorrow ? writesTo(tomorrow)[0] : null,
		);

		await undo!();

		expect(store.tasks.map((t) => t.title)).toEqual(['first', 'second', 'third']);
	});

	/* The undo is the carry's two writes in reverse — and a carry into a day with no
	   record CREATED one, with the weekday prefill written in as its budget. Written
	   back empty, that record is a declaration the user never made, in the history
	   every later prefill reads (ROADMAP item 16): the undo deletes what the carry made. */
	it('deletes the tomorrow the carry created when it is undone', async () => {
		const { store } = await setup();
		const tomorrow = addDays(store.today, 1);

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		useFakeTimers();

		const undo = await store.carryUnfinishedToTomorrow();

		expect(undo).toBeTypeOf('function');
		expect(writesTo(tomorrow)).toHaveLength(1);

		// Tomorrow now holds what the carry wrote.
		readSessionByDateMock.mockImplementation(async (date) =>
			date === tomorrow ? writesTo(tomorrow)[0] : null,
		);

		await undo!();

		expect(deleteSessionMock).toHaveBeenCalledWith(tomorrow);
		expect(writesTo(tomorrow)).toHaveLength(1);
		expect(writesTo(store.today)).toHaveLength(1);
	});

	it('gives a tomorrow that already existed its own tasks back, minus the copies', async () => {
		const { store } = await setup();
		const tomorrow = addDays(store.today, 1);

		const existing: DailySession = {
			date: tomorrow,
			tasks: [
				{
					id: 1,
					title: 'Dentist',
					physicalDifficulty: 2,
					mentalDifficulty: 2,
					enjoyment: 2,
					createdAt: tomorrow,
					completed: false,
				},
			],
			availableHours: 5,
			switchCost: 0.25,
			updatedAt: 1,
		};

		readSessionByDateMock.mockImplementation(async (date) => (date === tomorrow ? existing : null));

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		useFakeTimers();

		const undo = await store.carryUnfinishedToTomorrow();

		expect(undo).toBeTypeOf('function');

		const [carried] = writesTo(tomorrow);
		expect(carried.tasks.map((t) => t.title)).toEqual(['ship it', 'Dentist']);
		readSessionByDateMock.mockImplementation(async (date) => (date === tomorrow ? carried : null));

		await undo!();

		expect(deleteSessionMock).not.toHaveBeenCalled();

		expect(writesTo(tomorrow)[1]).toMatchObject({
			availableHours: 5,
		});

		expect(writesTo(tomorrow)[1].tasks.map((t) => t.title)).toEqual(['Dentist']);
	});

	// The two moves differ on the source row and agree on everything else: the same
	// toast, the same destination write, and the same removal of a tomorrow the move
	// created.
	it('hands the single move the same way back', async () => {
		const { store } = await setup();
		const tomorrow = addDays(store.today, 1);

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		useFakeTimers();

		const undo = await store.moveTaskToTomorrow(store.tasks[0].id);

		expect(undo).toBeTypeOf('function');
		expect(store.tasks).toHaveLength(0);

		readSessionByDateMock.mockImplementation(async (date) =>
			date === tomorrow ? writesTo(tomorrow)[0] : null,
		);

		await undo!();

		expect(deleteSessionMock).toHaveBeenCalledWith(tomorrow);
		expect(store.tasks.map((t) => t.title)).toEqual(['ship it']);
	});

	/* The toast outlives the day it was raised on: the undo has to land on the two
	   days the move touched, not on whatever is on screen when it is clicked. Off
	   the source day, the dropped row goes back through its own stored record — the
	   drop is storage's by then, since navigating flushes the auto-save. */
	it('puts the moved row back after the user has navigated off the source day', async () => {
		const { store } = await setup();
		const today = store.today;
		const tomorrow = addDays(today, 1);
		const stored = new Map<string, DailySession>();

		updateSessionMock.mockImplementation(async (session) => {
			stored.set(session.date, session);
		});

		deleteSessionMock.mockImplementation(async (date) => {
			stored.delete(date);
		});

		readSessionByDateMock.mockImplementation(async (date) => stored.get(date) ?? null);

		// Stored before the move, as a day in use is.
		useFakeTimers();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
		vi.useRealTimers();

		const undo = await store.moveTaskToTomorrow(store.tasks[0].id);

		expect(undo).toBeTypeOf('function');

		flushSync();

		const lastWeek = addDays(today, -7);
		mockPage.url = new URL(`http://localhost/?date=${lastWeek}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(lastWeek));

		await undo!();

		expect(stored.get(today)?.tasks.map((t) => t.title)).toEqual(['ship it']);
		expect(stored.get(tomorrow)).toBeUndefined();
	});

	/* And on a day with no record yet: the move saves it with the row still there, so
	   the drop has to be saved after it, or the undo folds the row into a record that
	   still holds it. */
	it('does not duplicate the row when the source day was never stored', async () => {
		const { store } = await setup();
		const today = store.today;
		const stored = new Map<string, DailySession>();

		updateSessionMock.mockImplementation(async (session) => {
			stored.set(session.date, session);
		});

		deleteSessionMock.mockImplementation(async (date) => {
			stored.delete(date);
		});

		readSessionByDateMock.mockImplementation(async (date) => stored.get(date) ?? null);

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();

		// No timer advanced: only the move writes today, which is the whole case.
		expect(stored.has(today)).toBe(false);
		const undo = await store.moveTaskToTomorrow(store.tasks[0].id);

		expect(undo).toBeTypeOf('function');

		flushSync();

		const lastWeek = addDays(today, -7);
		mockPage.url = new URL(`http://localhost/?date=${lastWeek}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(lastWeek));

		await undo!();

		expect(stored.get(today)?.tasks.map((t) => t.title)).toEqual(['ship it']);
	});

	/* And when the day navigated TO is the destination, the copies have to leave the
	   tasks on screen as well as storage — the next auto-save writes what is in
	   memory, which would put back exactly what the undo has just removed. */
	it('takes the copies off tomorrow when tomorrow is the day on screen', async () => {
		const { store } = await setup();
		const today = store.today;
		const tomorrow = addDays(today, 1);
		const stored = new Map<string, DailySession>();

		updateSessionMock.mockImplementation(async (session) => {
			stored.set(session.date, session);
		});

		deleteSessionMock.mockImplementation(async (date) => {
			stored.delete(date);
		});

		readSessionByDateMock.mockImplementation(async (date) => stored.get(date) ?? null);

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();

		const undo = await store.carryUnfinishedToTomorrow();

		expect(undo).toBeTypeOf('function');

		mockPage.url = new URL(`http://localhost/?date=${tomorrow}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(tomorrow));
		expect(store.tasks.map((t) => t.title)).toEqual(['ship it']);

		useFakeTimers();
		await undo!();
		flushSync();

		expect(store.tasks).toEqual([]);

		// And stays gone: the day the carry created reads as unseen again, so the
		// auto-save has nothing dirty to write it back with.
		await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
		expect(stored.has(tomorrow)).toBe(false);
	});

	/* The undo is the move's two writes in reverse, so it runs in the move's order
	   too — source day first. A source rewrite that fails leaves the copy standing
	   on tomorrow: the visible duplicate the move trades for, never a task on
	   neither day. */
	it('leaves the copy on tomorrow when the source day cannot be rewritten', async () => {
		const { store, status } = await setup();
		const today = store.today;
		const tomorrow = addDays(today, 1);
		const stored = new Map<string, DailySession>();

		updateSessionMock.mockImplementation(async (session) => {
			stored.set(session.date, session);
		});

		readSessionByDateMock.mockImplementation(async (date) => stored.get(date) ?? null);

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();

		const undo = await store.moveTaskToTomorrow(store.tasks[0].id);

		expect(undo).toBeTypeOf('function');

		mockPage.url = new URL(`http://localhost/?date=${tomorrow}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(tomorrow));

		readSessionByDateMock.mockImplementation(async (date) => {
			if (date === today) throw new Error('InvalidStateError');

			return stored.get(date) ?? null;
		});

		await undo!();
		flushSync();

		expect(status.error).toBe('save-failed');
		expect(store.tasks.map((t) => t.title)).toEqual(['ship it']);
		expect(deleteSessionMock).not.toHaveBeenCalled();
	});

	/* The destination line reads a day the card cannot send to on a past day, where
	   the move itself refuses (ROADMAP item 21) — so both answer through the same
	   guards, and the reading never describes a day no button can reach. */
	it('previews no destination on a past day', async () => {
		const { store } = await setup();
		const lastWeek = addDays(store.today, -7);
		mockPage.url = new URL(`http://localhost/?date=${lastWeek}`);

		await vi.waitFor(() => expect(store.loadedDate).toBe(lastWeek));

		expect(await store.readDeferDestination()).toBeNull();
	});

	/* `readHistoryPrefills`' policy: the advice this line sits under is priced on
	   today and still correct, so a failed destination read costs the line and
	   never the card — and a banner would claim the day failed to load. */
	it('drops the preview when the destination read fails, and raises no banner', async () => {
		const { store, status } = await setup();
		const tomorrow = addDays(store.today, 1);

		readSessionByDateMock.mockImplementation(async (date: string) => {
			if (date === tomorrow) throw new Error('InvalidStateError');

			return null;
		});

		expect(await store.readDeferDestination()).toBeNull();
		expect(status.error).toBeNull();
	});

	/* A reading about ANOTHER day cannot be kept fresh by the advice fingerprint,
	   which is a value over the VIEWED day's inputs: today → tomorrow (edit it) →
	   today fingerprints identically. The count is per DATE, so today's own auto-save
	   does not withdraw what tomorrow holds (ROADMAP item 21). */
	it('counts a landed session write against the date it wrote', async () => {
		const { store } = await setup();
		useFakeTimers();
		expect(store.writeGenerationFor(store.today)).toBe(0);

		store.availableHours = 4;
		flushSync();
		setTabHidden(true); // flushes the pending write at once
		vi.useRealTimers();

		await vi.waitFor(() => expect(store.writeGenerationFor(store.today)).toBe(1));
		expect(store.writeGenerationFor(addDays(store.today, 1))).toBe(0);
	});

	/* The λ₀ fit reads EVERY finished day at once, so it cannot key on one date's
	   count: any write to a day already past is a reason to re-read it. Ticking a
	   task off a past day is one such write, and it shrinks that day's open
	   scope (`EnergyLabStore`'s stop-observation effect). Exactly one write per
	   toggle — the autosave carries it, and nothing else may. */
	it('counts a past-day completion toggle on the whole-past generation', async () => {
		const { store } = await setup();
		const lastWeek = addDays(store.today, -7);

		readSessionByDateMock.mockImplementation(async (date: string) =>
			date === lastWeek
				? {
						date,
						tasks: [
							{
								id: 1,
								title: 'what happened',
								physicalDifficulty: 3,
								mentalDifficulty: 3,
								enjoyment: 5,
								createdAt: lastWeek,
								completed: false,
							},
						],
						availableHours: 5,
						switchCost: 0.25,
						updatedAt: 1,
					}
				: null,
		);

		mockPage.url = new URL(`http://localhost/?date=${lastWeek}`);

		await vi.waitFor(() => expect(store.loadedDate).toBe(lastWeek));
		expect(store.pastWriteGeneration).toBe(0);
		useFakeTimers();

		await store.toggleTask(1);
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		await vi.waitFor(() => expect(store.pastWriteGeneration).toBe(1));
		expect(updateSessionMock).toHaveBeenCalledTimes(1);
	});

	/* Opening a day is not editing it: the auto-save effect re-runs when the read
	   lands and its dirty test is true for every stored day, so without a
	   changed-since-load test a mere visit re-writes identical content — and on a
	   past day that bumps `pastWriteGeneration`, which re-folds the Lab's stop
	   observations on every visit. */
	it('writes nothing when a stored past day is only opened', async () => {
		const { store } = await setup();
		const lastWeek = addDays(store.today, -7);

		readSessionByDateMock.mockImplementation(async (date: string) =>
			date === lastWeek
				? {
						date,
						tasks: [
							{
								id: 1,
								title: 'what happened',
								physicalDifficulty: 3,
								mentalDifficulty: 3,
								enjoyment: 5,
								createdAt: lastWeek,
								completed: false,
							},
						],
						availableHours: 5,
						switchCost: 0.25,
						updatedAt: 1,
					}
				: null,
		);

		mockPage.url = new URL(`http://localhost/?date=${lastWeek}`);

		await vi.waitFor(() => expect(store.loadedDate).toBe(lastWeek));
		setTabHidden(true); // flushes anything the load scheduled, at once

		expect(updateSessionMock).not.toHaveBeenCalled();
		expect(store.pastWriteGeneration).toBe(0);
	});

	it('leaves the whole-past generation alone when today is written', async () => {
		const { store } = await setup();
		useFakeTimers();

		store.availableHours = 4;
		flushSync();
		setTabHidden(true); // flushes the pending write at once
		vi.useRealTimers();

		await vi.waitFor(() => expect(store.writeGenerationFor(store.today)).toBe(1));
		expect(store.pastWriteGeneration).toBe(0);
	});

	it('refuses to move a completed or must-do-today task', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'Tax return',
			physicalDifficulty: 2,
			mentalDifficulty: 10,
			enjoyment: 1,
			mustDoToday: true,
		});

		store.addTask({
			title: 'done already',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		await store.toggleTask(store.tasks[0].id); // completes 'done already'
		useFakeTimers();
		vi.clearAllMocks();

		for (const task of store.tasks) {
			expect(await store.moveTaskToTomorrow(task.id)).toBeUndefined();
		}

		expect(store.tasks).toHaveLength(2);
		expect(updateSessionMock).not.toHaveBeenCalled();
	});

	/** Load `date` as the viewed day, stored as `pastDay(date)` and nothing else stored. */
	const viewingStored = async (date: string) => {
		const { store } = await setup();

		readSessionByDateMock.mockImplementation(async (read: string) =>
			read === date ? pastDay(date) : null,
		);

		mockPage.url = new URL(`http://localhost/?date=${date}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(date));

		return store;
	};

	/* The defer path refuses a past day for a reason of its own — its destination is
	   another finished day — and not as a side effect of the edit guard, which no
	   longer refuses one. */
	it('refuses to move a task off a past day', async () => {
		const lastWeek = addDays(toISODate(), -7);
		const store = await viewingStored(lastWeek);

		expect(await store.moveTaskToTomorrow(3)).toBeUndefined();
		expect(store.tasks).toHaveLength(1);

		expect(updateSessionMock).not.toHaveBeenCalledWith(
			expect.objectContaining({
				date: addDays(lastWeek, 1),
			}),
		);

		expect(await store.readDeferDestination()).toBeNull();
	});

	it('puts an undone removal back where it was, with its id', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'stretch',
			physicalDifficulty: 6,
			mentalDifficulty: 1,
			enjoyment: 4,
		});

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		const removed = store.removeTask(store.tasks[1].id); // 'stretch': addTask prepends
		flushSync();

		expect(store.tasks.map((t) => t.title)).toEqual(['ship it']);

		removed?.undo();
		flushSync();

		// Position and id both: /energy renders the day in store order, and all three
		// observation stores key on the id.
		expect(store.tasks.map((t) => t.title)).toEqual(['ship it', 'stretch']);
		expect(store.tasks[1].id).toBe(removed?.task.id);
	});

	it('refuses an undo aimed at a day the task did not come from', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		const removed = store.removeTask(store.tasks[0].id);
		flushSync();

		// The undo outlives its toast's few seconds of day: a read that never settles,
		// so the viewed date is already the past day while the in-memory tasks still
		// belong to today — the same shape as the toggle guard above.
		readSessionByDateMock.mockImplementationOnce(() => new Promise(() => {}));
		mockPage.url = new URL('http://localhost/?date=2000-01-01');
		flushSync();

		removed?.undo();
		flushSync();

		expect(store.tasks).toEqual([]);

		expect(updateSessionMock).not.toHaveBeenCalledWith(
			expect.objectContaining({
				date: '2000-01-01',
			}),
		);
	});

	/* A past day is an ordinary day to correct (docs/features/the-day-you-could-not-correct.md):
	   the four structural writers land there as they do on today. Completion was
	   always the truth about any day; now so is the plan the user got wrong. */
	it('lands the four structural writers on a past day', async () => {
		const lastWeek = addDays(toISODate(), -7);
		const store = await viewingStored(lastWeek);

		store.addTask({
			title: 'what I forgot',
			physicalDifficulty: 1,
			mentalDifficulty: 1,
			enjoyment: 1,
		});

		store.updateTask(3, {
			title: 'renamed',
		});

		flushSync();
		expect(store.tasks.map((t) => t.title)).toEqual(['what I forgot', 'renamed']);

		expect(store.removeTask(3)).toBeDefined();

		store.importTasks([
			{
				title: 'imported',
				physicalDifficulty: 1,
				mentalDifficulty: 1,
				enjoyment: 1,
			},
		]);

		flushSync();
		expect(store.tasks.map((t) => t.title)).toEqual(['imported', 'what I forgot']);
	});

	// The autosave reaches a past day now, under that day's key.
	it('saves an edit to a past day under that day', async () => {
		const lastWeek = addDays(toISODate(), -7);
		const store = await viewingStored(lastWeek);
		useFakeTimers();

		store.addTask({
			title: 'what I forgot',
			physicalDifficulty: 1,
			mentalDifficulty: 1,
			enjoyment: 1,
		});

		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: lastWeek,
			tasks: [
				{
					title: 'what I forgot',
				},
				{
					title: 'a slow one',
				},
			],
		});
	});

	// Its pristine half holds there too: a past day nobody planned stays unrecorded.
	it('writes nothing for a past day with no record that the user only looked at', async () => {
		const { store } = await setup();
		const lastWeek = addDays(store.today, -7);
		useFakeTimers();

		mockPage.url = new URL(`http://localhost/?date=${lastWeek}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(lastWeek));
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock).not.toHaveBeenCalled();
	});

	/* A FUTURE day, so only the loaded-date half of the guard can refuse: the edit
	   would land on tasks that still belong to the day being left. */
	it('refuses a structural edit while a date change is still loading', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();

		readSessionByDateMock.mockImplementationOnce(() => new Promise(() => {}));
		mockPage.url = new URL(`http://localhost/?date=${addDays(store.today, 1)}`);
		flushSync();

		store.addTask({
			title: 'tomorrow',
			physicalDifficulty: 1,
			mentalDifficulty: 1,
			enjoyment: 1,
		});

		expect(store.removeTask(store.tasks[0].id)).toBeUndefined();
		flushSync();
		expect(store.tasks.map((t) => t.title)).toEqual(['ship it']);
	});

	it('re-reads yesterday after a midnight rollover', async () => {
		const { store } = await setup();
		const dayBeforeRollover = store.today;
		const realNow = Date.now();

		vi.useFakeTimers({
			toFake: ['Date'],
		});

		vi.setSystemTime(realNow + 24 * 60 * 60 * 1000);

		readSessionByDateMock.mockImplementation(async (date: string) =>
			date === dayBeforeRollover
				? {
						date,
						tasks: [],
						availableHours: 5,
						switchCost: 0.25,
						updatedAt: 0,
					}
				: null,
		);

		window.dispatchEvent(new Event('focus')); // liveToday refreshes on wake
		flushSync();
		vi.useRealTimers(); // the rollover has landed; poll on the real clock

		// Yesterday must follow the clock, or "import yesterday" imports two days ago.
		await vi.waitFor(() => expect(store.yesterdaySession?.date).toBe(dayBeforeRollover));

		window.dispatchEvent(new Event('focus')); // roll the shared clock back
		flushSync();
	});

	// "Load → Yesterday" imports this, and its neighbour "From date" reads storage:
	// an edit made on yesterday since boot has to reach both.
	it('re-reads yesterday once an edit made there is saved', async () => {
		const { store } = await setup();
		const yesterday = addDays(store.today, -1);
		const stored = new Map<string, DailySession>();

		readSessionByDateMock.mockImplementation(async (date) => stored.get(date) ?? null);

		updateSessionMock.mockImplementation(async (session) => {
			stored.set(session.date, session);
		});

		mockPage.url = new URL(`http://localhost/?date=${yesterday}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(yesterday));

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		mockPage.url = new URL('http://localhost/');

		await vi.waitFor(() =>
			expect(store.yesterdaySession?.tasks.map((t) => t.title)).toEqual(['ship it']),
		);
	});

	it('does not re-read yesterday for a save of today', async () => {
		const { store } = await setup();
		const yesterday = addDays(store.today, -1);

		const readsOfYesterday = () =>
			readSessionByDateMock.mock.calls.filter(([date]) => date === yesterday).length;

		readSessionByDateMock.mockClear();
		useFakeTimers();

		store.availableHours = 4;
		flushSync();
		await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
		flushSync();

		expect(updateSessionMock).toHaveBeenCalledTimes(1);
		expect(readsOfYesterday()).toBe(0);
	});
});

describe('SessionStore budget prefill', () => {
	const today = toISODate();
	// A week apart is the same weekday, which is what the prefill keys on — so
	// only the day's pastness, or a record of its own, can change these answers.
	const lastWeek = addDays(today, -7);
	const nextWeek = addDays(today, 7);

	const budgeted = (date: string, availableHours: number): DailySession => ({
		date,
		tasks: [],
		availableHours,
		switchCost: 0.25,
		updatedAt: 0,
	});

	// Today's weekday reads 6, tomorrow's 3, so an answer names which weekday it
	// came from rather than falling out of one number for the whole history.
	const prefilledBudgets = () =>
		rememberDays([
			budgeted(lastWeek, 6),
			budgeted(addDays(lastWeek, -7), 6),
			budgeted(addDays(today, -6), 3),
		]);

	beforeEach(() => {
		mockPage.url = new URL('http://localhost/');

		readHistoryPrefillsMock.mockImplementation(async () => ({
			...noPrefills(),
			days: prefilledBudgets(),
		}));
	});

	afterEach(() => {
		vi.useRealTimers();
		window.dispatchEvent(new Event('focus')); // back from the midnight a test moved past
		readSessionByDateMock.mockImplementation(async () => null);
	});

	it('opens a day with no stored session on the hours that weekday usually has', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));
	});

	/* The whole item turns on this one: the autosave's dirty test used to be the
	   budget itself, so a prefill would write a phantom session for every future
	   day the user merely looked at — a day the boot folds then read as hours, a
	   switch cost and pools the user declared. */
	it('writes no session for a day the user only looked at', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));
		useFakeTimers();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock).not.toHaveBeenCalled();
	});

	// A stored 0 is an answer — the day the user emptied, or has not budgeted yet
	// but has already saved for another reason. The prefill speaks for unseen days.
	it('leaves a stored budget of zero alone', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));
		readSessionByDateMock.mockImplementation(async (date: string) => budgeted(date, 0));
		mockPage.url = new URL(`http://localhost/?date=${nextWeek}`);

		await vi.waitFor(() => {
			expect(store.loadedDate).toBe(nextWeek);
			expect(store.availableHours).toBe(0);
		});
	});

	it('keeps a budget the user typed to zero', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));
		useFakeTimers();
		store.availableHours = 0;
		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(store.availableHours).toBe(0);
		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: today,
			availableHours: 0,
		});
	});

	// The day is saved for a reason of its own, so it records the hours it was
	// showing while the task was added — not the 0 nobody was looking at.
	it('persists the prefilled hours once the day is saved for another reason', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));
		useFakeTimers();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: today,
			availableHours: 6,
		});
	});

	/* `NumberInput` reports on blur whether or not the value moved
	   (`number-input.svelte`), so a field set to what it was already showing must
	   not store the day: that is item 16's phantom session, reached by a tab
	   through the panel instead of by a look. */
	it('reads hours set to the prefill as no declaration', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));
		useFakeTimers();

		store.availableHours = 6;
		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock).not.toHaveBeenCalled();
		expect(store.availableHours).toBe(6);
	});

	// A past day with no record is history, and history had no budget. Filling
	// one in would be the app making a claim about a day the user did not plan.
	it('offers nothing on a past day with no record', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));
		mockPage.url = new URL(`http://localhost/?date=${lastWeek}`);

		await vi.waitFor(() => {
			expect(store.loadedDate).toBe(lastWeek);
			expect(store.availableHours).toBe(0);
		});
	});

	/* The day the deferred task lands on is being saved for a reason of its own,
	   so it records the hours it will open on — the rule the autosave payload
	   follows. A hard 0 here would make the destination a STORED day at 0, which
	   no prefill may then speak for: the symptom item 16 exists to remove, and
	   item 21's prereq. */
	it('gives tomorrow the hours its own weekday usually has when a defer creates it', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));

		store.addTask({
			title: 'Tax return',
			physicalDifficulty: 2,
			mentalDifficulty: 10,
			enjoyment: 1,
		});

		flushSync();
		const id = store.tasks[0].id;
		useFakeTimers();

		expect(await store.moveTaskToTomorrow(id)).toBeTypeOf('function');

		expect(writesTo(addDays(today, 1))[0]).toMatchObject({
			availableHours: 3,
		});
	});

	/* The preview and the move read tomorrow through ONE definition (AGENTS.md R3):
	   the line would otherwise be free to print hours the write does not use, and
	   nothing in either signature would say the two agree. Tomorrow's own weekday
	   reads 3 here, today's 6, so the wrong day's fallback is visible. */
	it('previews tomorrow on the hours the defer would write it with', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.availableHours).toBe(6));

		expect(await store.readDeferDestination()).toEqual({
			taskCount: 0,
			budgetHours: 3,
			fundedCount: 0,
		});

		store.addTask({
			title: 'Tax return',
			physicalDifficulty: 2,
			mentalDifficulty: 10,
			enjoyment: 1,
		});

		flushSync();
		useFakeTimers();

		expect(await store.moveTaskToTomorrow(store.tasks[0].id)).toBeTypeOf('function');

		expect(writesTo(addDays(today, 1))[0]).toMatchObject({
			availableHours: 3,
		});
	});

	describe('on a first visit', () => {
		const tomorrow = addDays(today, 1);

		beforeEach(() => {
			readHistoryPrefillsMock.mockImplementation(async () => noPrefills());
		});

		it('opens the next day on hours declared since boot', async () => {
			const { store } = await setup();

			store.availableHours = 8;
			flushSync();
			store.flushPendingEdit();

			mockPage.url = new URL(`http://localhost/?date=${tomorrow}`);
			await vi.waitFor(() => expect(store.loadedDate).toBe(tomorrow));

			expect(store.availableHours).toBe(8);
		});

		it('opens the next day without the hours a failed save left behind', async () => {
			const { store, status } = await setup();

			updateSessionMock.mockRejectedValueOnce(new Error('QuotaExceededError'));
			store.availableHours = 8;
			flushSync();
			store.flushPendingEdit();
			await vi.waitFor(() => expect(status.error).toBe('save-failed'));

			mockPage.url = new URL(`http://localhost/?date=${tomorrow}`);
			await vi.waitFor(() => expect(store.loadedDate).toBe(tomorrow));

			expect(store.availableHours).toBe(0);
		});

		it('creates the next day on hours planned for the day midnight has reached', async () => {
			const { store } = await setup();

			mockPage.url = new URL(`http://localhost/?date=${tomorrow}`);
			await vi.waitFor(() => expect(store.loadedDate).toBe(tomorrow));
			useFakeTimers();

			store.availableHours = 8;

			store.addTask({
				title: 'ship it',
				physicalDifficulty: 3,
				mentalDifficulty: 5,
				enjoyment: 5,
			});

			flushSync();
			store.flushPendingEdit();

			vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
			window.dispatchEvent(new Event('focus')); // liveToday refreshes on wake
			flushSync();
			expect(store.today).toBe(tomorrow);

			await store.moveTaskToTomorrow(store.tasks[0].id);

			expect(writesTo(addDays(tomorrow, 1))[0]).toMatchObject({
				availableHours: 8,
			});
		});

		it.each(['check', 'carry', 'defer'])(
			'opens a later day without the hours of a failed save a %s was pressed before',
			async (press) => {
				const { store, status } = await setup();

				failWritesTo(today);
				store.availableHours = 8;

				store.addTask({
					title: 'ship it',
					physicalDifficulty: 3,
					mentalDifficulty: 5,
					enjoyment: 5,
				});

				flushSync();

				if (press === 'check') await store.readDeferDestination();
				else if (press === 'carry') await store.carryUnfinishedToTomorrow();
				else await store.moveTaskToTomorrow(store.tasks[0].id);

				flushSync();
				store.flushPendingEdit();
				await vi.waitFor(() => expect(status.error).toBe('save-failed'));

				const later = addDays(today, 2);

				mockPage.url = new URL(`http://localhost/?date=${later}`);
				await vi.waitFor(() => expect(store.loadedDate).toBe(later));

				expect(store.availableHours).toBe(0);
			},
		);

		// Pressed inside the debounce, so the hours have not been saved yet.
		it.each(['carry', 'defer'])(
			'creates tomorrow on hours declared just before a %s',
			async (move) => {
				const { store } = await setup();

				store.availableHours = 8;

				store.addTask({
					title: 'ship it',
					physicalDifficulty: 3,
					mentalDifficulty: 5,
					enjoyment: 5,
				});

				flushSync();

				await (move === 'carry'
					? store.carryUnfinishedToTomorrow()
					: store.moveTaskToTomorrow(store.tasks[0].id));

				const created = updateSessionMock.mock.calls
					.map(([session]) => session)
					.find((session) => session.date === tomorrow);

				expect(created).toMatchObject({
					availableHours: 8,
				});
			},
		);

		it('previews tomorrow on hours still inside the debounce', async () => {
			const { store } = await setup();

			store.availableHours = 8;
			flushSync();

			expect(await store.readDeferDestination()).toMatchObject({
				budgetHours: 8,
			});

			expect(store.deferDestinationHours).toBe(8);
		});
	});

	/* The bar the constraints panel opens is remounted on `loadedDate` and
	   snapshots its `isOpen` prop, so a day that lands before its hours do opens
	   the panel against a budget of 0 and then fills in behind it. Deriving the
	   prefill cannot win that race on its own — the boot read has to be in hand
	   before the day is presented. */
	it('does not present the day until its hours are known', async () => {
		let land!: (prefills: ReturnType<typeof noPrefills>) => void;

		readHistoryPrefillsMock.mockReturnValue(new Promise((resolve) => (land = resolve)));

		let store!: SessionStore;

		render(Harness, {
			onstore: (s: SessionStore) => (store = s),
		});

		await vi.waitFor(() => expect(readHistoryPrefillsMock).toHaveBeenCalled());

		expect(store.loadedDate).toBeNull();

		land({
			...noPrefills(),
			days: prefilledBudgets(),
		});

		await vi.waitFor(() => expect(store.loadedDate).toBe(today));

		expect(store.availableHours).toBe(6);
	});
});

describe('SessionStore constraint carry-over', () => {
	const today = toISODate();
	const lastWeek = addDays(today, -7);
	const nextWeek = addDays(today, 7);

	// No hours of its own, so these tests' unseen days open on 0 and only the constraints carry.
	const carried = () =>
		rememberDays([
			{
				date: lastWeek,
				tasks: [],
				availableHours: 0,
				switchCost: 0.5,
				cognitivePool: 3,
				physicalPool: 7,
				updatedAt: 0,
			},
		]);

	beforeEach(() => {
		mockPage.url = new URL('http://localhost/');

		readHistoryPrefillsMock.mockImplementation(async () => ({
			...noPrefills(),
			days: carried(),
		}));
	});

	afterEach(() => {
		vi.useRealTimers();
		window.dispatchEvent(new Event('focus')); // roll the shared clock back
		readSessionByDateMock.mockImplementation(async () => null);
	});

	it('opens a day with no stored session on the last declared constraints', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		expect(store.cognitivePool).toBe(3);
		expect(store.physicalPool).toBe(7);

		expect(store.pools).toEqual({
			cognitiveHours: 3,
			physicalHours: 7,
		});
	});

	/* Item 16's trap, once per field: the autosave's dirty test used to be
	   "unequal to the constant", which a carried value is by construction — so a
	   prefill in the dirty test writes a phantom session for every day the user
	   merely looked at. */
	it('writes no session for a day the user only looked at', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock).not.toHaveBeenCalled();
	});

	// A stored day is answered by storage, pools included: its absent pools are
	// the constants it ran with (`history.ts`, `session-history.ts`), and carrying
	// today's into it would re-score a day the user already worked.
	it('leaves a stored day on its own constraints', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		readSessionByDateMock.mockImplementation(async (date: string) => ({
			date,
			tasks: [],
			availableHours: 4,
			switchCost: 0.75,
			updatedAt: 0,
		}));

		mockPage.url = new URL(`http://localhost/?date=${nextWeek}`);

		await vi.waitFor(() => {
			expect(store.loadedDate).toBe(nextWeek);
			expect(store.switchCost).toBe(0.75);
		});

		expect(store.cognitivePool).toBe(DEFAULT_CAPACITY_POOLS.cognitiveHours);
		expect(store.physicalPool).toBe(DEFAULT_CAPACITY_POOLS.physicalHours);
	});

	it('persists the carried constraints once the day is saved for another reason', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: today,
			switchCost: 0.5,
			cognitivePool: 3,
			physicalPool: 7,
		});
	});

	/** Run the debounce out twice: the save lands, and whatever its landing re-ran
	 *  the auto-save into lands behind it. */
	async function settleAutosave() {
		for (let save = 0; save < 2; save++) {
			flushSync();
			await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS);
		}
	}

	// The save that creates the day also makes it a stored one, and a stored day's
	// absent pools are the constants. The day opened on 3/7 and has to stay there.
	it('keeps the carried pools once the save that creates the day has landed', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		await settleAutosave();

		expect(store.pools).toEqual({
			cognitiveHours: 3,
			physicalHours: 7,
		});

		expect(updateSessionMock.mock.lastCall![0]).toMatchObject({
			cognitivePool: 3,
			physicalPool: 7,
		});
	});

	// The pair is what `day-opening.ts` carries into every later day, so a
	// constant written for the untouched half is a capacity the user never gave.
	it('records the pool the user left alone at its carried value', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();

		store.cognitivePool = 5;
		await settleAutosave();

		expect(updateSessionMock.mock.lastCall![0]).toMatchObject({
			cognitivePool: 5,
			physicalPool: 7,
		});
	});

	// The carry-over is read once, at boot, and the day created next is the later one:
	// opening it on the boot's answer would record that over what was declared since.
	it('opens the next day on what was declared since boot', async () => {
		const tomorrow = addDays(today, 1);
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();

		store.cognitivePool = 5;
		store.physicalPool = 4;
		store.switchCost = 0.25;
		await settleAutosave();

		mockPage.url = new URL(`http://localhost/?date=${tomorrow}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(tomorrow));

		store.availableHours = 2;
		await settleAutosave();

		expect(updateSessionMock.mock.lastCall![0]).toMatchObject({
			date: tomorrow,
			switchCost: 0.25,
			cognitivePool: 5,
			physicalPool: 4,
		});
	});

	// `null` is "what the day opened on", so the answer it stands for may not move
	// between the edit that set it and the save that is still being written.
	it('keeps a value set back while the save of the first one is being written', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();

		const written = Promise.withResolvers<void>();
		updateSessionMock.mockImplementationOnce(() => written.promise);

		store.cognitivePool = 3.5;
		store.switchCost = 0.75;
		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);
		expect(updateSessionMock).toHaveBeenCalledTimes(1);

		store.cognitivePool = 3;
		store.switchCost = 0.5;
		written.resolve();
		await settleAutosave();

		expect(store.cognitivePool).toBe(3);

		expect(updateSessionMock.mock.lastCall![0]).toMatchObject({
			switchCost: 0.5,
			cognitivePool: 3,
		});
	});

	// Pressed inside the debounce, so the declaration has not been saved yet.
	it.each(['carry', 'defer'])(
		'creates tomorrow on a pool declared just before a %s',
		async (move) => {
			const { store } = await setup();

			await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

			store.addTask({
				title: 'ship it',
				physicalDifficulty: 3,
				mentalDifficulty: 5,
				enjoyment: 5,
			});

			store.cognitivePool = 5;
			flushSync();

			await (move === 'carry'
				? store.carryUnfinishedToTomorrow()
				: store.moveTaskToTomorrow(store.tasks[0].id));

			const created = updateSessionMock.mock.calls
				.map(([session]) => session)
				.find((session) => session.date === addDays(today, 1));

			expect(created).toMatchObject({
				cognitivePool: 5,
				physicalPool: 7,
			});
		},
	);

	// Written by another tab, or yesterday as "tomorrow" in a tab left open over
	// midnight: the boot read had neither.
	it('opens the next day on a record read since boot', async () => {
		const yesterday = addDays(today, -1);
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		readSessionByDateMock.mockImplementation(async (date: string) =>
			date === yesterday
				? {
						date,
						tasks: [],
						availableHours: 4,
						switchCost: 0.25,
						cognitivePool: 5,
						physicalPool: 4,
						updatedAt: 0,
					}
				: null,
		);

		for (const date of [yesterday, nextWeek]) {
			mockPage.url = new URL(`http://localhost/?date=${date}`);
			await vi.waitFor(() => expect(store.loadedDate).toBe(date));
		}

		expect(store.availableHours).toBe(4);
		expect(store.switchCost).toBe(0.25);

		expect(store.pools).toEqual({
			cognitiveHours: 5,
			physicalHours: 4,
		});
	});

	// The bound the boot read has, so a day not yet saved reads the same before and
	// after a reload.
	it('does not carry what a day ahead declared', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		mockPage.url = new URL(`http://localhost/?date=${nextWeek}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(nextWeek));
		useFakeTimers();

		store.cognitivePool = 5;
		store.availableHours = 9;
		await settleAutosave();
		expect(updateSessionMock).toHaveBeenCalled();

		mockPage.url = new URL('http://localhost/');
		await vi.waitFor(() => expect(store.loadedDate).toBe(today));

		expect(store.cognitivePool).toBe(3);
		expect(store.availableHours).toBe(0);
	});

	// The constants are an answer like any other on a day that holds a pair: read as
	// "undeclared", they leave the older declaration standing for every later day.
	it('records the constants when the user sets a stored pair back to them', async () => {
		readSessionByDateMock.mockImplementation(async (date: string) => ({
			date,
			tasks: [],
			availableHours: 4,
			switchCost: 0.5,
			cognitivePool: 3,
			physicalPool: 7,
			updatedAt: 0,
		}));

		const { store } = await setup();

		await vi.waitFor(() => expect(store.cognitivePool).toBe(3));
		useFakeTimers();

		store.cognitivePool = DEFAULT_CAPACITY_POOLS.cognitiveHours;
		store.physicalPool = DEFAULT_CAPACITY_POOLS.physicalHours;
		await settleAutosave();

		expect(updateSessionMock.mock.lastCall![0]).toMatchObject({
			cognitivePool: DEFAULT_CAPACITY_POOLS.cognitiveHours,
			physicalPool: DEFAULT_CAPACITY_POOLS.physicalHours,
		});
	});

	// The same rule as the hours field's, for the same reason: a blur reports the
	// value whether or not it moved.
	it('reads a constraint set to what it was already showing as no declaration', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();

		store.switchCost = 0.5;
		store.cognitivePool = 3;
		store.physicalPool = 7;
		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock).not.toHaveBeenCalled();
		expect(store.switchCost).toBe(0.5);
	});

	// A value that did move is a declaration, and the day is stored for it alone.
	it('stores the day for a constraint the user did move', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();

		store.switchCost = 0.25;
		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: today,
			switchCost: 0.25,
		});
	});

	// The destination day is being saved for a reason of its own, so it records
	// what it will open on — the rule the autosave payload follows (item 16).
	it('gives tomorrow the carried constraints when a defer creates it', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		store.addTask({
			title: 'Tax return',
			physicalDifficulty: 2,
			mentalDifficulty: 10,
			enjoyment: 1,
		});

		flushSync();
		useFakeTimers();

		expect(await store.moveTaskToTomorrow(store.tasks[0].id)).toBeTypeOf('function');

		expect(writesTo(addDays(today, 1))[0]).toMatchObject({
			switchCost: 0.5,
			cognitivePool: 3,
			physicalPool: 7,
		});
	});

	/** A stored day with no pools of its own — every record written before they
	 *  were configurable. */
	function storeLegacyDay() {
		readSessionByDateMock.mockImplementation(async (date: string) => ({
			date,
			tasks: [],
			availableHours: 4,
			switchCost: 0.75,
			updatedAt: 0,
		}));
	}

	// Absence is a statement, and rewriting the day must not answer for it:
	// `rememberDays` reads the latest day carrying both fields as
	// the standing declaration, so the constants materialized here would outrank
	// the user's own older one and pin every unseen day to 4/6.
	it('does not turn a stored day with no pools into a declaration', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		storeLegacyDay();
		mockPage.url = new URL(`http://localhost/?date=${nextWeek}`);

		await vi.waitFor(() => expect(store.loadedDate).toBe(nextWeek));
		useFakeTimers();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		const written = updateSessionMock.mock.calls[0][0];

		expect(written.date).toBe(nextWeek);
		expect(written.cognitivePool).toBeUndefined();
		expect(written.physicalPool).toBeUndefined();
	});

	// And the pair or nothing (`day-opening.ts`): declaring one pool on such
	// a day declares the other at the constant it was already showing.
	it('records the pair once one pool is declared on such a day', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		storeLegacyDay();
		mockPage.url = new URL(`http://localhost/?date=${nextWeek}`);

		await vi.waitFor(() => expect(store.loadedDate).toBe(nextWeek));
		useFakeTimers();

		store.cognitivePool = 5;
		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS);

		expect(updateSessionMock.mock.calls[0][0]).toMatchObject({
			date: nextWeek,
			cognitivePool: 5,
			physicalPool: DEFAULT_CAPACITY_POOLS.physicalHours,
		});
	});

	// The same rule through the other door: the destination of a defer is a stored
	// day too, and the move is a write to it.
	it('leaves a stored destination day with no pools undeclared', async () => {
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		store.addTask({
			title: 'Tax return',
			physicalDifficulty: 2,
			mentalDifficulty: 10,
			enjoyment: 1,
		});

		flushSync();
		useFakeTimers();
		storeLegacyDay();

		expect(await store.moveTaskToTomorrow(store.tasks[0].id)).toBeTypeOf('function');

		const [written] = writesTo(addDays(today, 1));

		expect(written.cognitivePool).toBeUndefined();
		expect(written.physicalPool).toBeUndefined();
	});

	// Pair or nothing through the moves too, as the auto-save writes it: the pool a
	// stored day lacks is written at the constant it opened on, never the carried 7.
	it('completes a stored destination holding one pool with the other’s constant', async () => {
		const { store } = await setup();
		const tomorrow = addDays(today, 1);

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		readSessionByDateMock.mockImplementation(async (date: string) =>
			date === tomorrow
				? {
						date,
						tasks: [],
						availableHours: 5,
						switchCost: 0.75,
						cognitivePool: 2,
						updatedAt: 1,
					}
				: null,
		);

		store.addTask({
			title: 'Tax return',
			physicalDifficulty: 2,
			mentalDifficulty: 10,
			enjoyment: 1,
		});

		flushSync();
		useFakeTimers();

		expect(await store.moveTaskToTomorrow(store.tasks[0].id)).toBeTypeOf('function');

		expect(writesTo(tomorrow)[0]).toMatchObject({
			cognitivePool: 2,
			physicalPool: DEFAULT_CAPACITY_POOLS.physicalHours,
		});
	});

	/** A day that set both constraints itself. */
	const declaredThere = {
		switchCostSource: undefined,
		poolsSource: undefined,
	};

	/** A day that set neither, and what it carried them from. */
	const carriedFrom = (date: string, savedAt: number) => ({
		switchCostSource: {
			date,
			savedAt,
		},
		poolsSource: {
			date,
			savedAt,
		},
	});

	/** A stored day answering every field, none at a default or a carried value.
	 *  `Required`, so a field `DailySession` gains will not compile here until it is
	 *  given one — and then every whole-day write below has to carry it. The sources
	 *  outrank the carry-over, or a day still ahead would open on that instead. */
	function buildFullDay(date: string, titles: string[] = []): Required<DailySession> {
		return {
			date,
			tasks: titles.map((title, index) => ({
				id: index + 1,
				title,
				physicalDifficulty: 3,
				mentalDifficulty: 5,
				enjoyment: 5,
				createdAt: date,
				completed: false,
			})),
			availableHours: 5,
			switchCost: 0.75,
			cognitivePool: 2,
			physicalPool: 9,
			...carriedFrom(lastWeek, 1),
			updatedAt: 1,
		};
	}

	/** A whole-day write of `day`: its tasks folded and its time restamped, every
	 *  other field as stored. */
	function expectRewriteOf(day: DailySession) {
		return {
			...day,
			tasks: expect.any(Array),
			updatedAt: expect.any(Number),
		};
	}

	/** Every session write lands in, and every session read answers from, one map. */
	function storeDays(...days: DailySession[]) {
		const stored = new Map(days.map((day) => [day.date, day]));

		updateSessionMock.mockImplementation(async (session) => {
			// Cloned as IndexedDB does, so a `$state` proxy in the payload throws here too,
			// and stamped as `$updateSession` does, later than the payload was built.
			stored.set(
				session.date,
				structuredClone({
					...session,
					updatedAt: Date.now(),
				}),
			);
		});

		deleteSessionMock.mockImplementation(async (date) => {
			stored.delete(date);
		});

		readSessionByDateMock.mockImplementation(async (date) => stored.get(date) ?? null);

		return stored;
	}

	// The move, the auto-save that persists its drop, and both halves of its undo —
	// the source day's off screen by then, so it is rewritten in its own record.
	it('keeps every stored field of both days through a move and its undo', async () => {
		const tomorrow = addDays(today, 1);
		const stored = storeDays(buildFullDay(today, ['ship it']), buildFullDay(tomorrow, ['Dentist']));
		const { store } = await setup();

		await vi.waitFor(() => expect(store.tasks).toHaveLength(1));

		const undo = await store.moveTaskToTomorrow(store.tasks[0].id);

		expect(undo).toBeTypeOf('function');
		expect(stored.get(tomorrow)).toEqual(expectRewriteOf(buildFullDay(tomorrow)));

		flushSync();
		mockPage.url = new URL(`http://localhost/?date=${lastWeek}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(lastWeek));

		await undo!();

		expect(stored.get(today)?.tasks.map((t) => t.title)).toEqual(['ship it']);
		expect(stored.get(today)).toEqual(expectRewriteOf(buildFullDay(today)));
		expect(stored.get(tomorrow)?.tasks.map((t) => t.title)).toEqual(['Dentist']);
		expect(stored.get(tomorrow)).toEqual(expectRewriteOf(buildFullDay(tomorrow)));
	});

	it('keeps every stored field of tomorrow through a carry and its undo', async () => {
		const tomorrow = addDays(today, 1);
		const stored = storeDays(buildFullDay(tomorrow, ['Dentist']));
		const { store } = await setup();

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();
		useFakeTimers();

		const undo = await store.carryUnfinishedToTomorrow();

		expect(undo).toBeTypeOf('function');
		expect(stored.get(tomorrow)?.tasks.map((t) => t.title)).toEqual(['ship it', 'Dentist']);
		expect(stored.get(tomorrow)).toEqual(expectRewriteOf(buildFullDay(tomorrow)));

		await undo!();

		expect(stored.get(tomorrow)?.tasks.map((t) => t.title)).toEqual(['Dentist']);
		expect(stored.get(tomorrow)).toEqual(expectRewriteOf(buildFullDay(tomorrow)));
	});

	/** Carry one task into an unseen tomorrow, then open it. */
	async function carryIntoNewTomorrow() {
		const tomorrow = addDays(today, 1);
		const stored = storeDays();
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));

		store.addTask({
			title: 'ship it',
			physicalDifficulty: 3,
			mentalDifficulty: 5,
			enjoyment: 5,
		});

		flushSync();

		const undo = await store.carryUnfinishedToTomorrow();

		mockPage.url = new URL(`http://localhost/?date=${tomorrow}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(tomorrow));
		useFakeTimers();

		return {
			store,
			stored,
			tomorrow,
			undo: undo!,
		};
	}

	// Undone inside the debounce, so the record does not say it yet and only the
	// screen does.
	it.each([
		['availableHours', 5],
		['switchCost', 1],
		['cognitivePool', 8],
		['physicalPool', 2],
	] as const)('keeps a tomorrow the carry created once its %s is set', async (field, value) => {
		const { store, stored, tomorrow, undo } = await carryIntoNewTomorrow();

		store[field] = value;
		flushSync();
		await undo();
		await settleAutosave();

		expect(store[field]).toBe(value);

		expect(stored.get(tomorrow)).toMatchObject({
			[field]: value,
			tasks: [],
		});
	});

	const shipIt = {
		title: 'ship it',
		physicalDifficulty: 3,
		mentalDifficulty: 5,
		enjoyment: 5,
	};

	/** What the next boot will carry, read off the days as stored. */
	const nextBoot = (stored: Map<string, DailySession>) => {
		const { switchCost, pools } = rememberDays([...stored.values()]);

		return {
			switchCost: switchCost.value,
			pools: pools.value,
			declaredBy: {
				switchCost: switchCost.source,
				pools: pools.source,
			},
		};
	};

	/** Open a day by its link; leaving the last one flushes its auto-save. */
	async function openDay(store: SessionStore, date: string) {
		mockPage.url = new URL(`http://localhost/?date=${date}`);
		await vi.waitFor(() => expect(store.loadedDate).toBe(date));
	}

	/** Create tomorrow on the carried 0.5 and 3/7, then declare others on today. */
	async function declareAfterTomorrow(createTomorrow: (store: SessionStore) => Promise<unknown>) {
		const tomorrow = addDays(today, 1);
		const stored = storeDays();
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();
		store.addTask(shipIt);
		flushSync();

		const created = await createTomorrow(store);

		expect(stored.get(tomorrow)).toMatchObject({
			cognitivePool: 3,
			physicalPool: 7,
		});

		if (store.loadedDate !== today) await openDay(store, today);

		store.cognitivePool = 5;
		store.physicalPool = 4;
		store.switchCost = 0.25;
		await settleAutosave();

		return {
			store,
			stored,
			tomorrow,
			created,
		};
	}

	const carryOver = (store: SessionStore) => store.carryUnfinishedToTomorrow();

	/* A day created ahead holds the constraints it opened on, which nobody set there.
	   What today declares afterwards has to win over them: on tomorrow, and on every
	   day after it. */
	it.each([
		['a carry', carryOver],
		[
			'a task added to it',
			async (store: SessionStore) => {
				await openDay(store, addDays(today, 1));
				store.addTask(shipIt);
				await settleAutosave();
			},
		],
		[
			'a carry, and its copy was edited',
			async (store: SessionStore) => {
				await carryOver(store);
				await openDay(store, addDays(today, 1));

				store.updateTask(store.tasks[0].id, {
					title: 'ship it twice',
				});

				await settleAutosave();
			},
		],
	])('lets today outrank a tomorrow created by %s', async (_, createTomorrow) => {
		const { store, stored, tomorrow } = await declareAfterTomorrow(createTomorrow);

		expect(nextBoot(stored)).toMatchObject({
			switchCost: 0.25,
			pools: {
				cognitiveHours: 5,
				physicalHours: 4,
			},
		});

		await openDay(store, tomorrow);

		expect(store.switchCost).toBe(0.25);

		expect(store.pools).toEqual({
			cognitiveHours: 5,
			physicalHours: 4,
		});
	});

	// Calendar and Analytics read the record, and it is all a day never edited leaves.
	it('stores a carried tomorrow again on what it now opens on', async () => {
		const { store, stored, tomorrow } = await declareAfterTomorrow(carryOver);

		await openDay(store, tomorrow);
		await settleAutosave();

		expect(stored.get(tomorrow)).toMatchObject({
			switchCost: 0.25,
			cognitivePool: 5,
			physicalPool: 4,
		});

		expect(nextBoot(stored).declaredBy).toMatchObject({
			switchCost: {
				date: today,
			},
			pools: {
				date: today,
			},
		});
	});

	// Two declarations and not one: a switch cost set on tomorrow says nothing about
	// the pools beside it.
	it('keeps what tomorrow set for itself, and only that', async () => {
		const { store, tomorrow } = await declareAfterTomorrow(async (created) => {
			await carryOver(created);
			await openDay(created, addDays(today, 1));
			created.switchCost = 0.75;
			await settleAutosave();
		});

		await openDay(store, tomorrow);

		expect(store.switchCost).toBe(0.75);

		expect(store.pools).toEqual({
			cognitiveHours: 5,
			physicalHours: 4,
		});
	});

	// A saved declaration is what the field opens on from then on, so entering it again
	// reads as untouched — and must not take the declaration back.
	it('keeps a declaration when the same value is entered again', async () => {
		const { store, stored } = await declareAfterTomorrow(carryOver);

		store.cognitivePool = 5;
		store.physicalPool = 4;
		store.switchCost = 0.25;
		store.availableHours = 2;
		await settleAutosave();

		expect(stored.get(today)).toMatchObject({
			availableHours: 2,
		});

		expect(nextBoot(stored).declaredBy).toMatchObject({
			switchCost: {
				date: today,
			},
			pools: {
				date: today,
			},
		});
	});

	// History ran on what it ran on, and correcting a row there declares nothing.
	it('leaves a past day on the constraints it only carried', async () => {
		const yesterday = addDays(today, -1);
		// From before the standing declaration, so following would move it.
		const source = carriedFrom(addDays(lastWeek, -7), 1);

		const stored = storeDays({
			...buildFullDay(yesterday, ['ship it']),
			...source,
		});

		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		await openDay(store, yesterday);
		useFakeTimers();

		store.toggleTask(store.tasks[0].id);
		await settleAutosave();

		expect(stored.get(yesterday)).toMatchObject({
			tasks: [
				{
					completed: true,
				},
			],
			switchCost: 0.75,
			cognitivePool: 2,
			physicalPool: 9,
			...source,
		});
	});

	it('follows the later of two declarations made on one day', async () => {
		const tomorrow = addDays(today, 1);

		storeDays();
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();
		store.addTask(shipIt);
		store.cognitivePool = 2;
		await settleAutosave();
		await carryOver(store);

		store.cognitivePool = 5;
		await settleAutosave();
		await openDay(store, tomorrow);

		expect(store.cognitivePool).toBe(5);
	});

	// This tab's carry-over is its boot read and the days it touched since, so the
	// record another tab wrote can know a later declaration — of the same day, even.
	it('leaves a carried day on what another tab declared later', async () => {
		const tomorrow = addDays(today, 1);
		const stored = storeDays();
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();
		store.cognitivePool = 2;
		await settleAutosave();

		const fromOtherTab = {
			...buildFullDay(tomorrow, ['ship it']),
			...carriedFrom(today, Date.now() + 1),
			cognitivePool: 5,
			physicalPool: 4,
		};

		stored.set(tomorrow, fromOtherTab);
		await openDay(store, tomorrow);

		expect(store.pools).toEqual({
			cognitiveHours: 5,
			physicalHours: 4,
		});

		await settleAutosave();
		expect(stored.get(tomorrow)).toEqual(fromOtherTab);
	});

	// A carry declares nothing: tomorrow is stored on what this tab last knew of today,
	// and says so, rather than on something set the moment it was pressed.
	it('ranks a carry below what another tab declared since this one loaded', async () => {
		const stored = storeDays({
			...buildFullDay(today, ['ship it']),
			...declaredThere,
		});

		const { store } = await setup();

		await vi.waitFor(() => expect(store.tasks).toHaveLength(1));
		useFakeTimers();

		stored.set(today, {
			...stored.get(today)!,
			cognitivePool: 5,
			updatedAt: 2,
		});

		await carryOver(store);

		expect(stored.get(addDays(today, 1))?.cognitivePool).toBe(2);
		expect(nextBoot(stored).pools.cognitiveHours).toBe(5);
	});

	// The other tab read today's last save, and storage stamped that later than the
	// payload this tab holds.
	it('ranks a carry above what was last saved when it holds a newer edit', async () => {
		const stored = storeDays();
		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		useFakeTimers();
		store.addTask(shipIt);
		store.cognitivePool = 5;
		await settleAutosave();

		const inOtherTab = rememberDays([stored.get(today)!]);

		store.cognitivePool = 6;
		flushSync();
		await carryOver(store);

		const tomorrow = stored.get(addDays(today, 1))!;

		expect(openingFor(inOtherTab, tomorrow.date, tomorrow, false).pools.cognitiveHours).toBe(6);
	});

	it('takes back a declaration whose save failed once the day is read again', async () => {
		const stored = storeDays({
			...buildFullDay(today, ['ship it']),
			...declaredThere,
		});

		const { store } = await setup();

		await vi.waitFor(() => expect(store.tasks).toHaveLength(1));
		useFakeTimers();
		updateSessionMock.mockRejectedValueOnce(new Error('QuotaExceededError'));
		store.cognitivePool = 5;
		await settleAutosave();

		setTabHidden(false);
		await vi.waitFor(() => expect(store.cognitivePool).toBe(2));
		await carryOver(store);

		expect(stored.get(addDays(today, 1))?.cognitivePool).toBe(2);
	});

	it('takes back a failed declaration the advice was checked on', async () => {
		const stored = storeDays({
			...buildFullDay(today, ['ship it']),
			...declaredThere,
		});

		const { store } = await setup();

		await vi.waitFor(() => expect(store.tasks).toHaveLength(1));
		useFakeTimers();
		updateSessionMock.mockRejectedValueOnce(new Error('QuotaExceededError'));
		store.cognitivePool = 5;
		flushSync();
		await store.readDeferDestination();
		await settleAutosave();

		setTabHidden(false);
		await vi.waitFor(() => expect(store.cognitivePool).toBe(2));
		await carryOver(store);

		expect(stored.get(addDays(today, 1))?.cognitivePool).toBe(2);
	});

	// Tomorrow set its own, so today's move changes nothing on it — only on the day
	// after, which its Tomorrow tile is about.
	it('says when the day after tomorrow opens on other constraints', async () => {
		const tomorrow = addDays(today, 1);

		storeDays(
			{
				...buildFullDay(tomorrow, ['ship it']),
				...declaredThere,
			},
			{
				...buildFullDay(addDays(today, 2), ['tax return']),
				...carriedFrom(lastWeek, 0),
			},
		);

		const { store } = await setup();

		await vi.waitFor(() => expect(store.switchCost).toBe(0.5));
		await openDay(store, tomorrow);

		const before = store.deferDestinationConstraints;

		expect(await store.readDeferDestination()).toMatchObject({
			fundedCount: 1,
		});

		await openDay(store, today);
		store.cognitivePool = 0;
		store.physicalPool = 0;
		flushSync();
		await openDay(store, tomorrow);

		expect(await store.readDeferDestination()).toMatchObject({
			fundedCount: 0,
		});

		expect(store.deferDestinationConstraints).not.toEqual(before);
	});

	// Ticking a task on the declaring day saves it again and declares nothing new.
	it('writes nothing on opening a carried day whose constraints did not move', async () => {
		const { store, tomorrow } = await declareAfterTomorrow(carryOver);

		await openDay(store, tomorrow);
		await settleAutosave();
		await openDay(store, today);
		store.toggleTask(store.tasks[0].id);
		await settleAutosave();

		const written = writesTo(tomorrow).length;

		await openDay(store, tomorrow);
		await settleAutosave();

		expect(writesTo(tomorrow).length).toBe(written);
	});

	it('keeps a carried day on what it followed once it turns past on screen', async () => {
		const { store, stored, tomorrow } = await declareAfterTomorrow(carryOver);

		await openDay(store, tomorrow);
		await settleAutosave();

		// A lid closed over tomorrow: the clock jumps past it with its link still open.
		vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000);
		window.dispatchEvent(new Event('focus'));
		await settleAutosave();

		expect(store.isViewingPast).toBe(true);

		expect(stored.get(tomorrow)).toMatchObject({
			switchCost: 0.25,
			cognitivePool: 5,
			physicalPool: 4,
		});
	});

	// Once a value of its own is saved, going back to the carried one is an answer too.
	it('keeps a pool set back on tomorrow after the first one was saved', async () => {
		const { store, tomorrow } = await declareAfterTomorrow(async (created) => {
			await carryOver(created);
			await openDay(created, addDays(today, 1));
			created.cognitivePool = 5;
			await settleAutosave();
			created.cognitivePool = 3;
			await settleAutosave();
		});

		await openDay(store, tomorrow);

		expect(store.pools).toEqual({
			cognitiveHours: 3,
			physicalHours: 7,
		});
	});

	// The history read fails alone, so an older day opened next is all this tab knows.
	it('keeps a carried today over an older day opened after a failed history read', async () => {
		const lastMonth = addDays(today, -30);

		readHistoryPrefillsMock.mockRejectedValue(new Error('IndexedDB unavailable'));

		const stored = storeDays(
			{
				...buildFullDay(lastMonth),
				...declaredThere,
				cognitivePool: 1,
				physicalPool: 1,
			},
			buildFullDay(today, ['ship it']),
		);

		const { store } = await setup();

		useFakeTimers();
		await openDay(store, lastMonth);
		await openDay(store, today);
		await settleAutosave();

		expect(stored.get(today)).toMatchObject({
			switchCost: 0.75,
			cognitivePool: 2,
			physicalPool: 9,
		});
	});

	// Half a pair is corrupt; opening the day must not complete it into a declaration.
	it('writes nothing on opening a day that holds one pool', async () => {
		const yesterday = addDays(today, -1);

		storeDays({
			...buildFullDay(yesterday),
			...declaredThere,
			physicalPool: undefined,
		});

		const { store } = await setup();

		useFakeTimers();
		await openDay(store, yesterday);
		await settleAutosave();

		expect(writesTo(yesterday).length).toBe(0);
	});

	// Tomorrow follows today, so its constraints moving is not something it was given.
	it('deletes the tomorrow a carry created, undone after today declared others', async () => {
		const { stored, tomorrow, created } = await declareAfterTomorrow(carryOver);

		await (created as () => Promise<void>)();

		expect(stored.has(tomorrow)).toBe(false);
	});

	it('keeps hours saved on a tomorrow the carry created, undone from today', async () => {
		const { store, stored, tomorrow, undo } = await carryIntoNewTomorrow();

		store.availableHours = 5;
		await settleAutosave();
		mockPage.url = new URL('http://localhost/');
		await vi.waitFor(() => expect(store.loadedDate).toBe(today));
		await undo();

		expect(stored.get(tomorrow)).toMatchObject({
			availableHours: 5,
			tasks: [],
		});
	});

	// Working on the copy writes the record again and declares nothing.
	it('deletes a tomorrow the carry created when only its copy was edited', async () => {
		const { store, stored, tomorrow, undo } = await carryIntoNewTomorrow();

		store.updateTask(store.tasks[0].id, {
			title: 'ship it twice',
		});

		await settleAutosave();
		expect(stored.get(tomorrow)?.tasks[0].title).toBe('ship it twice');
		await undo();
		await settleAutosave();

		expect(stored.has(tomorrow)).toBe(false);
	});
});

describe('SessionStore task tags', () => {
	beforeEach(() => {
		mockPage.url = new URL('http://localhost/');
	});

	afterEach(() => {
		vi.useRealTimers();
		readSessionByDateMock.mockImplementation(async () => null);
		// `clearAllMocks` keeps implementations, and the two seeders below install one
		// that would otherwise answer the next describe's boot read.
		readAllRoutinesMock.mockImplementation(async () => []);
		updateRoutineMock.mockImplementation(async () => {});
		readSessionsByDateRangeMock.mockImplementation(async () => []);
	});

	/* A tag is part of what the task IS, so it travels everywhere the sliders do. The
	   writers below name the fields they carry, which is why a dropped tag is invisible
	   at every other level. */

	it('carries tags into a saved routine, and back out of one', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'Morning run',
			physicalDifficulty: 7,
			mentalDifficulty: 1,
			enjoyment: 6,
			tags: ['exercise'],
		});

		flushSync();
		await store.saveCurrentAsRoutine('Weekday');

		const routine = updateRoutineMock.mock.calls[0][0];

		expect(routine.tasks[0].tags).toEqual(['exercise']);
		// IndexedDB's put() structured-clones the record, which throws on a $state proxy.
		expect(() => structuredClone(routine)).not.toThrow();

		store.importTasks(routine.tasks);
		flushSync();

		expect(store.tasks[0].tags).toEqual(['exercise']);
	});

	it('carries tags through a day import', async () => {
		const { store } = await setup();
		const source = addDays(store.today, -3);

		readSessionByDateMock.mockImplementation(async (date: string) =>
			date === source
				? {
						date,
						tasks: [
							{
								id: 1,
								title: 'Morning run',
								physicalDifficulty: 7,
								mentalDifficulty: 1,
								enjoyment: 6,
								createdAt: date,
								completed: false,
								tags: ['exercise'],
							},
						],
						availableHours: 5,
						switchCost: 0.25,
						updatedAt: 1,
					}
				: null,
		);

		expect(await store.importFromDate(source)).toBe(1);
		flushSync();

		expect(store.tasks[0].tags).toEqual(['exercise']);
	});

	/* `Task.tags` is carried by two stores, and the rewrite that made "everywhere"
	   true has to reach both. These two are about `routines` — the second carrier. */

	/** The `routines` store as storage: the rewrite re-reads what it just put, and a
	 *  mock pinned to one fixture would hand the old tag straight back. */
	function seedRoutineStore(routines: SavedRoutine[]) {
		const held = structuredClone(routines);

		readAllRoutinesMock.mockImplementation(async () => structuredClone(held));

		updateRoutineMock.mockImplementation(async (routine: SavedRoutine) => {
			const index = held.findIndex((r) => r.id === routine.id);

			held[index === -1 ? held.length : index] = structuredClone(routine);
		});
	}

	/** One stored day carrying `tag`, so the rename below is a real write and not an
	 *  empty one reporting success over a history it never touched. */
	function seedTaggedDay(date: string, tag: string) {
		readSessionsByDateRangeMock.mockImplementation(async () => [
			{
				date,
				tasks: [
					{
						id: 1,
						title: 'Morning run',
						physicalDifficulty: 7,
						mentalDifficulty: 1,
						enjoyment: 6,
						createdAt: date,
						completed: false,
						tags: [tag],
					},
				],
				availableHours: 5,
				switchCost: 0.25,
				updatedAt: 1,
			},
		]);
	}

	it('drops a deleted tag from the routines on screen, not only from storage', async () => {
		seedRoutineStore([
			{
				id: 'routine-1',
				name: 'Errands',
				tasks: [
					{
						title: 'Post the parcel',
						physicalDifficulty: 3,
						mentalDifficulty: 2,
						enjoyment: 5,
						tags: ['errand'],
					},
				],
				createdAt: 1,
			},
		]);

		const { store } = await setup();

		expect(store.routines[0].tasks[0].tags).toEqual(['errand']);
		expect(await store.deleteTag('errand')).toBe(true);

		// `store.routines`, not a fresh read: the menu renders the in-memory list, so a
		// rewrite that stopped at storage hands the old tag back until the next reload.
		expect('tags' in store.routines[0].tasks[0]).toBe(false);
	});

	it('completes a rename on a profile with no saved routines', async () => {
		seedTaggedDay(addDays(toISODate(new Date()), -3), 'dep work');

		const { store } = await setup();

		expect(await store.renameTag('dep work', 'deep work')).toBe(true);
	});

	it('carries tags to tomorrow', async () => {
		const { store } = await setup();

		store.addTask({
			title: 'Morning run',
			physicalDifficulty: 7,
			mentalDifficulty: 1,
			enjoyment: 6,
			tags: ['exercise'],
		});

		flushSync();
		useFakeTimers();

		expect(await store.moveTaskToTomorrow(store.tasks[0].id)).toBeTypeOf('function');

		expect(updateSessionMock.mock.calls[0][0].tasks[0].tags).toEqual(['exercise']);
	});
});

describe('SessionStore title memory', () => {
	beforeEach(() => {
		mockPage.url = new URL('http://localhost/');
		// The call log is what the date-scoping test reads, and `mount()` deliberately
		// does not clear it — so without this that test could pass on a call another
		// test made, and only fail for its own reason while it happens to run first.
		readHistoryPrefillsMock.mockClear();
	});

	/** Mount without clearing the boot calls: the read itself is under test here. */
	function mount(): { store: SessionStore; status: StorageStatusStore } {
		let store!: SessionStore;
		let status!: StorageStatusStore;

		render(Harness, {
			onstore: (s: SessionStore) => (store = s),
			onstatus: (s: StorageStatusStore) => (status = s),
		});

		return {
			store,
			status,
		};
	}

	// The viewed day, not the live one, is what a bug here would read: a future
	// plan's imported 5/5 is a later day than today, and latest day wins.
	it('reads the ratings against today even while a future day is viewed', async () => {
		mockPage.url = new URL('http://localhost/?date=2099-01-01');

		const { store } = mount();

		await vi.waitFor(() => expect(readHistoryPrefillsMock).toHaveBeenCalled());

		expect(store.selectedDate).toBe('2099-01-01');
		expect(readHistoryPrefillsMock).toHaveBeenCalledWith(store.today);
		expect(readHistoryPrefillsMock).not.toHaveBeenCalledWith('2099-01-01');
	});

	it('suggests the rated titles a part-typed one could be', async () => {
		readHistoryPrefillsMock.mockResolvedValue({
			...noPrefills(),
			titleRatings: new Map([
				[
					'gym session',
					{
						title: 'Gym session',
						physicalDifficulty: 8,
						mentalDifficulty: 2,
						enjoyment: 3,
						lastUsedDate: '2026-08-01',
						tags: [],
					},
				],
			]),
		});

		const { store } = mount();

		await vi.waitFor(() =>
			expect(store.suggestTitles('  GYM ')).toEqual([
				{
					title: 'Gym session',
					physicalDifficulty: 8,
					mentalDifficulty: 2,
					enjoyment: 3,
					lastUsedDate: '2026-08-01',
					tags: [],
				},
			]),
		);

		// Nothing this could be, and nothing to search on yet
		expect(store.suggestTitles('pilates')).toEqual([]);
		expect(store.suggestTitles('g')).toEqual([]);
	});

	/*
	 * A suggestion list on screen is a subscriber that has already asked, and a
	 * re-read — the banner's retry, after a boot whose history read failed — has to
	 * reach it. Polling `suggestTitles` in a waitFor cannot tell that apart from a
	 * field nothing ever invalidates, so the answers are recorded in an effect.
	 */
	it('lets a suggestion list that already asked see a later history land', async () => {
		const { store } = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		const answers: number[] = [];

		const stop = $effect.root(() => {
			$effect(() => void answers.push(store.suggestTitles('gym').length));
		});

		flushSync();
		expect(answers).toEqual([0]); // asked, and answered from an empty history

		readHistoryPrefillsMock.mockResolvedValue({
			...noPrefills(),
			titleRatings: new Map([
				[
					'gym session',
					{
						title: 'Gym session',
						physicalDifficulty: 8,
						mentalDifficulty: 2,
						enjoyment: 3,
						lastUsedDate: '2026-08-01',
						tags: [],
					},
				],
			]),
		});

		store.retryLoad();

		await vi.waitFor(() => {
			flushSync();
			expect(answers.at(-1)).toBe(1);
		});

		stop();
	});

	// The form falling back to 5/5 is the state the app shipped in for a year;
	// raising the banner over it would tell the user their day failed to load.
	it('leaves the banner clear when the ratings read fails', async () => {
		readHistoryPrefillsMock.mockRejectedValue(new Error('IndexedDB unavailable'));

		const { store, status } = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		expect(status.error).toBeNull();
		expect(store.suggestTitles('gym')).toEqual([]);
	});
});

describe('SessionStore demo mode', () => {
	beforeEach(() => {
		// The fake timers an earlier test installed are not undone outside its own
		// describe, and one test here waits on a real debounce.
		vi.useRealTimers();
		mockPage.url = new URL('http://localhost/?demo');
		// The whole call log, not one mock: what the demo must NOT have done is the
		// assertion, and this file's earlier mounts leave every counter non-zero.
		vi.clearAllMocks();
		// `mockReset`, not just an implementation: `clearAllMocks` leaves an earlier
		// describe's queued `…Once` in place, and one of them never resolves.
		readSessionByDateMock.mockReset();
		readSessionByDateMock.mockImplementation(async () => null);
	});

	/** Mount without clearing the boot calls: what boot did NOT do is under test. */
	function mount(): SessionStore {
		let store!: SessionStore;

		render(Harness, {
			onstore: (s: SessionStore) => (store = s),
		});

		return store;
	}

	it('never reads storage', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		expect(initializeStorageMock).not.toHaveBeenCalled();
		expect(readSessionByDateMock).not.toHaveBeenCalled();
		expect(readHistoryPrefillsMock).not.toHaveBeenCalled();
	});

	it('seeds the day the visitor came to see', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		// Six: what the Goal promises a shared link opens on.
		expect(store.tasks).toHaveLength(6);
	});

	it('never writes a session', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));
		useFakeTimers();

		// The same edit that persists on a real day: the demo is editable, it just
		// never lands.
		store.availableHours = 6;
		flushSync();
		vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS * 2);

		// And the flush the writer forces when the tab goes away.
		setTabHidden(true);

		expect(updateSessionMock).not.toHaveBeenCalled();
		setTabHidden(false); // this describe's own cleanup: the next test loads a day
	});

	// A tag rewrite touches every stored day, so it is the one write that does not
	// go near the viewed day's guards. `toBe(false)` is what carries the assertion:
	// the guard returns before the range read, and the read's default answer is an
	// empty history, over which an unguarded rename reports success.
	it('refuses a tag rename', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		expect(await store.renameTag('deep work', 'focus')).toBe(false);
		expect(updateSessionMock).not.toHaveBeenCalled();
	});

	// Same write, second verb: the demo's tags are the fixture's, and dropping one
	// would write the visitor's history out of a day they never planned.
	it('refuses a tag delete', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		expect(await store.deleteTag('deep work')).toBe(false);
		expect(updateSessionMock).not.toHaveBeenCalled();
	});

	// The bug this pins: the exit navigation drops the param, so a guard on the URL
	// alone leaves the auto-save effect running over a `#tasks` that is still the
	// fixture — and it saved all six of them onto the visitor's real day.
	it('does not save the fixture on the way out of the demo', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		mockPage.url = new URL('http://localhost/');
		flushSync();

		// Real timers, and the load awaited first: the write only escapes if the
		// debounce fires AFTER the demo has left the screen, which is the order the
		// browser puts them in.
		await vi.waitFor(() => expect(store.tasks).toHaveLength(0));
		await new Promise((resolve) => setTimeout(resolve, AUTOSAVE_DEBOUNCE_MS * 2));

		expect(updateSessionMock).not.toHaveBeenCalled();
	});

	// The bug this pins: the seed sets `#loadedDate` to the day already loaded, so a
	// visitor who entered the demo from their OWN day left it with both dates
	// agreeing and storage already read — no branch fired, and the fixture stayed on
	// screen with the banner gone and every edit dropped.
	it('brings their own day back when the demo was entered without a reload', async () => {
		mockPage.url = new URL('http://localhost/');

		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		readSessionByDateMock.mockImplementation(async (date) =>
			date === store.today
				? {
						date: store.today,
						tasks: [],
						availableHours: 7,
						switchCost: 0.25,
						updatedAt: Date.now(),
					}
				: null,
		);

		mockPage.url = new URL('http://localhost/?demo');
		flushSync();
		await vi.waitFor(() => expect(store.tasks).toHaveLength(6));

		mockPage.url = new URL('http://localhost/');
		flushSync();

		await vi.waitFor(() => expect(store.availableHours).toBe(7));
		expect(store.tasks).toHaveLength(0);
	});

	it('reads the visitor’s own day once they leave the demo', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		// By date, not `…Once`: leaving the demo re-arms the yesterday read too, and
		// it is registered first, so a one-shot answer lands on the wrong day.
		readSessionByDateMock.mockImplementation(async (date) =>
			date === store.today
				? {
						date: store.today,
						tasks: [],
						availableHours: 9,
						switchCost: 0.25,
						updatedAt: Date.now(),
					}
				: null,
		);

		mockPage.url = new URL('http://localhost/');
		flushSync();

		// The boot reads, not just the session read: a visitor who arrived on the
		// demo has never run the storage migrations or the history prefills.
		await vi.waitFor(() => expect(store.availableHours).toBe(9));
		expect(initializeStorageMock).toHaveBeenCalledTimes(1);
		expect(readHistoryPrefillsMock).toHaveBeenCalledTimes(1);
	});

	// Every seed numbers the fixture 1–6, so a ✕'s toast that outlives a reseed (a
	// Back onto `?demo`, or midnight) holds a row the day on screen already has.
	it('does not undo a removal into a reseeded example day', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.tasks).toHaveLength(6));

		const removed = store.removeTask(store.tasks[0].id);

		mockPage.url = new URL('http://localhost/');
		flushSync();
		await vi.waitFor(() => expect(store.tasks).toHaveLength(0));

		mockPage.url = new URL('http://localhost/?demo');
		flushSync();
		await vi.waitFor(() => expect(store.tasks).toHaveLength(6));

		removed?.undo();

		expect(store.tasks).toHaveLength(6);
	});

	// An edit to their own day is saved even when they open the example day before the
	// auto-save has written it.
	it('saves an edit still waiting on the auto-save when the example day opens', async () => {
		mockPage.url = new URL('http://localhost/');

		const store = mount();

		await vi.waitFor(() => expect(store.isLoading).toBe(false));

		store.availableHours = 6;
		flushSync();

		mockPage.url = new URL('http://localhost/?demo');
		flushSync();
		await vi.waitFor(() => expect(store.tasks).toHaveLength(6));
		await new Promise((resolve) => setTimeout(resolve, AUTOSAVE_DEBOUNCE_MS * 2));

		expect(updateSessionMock).toHaveBeenCalledWith(
			expect.objectContaining({
				date: store.today,
				availableHours: 6,
			}),
		);
	});

	// A ϕ measurement taken against a fabricated task would enter the visitor's own
	// fit. The planner hides the affordance (`canLog`), but the Energy Lab renders
	// this same day and calls `logFlow` with no such check — so the refusal belongs
	// here, beside the other writes, not in one of the two call sites.
	it('logs no flow measurement on the example day', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.tasks).toHaveLength(6));
		await store.logFlow(store.tasks[0].id, 30);

		expect(createOrUpdateFlowObservationMock).not.toHaveBeenCalled();
	});

	// What the layout hands `logDrain` and the Lab reads. `isDemo` is gone the moment
	// the param is, while the fixture is still the day a 🪫 rating would land on.
	it('reports no loaded day until their own day replaces the example day', async () => {
		const store = mount();

		await vi.waitFor(() => expect(store.tasks).toHaveLength(6));

		expect(store.loadedDate).toBeNull();

		let land!: (session: null) => void;

		readSessionByDateMock.mockImplementation((date) =>
			date === store.today ? new Promise((resolve) => (land = resolve)) : Promise.resolve(null),
		);

		mockPage.url = new URL('http://localhost/');
		flushSync();

		await vi.waitFor(() => expect(readSessionByDateMock).toHaveBeenCalledWith(store.today));
		expect(store.isDemo).toBe(false);
		expect(store.loadedDate).toBeNull();

		land(null);

		await vi.waitFor(() => expect(store.loadedDate).toBe(store.today));
	});
});
