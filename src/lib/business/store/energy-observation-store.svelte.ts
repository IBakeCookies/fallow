import { getContext, setContext, onMount } from 'svelte';
import type {
	Persisted,
	Task,
	DrainObservationRecord,
	RestObservationRecord,
} from '#lib/data/type/index.ts';
import type { Undo } from '#lib/business/type/index.ts';
import { logError } from '#lib/logger.ts';
// Namespace imports: the $-prefixed controller methods can't be imported by
// name inside .svelte.ts files ($ is reserved for runes), but property access
// on a namespace is fine.
import * as drainObservationRepository from '#lib/data/repository/drain-observation-repository.ts';
import * as restObservationRepository from '#lib/data/repository/rest-observation-repository.ts';
import { liveToday } from '#lib/business/state/today.svelte.ts';
import {
	sanitizeDrainObservations,
	sanitizeRestObservations,
} from '#lib/business/model/persisted.ts';
import { applyCausalWindow } from '#lib/business/model/causal-window.ts';
import type {
	StorageReporter,
	StorageStatusStore,
} from '#lib/business/store/storage-status.svelte.ts';

const CONTEXT_KEY = Symbol();

/**
 * The loaded day with its tasks — a drain rating captures the rated task's
 * demands and is stamped with the day those tasks belong to. `date` is null
 * while no stored day is loaded, as on the example day.
 */
export type ReadLoadedDay = () => { date: string | null; tasks: Task[] };

/**
 * Drain and rest observations: the measurements that calibrate the energy
 * model's drain rates α and recovery rate r (MATH.md §8.7/§8.9).
 *
 * Separate from the session store because it shares none of that store's
 * state. It is handed the loaded day together with its tasks and routes no
 * date itself, so none of the date-routing, load or auto-save machinery
 * applies, and it owns no session state. Failures go to the app-wide banner's
 * own store, not through the session's.
 *
 * Flow observations deliberately stay in the session store: `logFlow` guards
 * mid-navigation against the session's own loaded/selected pair, which this
 * store never sees.
 *
 * Created via context in the (app) layout — never at module scope, so no state
 * can leak between SSR requests.
 */
export class EnergyObservationStore {
	#drainObservations = $state<Persisted<DrainObservationRecord>[]>([]);
	#restObservations = $state<Persisted<RestObservationRecord>[]>([]);
	/** Whether the first read is still in flight — see the getter. */
	#isLoading = $state(true);

	#readDay: ReadLoadedDay;
	#reporter: StorageReporter;

	constructor(readDay: ReadLoadedDay, status: StorageStatusStore) {
		this.#readDay = readDay;
		this.#reporter = status.register('energyObservations', () => this.retryLoad());

		// No `initializeStorage()` here: the localStorage migration it runs writes
		// only sessions and the energy params, never these two stores, so this read
		// needs no ordering against it.
		onMount(() => {
			this.#load();
		});
	}

	// Every read of these two stores goes through the sanitizers: the records feed
	// the α and r fits, where one corrupt number would make every fitted energy
	// parameter NaN (AGENTS.md R4).
	async #readDrain(): Promise<Persisted<DrainObservationRecord>[]> {
		return sanitizeDrainObservations(await drainObservationRepository.$readAllDrainObservations());
	}

	async #readRest(): Promise<Persisted<RestObservationRecord>[]> {
		return sanitizeRestObservations(await restObservationRepository.$readAllRestObservations());
	}

	async #load() {
		try {
			// Read both before assigning either: a failure half-way through would
			// otherwise leave one log replaced and the other stale behind the
			// load-failed banner. Independent stores, so they read in parallel.
			const [drain, rest] = await Promise.all([this.#readDrain(), this.#readRest()]);

			this.#drainObservations = drain;
			this.#restObservations = rest;
			// Both logs are readable again, so this store's own failure is over —
			// which nothing else can say for it, and nothing else may say for it.
			this.#reporter.clearLoadFailure();
		} catch (e) {
			logError('Failed to load energy observations', e);
			this.#reporter.report('load-failed');
		} finally {
			// Also on the failing path: the banner already says the read failed, and a
			// list still promising "loading" beside it contradicts it.
			this.#isLoading = false;
		}
	}

	/** Re-run the initial read — the banner's retry action covers this store too. */
	retryLoad() {
		this.#load();
	}

	/**
	 * Whether the first read is still in flight. A screen that LISTS the logs needs
	 * it: both arrays read empty until the read lands, so "nothing logged" and "not
	 * read yet" are the same value, and only this says which. The fits do not — an
	 * unfitted parameter and a fitted one are already different states.
	 *
	 * Stays false through `retryLoad()`: a re-read replaces logs the screen is
	 * already showing, and flipping it back would blank them to say so.
	 */
	get isLoading() {
		return this.#isLoading;
	}

	get drainObservations() {
		return this.#drainObservations;
	}

	/**
	 * One day's 🪫 ratings, per task — never "the" rating: a task worked in two
	 * sessions has two (MATH.md §8.7), and the row shows them individually because
	 * picking one is how a correction says which session it means. Owned here rather
	 * than folded by each page, because both screens read it, as they do the two
	 * deferred counts below, and asking it twice is how the two drift.
	 *
	 * Takes the day rather than reading the live clock: the main page renders any
	 * date, and a row must show the ratings of the day it is showing. A write
	 * stamps the day it is handed with the tasks — this store routes no date.
	 *
	 * A plain `Map`, not a `SvelteMap`: it is rebuilt on every read from `$state`
	 * observations, so the reactivity is already the array's — a reactive Map here
	 * would be a second source of truth for a value nothing mutates in place.
	 */
	drainLogsOn(date: string): ReadonlyMap<number, Persisted<DrainObservationRecord>[]> {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- derived, never mutated
		const byTask = new Map<number, Persisted<DrainObservationRecord>[]>();

		for (const log of this.#drainObservations) {
			if (log.date !== date) continue;

			const logs = byTask.get(log.taskId);

			if (logs) logs.push(log);
			else byTask.set(log.taskId, [log]);
		}

		return byTask;
	}

	// What the identity fits defer: windowed at the live clock's today, never the
	// loaded day (business/AGENTS.md, "Being a today-only instrument…").
	#drainWindow = $derived(applyCausalWindow(this.#drainObservations, liveToday.value));
	get pendingDrainLogCount() {
		return this.#drainWindow.pendingCount;
	}

	#restWindow = $derived(applyCausalWindow(this.#restObservations, liveToday.value));
	get pendingRestLogCount() {
		return this.#restWindow.pendingCount;
	}

	get restObservations() {
		return this.#restObservations;
	}

	// ----- Drain observations (energy-model α calibration) -----

	// Log an end-of-session drain rating for a task: after `hours` of work,
	// how drained body and mind feel (0–10). Captures the task's reservoir
	// demands at logging time. One record per SESSION — a second session on a
	// task already rated today appends rather than replacing, because the
	// day's worked hours are the sum of its sessions (MATH.md §8.7); unlike
	// logFlow, which upserts because time-to-flow is one number per day.
	// Stamped with the day the tasks belong to: a first measurement lands on the
	// day being viewed, so a session forgotten that day is rated onto that day.
	// Never a day ahead — nobody has worked it — and refused here as well as by
	// the page, because an editor opened on today outlives a navigation.
	async logDrain(id: number, hours: number, mindDrain: number, bodyDrain: number) {
		const { date, tasks } = this.#readDay();
		const task = tasks.find((t) => t.id === id);

		// A rating needs a day and the task's demands, so no loaded day (the example
		// day's fabricated tasks would enter the visitor's own α fit), or an id
		// the day no longer holds (a task deleted while the rating dialog was open),
		// is nothing to log, not a storage failure — drop it silently rather than
		// raise the banner.
		if (!date || date > liveToday.value || !task) return;

		try {
			await drainObservationRepository.$createDrainObservation({
				date,
				taskId: id,
				taskTitle: task.title,
				hours,
				cognitiveDemand: task.mentalDifficulty / 10,
				physicalDemand: task.physicalDifficulty / 10,
				mindDrain,
				bodyDrain,
			});

			this.#drainObservations = await this.#readDrain();
		} catch (e) {
			logError('Failed to save drain observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Correct one already-logged session in place. Separate from logDrain
	// because appending a corrected copy would count the session twice — the
	// row IS the session now.
	//
	// It writes the three numbers the editor asked for and nothing else. No `date`,
	// because a correction re-describes a session that already happened, so it stays
	// on the day it was logged even when that day is not today. And no task lookup
	// (2026-08-10): the demands on the record were captured at logging time precisely
	// so a task edited afterwards cannot rewrite what an earlier session measured, and
	// re-deriving them here is that rewrite by another route. Which is what makes a
	// correction addressable by record id alone — the analytics history corrects a
	// rating whose task no day in view holds, or that no day holds at all.
	async editDrainLog(recordId: number, hours: number, mind: number, body: number) {
		try {
			await drainObservationRepository.$updateDrainObservation(recordId, {
				hours,
				mindDrain: mind,
				bodyDrain: body,
			});

			this.#drainObservations = await this.#readDrain();
		} catch (e) {
			logError('Failed to save drain observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Remove one drain rating; any fitted α values are derived from the
	// observations, so consumers refit automatically.
	//
	// Hands back the way to put it back, on the contract `deleteFlowLog` documents:
	// the whole record under its own id and stamp, `undefined` when there is nothing
	// to offer back. A re-log would be a second session for §8.7 to fit α against.
	async deleteDrainLog(id: number): Promise<Undo | undefined> {
		const dropped = this.#drainObservations.find((observation) => observation.id === id);

		if (!dropped) return undefined;

		const record = $state.snapshot(dropped);

		try {
			await drainObservationRepository.$deleteDrainObservation(id);

			this.#drainObservations = this.#drainObservations.filter(
				(observation) => observation.id !== id,
			);
		} catch (e) {
			logError('Failed to delete drain observation', e);
			this.#reporter.report('save-failed');

			return undefined;
		}

		return () => this.#restoreDrainLog(record);
	}

	async #restoreDrainLog(record: Persisted<DrainObservationRecord>) {
		try {
			await drainObservationRepository.$restoreDrainObservation(record);
			this.#drainObservations = await this.#readDrain();
		} catch (e) {
			logError('Failed to restore drain observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Delete all drain ratings → the energy model's drain calibration reverts
	// to whatever the lab parameters say.
	async resetDrainLogs() {
		try {
			await drainObservationRepository.$deleteAllDrainObservations();
			this.#drainObservations = [];
		} catch (e) {
			logError('Failed to reset drain observations', e);
			this.#reporter.report('save-failed');
		}
	}

	// ----- Rest observations (energy-model recovery calibration) -----

	// Log a pre/post-rest rating pair: a break of `hours`, with both energy
	// systems rated going in and coming out (0–10). Not tied to a task, and
	// appended rather than upserted — several breaks a day are normal.
	// Today-only: the rest button renders on today alone, so it stamps the live clock.
	async logRest(
		hours: number,
		mindBefore: number,
		mindAfter: number,
		bodyBefore: number,
		bodyAfter: number,
	) {
		try {
			await restObservationRepository.$createRestObservation({
				date: liveToday.value,
				hours,
				mindBefore,
				mindAfter,
				bodyBefore,
				bodyAfter,
			});

			this.#restObservations = await this.#readRest();
		} catch (e) {
			logError('Failed to save rest observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Correct one already-logged break in place, for the reason editDrainLog is not a
	// re-log: appending would fit r twice off one recovery. A break has no task and so
	// no row on either screen — the analytics history is the only place it can be
	// corrected from, which is why this arrived with that list's ✎ (2026-08-10) while
	// the other two kinds had a chip years earlier. The day it was taken stands.
	async editRestLog(
		recordId: number,
		entry: {
			hours: number;
			mindBefore: number;
			mindAfter: number;
			bodyBefore: number;
			bodyAfter: number;
		},
	) {
		try {
			await restObservationRepository.$updateRestObservation(recordId, entry);

			this.#restObservations = await this.#readRest();
		} catch (e) {
			logError('Failed to save rest observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Remove one rest pair; the fitted recovery rate is derived from the
	// observations, so consumers refit automatically. Undoable on the same contract as
	// the two above — a re-log would be a second recovery for §8.9's r.
	async deleteRestLog(id: number): Promise<Undo | undefined> {
		const dropped = this.#restObservations.find((observation) => observation.id === id);

		if (!dropped) return undefined;

		const record = $state.snapshot(dropped);

		try {
			await restObservationRepository.$deleteRestObservation(id);

			this.#restObservations = this.#restObservations.filter(
				(observation) => observation.id !== id,
			);
		} catch (e) {
			logError('Failed to delete rest observation', e);
			this.#reporter.report('save-failed');

			return undefined;
		}

		return () => this.#restoreRestLog(record);
	}

	async #restoreRestLog(record: Persisted<RestObservationRecord>) {
		try {
			await restObservationRepository.$restoreRestObservation(record);
			this.#restObservations = await this.#readRest();
		} catch (e) {
			logError('Failed to restore rest observation', e);
			this.#reporter.report('save-failed');
		}
	}

	// Delete all rest pairs → the energy model's recovery calibration reverts
	// to whatever the lab parameters say.
	async resetRestLogs() {
		try {
			await restObservationRepository.$deleteAllRestObservations();
			this.#restObservations = [];
		} catch (e) {
			logError('Failed to reset rest observations', e);
			this.#reporter.report('save-failed');
		}
	}
}

export function setEnergyObservationStore(
	readDay: ReadLoadedDay,
	status: StorageStatusStore,
): EnergyObservationStore {
	return setContext<EnergyObservationStore>(
		CONTEXT_KEY,
		new EnergyObservationStore(readDay, status),
	);
}

export function getEnergyObservationStore(): EnergyObservationStore {
	return getContext<EnergyObservationStore>(CONTEXT_KEY);
}
