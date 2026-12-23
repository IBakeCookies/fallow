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
 * Each field answers from its own latest day, because pools are optional in
 * storage and the newest day may have none. `switchCost` is not optional there,
 * so a stored day always declares one: what carries is the cost the last stored
 * day ran with, which is the only declaration that exists.
 */

import type { DailySession } from '#lib/data/type/index.ts';
import {
	DEFAULT_SWITCH_COST,
	DEFAULT_CAPACITY_POOLS,
	type CapacityPools,
} from '#lib/business/model/zenith.ts';

export interface DeclaredConstraints {
	switchCost: number;
	pools: CapacityPools;
	/** The day each was declared on, which is what a later save is ranked against.
	 *  ISO dates sort lexicographically and '' is below all of them, so the empty
	 *  date is "nothing declared this yet" without a second flag. */
	declaredOn: {
		switchCost: string;
		pools: string;
	};
}

const NOTHING_DECLARED: DeclaredConstraints = {
	switchCost: DEFAULT_SWITCH_COST,
	pools: DEFAULT_CAPACITY_POOLS,
	declaredOn: {
		switchCost: '',
		pools: '',
	},
};

/** @param held what an earlier fold answered, for days saved since it ran. */
export function summarizeDeclaredConstraints(
	sessions: Omit<DailySession, 'updatedAt'>[],
	held: DeclaredConstraints = NOTHING_DECLARED,
): DeclaredConstraints {
	let switchCost = {
		date: held.declaredOn.switchCost,
		value: held.switchCost,
	};
	let pools = {
		date: held.declaredOn.pools,
		value: held.pools,
	};

	for (const session of sessions) {
		// `>=`: a day saved again replaces what it said before.
		if (session.date >= switchCost.date)
			switchCost = {
				date: session.date,
				value: session.switchCost,
			};

		// The pair or nothing: every writer writes both, so half a pair is a
		// corrupt record rather than a statement about either capacity.
		if (
			session.cognitivePool !== undefined &&
			session.physicalPool !== undefined &&
			session.date >= pools.date
		)
			pools = {
				date: session.date,
				value: {
					cognitiveHours: session.cognitivePool,
					physicalHours: session.physicalPool,
				},
			};
	}

	return {
		switchCost: switchCost.value,
		pools: pools.value,
		declaredOn: {
			switchCost: switchCost.date,
			pools: pools.date,
		},
	};
}
