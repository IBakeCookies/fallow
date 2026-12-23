/**
 * Calibration facade: run a user's logs through the energy-model fits in one
 * call, so the main page's Burnout Risk and analytics' model report share one
 * orchestration instead of copy-pasting the mapping + fit sequence.
 */

import {
	capacityFromDrainRate,
	DEFAULT_ENERGY_PARAMS,
	DRAIN_RATING_NOTCH,
	expectedDrain,
	fitDrainRate,
	fitRecoveryRate,
	isInformativeDrainObservation,
	simulateReservoirs,
	type DrainObservation,
	type DrainRateFit,
	type EnergyParams,
	type RecoveryRateFit,
	type RestObservation,
	type ScheduleBlock,
} from '#lib/business/model/zenith-energy.ts';
import { applyCausalWindow } from '#lib/business/model/causal-window.ts';
import { CAPACITY_POOL_MAX_HOURS } from '#lib/business/utils/capacity-pool-bounds.ts';
import type { DrainObservationRecord, RestObservationRecord } from '#lib/data/type/index.ts';

// The stored 0–10 ratings → the fits' [0,1] fractions. Exported because the
// Energy Lab runs the same records through the same fits itself, conditioned
// on its sliders (R3: one definition per concept).

export function toCognitiveDrainObservations(
	records: DrainObservationRecord[],
): DrainObservation[] {
	return records.map((o) => ({
		demand: o.cognitiveDemand,
		hours: o.hours,
		drainedFraction: o.mindDrain / 10,
	}));
}

export function toPhysicalDrainObservations(records: DrainObservationRecord[]): DrainObservation[] {
	return records.map((o) => ({
		demand: o.physicalDemand,
		hours: o.hours,
		drainedFraction: o.bodyDrain / 10,
	}));
}

/**
 * Each day's earliest INFORMATIVE 🪫 row for one reservoir — what the α fits
 * read, per reservoir (MATH.md §8.7).
 *
 * The law assumes the rated session started on a FULL reservoir; a mid-day
 * session did not, so keeping it rates the fit above what the law predicts and
 * biases α̂ upward. The axis is the reservoir and not the day because a session
 * at demand 0 leaves that reservoir full (g = 1, ρ = r′, C_eq = 1, so C(H) = 1),
 * which makes the row after it eligible — a user whose day opens with a walk
 * would otherwise never get a cognitive α̂ at all. A session too light to rate is
 * passed over the same way, but the drain it leaves is carried forward: a day whose
 * first informative row would start a notch down or more gives this reservoir none.
 */
export function keepDayFirstDrainRows(
	records: DrainObservationRecord[],
	toObservations: (records: DrainObservationRecord[]) => DrainObservation[],
): DrainObservationRecord[] {
	const dayFirst = new Map<string, DrainObservationRecord | null>();
	const drainedByDate = new Map<string, number>();

	for (const row of [...records].sort((a, b) => a.createdAt - b.createdAt)) {
		if (dayFirst.has(row.date)) continue;

		const [session] = toObservations([row]);
		const drainedBefore = drainedByDate.get(row.date) ?? 0;

		if (isInformativeDrainObservation(session))
			dayFirst.set(row.date, drainedBefore < DRAIN_RATING_NOTCH ? row : null);

		drainedByDate.set(row.date, expectedDrain(session, drainedBefore));
	}

	return [...dayFirst.values()].filter((row) => row !== null);
}

/** Both reservoirs' pairs feed the ONE shared recovery rate, so this flattens. */
export function toRestObservations(records: RestObservationRecord[]): RestObservation[] {
	return records.flatMap((o) => [
		{
			drainedBefore: o.mindBefore / 10,
			drainedAfter: o.mindAfter / 10,
			hours: o.hours,
		},
		{
			drainedBefore: o.bodyBefore / 10,
			drainedAfter: o.bodyAfter / 10,
			hours: o.hours,
		},
	]);
}

/** The composed params plus the per-fit details (± std, used counts) behind them. */
export interface EnergyCalibration {
	/** `seed` with every successful fit applied — what the planners consume */
	params: EnergyParams;
	recovery: RecoveryRateFit;
	cognitiveDrain: DrainRateFit;
	physicalDrain: DrainRateFit;
}

/**
 * Calibrate energy-model parameters from a user's rest (☕) and drain (🪫) logs.
 *
 * Applies the MATH.md §8.7/§8.9 fit ordering: recovery is fitted FIRST (it is
 * α-free — rest data identifies r·m), then the two drain rates are fitted
 * conditioned on that recovery, which is what makes α identifiable at all. The
 * stored 0–10 ratings are mapped to the fits' [0,1] fractions here, and each drain
 * fit reads one row per day per reservoir (`keepDayFirstDrainRows`). Starts from
 * `seed` (default DEFAULT_ENERGY_PARAMS, the anchor the Burnout Risk metric
 * uses) and overwrites only the parameters whose fit succeeded — everything
 * else is carried through untouched.
 */
export function calibrateEnergyParams(
	rest: RestObservationRecord[],
	drain: DrainObservationRecord[],
	seed: EnergyParams = DEFAULT_ENERGY_PARAMS,
): EnergyCalibration {
	const p = {
		...seed,
	};

	const recovery = fitRecoveryRate(toRestObservations(rest), p.recoveryRate, p);

	if (recovery.fitted) p.recoveryRate = recovery.rate;

	const cognitiveDrain = fitDrainRate(
		toCognitiveDrainObservations(keepDayFirstDrainRows(drain, toCognitiveDrainObservations)),
		p.alphaCog,
		p,
	);

	if (cognitiveDrain.fitted) p.alphaCog = cognitiveDrain.alpha;

	const physicalDrain = fitDrainRate(
		toPhysicalDrainObservations(keepDayFirstDrainRows(drain, toPhysicalDrainObservations)),
		p.alphaPhys,
		p,
	);

	if (physicalDrain.fitted) p.alphaPhys = physicalDrain.alpha;

	return {
		params: p,
		recovery,
		cognitiveDrain,
		physicalDrain,
	};
}

/**
 * One work-start-to-work-start cycle: everything not worked in it recovers at
 * the §8.1 rest law (evening leisure and sleep alike). Why the rows' own
 * `createdAt`s are not read instead, and what the constant costs:
 * MATH.md §8.15.
 */
export const RESERVOIR_CYCLE_HOURS = 24;

/**
 * Overnight reservoir carry-over: seed a day's starting reservoir levels from
 * the previous day's 🪫 drain logs (MATH.md §8.15, which holds the one-day
 * lookback and the anchor). No logs → `params` unchanged, a fresh morning.
 */
export function seedMorningReservoirs(
	params: EnergyParams,
	previousDayDrain: DrainObservationRecord[],
): EnergyParams {
	const worked = previousDayDrain.filter((o) => o.hours > 0);

	if (!worked.length) return params;

	// One block per ROW, keyed by position rather than taskId, so a task rated
	// twice keeps its two sessions' own demands (MATH.md §8.15).
	const blocks: ScheduleBlock[] = worked.map((o, i) => ({
		taskId: i,
		hours: o.hours,
	}));

	const workedHours = worked.reduce((sum, o) => sum + o.hours, 0);
	const gap = RESERVOIR_CYCLE_HOURS - workedHours;

	if (gap > 0)
		blocks.push({
			taskId: null,
			hours: gap,
		});

	const { endCog, endPhys } = simulateReservoirs(
		blocks,
		worked.map((o, i) => ({
			id: i,
			cognitiveDemand: o.cognitiveDemand,
			physicalDemand: o.physicalDemand,
		})),
		{
			...params,
			initialCog: 1,
			initialPhys: 1,
		},
	);

	return {
		...params,
		initialCog: endCog,
		initialPhys: endPhys,
	};
}

/** Per reservoir: the pool a fitted α maps to, or `null` when unfitted, out of the map's domain, or above the field's ceiling. */
export interface FittedPools {
	cognitiveHours: number | null;
	physicalHours: number | null;
}

/** Only a fitted α is offered — at the defaults the map returns the constants in other clothes. */
export function offerFittedPools(calibration: EnergyCalibration): FittedPools {
	const offer = (fit: DrainRateFit): number | null => {
		if (!fit.fitted) return null;

		const hours = capacityFromDrainRate(fit.alpha, calibration.params); // MATH.md §8.13

		if (hours === null) return null;

		const rounded = Math.round(hours * 10) / 10;

		// Above the field's range the blur would declare the ceiling, a number the user never gave.
		return rounded > CAPACITY_POOL_MAX_HOURS ? null : rounded;
	};

	return {
		cognitiveHours: offer(calibration.cognitiveDrain),
		physicalHours: offer(calibration.physicalDrain),
	};
}

/** Fewest informative rows a title needs before it can be ranked (MATH.md §8.14). */
export const DRAIN_RANKING_MIN_LOGS = 3;

export interface DrainRankingEnd {
	taskTitle: string;
	/** The title's own fitted α, anchored to the user's global one */
	alpha: number;
}

/** Both ends or neither — a ranking of one title has no ends (MATH.md §8.14). */
export interface DrainRankingPair {
	most: DrainRankingEnd;
	least: DrainRankingEnd;
}

export interface DrainRanking {
	cognitive: DrainRankingPair | null;
	physical: DrainRankingPair | null;
}

/**
 * Which task title drains each reservoir fastest per hour of its own declared
 * demand, and which slowest, over the rows in [`rangeStart`, `today`) —
 * MATH.md §8.14, which owns the prior anchor and the three gates; the rows it
 * fits are the α fits' own (`keepDayFirstDrainRows`). `params` supplies both the
 * recovery constants the fit
 * conditions on and the global α̂ each title's fit is anchored to, so it must be
 * the user's CALIBRATED params and not the defaults.
 */
export function rankDrainByTask(
	drain: DrainObservationRecord[],
	rangeStart: string,
	today: string,
	params: EnergyParams,
): DrainRanking {
	const { counted } = applyCausalWindow(drain, today);
	const windowed = counted.filter((row) => row.date >= rangeStart);

	return {
		cognitive: rankReservoir(windowed, toCognitiveDrainObservations, params.alphaCog, params),
		physical: rankReservoir(windowed, toPhysicalDrainObservations, params.alphaPhys, params),
	};
}

/** One reservoir's ends, or nothing if §8.14's three gates do not all pass. */
function rankReservoir(
	windowed: DrainObservationRecord[],
	toObservations: (records: DrainObservationRecord[]) => DrainObservation[],
	anchorAlpha: number,
	params: EnergyParams,
): DrainRankingPair | null {
	// The day's row is picked before the titles are split, never inside one: a
	// per-title day-first row is not the rule (§8.7). The title comes frozen off
	// the record, each day's instance of a routine task carrying a fresh `taskId`.
	const byTitle = new Map<string, DrainObservationRecord[]>();

	for (const row of keepDayFirstDrainRows(windowed, toObservations)) {
		const held = byTitle.get(row.taskTitle);

		if (held) held.push(row);
		else byTitle.set(row.taskTitle, [row]);
	}

	const fits: { taskTitle: string; fit: DrainRateFit }[] = [];

	for (const [taskTitle, records] of byTitle) {
		const fit = fitDrainRate(toObservations(records), anchorAlpha, params);

		if (fit.fitted && fit.usedCount >= DRAIN_RANKING_MIN_LOGS)
			fits.push({
				taskTitle,
				fit,
			});
	}

	if (fits.length < 2) return null;

	const most = fits.reduce((a, b) => (b.fit.alpha > a.fit.alpha ? b : a));
	const least = fits.reduce((a, b) => (b.fit.alpha < a.fit.alpha ? b : a));

	// §8.7 leaves the std optional for a fit that did not converge. Narrowing it
	// here fails the gate closed rather than reading its absence as certainty.
	if (most.fit.alphaStd === undefined || least.fit.alphaStd === undefined) return null;

	// The ends are the extremes of every qualifying title, so the gap that counts
	// as separation grows with the pairs they were picked from (MATH.md §8.14).
	const pairCount = (fits.length * (fits.length - 1)) / 2;
	const gapStd = Math.hypot(most.fit.alphaStd, least.fit.alphaStd);
	const requiredGap = gapStd * Math.sqrt(2 * (1 + Math.log(pairCount)));

	if (most.fit.alpha - least.fit.alpha <= requiredGap) return null;

	return {
		most: {
			taskTitle: most.taskTitle,
			alpha: most.fit.alpha,
		},
		least: {
			taskTitle: least.taskTitle,
			alpha: least.fit.alpha,
		},
	};
}
