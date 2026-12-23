/**
 * What the last day that declared them says the switch cost and the capacity
 * pools are, so a day with no stored session opens on the way the user actually
 * works rather than on the two invented constants (ROADMAP item 32).
 *
 * Last declared, not `budget-memory.ts`'s weekday median: hours are
 * weekday-shaped — a Saturday is a different day — while a switch cost and a
 * capacity are properties of the person and their tooling, which the calendar
 * says nothing about.
 *
 * Each field answers from its own latest declaration, because a day can declare one
 * and only carry the other, and pools are optional in storage. A value a day only
 * carried is ranked by the save it came from and not by its own day: a tomorrow created
 * first would outrank what today declares after it.
 */

import type { ConstraintSource, DailySession } from '#lib/data/type/index.ts';
import {
	DEFAULT_SWITCH_COST,
	DEFAULT_CAPACITY_POOLS,
	type CapacityPools,
} from '#lib/business/model/zenith.ts';

export interface DeclaredConstraints {
	switchCost: number;
	pools: CapacityPools;
	/** The save each was declared by, which is what a later one is ranked against. */
	declaredBy: {
		switchCost: ConstraintSource;
		pools: ConstraintSource;
	};
}

/** Below every save: ISO dates sort lexicographically and '' is below all of them. */
const NO_SOURCE: ConstraintSource = {
	date: '',
	savedAt: 0,
};

const NOTHING_DECLARED: DeclaredConstraints = {
	switchCost: DEFAULT_SWITCH_COST,
	pools: DEFAULT_CAPACITY_POOLS,
	declaredBy: {
		switchCost: NO_SOURCE,
		pools: NO_SOURCE,
	},
};

const isLater = (a: ConstraintSource, b: ConstraintSource) =>
	a.date === b.date ? a.savedAt > b.savedAt : a.date > b.date;

/** @param held what an earlier fold answered, for days saved since it ran. */
export function summarizeDeclaredConstraints(
	sessions: DailySession[],
	held: DeclaredConstraints = NOTHING_DECLARED,
): DeclaredConstraints {
	let switchCost = {
		value: held.switchCost,
		source: held.declaredBy.switchCost,
	};
	let pools = {
		value: held.pools,
		source: held.declaredBy.pools,
	};

	for (const session of sessions) {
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
				value: {
					cognitiveHours: session.cognitivePool,
					physicalHours: session.physicalPool,
				},
				source: poolsSource,
			};
		}
	}

	return {
		switchCost: switchCost.value,
		pools: pools.value,
		declaredBy: {
			switchCost: switchCost.source,
			pools: pools.source,
		},
	};
}

/** What a day opens on, each with its source where the day did not set it itself. */
export interface OpeningConstraints {
	switchCost: number;
	pools: CapacityPools;
	switchCostSource: ConstraintSource | undefined;
	poolsSource: ConstraintSource | undefined;
}

/**
 * What a day keeps of its own and what follows the latest declaration:
 * business/AGENTS.md, "switch cost and the capacity pools carry over the same way".
 *
 * @param stored the day's record, `null` where there is none.
 */
export function openConstraintsFor(
	stored: DailySession | null,
	declared: DeclaredConstraints,
	isPast: boolean,
): OpeningConstraints {
	const { declaredBy } = declared;

	const isKept = (source: ConstraintSource | undefined, standing: ConstraintSource) =>
		isPast || source === undefined || isLater(source, standing);

	const isSwitchCostKept =
		stored !== null && isKept(stored.switchCostSource, declaredBy.switchCost);

	const isPoolsKept = stored !== null && isKept(stored.poolsSource, declaredBy.pools);

	return {
		switchCost: isSwitchCostKept ? stored.switchCost : declared.switchCost,
		switchCostSource: isSwitchCostKept ? stored.switchCostSource : declaredBy.switchCost,
		pools: isPoolsKept
			? {
					cognitiveHours: stored.cognitivePool ?? DEFAULT_CAPACITY_POOLS.cognitiveHours,
					physicalHours: stored.physicalPool ?? DEFAULT_CAPACITY_POOLS.physicalHours,
				}
			: declared.pools,
		poolsSource: isPoolsKept ? stored.poolsSource : declaredBy.pools,
	};
}
