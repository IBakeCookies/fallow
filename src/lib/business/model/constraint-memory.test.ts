import { describe, it, expect } from 'vitest';
import {
	openConstraintsFor,
	summarizeDeclaredConstraints,
} from '#lib/business/model/constraint-memory.ts';
import { DEFAULT_SWITCH_COST, DEFAULT_CAPACITY_POOLS } from '#lib/business/model/zenith.ts';
import type { DailySession } from '#lib/data/type/index.ts';

/** The save that `session(date, …)` is. */
const saveOf = (date: string, savedAt = 0) => ({
	date,
	savedAt,
});

const session = (date: string, switchCost: number, pools?: [number, number]): DailySession => {
	const stored: DailySession = {
		date,
		tasks: [],
		availableHours: 4,
		switchCost,
		updatedAt: 0,
	};

	if (pools) {
		stored.cognitivePool = pools[0];
		stored.physicalPool = pools[1];
	}

	return stored;
};

describe('summarizeDeclaredConstraints', () => {
	it('carries the last stored day, whatever order the days arrive in', () => {
		const declared = summarizeDeclaredConstraints([
			session('2026-08-03', 0.5, [3, 5]),
			session('2026-08-10', 0.75, [2, 8]),
			session('2026-08-05', 0.1, [9, 9]),
		]);

		expect(declared.switchCost).toBe(0.75);

		expect(declared.pools).toEqual({
			cognitiveHours: 2,
			physicalHours: 8,
		});
	});

	it('offers the constants when nothing has ever been stored', () => {
		expect(summarizeDeclaredConstraints([])).toEqual({
			switchCost: DEFAULT_SWITCH_COST,
			pools: DEFAULT_CAPACITY_POOLS,
			declaredBy: {
				switchCost: saveOf(''),
				pools: saveOf(''),
			},
		});
	});

	// A day saved after the read is folded over what the read answered, by the same
	// rule: the day saved again replaces itself, and an older day outranks nothing.
	it('folds a later save over what it already held', () => {
		const held = summarizeDeclaredConstraints([session('2026-08-10', 0.5, [3, 7])]);
		const again = summarizeDeclaredConstraints([session('2026-08-10', 0.25, [5, 4])], held);

		expect(again.switchCost).toBe(0.25);

		expect(again.pools).toEqual({
			cognitiveHours: 5,
			physicalHours: 4,
		});

		expect(summarizeDeclaredConstraints([session('2026-08-09', 1, [9, 9])], again)).toEqual(again);
	});

	// Pools are optional in storage, so the newest day may have none while an
	// older one declared them. Each field answers from its own latest day.
	it('reads the pools past a newer day that has none', () => {
		const declared = summarizeDeclaredConstraints([
			session('2026-08-03', 0.5, [3, 5]),
			session('2026-08-10', 0.75),
		]);

		expect(declared.switchCost).toBe(0.75);

		expect(declared.pools).toEqual({
			cognitiveHours: 3,
			physicalHours: 5,
		});
	});

	// A day created ahead is stored on values nobody set there. Read as its own, they
	// would outrank what the user declares on an earlier day afterwards.
	it('reads past what a day only carried, field by field', () => {
		const declared = summarizeDeclaredConstraints([
			session('2026-08-03', 0.5, [3, 5]),
			{
				...session('2026-08-10', 0.75, [2, 8]),
				poolsSource: saveOf('2026-07-30'),
			},
			{
				...session('2026-08-11', 0.1, [9, 9]),
				switchCostSource: saveOf('2026-07-30'),
				poolsSource: saveOf('2026-07-30'),
			},
		]);

		expect(declared).toEqual({
			switchCost: 0.75,
			pools: {
				cognitiveHours: 3,
				physicalHours: 5,
			},
			declaredBy: {
				switchCost: saveOf('2026-08-10'),
				pools: saveOf('2026-08-03'),
			},
		});
	});

	// One day can set them twice, and the days it is carried to can each hold either.
	it('ranks two declarations of one day by when each was saved', () => {
		const carrying = (date: string, pools: [number, number], savedAt: number) => ({
			...session(date, 0.5, pools),
			poolsSource: saveOf('2026-08-03', savedAt),
		});

		expect(
			summarizeDeclaredConstraints([
				carrying('2026-08-04', [5, 4], 2),
				carrying('2026-08-05', [3, 7], 1),
			]).pools,
		).toEqual({
			cognitiveHours: 5,
			physicalHours: 4,
		});
	});

	// A record with one pool is corrupt, not a declaration: the writers only ever
	// write the pair, so half of one says nothing about the capacity of either.
	it('reads half a pool pair as no declaration', () => {
		const halved = session('2026-08-10', 0.75, [2, 8]);

		delete halved.physicalPool;

		expect(
			summarizeDeclaredConstraints([session('2026-08-03', 0.5, [3, 5]), halved]).pools,
		).toEqual({
			cognitiveHours: 3,
			physicalHours: 5,
		});
	});
});

describe('openConstraintsFor', () => {
	// The history read can fail alone, and the constants it leaves behind are nobody's
	// declaration: following them would take a day off the values it holds.
	it('keeps a carried day on its own values when no declaration is known', () => {
		const carried = {
			...session('2026-08-10', 0.75, [2, 8]),
			switchCostSource: saveOf('2026-08-03'),
			poolsSource: saveOf('2026-08-03'),
		};

		expect(openConstraintsFor(carried, summarizeDeclaredConstraints([]), false)).toEqual({
			switchCost: 0.75,
			pools: {
				cognitiveHours: 2,
				physicalHours: 8,
			},
			switchCostSource: saveOf('2026-08-03'),
			poolsSource: saveOf('2026-08-03'),
		});
	});

	// The same save on both sides, so the fold's is the one holding an edit still pending.
	it('follows the declaration a carried day already names', () => {
		const declared = summarizeDeclaredConstraints([session('2026-08-03', 0.25, [5, 4])]);

		const carried = {
			...session('2026-08-10', 0.75, [2, 8]),
			switchCostSource: saveOf('2026-08-03'),
			poolsSource: saveOf('2026-08-03'),
		};

		expect(openConstraintsFor(carried, declared, false)).toMatchObject({
			switchCost: 0.25,
			pools: declared.pools,
		});
	});
});
