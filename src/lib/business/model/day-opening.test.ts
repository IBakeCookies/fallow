import { describe, it, expect } from 'vitest';
import { openingFor, rememberDays } from '#lib/business/model/day-opening.ts';
import { DEFAULT_SWITCH_COST, DEFAULT_CAPACITY_POOLS } from '#lib/business/model/zenith.ts';
import { addDays } from '#lib/business/utils/date.ts';
import type { DailySession } from '#lib/data/type/index.ts';

// Dates a week apart share a weekday, so the fixtures say which weekday they are
// about without naming one — the calendar is the same fact in both directions.
const MONDAY = '2026-08-03';
const TUESDAY = '2026-08-04';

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

const budgeted = (date: string, availableHours: number): DailySession => ({
	...session(date, 0.25),
	availableHours,
});

const prefillFrom = (sessions: DailySession[], date: string): number =>
	openingFor(rememberDays(sessions), date, null, false).availableHours;

/** What a day nobody stored opens on, after `sessions`. */
const openingAfter = (sessions: DailySession[]) =>
	openingFor(rememberDays(sessions), '2026-09-01', null, false);

describe('the hours a day opens on', () => {
	it('answers with what that weekday usually gets, not with the whole history', () => {
		const history = [
			budgeted(MONDAY, 2),
			budgeted(addDays(MONDAY, -7), 2),
			budgeted(TUESDAY, 9),
			budgeted(addDays(TUESDAY, -7), 9),
			budgeted(addDays(TUESDAY, -14), 9),
		];

		expect(prefillFrom(history, addDays(MONDAY, 7))).toBe(2);
		expect(prefillFrom(history, addDays(TUESDAY, 7))).toBe(9);
	});

	it('falls back to the overall median on a weekday never budgeted', () => {
		const history = [budgeted(MONDAY, 3), budgeted(TUESDAY, 5), budgeted(addDays(TUESDAY, -7), 5)];

		expect(prefillFrom(history, addDays(MONDAY, 2))).toBe(5);
	});

	it('offers nothing when nothing has ever been budgeted', () => {
		expect(prefillFrom([], MONDAY)).toBe(0);
	});

	// A stored day the user never budgeted is not evidence of a habit — it is a
	// day they added a task to and left. Counting it drags every median toward 0,
	// which is the reading this whole prefill exists to replace.
	it('reads a day with no budget as no evidence, not as a budget of zero', () => {
		const history = [
			budgeted(MONDAY, 0),
			budgeted(addDays(MONDAY, -7), 0),
			budgeted(addDays(MONDAY, -14), 6),
		];

		expect(prefillFrom(history, addDays(MONDAY, 7))).toBe(6);
	});

	// The lower of the two middles, so the prefill is always a number the user
	// really declared on that weekday rather than an average of two they did.
	it('takes the lower middle of an even count', () => {
		const history = [budgeted(MONDAY, 4), budgeted(addDays(MONDAY, -7), 7)];

		expect(prefillFrom(history, addDays(MONDAY, 7))).toBe(4);
	});

	// The auto-save writes one day many times: appending each write would read 6
	// here, and forgetting the other week would read 8.
	it('counts a day saved again once, at what it last said', () => {
		const held = rememberDays([budgeted(MONDAY, 6), budgeted(addDays(MONDAY, -7), 4)]);
		const history = rememberDays([budgeted(MONDAY, 8)], held);

		expect(openingFor(history, addDays(MONDAY, 7), null, false).availableHours).toBe(4);
	});

	it('stops counting a day whose hours were taken back to zero', () => {
		const held = rememberDays([budgeted(MONDAY, 2), budgeted(addDays(MONDAY, -7), 6)]);
		const history = rememberDays([budgeted(MONDAY, 0)], held);

		expect(openingFor(history, addDays(MONDAY, 7), null, false).availableHours).toBe(6);
	});
});

describe('the constraints a day opens on', () => {
	it('carries the last stored day, whatever order the days arrive in', () => {
		const declared = openingAfter([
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
		expect(openingAfter([])).toEqual({
			availableHours: 0,
			switchCost: DEFAULT_SWITCH_COST,
			pools: DEFAULT_CAPACITY_POOLS,
			switchCostSource: saveOf(''),
			poolsSource: saveOf(''),
			declaredPools: DEFAULT_CAPACITY_POOLS,
		});
	});

	// A day saved after the read is folded over what the read answered, by the same
	// rule: the day saved again replaces itself, and an older day outranks nothing.
	it('folds a later save over what it already held', () => {
		const held = rememberDays([session('2026-08-10', 0.5, [3, 7])]);
		const again = rememberDays([session('2026-08-10', 0.25, [5, 4])], held);

		expect(again.switchCost.value).toBe(0.25);

		expect(again.pools.value).toEqual({
			cognitiveHours: 5,
			physicalHours: 4,
		});

		const older = rememberDays([session('2026-08-09', 1, [9, 9])], again);

		expect(older.switchCost).toEqual(again.switchCost);
		expect(older.pools).toEqual(again.pools);
	});

	// Pools are optional in storage, so the newest day may have none while an
	// older one declared them. Each field answers from its own latest day.
	it('reads the pools past a newer day that has none', () => {
		const declared = openingAfter([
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
		const declared = openingAfter([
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

		expect(declared).toMatchObject({
			switchCost: 0.75,
			pools: {
				cognitiveHours: 3,
				physicalHours: 5,
			},
			switchCostSource: saveOf('2026-08-10'),
			poolsSource: saveOf('2026-08-03'),
		});
	});

	// One day can set them twice, and the days it is carried to can each hold either.
	it('ranks two declarations of one day by when each was saved', () => {
		const carrying = (date: string, pools: [number, number], savedAt: number) => ({
			...session(date, 0.5, pools),
			poolsSource: saveOf('2026-08-03', savedAt),
		});

		expect(
			openingAfter([carrying('2026-08-04', [5, 4], 2), carrying('2026-08-05', [3, 7], 1)]).pools,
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

		expect(openingAfter([session('2026-08-03', 0.5, [3, 5]), halved]).pools).toEqual({
			cognitiveHours: 3,
			physicalHours: 5,
		});
	});
});

describe('what a stored day keeps', () => {
	// The history read can fail alone, and the constants it leaves behind are nobody's
	// declaration: following them would take a day off the values it holds.
	it('keeps a carried day on its own values when no declaration is known', () => {
		const carried = {
			...session('2026-08-10', 0.75, [2, 8]),
			switchCostSource: saveOf('2026-08-03'),
			poolsSource: saveOf('2026-08-03'),
		};

		expect(openingFor(rememberDays([]), carried.date, carried, false)).toMatchObject({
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
		const memory = rememberDays([session('2026-08-03', 0.25, [5, 4])]);

		const carried = {
			...session('2026-08-10', 0.75, [2, 8]),
			switchCostSource: saveOf('2026-08-03'),
			poolsSource: saveOf('2026-08-03'),
		};

		expect(openingFor(memory, carried.date, carried, false)).toMatchObject({
			switchCost: 0.25,
			pools: memory.pools.value,
		});
	});

	// The constants it ran with are not its statement: recorded, they would outrank the
	// user's own older one.
	it('records no pools for a stored day that never declared any', () => {
		const opening = openingFor(
			rememberDays([session('2026-08-03', 0.25, [5, 4])]),
			'2026-08-10',
			session('2026-08-10', 0.75),
			false,
		);

		expect(opening.pools).toEqual(DEFAULT_CAPACITY_POOLS);
		expect(opening.declaredPools).toEqual({});
	});

	it('claims no hours for a past day nobody planned', () => {
		const memory = rememberDays([budgeted(MONDAY, 6)]);

		expect(openingFor(memory, addDays(MONDAY, -7), null, true).availableHours).toBe(0);
		expect(openingFor(memory, MONDAY, budgeted(MONDAY, 6), true).availableHours).toBe(6);
	});
});
