/**
 * How often §8.14 prints a most and a least draining title when no title differs,
 * against the number of titles the two ends are picked from. `pairs` is the app's
 * own `rankDrainByTask`, whose required gap grows with that number; `sum` is the
 * rejected gate, the plain sum of the two ends' stds, which never reads it.
 *
 * THE GENERATOR: one session a day from full, the titles taking turns, each title
 * at one slider-notch demand, hours on the 45-minute lattice, ratings from §8.7's
 * own law noised at `DRAIN_NOISE_PRIOR_STD` and stored on the 0–10 notches. The
 * anchor is the whole log's own α̂, as in the app. The middle block is a rater who
 * never answers 0. Rows are what is logged: §8.7's notch line then drops the light
 * ones, and a title left under `DRAIN_RANKING_MIN_LOGS` is not ranked. 400 seeds a
 * cell, no log past a year.
 *
 * Figures below are read off this file's own run (2026-12-23); the run prints
 * every one of them. Share of seeds that print a pair:
 *
 *                 no title differs    same, never a 0    one 1.5×, one 0.5×
 *     titles×rows    sum   pairs         sum   pairs         sum   pairs
 *      2 ×   3     5.8%    5.0%        4.3%    3.8%       21.0%   20.5%
 *      2 ×  10    10.3%    9.0%       12.8%   11.0%       48.0%   47.0%
 *      2 ×  30    10.5%    9.8%       17.3%   16.0%       63.5%   63.0%
 *      2 × 100    14.5%   13.3%       31.8%   31.5%       63.8%   63.8%
 *      4 ×   3    21.5%    6.8%       19.5%    5.0%       41.3%   20.3%
 *      4 ×  10    33.8%    6.5%       36.8%    5.3%       72.8%   51.0%
 *      4 ×  30    34.5%    8.8%       57.5%   22.5%       88.0%   78.8%
 *      4 ×  90    41.5%   13.0%       75.0%   59.8%       92.5%   90.8%
 *      8 ×   3    56.5%    2.5%       49.8%    2.0%       69.5%   13.5%
 *      8 ×  10    61.8%    4.0%       68.8%    3.3%       86.0%   32.3%
 *      8 ×  45    68.5%    6.3%       93.5%   28.0%       96.8%   78.5%
 *     12 ×   3    72.8%    2.3%       68.5%    1.5%       80.0%    7.5%
 *     12 ×  10    76.5%    2.0%       82.3%    3.0%       93.0%   28.3%
 *     12 ×  30    84.5%    3.8%       99.0%    9.8%       96.3%   59.0%
 *
 * **A gate that never reads the title count ends up printing a pair whatever the
 * truth is.** Every pair in the first two blocks is false. With no title different
 * `sum` prints one on 84.5% of twelve-title logs at 30 rows a title, and `pairs` on
 * 3.8%.
 *
 * **The price is real pairs withheld.** The run prints beside each share how often
 * the pair names both true ends. That falls from 39.3% to 30.0% at 4 × 10 and from
 * 22.3% to 11.3% at 12 × 10.
 *
 * **What the gate cannot price is a rater who never answers 0.** Their sessions
 * just over the notch line read high and more rows tighten σ̂ around that, so the
 * false pairs climb with the log: 5.0%, 5.3%, 22.5% and 59.8% on four titles at 3,
 * 10, 30 and 90 rows. A rater who uses the whole scale reads 13.0% at 4 × 90.
 *
 * WHAT WOULD FALSIFY WHAT. `pairs` rising with the title count past seed noise
 * would mean the multiplier grows too slowly. The assertion holds the other side:
 * `pairs` never prints a pair `sum` withholds.
 *
 * A probe, not a test. The figures move with §8.7's λ, σ₀, notch line and fit
 * bounds, with `DEFAULT_ENERGY_PARAMS` and `DRAIN_RANKING_MIN_LOGS`, and the
 * reading is a perfect-model one: the generator's law is the fit's own.
 *
 * Usage: npm run probe -- scripts/drain-ranking-null.probe.ts
 */

import { describe, expect, it } from 'vitest';
import {
	calibrateEnergyParams,
	DRAIN_RANKING_MIN_LOGS,
	rankDrainByTask,
	toCognitiveDrainObservations,
} from '#lib/business/model/energy-calibration.ts';
import {
	DEFAULT_ENERGY_PARAMS,
	DRAIN_NOISE_PRIOR_STD,
	fitDrainRate,
	predictDrainAfterSession,
	type EnergyParams,
} from '#lib/business/model/zenith-energy.ts';
import type { DrainObservationRecord } from '#lib/data/type/index.ts';

const SEEDS = 400;

/** Titles and rows a title, no log past the year the page can show. */
const LOGS = [
	[2, 3],
	[2, 10],
	[2, 30],
	[2, 100],
	[4, 3],
	[4, 10],
	[4, 30],
	[4, 90],
	[8, 3],
	[8, 10],
	[8, 45],
	[12, 3],
	[12, 10],
	[12, 30],
];

const FASTEST_TITLE = 't0';
const SLOWEST_TITLE = 't1';
const RANGE_START = '2025-01-01';
const RANGE_END = '2027-01-01';

interface Arm {
	label: string;
	/** A title's true α over the user's */
	multiplierOf: (title: number) => number;
	/** The least this rater answers */
	lowestRating: number;
}

const ARMS: Arm[] = [
	{
		label: 'no title differs',
		multiplierOf: () => 1,
		lowestRating: 0,
	},
	{
		label: 'no title differs, never a 0',
		multiplierOf: () => 1,
		lowestRating: 1,
	},
	{
		label: 'one title at 1.5×, one at 0.5×',
		multiplierOf: (title) => (title === 0 ? 1.5 : title === 1 ? 0.5 : 1),
		lowestRating: 0,
	},
];

function mulberry32(seed: number): () => number {
	let a = seed;

	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function gaussian(random: () => number): number {
	return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

const isoDate = (day: number): string =>
	new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10);

/** One session a day from full, the titles taking turns: every row is its day's first. */
function synthesize(
	seed: number,
	titleCount: number,
	rowsPerTitle: number,
	{ multiplierOf, lowestRating }: Arm,
): DrainObservationRecord[] {
	const random = mulberry32(seed);

	const demands = Array.from(
		{
			length: titleCount,
		},
		() => (1 + Math.floor(random() * 10)) / 10,
	);

	return Array.from(
		{
			length: titleCount * rowsPerTitle,
		},
		(_, day) => {
			const title = day % titleCount;
			const demand = demands[title];
			const hours = 0.75 * (1 + Math.floor(random() * 4));

			const drained =
				predictDrainAfterSession(
					{
						demand,
						hours,
					},
					DEFAULT_ENERGY_PARAMS.alphaCog * multiplierOf(title),
					DEFAULT_ENERGY_PARAMS,
				) +
				DRAIN_NOISE_PRIOR_STD * gaussian(random);

			return {
				date: isoDate(day),
				taskId: day,
				taskTitle: `t${title}`,
				hours,
				cognitiveDemand: demand,
				physicalDemand: 0,
				mindDrain: Math.max(lowestRating, Math.min(10, Math.round(drained * 10))),
				bodyDrain: 0,
				createdAt: day,
			};
		},
	);
}

interface Ends {
	most: string;
	least: string;
}

/** The same two ends under the plain sum of their stds, a gate that never reads K. */
function rankBySum(rows: DrainObservationRecord[], anchorAlpha: number): Ends | null {
	const fits = [...new Set(rows.map((row) => row.taskTitle))]
		.map((title) => ({
			title,
			fit: fitDrainRate(
				toCognitiveDrainObservations(rows.filter((row) => row.taskTitle === title)),
				anchorAlpha,
				DEFAULT_ENERGY_PARAMS,
			),
		}))
		.filter(({ fit }) => fit.usedCount >= DRAIN_RANKING_MIN_LOGS)
		.sort((a, b) => a.fit.alpha - b.fit.alpha);

	if (fits.length < 2) return null;

	const least = fits[0];
	const most = fits[fits.length - 1];

	if (most.fit.alpha - least.fit.alpha <= most.fit.alphaStd! + least.fit.alphaStd!) return null;

	return {
		most: most.title,
		least: least.title,
	};
}

/** The app's own ranking, reduced to the two names it prints. */
function rankByPairs(rows: DrainObservationRecord[], params: EnergyParams): Ends | null {
	const pair = rankDrainByTask(rows, RANGE_START, RANGE_END, params).cognitive;

	return (
		pair && {
			most: pair.most.taskTitle,
			least: pair.least.taskTitle,
		}
	);
}

/** Printed / both-ends-right shares of the seeds. */
function readGate(ends: (Ends | null)[]): string {
	const percent = (count: number) => `${((100 * count) / SEEDS).toFixed(1)}%`.padStart(6);
	const right = ends.filter((pair) => pair?.most === FASTEST_TITLE && pair.least === SLOWEST_TITLE);

	return `${percent(ends.filter(Boolean).length)} /${percent(right.length)}`;
}

describe('§8.14’s separation gate against the number of titles it picks from', () => {
	it('prints how often a pair is printed when no title differs, and when two do', () => {
		for (const arm of ARMS) {
			console.log(`[§8.14] ${arm.label}: titles × rows, printed / both ends right`);

			for (const [titleCount, rowsPerTitle] of LOGS) {
				const seeds = Array.from(
					{
						length: SEEDS,
					},
					(_, seed) => {
						const rows = synthesize(
							seed * 7919 + titleCount * 101 + rowsPerTitle,
							titleCount,
							rowsPerTitle,
							arm,
						);

						const { params } = calibrateEnergyParams([], rows);

						return {
							sum: rankBySum(rows, params.alphaCog),
							pairs: rankByPairs(rows, params),
						};
					},
				);

				console.log(
					`  ${String(titleCount).padStart(2)} × ${String(rowsPerTitle).padStart(3)}   ` +
						`sum ${readGate(seeds.map(({ sum }) => sum))}   ` +
						`pairs ${readGate(seeds.map(({ pairs }) => pairs))}`,
				);

				// √2·√(a² + b²) ≥ a + b, so the pair gate can only withhold.
				expect(seeds.filter(({ sum, pairs }) => pairs && !sum)).toHaveLength(0);
			}
		}
	});
});
