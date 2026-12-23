import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from 'vitest-browser-svelte';
import Harness from '#lib/business/store/energy-observation-store.test-harness.svelte';
import * as drainObservationRepository from '#lib/data/repository/drain-observation-repository.ts';
import * as restObservationRepository from '#lib/data/repository/rest-observation-repository.ts';
import { addDays, toISODate } from '#lib/business/utils/date.ts';
import type { EnergyObservationStore } from '#lib/business/store/energy-observation-store.svelte.ts';
import { StorageStatusStore } from '#lib/business/store/storage-status.svelte.ts';
import type {
	Persisted,
	Task,
	DrainObservationRecord,
	RestObservationRecord,
} from '#lib/data/type/index.ts';

vi.mock('#lib/data/repository/drain-observation-repository.ts', () => ({
	$createDrainObservation: vi.fn(async () => {}),
	$updateDrainObservation: vi.fn(async () => {}),
	$deleteDrainObservation: vi.fn(async () => {}),
	$restoreDrainObservation: vi.fn(async () => {}),
	$deleteAllDrainObservations: vi.fn(async () => {}),
	$readAllDrainObservations: vi.fn(async () => []),
}));

vi.mock('#lib/data/repository/rest-observation-repository.ts', () => ({
	$createRestObservation: vi.fn(async () => {}),
	$updateRestObservation: vi.fn(async () => {}),
	$deleteRestObservation: vi.fn(async () => {}),
	$restoreRestObservation: vi.fn(async () => {}),
	$deleteAllRestObservations: vi.fn(async () => {}),
	$readAllRestObservations: vi.fn(async () => []),
}));

const createDrainMock = vi.mocked(drainObservationRepository.$createDrainObservation);
const updateDrainMock = vi.mocked(drainObservationRepository.$updateDrainObservation);
const readAllDrainMock = vi.mocked(drainObservationRepository.$readAllDrainObservations);
const deleteDrainMock = vi.mocked(drainObservationRepository.$deleteDrainObservation);
const restoreDrainMock = vi.mocked(drainObservationRepository.$restoreDrainObservation);
const deleteAllDrainMock = vi.mocked(drainObservationRepository.$deleteAllDrainObservations);
const createRestMock = vi.mocked(restObservationRepository.$createRestObservation);
const updateRestMock = vi.mocked(restObservationRepository.$updateRestObservation);
const readAllRestMock = vi.mocked(restObservationRepository.$readAllRestObservations);
const deleteRestMock = vi.mocked(restObservationRepository.$deleteRestObservation);
const restoreRestMock = vi.mocked(restObservationRepository.$restoreRestObservation);
const deleteAllRestMock = vi.mocked(restObservationRepository.$deleteAllRestObservations);

const task = (over: Partial<Task> = {}): Task => ({
	id: 1,
	title: 'deep work',
	physicalDifficulty: 3,
	mentalDifficulty: 8,
	enjoyment: 6,
	createdAt: '2026-07-19',
	completed: false,
	...over,
});

const drainRecord = (
	over: Partial<DrainObservationRecord> = {},
): Persisted<DrainObservationRecord> => ({
	id: 1,
	date: toISODate(),
	taskId: 1,
	taskTitle: 'deep work',
	hours: 3,
	cognitiveDemand: 0.8,
	physicalDemand: 0.3,
	mindDrain: 9,
	bodyDrain: 4,
	createdAt: 0,
	...over,
});

const restRecord = (
	over: Partial<RestObservationRecord> = {},
): Persisted<RestObservationRecord> => ({
	id: 2,
	date: toISODate(),
	hours: 0.5,
	mindBefore: 8,
	mindAfter: 3,
	bodyBefore: 5,
	bodyAfter: 2,
	createdAt: 0,
	...over,
});

/**
 * Mount the store and settle the initial read. The banner store is the real
 * one: what matters is which failure kind reaches it, and that the store
 * registered its own re-read there.
 */
/** The day the harness says its tasks belong to — never the live clock's. */
const LOADED_DAY = '2000-01-01';

async function setup(tasks: Task[] = [task()], date: string | null = LOADED_DAY) {
	const status = new StorageStatusStore();
	let store!: EnergyObservationStore;

	render(Harness, {
		onstore: (s: EnergyObservationStore) => (store = s),
		readDay: () => ({
			date,
			tasks,
		}),
		status,
	});

	await vi.waitFor(() => expect(readAllDrainMock).toHaveBeenCalled());

	return {
		store,
		status,
	};
}

describe('EnergyObservationStore', () => {
	beforeEach(() => {
		readAllDrainMock.mockReset().mockResolvedValue([]);
		readAllRestMock.mockReset().mockResolvedValue([]);
		createDrainMock.mockReset().mockResolvedValue(undefined);
		updateDrainMock.mockReset().mockResolvedValue(undefined);
		createRestMock.mockReset().mockResolvedValue(undefined);
		updateRestMock.mockReset().mockResolvedValue(undefined);
		deleteDrainMock.mockReset().mockResolvedValue(undefined);
		restoreDrainMock.mockReset().mockResolvedValue(undefined);
		deleteAllDrainMock.mockReset().mockResolvedValue(undefined);
		deleteRestMock.mockReset().mockResolvedValue(undefined);
		restoreRestMock.mockReset().mockResolvedValue(undefined);
		deleteAllRestMock.mockReset().mockResolvedValue(undefined);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	// The day arrives with the tasks, so the two agree by construction: a rating is
	// stamped with the day the rated task belongs to, never with the live clock —
	// which is how a session forgotten on the day is rated onto it afterwards.
	it('stamps a drain rating with the day its tasks belong to, not the live clock', async () => {
		const { store } = await setup();

		await store.logDrain(1, 3, 9, 4);

		expect(createDrainMock.mock.calls[0][0]).toMatchObject({
			date: LOADED_DAY,
		});
	});

	// A day ahead has been worked by nobody. Refused here and not only by the page's
	// gate, because a 🪫 editor opened on today outlives a navigation onto a day ahead
	// that reuses the task's id — and the date is the store's.
	it('refuses a rating on a day ahead', async () => {
		const { store } = await setup([task()], '2999-01-01');

		await store.logDrain(1, 3, 9, 4);

		expect(createDrainMock).not.toHaveBeenCalled();
	});

	it('writes nothing while no day is loaded', async () => {
		const { store, status } = await setup([task()], null);

		await store.logDrain(1, 3, 9, 4);

		expect(createDrainMock).not.toHaveBeenCalled();
		expect(status.error).toBeNull();
	});

	// The row corrects a rating on whatever day it is showing, so a correction must
	// re-describe the session where it happened. Restamping it with the live clock
	// would move the measurement onto today: the day it was worked loses those hours
	// and today gains hours nobody worked, in every per-day fit that reads them
	// (MATH.md §8.7) and in the causal window that scopes plans by date.
	it('leaves a corrected rating on the day it was logged', async () => {
		const { store } = await setup();

		await store.editDrainLog(7, 2, 5, 3);

		expect(updateDrainMock.mock.calls[0][1]).not.toHaveProperty('date');
	});

	// A correction re-rates a session; it does not re-describe the task that session
	// was worked on. The demands were captured at logging time on purpose (see the
	// `logDrain` test below), so re-reading them from the task would let an edit made
	// after the fact rewrite the covariates §8.7 fits α against — a difficulty raised
	// on Friday would retroactively change what Monday's rating measured.
	it('corrects the rating and leaves the captured demands alone', async () => {
		const { store } = await setup();

		await store.editDrainLog(7, 2, 5, 3);

		expect(updateDrainMock).toHaveBeenCalledWith(7, {
			hours: 2,
			mindDrain: 5,
			bodyDrain: 3,
		});
	});

	// Which is what makes a correction reachable off the row: the record carries every
	// field the write does not touch, so no task has to be in view — the analytics
	// history corrects a rating whose task belongs to a day it is not showing, or to no
	// day at all because the task has since been deleted.
	it('corrects a rating whose task the viewed day does not hold', async () => {
		const { store, status } = await setup([]);

		await store.editDrainLog(7, 2, 5, 3);

		expect(updateDrainMock).toHaveBeenCalledOnce();
		expect(status.error).toBeNull();
	});

	// One row per session (MATH.md §8.7), so a task can hold several on one day and
	// the row has to show which is which. Scoped to the day it is asked for, not to
	// the live clock: the main page renders past days too.
	it('groups a day’s ratings by task and reads no other day', async () => {
		readAllDrainMock.mockResolvedValue([
			drainRecord({
				id: 1,
				date: '2026-08-08',
				taskId: 1,
			}),
			drainRecord({
				id: 2,
				date: '2026-08-08',
				taskId: 1,
				hours: 1,
			}),
			drainRecord({
				id: 3,
				date: '2026-08-08',
				taskId: 2,
			}),
			drainRecord({
				id: 4,
				date: '2026-08-09',
				taskId: 1,
			}),
		]);

		const { store } = await setup();
		await vi.waitFor(() => expect(store.drainObservations).toHaveLength(4));

		const day = store.drainLogsOn('2026-08-08');

		expect(day.get(1)?.map((log) => log.id)).toEqual([1, 2]);
		expect(day.get(2)?.map((log) => log.id)).toEqual([3]);
		expect(store.drainLogsOn('2026-08-10').size).toBe(0);
	});

	// The identity fits read only rows dated before today, so what both screens name
	// beside a fit's count is the rest: today's rows. The loaded day is 2000-01-01, so a
	// window closed there instead would defer yesterday's rows too.
	it('counts the ratings and breaks the fits defer: today’s, not yesterday’s', async () => {
		const today = toISODate();

		readAllDrainMock.mockResolvedValue([
			drainRecord({
				id: 1,
				date: today,
			}),
			drainRecord({
				id: 2,
				date: today,
				hours: 1,
			}),
			drainRecord({
				id: 3,
				date: addDays(today, -1),
			}),
		]);

		readAllRestMock.mockResolvedValue([
			restRecord({
				id: 4,
				date: today,
			}),
			restRecord({
				id: 5,
				date: addDays(today, -1),
			}),
		]);

		const { store } = await setup();
		await vi.waitFor(() => expect(store.drainObservations).toHaveLength(3));

		expect(store.pendingDrainLogCount).toBe(2);
		expect(store.pendingRestLogCount).toBe(1);
	});

	// The window closes at the live clock's today, never at the day the tasks belong
	// to: on a day ahead, today's rows are still the ones no fit has read.
	it('defers from today while the loaded day is a later one', async () => {
		const today = toISODate();

		readAllDrainMock.mockResolvedValue([
			drainRecord({
				date: today,
			}),
		]);

		readAllRestMock.mockResolvedValue([
			restRecord({
				date: today,
			}),
		]);

		const { store } = await setup([task()], addDays(today, 1));
		await vi.waitFor(() => expect(store.drainObservations).toHaveLength(1));

		expect(store.pendingDrainLogCount).toBe(1);
		expect(store.pendingRestLogCount).toBe(1);
	});

	// MATH.md §8.7: the α fit reads the demands off the record, so they have to be
	// the rated task's demands at logging time — not whatever the task says later.
	it('captures the rated task’s demands on the record', async () => {
		const { store } = await setup([
			task({
				mentalDifficulty: 8,
				physicalDifficulty: 3,
			}),
		]);

		await store.logDrain(1, 2.5, 9, 4);

		expect(createDrainMock.mock.calls[0][0]).toMatchObject({
			taskId: 1,
			taskTitle: 'deep work',
			hours: 2.5,
			cognitiveDemand: 0.8,
			physicalDemand: 0.3,
			mindDrain: 9,
			bodyDrain: 4,
		});
	});

	it('writes nothing when the rated task is gone', async () => {
		const { store, status } = await setup([]);

		await store.logDrain(1, 3, 9, 4);

		expect(createDrainMock).not.toHaveBeenCalled();
		expect(status.error).toBeNull();
	});

	// Consumers derive their fits from these lists, so a write that does not
	// refresh them leaves every fit stale until the next reload.
	it('re-reads the logs after a write so the fits refit', async () => {
		const { store } = await setup();
		readAllDrainMock.mockResolvedValue([drainRecord()]);

		await store.logDrain(1, 3, 9, 4);

		expect(store.drainObservations).toEqual([drainRecord()]);
	});

	it('reports a failed write as save-failed on the banner store', async () => {
		const { store, status } = await setup();
		createDrainMock.mockRejectedValueOnce(new Error('QuotaExceededError'));

		await store.logDrain(1, 3, 9, 4);

		expect(status.error).toBe('save-failed');
	});

	/* A dropped measurement is offered back for as long as its toast lives, the way a
	   deleted task is (`removeTaskWithUndo`). The undo is a closure because only the
	   store knows what putting it back means: the whole record, under the id and stamp
	   it was dropped with — a re-log would be a second session for §8.7 to fit α
	   against, and a second recovery for §8.9's r. */
	it('hands back an undo that puts a dropped rating back', async () => {
		readAllDrainMock.mockResolvedValue([drainRecord()]);

		const { store } = await setup();
		await vi.waitFor(() => expect(store.drainObservations).toHaveLength(1));

		readAllDrainMock.mockResolvedValue([]);
		const undo = await store.deleteDrainLog(1);

		expect(deleteDrainMock).toHaveBeenCalledWith(1);
		expect(store.drainObservations).toEqual([]);

		readAllDrainMock.mockResolvedValue([drainRecord()]);
		await undo?.();

		expect(restoreDrainMock).toHaveBeenCalledWith(drainRecord());
		expect(store.drainObservations).toEqual([drainRecord()]);
	});

	it('hands back an undo that puts a dropped break back', async () => {
		readAllRestMock.mockResolvedValue([restRecord()]);

		const { store } = await setup();
		await vi.waitFor(() => expect(store.restObservations).toHaveLength(1));

		readAllRestMock.mockResolvedValue([]);
		const undo = await store.deleteRestLog(2);

		expect(store.restObservations).toEqual([]);

		readAllRestMock.mockResolvedValue([restRecord()]);
		await undo?.();

		expect(restoreRestMock).toHaveBeenCalledWith(restRecord());
		expect(store.restObservations).toEqual([restRecord()]);
	});

	// A double-click on ✕: the second one addresses a record the store no longer holds,
	// and must neither delete blind nor raise a toast offering to restore nothing.
	it('drops nothing and offers no undo for a rating it does not hold', async () => {
		const { store } = await setup();

		expect(await store.deleteDrainLog(4242)).toBeUndefined();
		expect(deleteDrainMock).not.toHaveBeenCalled();
	});

	// A delete that never landed leaves the record where it was, so there is nothing to
	// undo — and an undo button over a failed delete would write the record back on top
	// of itself while the banner says the storage is failing.
	it('offers no undo when the delete failed', async () => {
		readAllDrainMock.mockResolvedValue([drainRecord()]);

		const { store, status } = await setup();
		await vi.waitFor(() => expect(store.drainObservations).toHaveLength(1));

		deleteDrainMock.mockRejectedValueOnce(new Error('QuotaExceededError'));

		expect(await store.deleteDrainLog(1)).toBeUndefined();
		expect(status.error).toBe('save-failed');
	});

	// The delete is what the user asked for, so its landing alone decides whether the
	// row goes and an undo is offered; a read that would fail after it decides nothing.
	it('drops a rating while the logs cannot be read', async () => {
		readAllDrainMock.mockResolvedValue([drainRecord()]);

		const { store, status } = await setup();
		await vi.waitFor(() => expect(store.drainObservations).toHaveLength(1));

		readAllDrainMock.mockRejectedValueOnce(new Error('IndexedDB unavailable'));

		expect(await store.deleteDrainLog(1)).toBeTypeOf('function');
		expect(store.drainObservations).toEqual([]);
		expect(status.error).toBeNull();
	});

	it('drops a break while the logs cannot be read', async () => {
		readAllRestMock.mockResolvedValue([restRecord()]);

		const { store, status } = await setup();
		await vi.waitFor(() => expect(store.restObservations).toHaveLength(1));

		readAllRestMock.mockRejectedValueOnce(new Error('IndexedDB unavailable'));

		expect(await store.deleteRestLog(2)).toBeTypeOf('function');
		expect(store.restObservations).toEqual([]);
		expect(status.error).toBeNull();
	});

	it('drops nothing and offers no undo for a break it does not hold', async () => {
		const { store } = await setup();

		expect(await store.deleteRestLog(4242)).toBeUndefined();
		expect(deleteRestMock).not.toHaveBeenCalled();
	});

	/** One rating and one break held. */
	async function setupWithLogs() {
		readAllDrainMock.mockResolvedValue([drainRecord()]);
		readAllRestMock.mockResolvedValue([restRecord()]);

		const context = await setup();
		await vi.waitFor(() => expect(context.store.restObservations).toHaveLength(1));

		return context;
	}

	it('empties only the kind a reset names', async () => {
		const { store } = await setupWithLogs();

		await store.resetDrainLogs();

		expect(store.drainObservations).toEqual([]);
		expect(store.restObservations).toEqual([restRecord()]);

		await store.resetRestLogs();

		expect(store.restObservations).toEqual([]);
	});

	it.each([
		{
			write: 'a rating’s correction',
			refused: updateDrainMock,
			run: (store: EnergyObservationStore) => store.editDrainLog(1, 2, 5, 3),
		},
		{
			write: 'a reset of the ratings',
			refused: deleteAllDrainMock,
			run: (store: EnergyObservationStore) => store.resetDrainLogs(),
		},
		{
			write: 'a break’s delete',
			refused: deleteRestMock,
			run: (store: EnergyObservationStore) => store.deleteRestLog(2),
		},
		{
			write: 'a reset of the breaks',
			refused: deleteAllRestMock,
			run: (store: EnergyObservationStore) => store.resetRestLogs(),
		},
	])('reports $write that failed and keeps both logs', async ({ refused, run }) => {
		const { store, status } = await setupWithLogs();
		refused.mockRejectedValueOnce(new Error('QuotaExceededError'));

		expect(await run(store)).toBeUndefined();

		expect(status.error).toBe('save-failed');
		expect(store.drainObservations).toEqual([drainRecord()]);
		expect(store.restObservations).toEqual([restRecord()]);
	});

	it('reports an undo that failed and leaves the rating dropped', async () => {
		const { store, status } = await setupWithLogs();
		restoreDrainMock.mockRejectedValueOnce(new Error('QuotaExceededError'));

		const undo = await store.deleteDrainLog(1);
		await undo?.();

		expect(status.error).toBe('save-failed');
		expect(store.drainObservations).toEqual([]);
	});

	it('reports an undo that failed and leaves the break dropped', async () => {
		const { store, status } = await setupWithLogs();
		restoreRestMock.mockRejectedValueOnce(new Error('QuotaExceededError'));

		const undo = await store.deleteRestLog(2);
		await undo?.();

		expect(status.error).toBe('save-failed');
		expect(store.restObservations).toEqual([]);
	});

	it('shows a corrected rating and a corrected break once they land', async () => {
		const { store } = await setupWithLogs();

		readAllDrainMock.mockResolvedValue([
			drainRecord({
				hours: 2,
			}),
		]);

		readAllRestMock.mockResolvedValue([
			restRecord({
				hours: 1,
			}),
		]);

		await store.editDrainLog(1, 2, 9, 4);

		await store.editRestLog(2, {
			hours: 1,
			mindBefore: 8,
			mindAfter: 3,
			bodyBefore: 5,
			bodyAfter: 2,
		});

		expect(store.drainObservations[0].hours).toBe(2);
		expect(store.restObservations[0].hours).toBe(1);
	});

	// ☕ has no task and so no row to correct from; the analytics history is its only
	// editor. Nothing is re-derived on the way in — a break is five numbers the user
	// typed — so the correction is the record's id and the five fields, and the day it
	// was taken stands for the reason a drain correction's does.
	it('corrects a break in place, on the day it was taken', async () => {
		const { store } = await setup();

		await store.editRestLog(4, {
			hours: 0.75,
			mindBefore: 8,
			mindAfter: 3,
			bodyBefore: 6,
			bodyAfter: 2,
		});

		expect(updateRestMock).toHaveBeenCalledWith(4, {
			hours: 0.75,
			mindBefore: 8,
			mindAfter: 3,
			bodyBefore: 6,
			bodyAfter: 2,
		});
	});

	it('reports a failed rest correction as save-failed', async () => {
		const { store, status } = await setup();
		updateRestMock.mockRejectedValueOnce(new Error('QuotaExceededError'));

		await store.editRestLog(4, {
			hours: 0.5,
			mindBefore: 9,
			mindAfter: 2,
			bodyBefore: 8,
			bodyAfter: 1,
		});

		expect(status.error).toBe('save-failed');
	});

	it('reports a failed rest write as save-failed', async () => {
		const { store, status } = await setup();
		createRestMock.mockRejectedValueOnce(new Error('QuotaExceededError'));

		await store.logRest(0.5, 9, 2, 8, 1);

		expect(status.error).toBe('save-failed');
	});

	// A failed read is the recoverable kind: it must raise the retryable banner
	// rather than the write one, and the retry must actually re-read. Driven
	// through the banner rather than through `retryLoad()` — this store is one of
	// the two that register there, and the registration is what replaced the
	// layout's hand-maintained list of stores to retry.
	it('reports a failed load as load-failed and recovers on the banner’s retry', async () => {
		readAllDrainMock.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
		const { store, status } = await setup();

		await vi.waitFor(() => expect(status.error).toBe('load-failed'));
		expect(store.drainObservations).toEqual([]);

		readAllDrainMock.mockResolvedValue([drainRecord()]);
		status.retry();

		await vi.waitFor(() => expect(store.drainObservations).toEqual([drainRecord()]));
		expect(status.error).toBeNull();
	});

	// A screen listing these logs must not say "nothing logged in this range" over a
	// read still in flight: an empty array is what loading and an empty history look
	// like alike, so loaded-ness is a field (business/AGENTS.md).
	it('says it is loading until the first read lands', async () => {
		let landed!: (logs: Persisted<DrainObservationRecord>[]) => void;

		readAllDrainMock.mockReturnValue(
			new Promise((resolve) => {
				landed = resolve;
			}),
		);

		const { store } = await setup();

		expect(store.isLoading).toBe(true);

		landed([]);

		await vi.waitFor(() => expect(store.isLoading).toBe(false));
	});

	// Otherwise the banner says the read failed while the list beside it is still
	// promising the logs are on their way.
	it('stops loading when the first read fails', async () => {
		readAllDrainMock.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
		const { store, status } = await setup();

		await vi.waitFor(() => expect(status.error).toBe('load-failed'));
		expect(store.isLoading).toBe(false);
	});

	// The other recovery path, and the one only this store can take: a read that
	// works again without the banner's retry having cleared anything first. The
	// banner is app-wide but the failure is per store, so nothing else is allowed
	// to decide that THIS store's logs became readable — and before that was true,
	// the session store's next successful read used to say it on its behalf.
	it('clears its own load failure when its read works again', async () => {
		readAllDrainMock.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
		const { store, status } = await setup();

		await vi.waitFor(() => expect(status.error).toBe('load-failed'));

		readAllDrainMock.mockResolvedValue([drainRecord()]);
		store.retryLoad(); // not status.retry(): the entry is still standing

		await vi.waitFor(() => expect(status.error).toBeNull());
		expect(store.drainObservations).toEqual([drainRecord()]);
	});
});
