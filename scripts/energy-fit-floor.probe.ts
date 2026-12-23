/**
 * Whether α's (§8.7) and r's (§8.9) fits should be withheld below a count of
 * logged days (ROADMAP item 46). A floor of N hands every rating scored on fewer
 * than N fitted days back to the default, so what it is worth is the GAP on
 * exactly those ratings: |observed − default| − |observed − fitted|, positive
 * when the fit was closer, over §5's prequential walk.
 *
 * THE DAYS are `energy-fit-prequential.probe.ts`'s generator: 1–3 chained 🪫
 * sessions and one ☕ pair a day, slider-notch demands, ratings noised at each
 * fit's own σ₀ and quantized, truths drawn at 0×, 0.25×, 0.5×, 1× and 2× the prior
 * width σ₀/√λ about the default and held inside the fit bounds. What differs is
 * the size, 600 users for its 60 on seeds of their own and 17 days for its 40,
 * and the weighting: the mean over users of each user's own mean, with ± its
 * standard error ACROSS users, since one user's ratings on one day share a fit
 * and are not independent draws.
 *
 * THE RULE, written after this file's first runs and so a judgement made with the
 * figures in view: a floor earns its place on a fit only if the gap it withholds
 * is negative beyond two standard errors at 1× the prior width, the model's own
 * population. A loss nearer the default does not earn it, because nothing before
 * the logs a floor withholds says which user is near. Read at 0.25× instead, the
 * same test would earn one on both fits.
 *
 * Figures below are read off this file's own run (2026-12-23); the run prints
 * every one of them.
 *
 *     gap by days fitted    1       2       3       5       9      16
 *     α   0×           -.0118  -.0115  -.0100  -.0087  -.0039  -.0054
 *         0.25×        -.0081  -.0076  -.0047  -.0037  -.0004  -.0036
 *         0.5×         +.0010  +.0014  +.0058  +.0089  +.0117  +.0048
 *         1×           +.0184  +.0214  +.0285  +.0323  +.0350  +.0324
 *         2×           +.0375  +.0452  +.0567  +.0619  +.0679  +.0612
 *     r   0×           -.0265  -.0115  -.0135  -.0060  -.0047  -.0043
 *         0.25×        -.0143  -.0012  -.0060  +.0031  +.0046  +.0021
 *         0.5×         +.0087  +.0220  +.0156  +.0216  +.0270  +.0228
 *         1×           +.0307  +.0437  +.0388  +.0434  +.0526  +.0478
 *         2×           +.0490  +.0620  +.0582  +.0617  +.0735  +.0693
 *
 * The ± runs 0.0008 to 0.0089 for α and 0.0011 to 0.0053 for r. A day is one that
 * gave the fit a row, so §8.7's notch line leaves few users 16 of them for α, and
 * that column is its widest.
 *
 * **No floor, on either fit.** At 1× the FIRST day already pays, α by
 * +0.0184 ± 0.0020 and r by +0.0307 ± 0.0050. At 0.5× it costs nothing the run
 * can see (+0.0010 ± 0.0016, +0.0087 ± 0.0044).
 *
 * **What a floor would save is a user close to the default.** At 0.25× the first
 * day costs α 0.0081 ± 0.0014 and r 0.0143 ± 0.0036, and the loss is inside two
 * standard errors by 9 days on α and 5 on r. Exactly AT the default there is
 * nothing to gain, so the fit only adds the noise it read and no count ends it:
 * −0.0054 ± 0.0022 for α and −0.0043 ± 0.0011 for r at 16 days.
 *
 * **One log cannot size a floor.** It holds a single day at each count, and at
 * 1× the first day's gap varies by ±0.0491 from logger to logger for α and
 * ±0.1219 for r, against the gaps above: the run prints 29 and 63 loggers before
 * the sign clears two standard errors.
 *
 * WHAT WOULD FALSIFY WHAT. A negative first day at 1× would have earned a floor
 * of two; a gap crossing zero later at 1×, a floor at the crossing.
 *
 * A probe, not a test. The figures move with `DEFAULT_ENERGY_PARAMS`, each fit's
 * λ and σ₀ and the fit bounds, and the reading is a perfect-model one: the
 * generator's law is the fit's own, and α is handed the true r.
 *
 * A REAL LOG is read when `FALLOW_BACKUP` names an exported backup, and skipped
 * otherwise. Nobody's log is in the repo, so no figure from one is quoted here.
 * Its α is fitted under the default r, so a log with ☕ pairs is graded on an α̂
 * the app would not hold.
 *
 * Usage: npm run probe -- scripts/energy-fit-floor.probe.ts
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	keepDayFirstDrainRows,
	toCognitiveDrainObservations,
	toPhysicalDrainObservations,
	toRestObservations,
} from '#lib/business/model/energy-calibration.ts';
import {
	DEFAULT_ENERGY_PARAMS,
	DRAIN_NOISE_PRIOR_STD,
	DRAIN_PRIOR_STRENGTH,
	fitDrainRate,
	fitRecoveryRate,
	predictDrainAfterRest,
	predictDrainAfterSession,
	RECOVERY_NOISE_PRIOR_STD,
	RECOVERY_PRIOR_STRENGTH,
	simulateReservoirs,
	type ScheduleBlock,
} from '#lib/business/model/zenith-energy.ts';
import {
	ALPHA_FIT_MAX,
	ALPHA_FIT_MIN,
	RECOVERY_FIT_MAX,
	RECOVERY_FIT_MIN,
} from '#lib/business/utils/energy-fit-bounds.ts';
import type { DrainObservationRecord, RestObservationRecord } from '#lib/data/type/index.ts';

const P = DEFAULT_ENERGY_PARAMS;
const MILLISECONDS_PER_HOUR = 3_600_000;
const BASE_SEED = 0xf1008;
const USERS = 600;
const DAYS = 17;
const SPREADS = [0, 0.25, 0.5, 1, 2];
const FITTED_DAYS = [1, 2, 3, 5, 9, 16];
const FLOORS = [2, 3, 4, 6, 9];

function mulberry32(seed: number): () => number {
	let a = seed;

	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const gaussian = (random: () => number): number =>
	Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

/** A 0–10 rating as the app stores it. */
const notch = (fraction: number): number => Math.max(0, Math.min(10, Math.round(fraction * 10)));

const clamp = (value: number, min: number, max: number): number =>
	Math.min(Math.max(value, min), max);

const mean = (values: number[]): number =>
	values.reduce((sum, value) => sum + value, 0) / values.length;

const standardDeviation = (values: number[]): number => {
	const centre = mean(values);

	return Math.sqrt(mean(values.map((value) => (value - centre) ** 2)));
};

const isoDate = (day: number): string => `2026-09-${String(day + 1).padStart(2, '0')}`;

/** One held-out rating: the logged days its fit had read, and both predictions' errors. */
interface Scored {
	days: number;
	/** |observed − default| − |observed − fitted|: positive when the fit was closer (§5) */
	gap: number;
}

// ================== The two walks, §5's convention ==================

function walkDrain(rows: DrainObservationRecord[], isCognitive: boolean): Scored[] {
	const prior = isCognitive ? P.alphaCog : P.alphaPhys;
	const toObservations = isCognitive ? toCognitiveDrainObservations : toPhysicalDrainObservations;

	return [...new Set(rows.map((row) => row.date))].sort().flatMap((date) => {
		const prefix = keepDayFirstDrainRows(
			rows.filter((row) => row.date < date),
			toObservations,
		);

		const fit = fitDrainRate(toObservations(prefix), prior, P);

		return toObservations(rows.filter((row) => row.date === date))
			.filter(({ demand, hours }) => demand > 0 && hours > 0)
			.map((observation) => {
				const errorAt = (alpha: number) =>
					Math.abs(observation.drainedFraction - predictDrainAfterSession(observation, alpha, P));

				return {
					days: fit.usedCount,
					gap: errorAt(prior) - errorAt(fit.alpha),
				};
			});
	});
}

function walkRest(records: RestObservationRecord[]): Scored[] {
	// Only dates a fit can read, or `index` would count days it never saw.
	const dates = [
		...new Set(
			records
				.filter(({ hours, mindBefore, bodyBefore }) => hours > 0 && mindBefore + bodyBefore > 0)
				.map(({ date }) => date),
		),
	].sort();

	return dates.flatMap((date, index) => {
		const fit = fitRecoveryRate(
			toRestObservations(records.filter((record) => record.date < date)),
			P.recoveryRate,
			P,
		);

		return toRestObservations(records.filter((record) => record.date === date))
			.filter((observation) => observation.drainedBefore > 0 && observation.hours > 0)
			.map((observation) => {
				const errorAt = (rate: number) =>
					Math.abs(observation.drainedAfter - predictDrainAfterRest(observation, rate, P));

				return {
					days: index,
					gap: errorAt(P.recoveryRate) - errorAt(fit.rate),
				};
			});
	});
}

// ================== The population ==================

/** `energy-fit-prequential.probe.ts`'s 🪫 day: 1–3 chained sessions from full reservoirs. */
function synthesizeDrain(
	seed: number,
	alphaCog: number,
	alphaPhys: number,
): DrainObservationRecord[] {
	const random = mulberry32(seed);
	const rows: DrainObservationRecord[] = [];

	for (let day = 0; day < DAYS; day++) {
		const sessions = 1 + Math.floor(random() * 3);
		let hour = 8;
		let cog = 1;
		let phys = 1;

		for (let session = 0; session < sessions; session++) {
			const hours = 0.75 * (1 + Math.floor(random() * 4));
			const cognitiveDemand = (1 + Math.floor(random() * 10)) / 10;
			const physicalDemand = (1 + Math.floor(random() * 10)) / 10;
			const rest = session === 0 ? 0 : 0.25 * (1 + Math.floor(random() * 8));

			const blocks: ScheduleBlock[] = [
				{
					taskId: null,
					hours: rest,
				},
				{
					taskId: 1,
					hours,
				},
			];

			({ endCog: cog, endPhys: phys } = simulateReservoirs(
				blocks.filter((block) => block.hours > 0),
				[
					{
						id: 1,
						cognitiveDemand,
						physicalDemand,
					},
				],
				{
					...P,
					alphaCog,
					alphaPhys,
					initialCog: cog,
					initialPhys: phys,
				},
			));

			hour += rest + hours;

			rows.push({
				date: isoDate(day),
				taskId: 1,
				taskTitle: 't1',
				hours,
				cognitiveDemand,
				physicalDemand,
				mindDrain: notch(1 - cog + DRAIN_NOISE_PRIOR_STD * gaussian(random)),
				bodyDrain: notch(1 - phys + DRAIN_NOISE_PRIOR_STD * gaussian(random)),
				createdAt: (day * 24 + hour) * MILLISECONDS_PER_HOUR,
			});
		}
	}

	return rows;
}

/** One break a day, `energy-fit-prequential.probe.ts`'s. */
function synthesizeRest(seed: number, rate: number): RestObservationRecord[] {
	const random = mulberry32(seed);

	return Array.from(
		{
			length: DAYS,
		},
		(_, day) => {
			const hours = 0.25 * (1 + Math.floor(random() * 8));
			const mindBefore = 1 + Math.floor(random() * 10);
			const bodyBefore = 1 + Math.floor(random() * 10);
			const decay = Math.exp(-rate * P.restRecoveryMultiplier * hours);

			return {
				date: isoDate(day),
				hours,
				mindBefore,
				mindAfter: notch((mindBefore / 10) * decay + RECOVERY_NOISE_PRIOR_STD * gaussian(random)),
				bodyBefore,
				bodyAfter: notch((bodyBefore / 10) * decay + RECOVERY_NOISE_PRIOR_STD * gaussian(random)),
				createdAt: day * 24 * MILLISECONDS_PER_HOUR,
			};
		},
	);
}

/** One walk per user, each truth drawn `spread` prior widths σ₀/√λ about the default. */
const drainUsersAt = (spread: number): Scored[][] =>
	Array.from(
		{
			length: USERS,
		},
		(_, user) => {
			const draw = mulberry32(BASE_SEED + user * 7919);

			const [alphaCog, alphaPhys] = [P.alphaCog, P.alphaPhys].map((prior) =>
				clamp(
					prior +
						spread * (DRAIN_NOISE_PRIOR_STD / Math.sqrt(DRAIN_PRIOR_STRENGTH)) * gaussian(draw),
					ALPHA_FIT_MIN,
					ALPHA_FIT_MAX,
				),
			);

			const rows = synthesizeDrain(BASE_SEED + user * 104_729, alphaCog, alphaPhys);

			return [...walkDrain(rows, true), ...walkDrain(rows, false)];
		},
	);

const restUsersAt = (spread: number): Scored[][] =>
	Array.from(
		{
			length: USERS,
		},
		(_, user) => {
			const width = RECOVERY_NOISE_PRIOR_STD / Math.sqrt(RECOVERY_PRIOR_STRENGTH);

			const rate = clamp(
				P.recoveryRate + spread * width * gaussian(mulberry32(BASE_SEED + user * 7919)),
				RECOVERY_FIT_MIN,
				RECOVERY_FIT_MAX,
			);

			return walkRest(synthesizeRest(BASE_SEED + user * 104_729, rate));
		},
	);

// ================== Readings ==================

/** Mean over users of each user's own mean gap, with the standard error across users. */
function acrossUsers(users: Scored[][], isIn: (scored: Scored) => boolean) {
	const own = users
		.map((scored) => scored.filter(isIn).map(({ gap }) => gap))
		.filter((gaps) => gaps.length > 0)
		.map(mean);

	const spread = standardDeviation(own);

	return {
		gap: mean(own),
		error: spread / Math.sqrt(own.length),
		spread,
	};
}

const signed = (value: number): string => `${value >= 0 ? '+' : ''}${value.toFixed(4)}`;

function printFit(title: string, usersAt: (spread: number) => Scored[][]): void {
	for (const spread of SPREADS) {
		const users = usersAt(spread);

		console.log(`${title}, truths ${spread}× the prior width from the default`);

		for (const day of FITTED_DAYS) {
			const { gap, error, spread: loggerSpread } = acrossUsers(users, (s) => s.days === day);
			// Loggers whose mean would clear two standard errors at this gap and spread.
			const loggers = Math.ceil(((2 * loggerSpread) / gap) ** 2);

			console.log(
				`    ${String(day).padStart(2)} days fitted: gap ${signed(gap)} ± ${error.toFixed(4)}` +
					`   one logger reads it ± ${loggerSpread.toFixed(4)}, ${loggers} loggers to tell its sign`,
			);
		}
	}
}

describe('a scored-observation floor under the α and r fits (ROADMAP item 46)', () => {
	it('self-check — an unfitted day scores no gap', () => {
		const unfitted = drainUsersAt(1)
			.flat()
			.filter(({ days }) => days === 0);

		expect(unfitted.length).toBeGreaterThan(0);
		expect(unfitted.every(({ gap }) => gap === 0)).toBe(true);
	});

	it('α — what each fitted day is worth to the ratings a floor would withhold it from', () => {
		printFit('[§8.7] α', drainUsersAt);
	});

	it('r — the same, off one ☕ pair a day', () => {
		printFit('[§8.9] r', restUsersAt);
	});

	it.runIf(process.env.FALLOW_BACKUP)(
		'a real log — the same gap, and where a floor leaves it',
		() => {
			const { stores } = JSON.parse(readFileSync(process.env.FALLOW_BACKUP!, 'utf8')) as {
				stores: {
					drainObservations: DrainObservationRecord[];
					restObservations: RestObservationRecord[];
				};
			};

			const firstDate = stores.drainObservations.map(({ date }) => date).sort()[0];
			const laterRows = stores.drainObservations.filter(({ date }) => date !== firstDate);

			const readings: [string, Scored[]][] = [
				['mind α', walkDrain(stores.drainObservations, true)],
				['mind α, first day dropped', walkDrain(laterRows, true)],
				['body α', walkDrain(stores.drainObservations, false)],
				['r', walkRest(stores.restObservations)],
			];

			for (const [title, walked] of readings) {
				const fitted = walked.filter(({ days }) => days > 0);

				if (fitted.length === 0) {
					console.log(`[real] ${title}: nothing scorable`);
					continue;
				}

				console.log(
					`[real] ${title}: gap ${signed(mean(fitted.map(({ gap }) => gap)))} over ${fitted.length} ratings;${FLOORS.map(
						(floor) => {
							const kept = fitted.filter(({ days }) => days >= floor);

							return kept.length
								? ` ≥${floor} days ${signed(mean(kept.map(({ gap }) => gap)))}`
								: '';
						},
					).join('')}`,
				);
			}
		},
	);
});
