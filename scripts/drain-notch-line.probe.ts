/**
 * What §8.7's notch line buys the α fit, against four ways of doing without it.
 * `shipped` is the app's own `keepDayFirstDrainRows` and `fitDrainRate`. Three arms
 * read each day's first row whatever it weighs: `every row` fits them all; `line
 * after` drops the light ones once the day is spent on them; `floor model` keeps
 * them all and predicts the MEAN of a rating that cannot go under 0, with σ₀ taken
 * as known. `reach past any` reads the day's first row over the line however many
 * light ones came before it, where shipped gives the day up once the drain they
 * leave stands at a notch.
 *
 * THE GENERATOR: the day's first session from full and each later one on the level
 * the last left after a break, ratings from §8.7's own law, noised and stored on
 * the 0–10 notches. Four users work one to three sessions a day, 0.25–2 h apart:
 * light ones only (demand 0.1–0.2, up to half an hour), one heavy session in five,
 * half desk work, all desk work. The fifth works three to six, 0.05–0.25 h apart,
 * seven in ten of them quarter-hour blocks at demand 0.6–1 and the rest longer.
 * Three raters: the same noise at every drain, noise that fades to nothing at a
 * drain of 0, and that second one who never answers 0. True α 0.2, 0.35 and 0.6
 * against a default of 0.35, over 20, 60 and 250 days, 120 seeds.
 *
 * Figures below are read off this file's own run (2026-12-23); the run prints
 * every one of them.
 *
 * READING 1 — any ordinary session in the log and the line is worth having. Over
 * the middle three users shipped's rms error is under `every row`'s in 26, 21 and
 * 27 of 27 cells per rater and over it in none. One heavy session in five, the same
 * noise, α 0.35 and 250 days: median error +0.050 with every row, +0.016 shipped.
 *
 * READING 2 — a log of nothing but light sessions says nothing, and shipped says
 * the default. With the same noise `every row` reads α 0.35 there as +0.150, +0.335
 * and +0.650 too high at 20, 60 and 250 days, so more logging makes it worse. The
 * default is not free: at α 0.60 it is 0.250 low at every length, and with noise
 * that fades to 0 `every row` is the closer one in 6 of 9 cells.
 *
 * READING 3 — a light row should not spend the day. Over the middle three users
 * shipped is under `line after` in 22, 22 and 19 of 27 cells and over it in none,
 * though the row it reads instead did not quite start from full.
 *
 * READING 4 — but light rows add up. For the short-blocks user `reach past any`
 * reads α 0.35 as +0.071 too high at 250 days and the same noise, and shipped,
 * which stops once they leave a notch, as +0.035. Shipped's rms is under it in 8,
 * 8 and 9 of 9 cells there and level with it on every other user. What is left is
 * that notch, and it is the price of reading 3: on this user `line after` is the
 * closer one in 4, 4 and 7 of 9 cells, and `every row` in all 9 when the noise
 * fades to 0.
 *
 * READING 5 — modelling the floor needs the rater. Handed the generator's own noise,
 * `floor model` still has the larger rms in 21 of 27 cells over the middle three
 * users, and in 25 when the noise fades to 0; for the rater who never answers 0 it
 * is over in 16 and under in 9. On light sessions only and noise that fades to 0 it
 * reads α 0.35 as 0.300 too low at 250 days, against the bottom of its range.
 *
 * READING 6 — what the line leaves. A rater who never answers 0 is still read
 * high: +0.043 at α 0.35 with one heavy session in five over 250 days, against
 * +0.100 with every row.
 *
 * WHAT WOULD FALSIFY WHAT. `every row` under shipped on a user who has ordinary
 * sessions would mean the light rows carry something. `line after` under shipped
 * would mean the later row's worn start costs more than the row is worth, which is
 * what the short-blocks user shows and the middle three do not. The self-check holds
 * the grid the two unfiltered arms are fitted on to the shipped fit's own answer.
 *
 * A probe, not a test, and a perfect-model one: the generator's law is the fit's.
 * The figures move with λ, σ₀, the fit bounds, `DRAIN_RATING_NOTCH` and
 * `DEFAULT_ENERGY_PARAMS`.
 *
 * Usage: npm run probe -- scripts/drain-notch-line.probe.ts
 */

import { describe, expect, it } from 'vitest';
import {
	keepDayFirstDrainRows,
	toCognitiveDrainObservations,
} from '#lib/business/model/energy-calibration.ts';
import {
	DEFAULT_ENERGY_PARAMS,
	DRAIN_NOISE_PRIOR_STD,
	DRAIN_PRIOR_STRENGTH,
	DRAIN_RATING_NOTCH,
	fitDrainRate,
	isInformativeDrainObservation,
	predictDrainAfterSession,
	simulateReservoirs,
	type DrainObservation,
} from '#lib/business/model/zenith-energy.ts';
import { ALPHA_FIT_MAX, ALPHA_FIT_MIN } from '#lib/business/utils/energy-fit-bounds.ts';
import type { DrainObservationRecord } from '#lib/data/type/index.ts';

const SEEDS = 120;
const TRUTHS = [0.2, 0.35, 0.6];
const DAYS = [20, 60, 250];
const PRIOR = DEFAULT_ENERGY_PARAMS.alphaCog;
/** Two arms' RMSEs closer than this are read as the same. */
const TIE = 0.002;

type Random = () => number;

interface Session {
	demand: number;
	hours: number;
}

function mulberry32(seed: number): Random {
	let a = seed;

	return () => {
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function gaussian(random: Random): number {
	return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

/** A whole number of `step`s from `from` to `to`, both ends drawn. */
function pick(random: Random, from: number, to: number, step: number): number {
	const count = Math.round((to - from) / step) + 1;

	return Math.round((from + step * Math.floor(random() * count)) * 100) / 100;
}

const light = (random: Random): Session => ({
	demand: pick(random, 0.1, 0.2, 0.1),
	hours: pick(random, 0.25, 0.5, 0.25),
});

const heavy = (random: Random): Session => ({
	demand: pick(random, 0.5, 0.9, 0.1),
	hours: pick(random, 0.75, 1.5, 0.25),
});

const desk = (random: Random): Session => ({
	demand: pick(random, 0.4, 0.8, 0.1),
	hours: pick(random, 0.25, 2.5, 0.25),
});

const block = (random: Random): Session => ({
	demand: pick(random, 0.6, 1, 0.1),
	hours: 0.25,
});

interface User {
	draw: (random: Random) => Session;
	/** Fewest and most sessions a day */
	sessions: [number, number];
	/** Shortest and longest break, and the step it is drawn on */
	rest: [number, number, number];
}

const spaced = (draw: User['draw']): User => ({
	draw,
	sessions: [1, 3],
	rest: [0.25, 2, 0.25],
});

const USERS: Record<string, User> = {
	'all light': spaced(light),
	'1 in 5 heavy': spaced((random) => (random() < 0.2 ? heavy(random) : light(random))),
	'half desk': spaced((random) => (random() < 0.5 ? desk(random) : light(random))),
	'all desk': spaced(desk),
	'short blocks': {
		draw: (random) => (random() < 0.3 ? heavy(random) : block(random)),
		sessions: [3, 6],
		rest: [0.05, 0.25, 0.05],
	},
};

const fadingNoise = (drained: number, random: Random): number =>
	DRAIN_NOISE_PRIOR_STD * Math.min(1, drained / DRAIN_NOISE_PRIOR_STD) * gaussian(random);

/** The 0–10 answer a felt drain becomes, before rounding. */
const RATERS: Record<string, (drained: number, random: Random) => number> = {
	'same noise': (drained, random) => drained + DRAIN_NOISE_PRIOR_STD * gaussian(random),
	'fades to 0': (drained, random) => drained + fadingNoise(drained, random),
	'never a 0': (drained, random) =>
		Math.max(DRAIN_RATING_NOTCH, drained + fadingNoise(drained, random)),
};

/** The day's first session from full, each later one on the level the last left. */
function synthesize(
	random: Random,
	days: number,
	alpha: number,
	{ draw, sessions: [fewest, most], rest }: User,
	rate: (drained: number, random: Random) => number,
): DrainObservationRecord[] {
	const params = {
		...DEFAULT_ENERGY_PARAMS,
		alphaCog: alpha,
	};

	const levelAfter = (taskId: number | null, { demand, hours }: Session, from: number): number =>
		simulateReservoirs(
			[
				{
					taskId,
					hours,
				},
			],
			[
				{
					id: 1,
					cognitiveDemand: demand,
					physicalDemand: 0,
				},
			],
			{
				...params,
				initialCog: from,
			},
		).endCog;

	return Array.from(
		{
			length: days,
		},
		(_, day) => {
			let level = 1;

			return Array.from(
				{
					length: fewest + Math.floor(random() * (most - fewest + 1)),
				},
				(_, index) => {
					if (index > 0)
						level = levelAfter(
							null,
							{
								demand: 0,
								hours: pick(random, ...rest),
							},
							level,
						);

					const session = draw(random);
					level = levelAfter(1, session, level);

					return {
						date: String(day).padStart(4, '0'),
						taskId: 1,
						taskTitle: 'session',
						hours: session.hours,
						cognitiveDemand: session.demand,
						physicalDemand: 0,
						mindDrain: Math.max(0, Math.min(10, Math.round(10 * rate(1 - level, random)))),
						bodyDrain: 0,
						createdAt: 10 * day + index,
					};
				},
			);
		},
	).flat();
}

// ================== The arms no shipped code computes ==================

const GRID = Array.from(
	{
		length: 391,
	},
	(_, i) => ALPHA_FIT_MIN + (i * (ALPHA_FIT_MAX - ALPHA_FIT_MIN)) / 390,
);

const predictions = new Map<string, number[]>();

/** The law over the whole α grid, once per distinct session. */
function predictionsFor({ demand, hours }: Session): number[] {
	const key = `${demand}|${hours}`;

	const held =
		predictions.get(key) ??
		GRID.map((alpha) =>
			predictDrainAfterSession(
				{
					demand,
					hours,
				},
				alpha,
				DEFAULT_ENERGY_PARAMS,
			),
		);

	predictions.set(key, held);

	return held;
}

/** `fitDrainRate`'s objective over every row it is handed, on a grid. */
function fitEveryRow(
	rows: DrainObservation[],
	expectedRating: (drained: number) => number,
): number {
	let best = PRIOR;
	let lowest = Infinity;

	const cells = rows.map((row) => ({
		rating: row.drainedFraction,
		predicted: predictionsFor(row),
	}));

	for (const [i, alpha] of GRID.entries()) {
		let objective = DRAIN_PRIOR_STRENGTH * (alpha - PRIOR) ** 2;

		for (const { rating, predicted } of cells)
			objective += (rating - expectedRating(predicted[i])) ** 2;

		if (objective < lowest) {
			lowest = objective;
			best = alpha;
		}
	}

	return best;
}

/** Φ, Abramowitz & Stegun 26.2.17: absolute error under 7.5e-8. */
function normalBelow(z: number): number {
	const t = 1 / (1 + 0.2316419 * Math.abs(z));

	const tail =
		(Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) *
		t *
		(0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));

	return z > 0 ? 1 - tail : tail;
}

/** Mean of a rating at `drained` ± σ₀ once it cannot go under 0. */
const flooredRating = (drained: number): number => {
	const z = drained / DRAIN_NOISE_PRIOR_STD;

	return (
		drained * normalBelow(z) +
		(DRAIN_NOISE_PRIOR_STD * Math.exp((-z * z) / 2)) / Math.sqrt(2 * Math.PI)
	);
};

const fitShipped = (rows: DrainObservation[]): number =>
	fitDrainRate(rows, PRIOR, DEFAULT_ENERGY_PARAMS).alpha;

/** Each day's first row whatever it weighs. */
const firstOfDay = (records: DrainObservationRecord[]): DrainObservationRecord[] =>
	records.filter((record, i) => record.date !== records[i - 1]?.date);

const ARMS: Record<string, (records: DrainObservationRecord[]) => number> = {
	shipped: (records) =>
		fitShipped(
			toCognitiveDrainObservations(keepDayFirstDrainRows(records, toCognitiveDrainObservations)),
		),
	'every row': (records) =>
		fitEveryRow(toCognitiveDrainObservations(firstOfDay(records)), (drained) => drained),
	'reach past any': (records) =>
		fitShipped(
			toCognitiveDrainObservations(
				firstOfDay(
					records.filter((record) =>
						isInformativeDrainObservation(toCognitiveDrainObservations([record])[0]),
					),
				),
			),
		),
	'line after': (records) => fitShipped(toCognitiveDrainObservations(firstOfDay(records))),
	'floor model': (records) =>
		fitEveryRow(toCognitiveDrainObservations(firstOfDay(records)), flooredRating),
};

interface Cell {
	user: string;
	rater: string;
	errors: Record<string, { median: number; rootMeanSquare: number }>;
}

function readErrors(errors: number[]): Cell['errors'][string] {
	const sorted = [...errors].sort((a, b) => a - b);

	return {
		median: sorted[Math.floor(sorted.length / 2)],
		rootMeanSquare: Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / errors.length),
	};
}

describe('which 🪫 rows the α fit reads, against the bottom of the 0–10 scale', () => {
	it('self-check — the grid fit is the shipped one on the rows both read', () => {
		const random = mulberry32(1);

		const rows = toCognitiveDrainObservations(
			synthesize(random, 60, 0.6, USERS['all desk'], RATERS['same noise']),
		).filter(isInformativeDrainObservation);

		const grid = fitEveryRow(rows, (drained) => drained);

		console.log(`[§8.7] grid ${grid.toFixed(4)} against shipped ${fitShipped(rows).toFixed(4)}`);
		expect(Math.abs(grid - fitShipped(rows))).toBeLessThan(0.003);
	});

	it('reads the error of α̂ under each arm', () => {
		const cells: Cell[] = [];

		const populations = Object.keys(RATERS).flatMap((rater) =>
			Object.keys(USERS).map((user) => ({
				rater,
				user,
			})),
		);

		for (const { rater, user } of populations) {
			console.log(`[§8.7] ${rater}, ${user}: median error / rms, ${Object.keys(ARMS).join(' · ')}`);

			for (const alpha of TRUTHS)
				for (const days of DAYS) {
					const logs = Array.from(
						{
							length: SEEDS,
						},
						(_, seed) =>
							synthesize(mulberry32(seed * 7919 + days), days, alpha, USERS[user], RATERS[rater]),
					);

					const errors = Object.fromEntries(
						Object.entries(ARMS).map(([arm, fit]) => [
							arm,
							readErrors(logs.map((log) => fit(log) - alpha)),
						]),
					);

					cells.push({
						user,
						rater,
						errors,
					});

					console.log(
						`  α ${alpha.toFixed(2)} ${String(days).padStart(3)}d   ${Object.values(errors)
							.map(
								({ median, rootMeanSquare }) =>
									`${median >= 0 ? '+' : ''}${median.toFixed(3)} /${rootMeanSquare.toFixed(3)}`,
							)
							.join('   ')}`,
					);
				}
		}

		for (const alone of ['', 'short blocks', 'all light'])
			for (const rater of Object.keys(RATERS)) {
				const read = cells.filter(
					(cell) =>
						cell.rater === rater &&
						(alone ? cell.user === alone : !['short blocks', 'all light'].includes(cell.user)),
				);

				for (const arm of Object.keys(ARMS).slice(1)) {
					const gaps = read.map(
						({ errors }) => errors.shipped.rootMeanSquare - errors[arm].rootMeanSquare,
					);

					console.log(
						`[§8.7] ${alone || 'the rest'} ${rater}: shipped rms under ${arm} in ` +
							`${gaps.filter((gap) => gap < -TIE).length} of ${gaps.length}, over it in ` +
							`${gaps.filter((gap) => gap > TIE).length}`,
					);
				}
			}

		expect(cells).toHaveLength(135);
	});
});
