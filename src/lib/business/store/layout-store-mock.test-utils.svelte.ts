/**
 * Test-only stand-ins for the layout's session and observation stores and the
 * live clock, which the Energy Lab's and both plan stores' specs read, so a spec
 * can drive the logs and the day window directly. Reactive, so assigning a field
 * re-runs the store's deriveds. Lives in a `.svelte.ts` file because the spec
 * itself is not compiled with runes.
 */

import { SvelteMap } from 'svelte/reactivity';
import type { Task } from '#lib/business/type/index.ts';
import type { TitleRating } from '#lib/business/model/title-memory.ts';
import type { DrainObservationRecord, RestObservationRecord } from '#lib/data/type/index.ts';
import type { DeferDestination } from '#lib/business/model/metric/defer-destination.ts';
import { addDays } from '#lib/business/utils/date.ts';
import {
	DEFAULT_CAPACITY_POOLS,
	DEFAULT_SWITCH_COST,
	fitUserConstants,
} from '#lib/business/model/zenith.ts';

class MockSession {
	tasks = $state<Task[]>([]);
	availableHours = $state(8);
	// Reactive because the remaining-day reading is gated on the
	// viewed day BEING today, which a spec has to be able to drive. `today` stays
	// fixed: moving `selectedDate` off it is exactly how the real store reports a
	// past or future day.
	selectedDate = $state('2026-07-20');
	// The day the tasks and window belong to, which the real store lags behind
	// `selectedDate` while a day loads, and null while the example day shows.
	loadedDate = $state<string | null>('2026-07-20');
	// The destination preview and the key it is held fresh by: the real store reads
	// tomorrow on demand and bumps the generation on every landed session write.
	deferDestination = $state<DeferDestination | null>(null);
	deferDestinationHours = $state(6);
	deferDestinationConstraints = $state({
		switchCost: DEFAULT_SWITCH_COST,
		pools: DEFAULT_CAPACITY_POOLS,
	});
	writeGenerations = new SvelteMap<string, number>();
	// The λ₀ read's other freshness key: one count over every day already past.
	pastWriteGeneration = $state(0);

	titleRatings = $state(new Map<string, TitleRating>());
	deferDestinationDate = $derived(addDays(this.selectedDate, 1));

	readonly today = '2026-07-20';
	readonly switchCost = DEFAULT_SWITCH_COST;
	readonly pools = DEFAULT_CAPACITY_POOLS;
	readonly constantsFit = fitUserConstants([]);
	readonly userConstants = this.constantsFit.constants;

	readDeferDestination = async () => this.deferDestination;

	writeGenerationFor = (date: string) => this.writeGenerations.get(date) ?? 0;

	destinationKeyFor = (date: string) => `${date}#${this.writeGenerationFor(date)}`;

	reset() {
		this.tasks = [];
		this.availableHours = 8;
		this.selectedDate = '2026-07-20';
		this.loadedDate = '2026-07-20';
		this.deferDestination = null;
		this.deferDestinationHours = 6;

		this.deferDestinationConstraints = {
			switchCost: DEFAULT_SWITCH_COST,
			pools: DEFAULT_CAPACITY_POOLS,
		};

		this.writeGenerations.clear();
		this.pastWriteGeneration = 0;
		this.titleRatings = new Map();
	}
}

class MockObservations {
	drainObservations = $state<DrainObservationRecord[]>([]);
	restObservations = $state<RestObservationRecord[]>([]);
	isLoading = $state(false);

	reset() {
		this.drainObservations = [];
		this.restObservations = [];
		this.isLoading = false;
	}
}

class MockClock {
	/**
	 * What the Lab reads as `liveNow.value`, in epoch ms. Rests at 0 so a row
	 * logged at `createdAt: 0` — every older fixture — sits AT the clock and no
	 * trailing rest is read until a spec moves it.
	 */
	now = $state(0);

	reset() {
		this.now = 0;
	}
}

export const mockSession = new MockSession();

export const mockClock = new MockClock();

export const mockObservations = new MockObservations();

export const drainRecord = (
	over: Partial<DrainObservationRecord> = {},
): DrainObservationRecord => ({
	date: '2026-07-19',
	taskId: 1,
	taskTitle: 'deep work',
	hours: 3,
	cognitiveDemand: 1,
	physicalDemand: 1,
	mindDrain: 9,
	bodyDrain: 9,
	createdAt: 0,
	...over,
});

export const restRecord = (over: Partial<RestObservationRecord> = {}): RestObservationRecord => ({
	date: '2026-07-19',
	hours: 0.5,
	mindBefore: 9,
	mindAfter: 2,
	bodyBefore: 8,
	bodyAfter: 1,
	createdAt: 0,
	...over,
});
