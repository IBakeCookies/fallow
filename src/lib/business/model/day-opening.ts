/**
 * What a day opens on: the hours, the switch cost and the capacity pools it shows before
 * the user sets any there, answered from the stored days instead of from invented
 * constants (ROADMAP items 16 and 32). A reading the user overwrites by typing, and one
 * nothing persists until the day is saved for a reason of its own.
 *
 * Two rules, because they are two kinds of fact. Hours are weekday-shaped — a Saturday is
 * a different day — so they are the weekday's median. A switch cost and a capacity are
 * properties of the person and their tooling, which the calendar says nothing about, so
 * they are the last declared.
 *
 * No lookback window, for `title-memory.ts`'s reason: a weekday read from a year ago is
 * still a better guess than no reading at all.
 */

import type { ConstraintSource, DailySession } from '#lib/data/type/index.ts';
import { fromISO } from '#lib/business/utils/date.ts';
import {
	DEFAULT_SWITCH_COST,
	DEFAULT_CAPACITY_POOLS,
	type CapacityPools,
} from '#lib/business/model/zenith.ts';

/** A value and the save that declared it, which is what a later one is ranked against. */
interface Declaration<T> {
	value: T;
	source: ConstraintSource;
}

/** What the stored days say about one with no record of its own. */
export interface DayMemory {
	/** The hours each budgeted day ran with, by its date: a day saved again since the
	 *  boot read replaces what it said, where a list of hours would count it twice. */
	hours: ReadonlyMap<string, number>;
	switchCost: Declaration<number>;
	pools: Declaration<CapacityPools>;
}

/** What a day opens on, each constraint with its source where the day did not set it. */
export interface DayOpening {
	availableHours: number;
	switchCost: number;
	pools: CapacityPools;
	switchCostSource: ConstraintSource | undefined;
	poolsSource: ConstraintSource | undefined;
	/** The pools a write may record for it: none for a stored day that never declared
	 *  any, because the constants written there would outrank the user's own older ones. */
	declaredPools: Partial<CapacityPools>;
}

/** Below every save: ISO dates sort lexicographically and '' is below all of them. */
const NO_SOURCE: ConstraintSource = {
	date: '',
	savedAt: 0,
};

const NOTHING_STORED: DayMemory = {
	hours: new Map(),
	switchCost: {
		value: DEFAULT_SWITCH_COST,
		source: NO_SOURCE,
	},
	pools: {
		value: DEFAULT_CAPACITY_POOLS,
		source: NO_SOURCE,
	},
};

const isLater = (a: ConstraintSource, b: ConstraintSource) =>
	a.date === b.date ? a.savedAt > b.savedAt : a.date > b.date;

/** The pools a stored day ran with: the constants, where it declared none. */
export function poolsOf(
	session: Pick<DailySession, 'cognitivePool' | 'physicalPool'>,
): CapacityPools {
	return {
		cognitiveHours: session.cognitivePool ?? DEFAULT_CAPACITY_POOLS.cognitiveHours,
		physicalHours: session.physicalPool ?? DEFAULT_CAPACITY_POOLS.physicalHours,
	};
}

/**
 * Each constraint answers from its own latest declaration, because a day can declare one
 * and only carry the other, and pools are optional in storage. A value a day only carried
 * is ranked by the save it came from and not by its own day: a tomorrow created first
 * would outrank what today declares after it.
 *
 * @param held what an earlier fold answered, for days saved since it ran.
 */
export function rememberDays(
	sessions: DailySession[],
	held: DayMemory = NOTHING_STORED,
): DayMemory {
	const hours = new Map(held.hours);
	let { switchCost, pools } = held;

	for (const session of sessions) {
		// Only days the user actually budgeted count. A stored day with no hours is a day
		// they added a task to and left, or one they typed to 0 — not evidence of how long
		// the weekday runs — and folding those in drags every median toward 0.
		if (session.availableHours > 0) hours.set(session.date, session.availableHours);
		else hours.delete(session.date);

		const own = {
			date: session.date,
			savedAt: session.updatedAt,
		};

		const switchCostSource = session.switchCostSource ?? own;
		const poolsSource = session.poolsSource ?? own;

		// A tie replaces: the same day again, with an edit whose save has yet to land.
		if (!isLater(switchCost.source, switchCostSource)) {
			switchCost = {
				value: session.switchCost,
				source: switchCostSource,
			};
		}

		// The pair or nothing: every writer writes both, so half a pair is a
		// corrupt record rather than a statement about either capacity.
		if (
			session.cognitivePool !== undefined &&
			session.physicalPool !== undefined &&
			!isLater(pools.source, poolsSource)
		) {
			pools = {
				value: poolsOf(session),
				source: poolsSource,
			};
		}
	}

	return {
		hours,
		switchCost,
		pools,
	};
}

/**
 * The lower of the two middles on an even count, so the answer is always a
 * number the user really declared rather than an average of two they did.
 */
function median(hours: number[]): number {
	if (hours.length === 0) return 0;

	return [...hours].sort((a, b) => a - b)[Math.ceil(hours.length / 2) - 1];
}

/** The weekday's own median, or the overall one for a weekday with no history. */
function usualHours(hours: DayMemory['hours'], date: string): number {
	const weekday = fromISO(date).getDay();
	const sameWeekday = [...hours].filter(([day]) => fromISO(day).getDay() === weekday);

	return median(
		sameWeekday.length > 0 ? sameWeekday.map(([, budgeted]) => budgeted) : [...hours.values()],
	);
}

/**
 * What a day keeps of its own and what follows the latest declaration:
 * business/AGENTS.md, "switch cost and the capacity pools carry over the same way".
 * A past day with no record had no budget, so none is claimed for it.
 *
 * @param stored the day's record, `null` where there is none.
 */
export function openingFor(
	memory: DayMemory,
	date: string,
	stored: DailySession | null,
	isPast: boolean,
): DayOpening {
	const isKept = (source: ConstraintSource | undefined, standing: ConstraintSource) =>
		isPast || source === undefined || isLater(source, standing);

	const isSwitchCostKept =
		stored !== null && isKept(stored.switchCostSource, memory.switchCost.source);

	const isPoolsKept = stored !== null && isKept(stored.poolsSource, memory.pools.source);
	const pools = isPoolsKept ? poolsOf(stored) : memory.pools.value;

	return {
		availableHours: stored?.availableHours ?? (isPast ? 0 : usualHours(memory.hours, date)),
		switchCost: isSwitchCostKept ? stored.switchCost : memory.switchCost.value,
		switchCostSource: isSwitchCostKept ? stored.switchCostSource : memory.switchCost.source,
		pools,
		poolsSource: isPoolsKept ? stored.poolsSource : memory.pools.source,
		declaredPools:
			stored !== null && stored.cognitivePool === undefined && stored.physicalPool === undefined
				? {}
				: pools,
	};
}
