import { describe, expect, it } from 'vitest';
import {
	CAPACITY_MAP_POLE_MARGIN,
	capacityFromDrainRate,
	DEFAULT_ENERGY_PARAMS,
	DEFAULT_STEP_HOURS,
	evaluateSchedule,
	fitDrainRate,
	isInformativeDrainObservation,
	fitRecoveryRate,
	fitStoppingValue,
	normalizeSchedule,
	optimizeSchedule,
	sampleTrajectory,
	simulateReservoirs,
	STOP_INVERSION_MARGIN,
	suggestBudgetCurve,
	adviseStop,
	stopBracket,
	stopIndifferencePoint,
	type DrainObservation,
	type ScheduleBlock,
	type StopAdvice,
	type EnergyTaskInput,
	type RestObservation,
	type StopObservation,
} from '#lib/business/model/zenith-energy.ts';
import {
	calculateFlowStateTime,
	calculateTaskParams,
	findOptimalSingleTaskTime,
	mapEffort,
	mapEnjoyability,
	productivity,
} from '#lib/business/model/zenith.ts';
import { ALPHA_FIT_MAX, ALPHA_FIT_MIN } from '#lib/business/utils/energy-fit-bounds.ts';

const MS_PER_HOUR = 3_600_000;
/** An arbitrary fixed wall clock: the day's breaks are DELTAS between moments. */
const LOG_ORIGIN = Date.parse('2026-08-19T08:00:00.000Z');

function makeTask(
	id: number,
	title: string,
	difficulty: number,
	enjoyment: number,
	cognitiveDemand: number,
	physicalDemand: number,
): EnergyTaskInput {
	return {
		id,
		title,
		difficulty,
		enjoyment,
		cognitiveDemand,
		physicalDemand,
	};
}

/**
 * The 2026-07-14 probe day (boxing / guitar / reading), declared ONCE.
 *
 * As the three integer sliders reach it. Boxing was always reachable (sliders 2
 * mental / 10 physical: difficulty min(10, 10 + 0.3·2) = 10, demands 0.2/1.0).
 * The other two were not, and the DIFFICULTIES are what this day's findings are
 * stated in — the canonical amplitudes 10.4 / 6.67 / 4.60 the tests below
 * reconstruct — so the difficulties are held and the secondary demands move:
 * guitar 0.4/0.3 → 0.6/0.0 (sliders 6/0) and reading 0.5/0.05 → 0.4/0.0
 * (sliders 4/0). physicalDemand 0.05 had no slider at all: the demands are
 * slider/10.
 *
 * Four describe blocks below declared their own copy of the pre-slider triple
 * until 2026-08-21, which is how §8.10's fixture drifted from the rest of the
 * file for two days (ROADMAP M44). One declaration is the guard: there is no
 * longer a second place for it to drift from.
 */
const PROBE_DAY = [
	makeTask(1, 'boxing', 10, 10, 0.2, 1.0),
	makeTask(2, 'guitar', 6, 9, 0.6, 0),
	makeTask(3, 'reading', 4, 7, 0.4, 0),
];

/**
 * The day that ran out of clock, declared ONCE because both stop readings below
 * read it: 3 h worked in two sessions 6 h apart, so an 8 h window holds a 9 h
 * logged span, and one task is still open. Its WORKED hours leave room for six
 * more steps; its own log moments leave room for none.
 */
const OVERRUN_DAY: StopObservation = {
	tasks: [makeTask(1, 'deep work', 7, 6, 0.8, 0.2)],
	windowHours: 8,
	workedHours: [
		{
			taskId: 1,
			hours: 1.5,
			endedAt: LOG_ORIGIN + 1.5 * MS_PER_HOUR,
		},
		{
			taskId: 1,
			hours: 1.5,
			endedAt: LOG_ORIGIN + 9 * MS_PER_HOUR,
		},
	],
	openTaskIds: new Set([1]),
};

describe('Zenith Energy Model', () => {
	describe('normalizeSchedule', () => {
		it('merges adjacent same-task blocks into one session', () => {
			const merged = normalizeSchedule(
				[
					{
						taskId: 1,
						hours: 1,
					},
					{
						taskId: 1,
						hours: 1,
					},
				],
				8,
			);

			expect(merged).toEqual([
				{
					taskId: 1,
					hours: 2,
				},
			]);
		});

		it('clips to the window, drops empty blocks and trailing rest', () => {
			const blocks = normalizeSchedule(
				[
					{
						taskId: 1,
						hours: 3,
					},
					{
						taskId: null,
						hours: 0,
					},
					{
						taskId: 2,
						hours: 10,
					},
					{
						taskId: null,
						hours: 2,
					},
				],
				4,
			);

			expect(blocks).toEqual([
				{
					taskId: 1,
					hours: 3,
				},
				{
					taskId: 2,
					hours: 1,
				},
			]);
		});
	});

	describe('evaluateSchedule', () => {
		const tasks = [makeTask(1, 'A', 7, 4, 0.8, 0.1), makeTask(2, 'B', 3, 8, 0.2, 0.7)];

		it('objective decomposes into satiated output + free-time bonus + terminal bonus', () => {
			const ev = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 1.5,
					},
					{
						taskId: null,
						hours: 0.5,
					},
					{
						taskId: 2,
						hours: 2,
					},
				],
				tasks,
				8,
			);

			expect(ev.workHours).toBeCloseTo(3.5, 10);
			expect(ev.leisureHours).toBeCloseTo(4.5, 10);
			expect(ev.objective).toBeCloseTo(ev.satiatedOutput + ev.freeTimeBonus + ev.terminalBonus, 12);

			expect(ev.totalOutput).toBeCloseTo(
				ev.blocks.reduce((sum, b) => sum + b.output, 0),
				12,
			);

			// V(O) ≤ O with equality only at O = 0
			expect(ev.satiatedOutput).toBeLessThan(ev.totalOutput);
			expect(ev.satiatedOutput).toBeGreaterThan(0);
		});

		it('energy reservoirs drain while working and recover while resting', () => {
			const ev = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 2,
					},
					{
						taskId: null,
						hours: 1,
					},
					{
						taskId: 1,
						hours: 0.5,
					},
				],
				tasks,
				8,
			);

			const [work, rest] = ev.blocks;
			expect(work.cogAfter).toBeLessThan(DEFAULT_ENERGY_PARAMS.initialCog);
			expect(rest.cogAfter).toBeGreaterThan(work.cogAfter);
		});

		it('fragmentation is costly: contiguous work far outproduces confetti slicing', () => {
			// Hard and unloved: p₀ sits far under the peak, so every slice restarts
			// low on the climb.
			const deep = [makeTask(1, 'deep', 10, 2, 0.7, 0.1)];

			const contiguous = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 2,
					},
				],
				deep,
				8,
			);

			const confetti: { taskId: number | null; hours: number }[] = [];

			for (let i = 0; i < 8; i++) {
				confetti.push(
					{
						taskId: 1,
						hours: 0.25,
					},
					{
						taskId: null,
						hours: 0.25,
					},
				);
			}

			const sliced = evaluateSchedule(confetti, deep, 8);
			expect(contiguous.totalOutput).toBeGreaterThan(1.5 * sliced.totalOutput);
		});

		it('a merged same-task pair scores exactly like one block (one session)', () => {
			const deep = [makeTask(1, 'deep', 6, 6, 0.7, 0.1)];

			const single = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 2,
					},
				],
				deep,
				8,
			);

			const pair = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 1,
					},
					{
						taskId: 1,
						hours: 1,
					},
				],
				deep,
				8,
			);

			expect(pair.totalOutput).toBeCloseTo(single.totalOutput, 12);
		});

		it('rest-recovery multiplier speeds recovery of an idle reservoir (Xia & Frey Law)', () => {
			const deep = [makeTask(1, 'deep', 8, 5, 0.9, 0.1)];

			// interior rest bracketed by a marker so it is not trailing-dropped
			const sched = [
				{
					taskId: 1,
					hours: 3,
				},
				{
					taskId: null,
					hours: 1,
				},
				{
					taskId: 1,
					hours: 0.01,
				},
			];

			const base = evaluateSchedule(sched, deep, 12, {
				...DEFAULT_ENERGY_PARAMS,
				restRecoveryMultiplier: 1,
			});

			const boosted = evaluateSchedule(sched, deep, 12, {
				...DEFAULT_ENERGY_PARAMS,
				restRecoveryMultiplier: 2,
			});

			expect(boosted.blocks[1].cogAfter).toBeGreaterThan(base.blocks[1].cogAfter);
		});

		it('warm-up carries over across a gap: resuming beats a hard reset (Monk/Trafton)', () => {
			const tasks = [makeTask(1, 'A', 6, 6, 0.7, 0.1), makeTask(2, 'B', 5, 5, 0.3, 0.3)];

			const sched = [
				{
					taskId: 1,
					hours: 1.5,
				},
				{
					taskId: 2,
					hours: 0.25,
				},
				{
					taskId: 1,
					hours: 1.5,
				},
			];

			const reset = evaluateSchedule(sched, tasks, 8, {
				...DEFAULT_ENERGY_PARAMS,
				resumptionTimeConstant: 0,
			});

			const carry = evaluateSchedule(sched, tasks, 8, {
				...DEFAULT_ENERGY_PARAMS,
				resumptionTimeConstant: 0.5,
			});

			expect(carry.blocks[2].output).toBeGreaterThan(reset.blocks[2].output);
		});

		it('warm-up carryover decays with gap length: short break keeps more than long', () => {
			const deep = [makeTask(1, 'A', 6, 6, 0.7, 0.1)];

			const shortGap = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 1.5,
					},
					{
						taskId: null,
						hours: 0.25,
					},
					{
						taskId: 1,
						hours: 1.5,
					},
				],
				deep,
				8,
			);

			const longGap = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 1.5,
					},
					{
						taskId: null,
						hours: 2,
					},
					{
						taskId: 1,
						hours: 1.5,
					},
				],
				deep,
				8,
			);

			expect(shortGap.blocks[2].output).toBeGreaterThan(longGap.blocks[2].output);
		});

		it('§8.2 survival: 84.648% of warm-up survives 5 min away, 1.832% survives 2 h (2026-08-18)', () => {
			// Zero demand makes the output gate C_cog^0·C_phys^0 = 1, so a block's
			// output is a function of session phase alone: a fresh run of length x
			// integrates p over [0, x], and a D-hour run resumed at phase s over
			// [s, s+D] — which is the difference of two fresh runs.
			const phaseOnly = [makeTask(1, 'A', 6, 6, 0, 0)];
			const sEnd = 0.5;
			const resumedHours = 0.1;

			const fresh = (hours: number) =>
				evaluateSchedule(
					[
						{
							taskId: 1,
							hours,
						},
					],
					phaseOnly,
					12,
				).totalOutput;

			/** What the resumed run is worth if `share` of the phase survived. */
			const atShare = (share: number) => fresh(share * sEnd + resumedHours) - fresh(share * sEnd);

			const resumedAfter = (gap: number) =>
				evaluateSchedule(
					[
						{
							taskId: 1,
							hours: sEnd,
						},
						{
							taskId: null,
							hours: gap,
						},
						{
							taskId: 1,
							hours: resumedHours,
						},
					],
					phaseOnly,
					12,
				).blocks[2].output;

			expect(DEFAULT_ENERGY_PARAMS.resumptionTimeConstant).toBe(0.5);
			expect(resumedAfter(5 / 60) / atShare(0.8464817)).toBeCloseTo(1, 5);
			expect(resumedAfter(2) / atShare(0.0183156)).toBeCloseTo(1, 5);
		});

		it('the hump does double duty: at equal worked hours a break below the peak loses and one past it gains (MATH.md §8.2)', () => {
			// Zero demand holds both reservoirs at 1, so only the session phase
			// moves — off the sliders on purpose: this reads the curve, not a day.
			const phaseOnly = [makeTask(1, 'A', 6, 6, 0, 0)];
			const { phi } = calculateTaskParams(phaseOnly[0]);

			const output = (blocks: ScheduleBlock[]) =>
				evaluateSchedule(blocks, phaseOnly, 12).totalOutput;

			const split = (before: number, after: number) =>
				output([
					{
						taskId: 1,
						hours: before,
					},
					{
						taskId: null,
						hours: 0.5,
					},
					{
						taskId: 1,
						hours: after,
					},
				]);

			expect(phi).toBeGreaterThan(1.5);
			expect(phi).toBeLessThan(3);

			expect(split(1.5, 1.5)).toBeLessThan(
				output([
					{
						taskId: 1,
						hours: 3,
					},
				]),
			);

			expect(split(3, 1)).toBeGreaterThan(
				output([
					{
						taskId: 1,
						hours: 4,
					},
				]),
			);
		});

		it('an empty schedule earns only leisure + terminal value', () => {
			const ev = evaluateSchedule([], tasks, 8);
			expect(ev.totalOutput).toBe(0);
			expect(ev.leisureHours).toBe(8);
			expect(ev.endCog).toBeCloseTo(1, 6);
			expect(ev.endPhys).toBeCloseTo(1, 6);
			// Nothing worked: "when you stop" is where you started.
			expect(ev.workEndCog).toBeCloseTo(1, 12);
			expect(ev.workEndPhys).toBeCloseTo(1, 12);
		});

		// The Lab's tile reads the end of WORK, terminalBonus the end
		// of the window. Rest after the last work block must move one and not the other.
		it('workEnd* read the last worked block, endCog/endPhys the end of the window', () => {
			const deep = [makeTask(1, 'deep', 8, 6, 1, 0)];

			const ev = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 6,
					},
				],
				deep,
				12,
			);

			const lastWorked = ev.blocks.findLast((b) => b.taskId !== null)!;
			expect(ev.workEndCog).toBe(lastWorked.cogAfter);
			expect(ev.workEndPhys).toBe(lastWorked.physAfter);
			// Six hours of full-demand cognitive work leaves you spent; the six hours
			// of implicit rest that follow refill the reservoir the terminal term sees.
			expect(ev.workEndCog).toBeLessThan(0.3);
			expect(ev.endCog).toBeGreaterThan(0.9);

			// A trailing EXPLICIT rest launders nothing either.
			const withRest = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 6,
					},
					{
						taskId: null,
						hours: 3,
					},
				],
				deep,
				12,
			);

			expect(withRest.workEndCog).toBeCloseTo(ev.workEndCog, 12);
		});
	});

	describe('satiety (per-task diminishing daily returns)', () => {
		// The winner-take-all probe scenario (2026-07-11/14): one dominant
		// high-amplitude task plus two weaker ones.
		const day = PROBE_DAY;

		const sched = [
			{
				taskId: 2,
				hours: 2,
			},
			{
				taskId: null,
				hours: 1,
			},
			{
				taskId: 2,
				hours: 2,
			},
		];

		it('κ is one contiguous run of the curve’s own T* from full reservoirs (MATH.md §8.4, §3)', () => {
			const task = makeTask(1, 'A', 4, 7, 0.4, 0);
			const tStar = findOptimalSingleTaskTime(task);

			const ev = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: tStar,
					},
				],
				[task],
				12,
			);

			// O = κ exactly, so V(O) = κ·ln 2 — at any other session length it is not.
			expect(DEFAULT_ENERGY_PARAMS.satietyScale).toBe(1);
			expect(ev.satiatedOutput).toBeCloseTo(Math.LN2 * ev.totalOutput, 12);
		});

		it('satietyScale ≤ 0 recovers the pure total-output objective exactly', () => {
			const off = evaluateSchedule(sched, day, 8, {
				...DEFAULT_ENERGY_PARAMS,
				satietyScale: 0,
			});

			expect(off.satiatedOutput).toBeCloseTo(off.totalOutput, 12);

			expect(off.objective).toBeCloseTo(
				off.totalOutput + off.freeTimeBonus + off.terminalBonus,
				12,
			);
		});

		it('satiety does not touch the dynamics: raw block outputs are identical on/off', () => {
			const on = evaluateSchedule(sched, day, 8);

			const off = evaluateSchedule(sched, day, 8, {
				...DEFAULT_ENERGY_PARAMS,
				satietyScale: 0,
			});

			on.blocks.forEach((b, i) => expect(b.output).toBeCloseTo(off.blocks[i].output, 12));
			expect(on.totalOutput).toBeCloseTo(off.totalOutput, 12);
		});

		it('discounts later output on the same task more than earlier output (concavity)', () => {
			const first = evaluateSchedule(
				[
					{
						taskId: 2,
						hours: 2,
					},
				],
				day,
				8,
			);

			const both = evaluateSchedule(
				[
					{
						taskId: 2,
						hours: 4,
					},
				],
				day,
				8,
			);

			const rawGain = both.totalOutput - first.totalOutput;
			const satiatedGain = both.satiatedOutput - first.satiatedOutput;
			// still worth something (V is strictly increasing)…
			expect(satiatedGain).toBeGreaterThan(0);
			// …but the marginal value ratio fell below the first session's
			expect(satiatedGain / rawGain).toBeLessThan(first.satiatedOutput / first.totalOutput);
		});

		it('breaks winner-take-all: default optimizer funds all three tasks, satiety-off does not', () => {
			const fundedTasks = (blocks: { taskId: number | null }[]) =>
				new Set(blocks.filter((b) => b.taskId !== null).map((b) => b.taskId));

			const withSatiety = optimizeSchedule(day, 8);

			const without = optimizeSchedule(day, 8, {
				...DEFAULT_ENERGY_PARAMS,
				satietyScale: 0,
			});

			expect(fundedTasks(withSatiety.blocks).size).toBe(3);
			expect(fundedTasks(without.blocks).size).toBeLessThan(3);
		});

		it("a break cannot launder satiety away — §8.4's one hard constraint (2026-08-06)", () => {
			// Pins `scripts/satiety-gaming.probe.ts` arm A. §8.4 forbids keying
			// satiety on anything that decays over gaps, because the session phase
			// does and the re-run-the-winner exploit would come back. Nothing in
			// the suite inserted a break before this.
			//
			// κ = satietyScale·refOutput is recovered by inverting the wrapper,
			// S = κ·ln(1 + O/κ), on each schedule. If satiety saw session count or
			// gap length at all, the two would imply different κ.
			const task = makeTask(1, 'deep', 8, 5, 0.9, 0.1);

			const recoverKappa = (blocks: ScheduleBlock[]): number => {
				const evaluation = evaluateSchedule(blocks, [task], 12, DEFAULT_ENERGY_PARAMS);
				const raw = evaluation.totalOutput;
				const satiated = evaluation.satiatedOutput;
				let lo = 1e-9;
				let hi = 1e6;

				for (let i = 0; i < 200; i++) {
					const mid = (lo + hi) / 2;

					if (mid * Math.log(1 + raw / mid) < satiated) lo = mid;
					else hi = mid;
				}

				return (lo + hi) / 2;
			};

			const contiguous = recoverKappa([
				{
					taskId: 1,
					hours: 4,
				},
			]);

			const split = recoverKappa([
				{
					taskId: 1,
					hours: 2,
				},
				{
					taskId: null,
					hours: 1.5,
				},
				{
					taskId: 1,
					hours: 2,
				},
			]);

			// Same κ, so the discount is a function of the per-task TOTAL alone.
			expect(split).toBeCloseTo(contiguous, 6);

			// Non-vacuous: the break really did change the day's raw output, so
			// this is not two identical evaluations agreeing with themselves.
			expect(
				evaluateSchedule(
					[
						{
							taskId: 1,
							hours: 4,
						},
					],
					[task],
					12,
					DEFAULT_ENERGY_PARAMS,
				).totalOutput,
			).not.toBeCloseTo(
				evaluateSchedule(
					[
						{
							taskId: 1,
							hours: 2,
						},
						{
							taskId: null,
							hours: 1.5,
						},
						{
							taskId: 1,
							hours: 2,
						},
					],
					[task],
					12,
					DEFAULT_ENERGY_PARAMS,
				).totalOutput,
				6,
			);
		});
	});

	describe('micro-recovery gate (w = 1 reservoir floor)', () => {
		const day = PROBE_DAY;

		it('a full-demand task drains toward a positive floor, not zero', () => {
			// eq = b·r′/(α + b·r′) ≈ 0.149 with the defaults; the zero-floor law
			// would be at 0.091 after 8 hours.
			const ev = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 8,
					},
				],
				day,
				8,
			);

			expect(ev.blocks[0].physAfter).toBeGreaterThan(0.15);
		});

		it('microRecoveryFraction 0 recovers the pure (1−w) gate: drains toward zero', () => {
			const ev = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 8,
					},
				],
				day,
				8,
				{
					...DEFAULT_ENERGY_PARAMS,
					microRecoveryFraction: 0,
				},
			);

			expect(ev.blocks[0].physAfter).toBeLessThan(0.1);
		});

		// §8.5's floor is an identity, and the section's own justification now
		// rests on it alone — the 2026-07-14 "demand 10 vs 9.5 flips the plan"
		// cliff does not reproduce under today's search
		// (scripts/sat-gate-floor.probe.ts, 2026-08-06).
		it('the w = 1 floor is exactly b·r′/(α + b·r′), and 0 when b = 0', () => {
			const {
				microRecoveryFraction: b,
				recoveryRate,
				restRecoveryMultiplier,
			} = DEFAULT_ENERGY_PARAMS;

			const rPrime = recoveryRate * restRecoveryMultiplier;

			const long = [
				{
					taskId: 1,
					hours: 400,
				},
			];

			const floorFor = (alpha: number) => (b * rPrime) / (alpha + b * rPrime);
			const on = evaluateSchedule(long, day, 400);

			expect(on.blocks[0].physAfter).toBeCloseTo(floorFor(DEFAULT_ENERGY_PARAMS.alphaPhys), 6);

			const off = evaluateSchedule(long, day, 400, {
				...DEFAULT_ENERGY_PARAMS,
				microRecoveryFraction: 0,
			});

			expect(off.blocks[0].physAfter).toBeCloseTo(0, 6);
		});

		it('does not touch rest recovery (the gate is 1 at zero demand regardless of b)', () => {
			const half = {
				...DEFAULT_ENERGY_PARAMS,
				initialCog: 0.5,
				initialPhys: 0.5,
			};

			const on = evaluateSchedule([], day, 8, half);

			const off = evaluateSchedule([], day, 8, {
				...half,
				microRecoveryFraction: 0,
			});

			expect(on.endCog).toBeCloseTo(off.endCog, 12);
			expect(on.endPhys).toBeCloseTo(off.endPhys, 12);
		});
	});

	describe('optimizeSchedule', () => {
		it('the T*-session — one map for the classic seed and the insert move — is the curve’s own optimum on the lattice (MATH.md §3, §8.6)', () => {
			// One task, no search: the classic seed is the T*-session alone. On
			// this task v1's 1.7933·ϕ and the curve's own T* snap to different steps.
			const task = makeTask(1, 'A', 6, 7, 0.6, 0);

			const { blocks } = optimizeSchedule([task], 12, DEFAULT_ENERGY_PARAMS, undefined, {
				maxIterations: 0,
			});

			const snapped =
				Math.round(findOptimalSingleTaskTime(task) / DEFAULT_STEP_HOURS) * DEFAULT_STEP_HOURS;

			expect(blocks).toEqual([
				{
					taskId: 1,
					hours: snapped,
				},
			]);
		});

		it('beats the hand-built plan that exposed a local-search failure (probe 2026-07-14)', () => {
			// The pre-fix search dropped reading entirely on this day and scored
			// below this plan; the compound moves + drop-one seeds must dominate it.
			// The witness is off the 45-min lattice, so this guards SEARCH
			// reliability at the fine step it was written for; quantization loss
			// has its own tests below. The fine step costs ~1.1 s alone and 2.6 s
			// under the server project, which fits the 5 s default until the
			// browser projects run alongside it — so the timeout below is a hang
			// detector, not a machine-speed gate, as on the quantization test,
			// which CI's contention took past 20 s (2026-09-12); both carry 60 s.
			const day = PROBE_DAY;

			const handBuilt = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 3.5,
					},
					{
						taskId: 3,
						hours: 1.5,
					},
					{
						taskId: 2,
						hours: 3,
					},
				],
				day,
				8,
			);

			const result = optimizeSchedule(day, 8, DEFAULT_ENERGY_PARAMS, undefined, {
				stepHours: 0.25,
			});

			expect(result.evaluation.objective).toBeGreaterThanOrEqual(handBuilt.objective - 1e-9);
		}, 60_000);

		// Two frontier days, found by search and frozen, whose lattice optimum funds
		// two tasks the seeds below the pair family do not reach (§8.6). Both optima
		// are pinned VALUES from the exhaustive enumeration — the probe's own
		// odometer — not re-enumerated here: enumerating either day is ~1 min.
		const fundedIdsOf = (blocks: ScheduleBlock[]) =>
			[...new Set(blocks.filter((b) => b.taskId !== null && b.hours > 0).map((b) => b.taskId))]
				.sort((x, y) => x! - y!)
				.join(',');

		it('funds the 2-of-4 optimum the drop-one seeds cannot reach (§8.6)', () => {
			const day = [
				makeTask(1, 'a', 8, 5, 0.5, 1),
				makeTask(2, 'b', 4, 10, 0.9, 0.8),
				makeTask(3, 'c', 2, 2, 0.5, 0.7),
				makeTask(4, 'd', 6, 2, 0.7, 0.3),
			];

			const search = optimizeSchedule(day, 6);

			expect(search.evaluation.objective).toBeGreaterThanOrEqual(5.65510429 - 1e-9);
			expect(fundedIdsOf(search.blocks)).toBe('1,2');
		});

		it('funds the 2-of-5 optimum the drop-one seeds cannot reach (§8.6)', () => {
			const day = [
				makeTask(1, 'a', 10, 2, 0, 0.5),
				makeTask(2, 'b', 10, 10, 0.6, 0.1),
				makeTask(3, 'c', 5, 8, 0, 1),
				makeTask(4, 'd', 7, 1, 1, 0.3),
				makeTask(5, 'e', 8, 2, 0.9, 0.7),
			];

			const search = optimizeSchedule(day, 6);

			expect(search.evaluation.objective).toBeGreaterThanOrEqual(11.6489474612 - 1e-9);
			expect(fundedIdsOf(search.blocks)).toBe('2,3');
		});

		// The same day with the family switched off: the seeds below it stop short,
		// which is the whole reason the family is paid for — and what
		// `pairSeedTasks` exists to let `energy-search-gap.probe.ts` price.
		it('does not reach that optimum with the pair family removed (§8.6)', () => {
			const day = [
				makeTask(1, 'a', 8, 5, 0.5, 1),
				makeTask(2, 'b', 4, 10, 0.9, 0.8),
				makeTask(3, 'c', 2, 2, 0.5, 0.7),
				makeTask(4, 'd', 6, 2, 0.7, 0.3),
			];

			const search = optimizeSchedule(day, 6, undefined, undefined, {
				pairSeedTasks: 0,
			});

			expect(search.evaluation.objective).toBeLessThan(5.65510429 - 1e-9);
		});

		// The cap's own step, ROADMAP M54: a day found by search and frozen, its
		// optimum pinned from the exhaustive lattice enumeration. Off the slider
		// surface like this file's other fixtures — two of its four tasks below the
		// difficulty their demands force and two above — and what is read off it is
		// one seed set reaching a funded set the other cannot. A cap of three funds
		// `c` alone here; the shipped four finds the interleave that funds `a` too —
		// a different funded SET, which is the failure §8.6 calls the worse of the
		// two, not a redistribution of the same hours.
		it('funds the 2-of-4 optimum only the fourth pair task reaches (§8.6)', () => {
			const day = [
				makeTask(1, 'a', 2, 6, 0.7, 0.4),
				makeTask(2, 'b', 4, 3, 0.1, 0.5),
				makeTask(3, 'c', 10, 6, 0.1, 0.3),
				makeTask(4, 'd', 10, 1, 0.7, 0.5),
			];

			const search = optimizeSchedule(day, 6.75);

			expect(search.evaluation.objective).toBeGreaterThanOrEqual(11.6180637561 - 1e-9);
			expect(fundedIdsOf(search.blocks)).toBe('1,3');

			const narrower = optimizeSchedule(day, 6.75, undefined, undefined, {
				pairSeedTasks: 3,
			});

			expect(fundedIdsOf(narrower.blocks)).toBe('3');
		});

		// ROADMAP M104, scripts/energy-search-gap.probe.ts: the 4-task frontier day
		// whose funded set the search missed. Its window is fully spent, so no insert
		// move is generated at all — and the optimum takes a step off `b` and spends
		// it on `c`, a task the plan does not hold, which the transfer move cannot
		// reach because its destination has to exist already.
		it('transfers a step into a task the plan does not hold yet, on a spent window (§8.6)', () => {
			const day = [
				makeTask(1, 'a', 6, 3, 0.3, 0.5),
				makeTask(2, 'b', 7, 9, 0.5, 0.8),
				makeTask(3, 'c', 5, 8, 0, 1),
				makeTask(4, 'd', 6, 7, 0.9, 0.7),
			];

			const search = optimizeSchedule(day, 6.75);

			const optimum = evaluateSchedule(
				[
					{
						taskId: 2,
						hours: 3,
					},
					{
						taskId: 1,
						hours: 3,
					},
					{
						taskId: 3,
						hours: 0.75,
					},
				],
				day,
				6.75,
			);

			expect(search.evaluation.objective).toBeGreaterThanOrEqual(optimum.objective - 1e-9);
			expect(fundedIdsOf(search.blocks)).toBe('1,2,3');
		});

		// The same day with the family switched off, which is what `pairSeedTasks`
		// does for the pair seeds: the moves below it stop one step short.
		it('does not reach that optimum with the new-block transfer removed (§8.6)', () => {
			const day = [
				makeTask(1, 'a', 6, 3, 0.3, 0.5),
				makeTask(2, 'b', 7, 9, 0.5, 0.8),
				makeTask(3, 'c', 5, 8, 0, 1),
				makeTask(4, 'd', 6, 7, 0.9, 0.7),
			];

			const search = optimizeSchedule(day, 6.75, undefined, undefined, {
				withNewBlockTransfer: false,
			});

			expect(search.evaluation.objective).toBeLessThan(7.8174029196 - 1e-9);
			expect(fundedIdsOf(search.blocks)).toBe('1,2');
		});

		it('reaches the off-midpoint interior rest on the probe’s worst enumerated day (§8.6)', () => {
			// Probe 2026-08-06, scripts/energy-search-gap.probe.ts: this was the
			// worst of 60 enumerated days (2–3 tasks × 3–6 h), 0.5951% below the
			// EXHAUSTIVE lattice optimum. The search returned one 5.25 h block; the
			// optimum works the SAME 5.25 h split 3.75 + 1.5 around an interior
			// 45-min rest, which the midpoint-only split could not offer (its
			// 3 + 2.25 is downhill, so steepest ascent stopped there).
			const day = [makeTask(1, 'heavy', 10, 7, 0.5, 0.8), makeTask(2, 'light', 4, 8, 0.9, 0.1)];
			const search = optimizeSchedule(day, 6);

			const optimum = evaluateSchedule(
				[
					{
						taskId: 1,
						hours: 3.75,
					},
					{
						taskId: null,
						hours: 0.75,
					},
					{
						taskId: 1,
						hours: 1.5,
					},
				],
				day,
				6,
			);

			expect(search.evaluation.objective).toBeGreaterThanOrEqual(optimum.objective - 1e-9);
		});

		it('with zero leisure/terminal value it never leaves the window end idle', () => {
			const tasks = [makeTask(1, 'grind', 6, 5, 0.8, 0.2)];

			const result = optimizeSchedule(tasks, 12, {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: 0,
				terminalEnergyValue: 0,
			});

			const span = result.blocks.reduce((sum, b) => sum + b.hours, 0);
			expect(span).toBeCloseTo(12, 9);
			expect(result.blocks[result.blocks.length - 1].taskId).not.toBeNull();
		});

		it('leisure + terminal value produce genuine early stopping', () => {
			const tasks = [makeTask(1, 'grind', 6, 5, 0.8, 0.2)];

			const noValues = optimizeSchedule(tasks, 12, {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: 0,
				terminalEnergyValue: 0,
			});

			// With efficient recovery and warm-up carryover, sustained work is
			// attractive, so the default values trim work only at the margin — but a
			// stronger leisure price stops it outright (the mechanism, not a fixed gap).
			const withValues = optimizeSchedule(tasks, 12);
			expect(withValues.evaluation.workHours).toBeLessThan(noValues.evaluation.workHours);

			const highLeisure = optimizeSchedule(tasks, 12, {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: 2,
			});

			expect(highLeisure.evaluation.workHours).toBe(0);
		});

		it('concentrates a scarce hour on ONE of two identical tasks (no spreading)', () => {
			const twins = [makeTask(1, 'A', 5, 5, 0.5, 0.1), makeTask(2, 'B', 5, 5, 0.5, 0.1)];

			const result = optimizeSchedule(twins, 1, {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: 0.1,
			});

			const funded = new Set(result.blocks.filter((b) => b.taskId !== null).map((b) => b.taskId));
			expect(funded.size).toBe(1);
		});

		it('never returns a schedule worse than doing nothing, and is deterministic', () => {
			const tasks = [
				makeTask(1, 'write spec', 8, 6, 0.9, 0.1),
				makeTask(2, 'gym', 4, 7, 0.1, 0.9),
				makeTask(3, 'email', 3, 3, 0.4, 0.1),
				makeTask(4, 'refactor', 7, 5, 0.8, 0.1),
			];

			const a = optimizeSchedule(tasks, 8);
			const b = optimizeSchedule(tasks, 8);
			const empty = evaluateSchedule([], tasks, 8);
			expect(a.evaluation.objective).toBeGreaterThanOrEqual(empty.objective - 1e-9);
			expect(a.blocks).toEqual(b.blocks);
		});

		it('schedules restorative interior rest on a long demanding window', () => {
			// Pre-fix this returned one continuous block and never rested; with the
			// recovery correction + warm-up carryover, interspersed breaks now pay.
			const deep = [makeTask(1, 'deep', 8, 5, 0.9, 0.1)];
			const result = optimizeSchedule(deep, 10);
			const restBlocks = result.blocks.filter((b) => b.taskId === null).length;
			expect(restBlocks).toBeGreaterThan(0);
		});

		it('handles no tasks and zero window gracefully', () => {
			expect(optimizeSchedule([], 8).blocks).toEqual([]);
			const zero = optimizeSchedule([makeTask(1, 'A', 5, 5, 0.5, 0.1)], 0);
			expect(zero.blocks).toEqual([]);
			expect(zero.evaluation.objective).toBeCloseTo(DEFAULT_ENERGY_PARAMS.terminalEnergyValue, 9);
		});
	});

	describe('45-min block granularity (MATH.md §8.8)', () => {
		const probeDay = PROBE_DAY;

		const mixedDay = [
			makeTask(1, 'write spec', 8, 6, 0.9, 0.1),
			makeTask(2, 'gym', 4, 7, 0.1, 0.9),
			makeTask(3, 'email', 3, 3, 0.4, 0.1),
			makeTask(4, 'refactor', 7, 5, 0.8, 0.1),
		];

		const funded = (blocks: { taskId: number | null }[]) =>
			new Set(blocks.filter((b) => b.taskId !== null).map((b) => b.taskId));

		// Twelve full solves, the widest 12 h x 4 tasks: 1282 ms -> 1980 ms when the
		// new-block transfer landed (2026-09-14), which clears the 5 s default alone
		// and not under the contention the next test's comment describes. Same hang
		// detector, same reason.
		it('every block is a whole number of 45-min units, even for off-lattice windows', () => {
			for (const windowHours of [1, 4.5, 7.9, 8, 10.1, 12]) {
				for (const tasks of [probeDay, mixedDay]) {
					const { blocks } = optimizeSchedule(tasks, windowHours);
					const total = blocks.reduce((sum, b) => sum + b.hours, 0);
					expect(total).toBeLessThanOrEqual(windowHours + 1e-9);

					for (const b of blocks) {
						const units = b.hours / DEFAULT_STEP_HOURS;
						expect(Math.abs(units - Math.round(units))).toBeLessThan(1e-9);
					}
				}
			}
		}, 60_000);

		// The slowest test in the suite: it runs the 0.25 h lattice twice, 32 slots
		// deep, which is where the §8.6 pair seeds climb longest — this fixture went
		// 813 ms → 1970 ms when they landed, and 4.8 s on a 4-core box at load 13
		// (2026-09-12). CI runs the server and both browser projects at once on a
		// 4-core runner and timed out at 20 s (2026-09-12), so the timeout below is
		// a hang detector with room for that contention, not a machine-speed gate.
		it('quantization keeps ≥97% of the fine-step objective, and both days’ structure', () => {
			// Probe 2026-08-21: ratios 0.9843 (probeDay) and 0.9952 (mixedDay). The
			// bound leaves slack for param drift but catches a structural regression
			// outright. The funded set now survives the lattice on BOTH days, so the
			// assertion covers both: the probe day's 3-vs-2 mismatch was a property
			// of the unreachable demands it carried until M44, not of the lattice
			// (§8.8).
			for (const tasks of [probeDay, mixedDay]) {
				const coarse = optimizeSchedule(tasks, 8);

				const fine = optimizeSchedule(tasks, 8, DEFAULT_ENERGY_PARAMS, undefined, {
					stepHours: 0.25,
				});

				expect(coarse.evaluation.objective).toBeGreaterThanOrEqual(
					0.97 * fine.evaluation.objective,
				);

				expect(funded(coarse.blocks)).toEqual(funded(fine.blocks));
			}
		}, 60_000);

		it('honors a stepHours override (blocks land on that lattice instead)', () => {
			const { blocks } = optimizeSchedule(probeDay, 8, DEFAULT_ENERGY_PARAMS, undefined, {
				stepHours: 0.5,
			});

			expect(blocks.length).toBeGreaterThan(0);

			for (const b of blocks) {
				const units = b.hours / 0.5;
				expect(Math.abs(units - Math.round(units))).toBeLessThan(1e-9);
			}
		});
	});

	describe('drain-rate calibration (fitDrainRate)', () => {
		const lawParams = {
			recoveryRate: DEFAULT_ENERGY_PARAMS.recoveryRate,
			restRecoveryMultiplier: DEFAULT_ENERGY_PARAMS.restRecoveryMultiplier,
			microRecoveryFraction: DEFAULT_ENERGY_PARAMS.microRecoveryFraction,
		};

		// Independent forward model (mirrors MATH.md §8.7): the reservoir level
		// after H hours at demand w, starting from c0. At w = 0 the equilibrium is
		// 1, so a break from a full reservoir leaves it full.
		function levelAfter(c0: number, w: number, H: number, alpha: number): number {
			const rec = lawParams.recoveryRate * lawParams.restRecoveryMultiplier;
			const gate = 1 - (1 - lawParams.microRecoveryFraction) * w;
			const rho = alpha * w + rec * gate;
			const eq = (rec * gate) / rho;

			return eq + (c0 - eq) * Math.exp(-rho * H);
		}

		/** What §8.7's `D` predicts: the same law read from a FULL reservoir. */
		const drained = (w: number, H: number, alpha: number): number => 1 - levelAfter(1, w, H, alpha);

		const grid: [number, number][] = [
			[1, 1],
			[1, 2],
			[0.8, 1.5],
			[0.6, 3],
			[0.9, 0.75],
			[0.5, 2],
			[1, 4],
			[0.7, 2.5],
		];

		const cleanObs = (alphaStar: number): DrainObservation[] =>
			grid.map(([w, H]) => ({
				demand: w,
				hours: H,
				drainedFraction: drained(w, H, alphaStar),
			}));

		it('recovers the prior mean exactly and a nearby true α closely from clean data', () => {
			const atPrior = fitDrainRate(cleanObs(0.35), 0.35, lawParams);
			expect(atPrior.fitted).toBe(true);
			expect(atPrior.usedCount).toBe(8);
			expect(atPrior.alpha).toBeCloseTo(0.35, 3);
			// Away from the prior the ridge shrinks the estimate toward 0.35 a
			// little; λ was tuned so 8 clean logs land within ~10% (probe 2026-07-15).
			const away = fitDrainRate(cleanObs(0.7), 0.35, lawParams);
			expect(away.alpha).toBeGreaterThan(0.6);
			expect(away.alpha).toBeLessThan(0.7);
		});

		// MATH.md §8.7's fresh-start assumption, pinned by its consequence: `D`
		// reads every session as beginning on a full reservoir, so a day's later
		// sessions — which begin on the deficit the earlier ones left — rate higher
		// than the law predicts at the true α and push α̂ up. The same four sessions
		// rated as if each started fresh recover α exactly, so the start level is
		// the whole of the difference. `circadian-residual.probe.ts` reading 4 is
		// where the size of it over a year of logs is measured, and where the two
		// repairs the stored rows allow are priced.
		it('over-reports α on a day whose later sessions start drained (MATH.md §8.7)', () => {
			const ALPHA_STAR = 0.35;
			const BREAK_HOURS = 0.5;

			const day: [number, number][] = [
				[0.8, 1.5],
				[1, 2],
				[0.6, 1.5],
				[0.9, 2],
			];

			let level = 1;

			const chained: DrainObservation[] = day.map(([w, H]) => {
				level = levelAfter(levelAfter(level, 0, BREAK_HOURS, ALPHA_STAR), w, H, ALPHA_STAR);

				return {
					demand: w,
					hours: H,
					drainedFraction: 1 - level,
				};
			});

			const fresh = day.map(([w, H]) => ({
				demand: w,
				hours: H,
				drainedFraction: drained(w, H, ALPHA_STAR),
			}));

			// The control: the same sessions, each rated from a full reservoir.
			expect(fitDrainRate(fresh, ALPHA_STAR, lawParams).alpha).toBeCloseTo(ALPHA_STAR, 3);

			const fit = fitDrainRate(chained, ALPHA_STAR, lawParams);
			expect(fit.fitted).toBe(true);
			expect(fit.usedCount).toBe(4);
			// A literal, not `ALPHA_STAR + x`: the floor is what the run read, and a
			// repair that removes the bias has to fail this test to be noticed.
			expect(fit.alpha).toBeGreaterThan(0.42);
		});

		// The consequence that decides between the whole-log fit and §8.14's
		// filtered one (MATH.md §8.7): the fresh-start bias is one-signed, so it
		// lands entirely in the MAP and nothing in σ̂ can see it. Logging the same
		// biased day ten times over leaves α̂ where it was and tightens the ± around
		// it, so the band a user is shown grows more confident about a number that
		// is not getting closer. `drain-fit-day-first.probe.ts` measures how far
		// its coverage of a known truth falls as a real log grows.
		it('tightens α̂’s ± around a bias it cannot move (MATH.md §8.7)', () => {
			const ALPHA_STAR = 0.35;
			let level = 1;

			const day: DrainObservation[] = (
				[
					[1, 1.5],
					[0.9, 1.5],
					[0.8, 1.5],
				] as [number, number][]
			).map(([w, H]) => {
				level = levelAfter(levelAfter(level, 0, 0.5, ALPHA_STAR), w, H, ALPHA_STAR);

				return {
					demand: w,
					hours: H,
					drainedFraction: 1 - level,
				};
			});

			const once = fitDrainRate(day, ALPHA_STAR, lawParams);

			const tenfold = fitDrainRate(
				Array.from(
					{
						length: 10,
					},
					() => day,
				).flat(),
				ALPHA_STAR,
				lawParams,
			);

			expect(once.usedCount).toBe(3);
			expect(tenfold.usedCount).toBe(30);
			// Ten identical days move the point the WRONG way and barely: the ridge
			// releases its grip on the prior, which here sits on the truth, so more
			// of the same evidence buys more of the same bias.
			expect(tenfold.alpha).toBeGreaterThan(once.alpha);
			expect(tenfold.alpha - once.alpha).toBeLessThan(0.02);
			// The ± does move, and toward a truth it has left outside itself.
			expect(tenfold.alphaStd!).toBeLessThan(0.4 * once.alphaStd!);
			expect(tenfold.alpha - tenfold.alphaStd!).toBeGreaterThan(ALPHA_STAR);
		});

		// The first log can make the prediction WORSE than no fit at all, and the
		// user it happens to is the one the defaults already described (MATH.md
		// §8.7; measured over a population by
		// `scripts/energy-fit-floor.probe.ts`). One rating a notch high is
		// enough — the ridge moves α̂ half way to what that notch implies, and every
		// prediction after it is made from there.
		it('predicts a held-out rating worse than the defaults after one noisy log (MATH.md §8.7)', () => {
			const ALPHA_STAR = 0.35;
			const NOTCH = 0.1;

			const one = fitDrainRate(
				[
					{
						demand: 1,
						hours: 1.5,
						drainedFraction: drained(1, 1.5, ALPHA_STAR) + NOTCH,
					},
				],
				ALPHA_STAR,
				lawParams,
			);

			expect(one.usedCount).toBe(1);
			expect(one.alpha).toBeGreaterThan(ALPHA_STAR);

			// A later session this user rates exactly as their own α predicts, so the
			// DEFAULT predictor is exactly right on it and every bit of the fitted
			// one's error is the first log's. A literal, so a change that shrinks the
			// inversion has to fail this test to be noticed.
			const heldOut = drained(0.8, 2, ALPHA_STAR);

			expect(Math.abs(heldOut - drained(0.8, 2, ALPHA_STAR))).toBe(0);
			expect(Math.abs(heldOut - drained(0.8, 2, one.alpha))).toBeGreaterThan(0.02);
		});

		it('falls back with fitted: false on empty or uninformative observations', () => {
			expect(fitDrainRate([], 0.35, lawParams)).toEqual({
				alpha: 0.35,
				fitted: false,
				usedCount: 0,
			});

			// demand 0: the rated reservoir was never touched by this session
			const idle = fitDrainRate(
				[
					{
						demand: 0,
						hours: 2,
						drainedFraction: 0.9,
					},
				],
				0.35,
				lawParams,
			);

			expect(idle.fitted).toBe(false);
			expect(idle.alpha).toBe(0.35);
		});

		it('reads a session only once the law expects a notch of drain from it', () => {
			const isRead = (demand: number, hours: number) =>
				isInformativeDrainObservation({
					demand,
					hours,
					drainedFraction: 0.1,
				});

			// The default law puts these at 0.101 and 0.097 of the reservoir.
			expect(isRead(0.5, 0.75)).toBe(true);
			expect(isRead(0.4, 1)).toBe(false);
		});

		it('a session too light for the scale leaves the fit where it was', () => {
			const real: DrainObservation = {
				demand: 1,
				hours: 2,
				drainedFraction: drained(1, 2, 0.35),
			};

			// Half an hour at demand 0.2 drains a few hundredths, so a 1 on the 0–10
			// scale is the nearest thing to "a little" and several times too much.
			const light: DrainObservation = {
				demand: 0.2,
				hours: 0.5,
				drainedFraction: 0.1,
			};

			expect(fitDrainRate([real, light, light, light], 0.35, lawParams)).toEqual(
				fitDrainRate([real], 0.35, lawParams),
			);
		});

		it('demand-0 observations carry no signal even when mixed with real ones', () => {
			const real: DrainObservation = {
				demand: 1,
				hours: 2,
				drainedFraction: drained(1, 2, 0.35),
			};

			const alone = fitDrainRate([real], 0.35, lawParams);

			const mixed = fitDrainRate(
				[
					{
						demand: 0,
						hours: 2,
						drainedFraction: 1,
					},
					real,
				],
				0.35,
				lawParams,
			);

			expect(mixed.alpha).toBeCloseTo(alone.alpha, 6);
			expect(mixed.usedCount).toBe(1);
		});

		it('a single rating moves α partway toward its implication; more logs move further', () => {
			// 8/10 drained after 2h at full demand — the defaults predict ≈ 4.8/10,
			// and the rating alone implies α ≈ 0.89.
			const one = fitDrainRate(
				[
					{
						demand: 1,
						hours: 2,
						drainedFraction: 0.8,
					},
				],
				0.35,
				lawParams,
			);

			expect(one.alpha).toBeGreaterThan(0.5); // moved substantially…
			expect(one.alpha).toBeLessThan(0.75); // …but the prior still holds part back

			const five = fitDrainRate(
				Array.from(
					{
						length: 5,
					},
					() => ({
						demand: 1,
						hours: 2,
						drainedFraction: 0.8,
					}),
				),
				0.35,
				lawParams,
			);

			expect(five.alpha).toBeGreaterThan(one.alpha);
		});

		it('is monotone in the reported drain and stays inside the fit bounds', () => {
			let prev = -Infinity;

			for (let rating = 0; rating <= 10; rating++) {
				const fit = fitDrainRate(
					[
						{
							demand: 1,
							hours: 2,
							drainedFraction: rating / 10,
						},
					],
					0.35,
					lawParams,
				);

				expect(fit.alpha).toBeGreaterThanOrEqual(prev - 1e-9);
				expect(fit.alpha).toBeGreaterThanOrEqual(ALPHA_FIT_MIN);
				expect(fit.alpha).toBeLessThanOrEqual(ALPHA_FIT_MAX);
				prev = fit.alpha;
			}

			// Absurd data pins to a bound instead of breaking anything
			const absurd = fitDrainRate(
				Array.from(
					{
						length: 6,
					},
					() => ({
						demand: 1,
						hours: 0.35,
						drainedFraction: 1,
					}),
				),
				0.35,
				lawParams,
			);

			// The literal, not ALPHA_FIT_MAX: asserting a bound against its own
			// constant moves both sides together, so the VALUE stays unpinned —
			// lowering it to 0.9 left the whole suite green (sweep 2026-08-20).
			expect(absurd.alpha).toBeCloseTo(2, 6);
		});

		it('posterior std shrinks with data and grows with inconsistency', () => {
			const consistent = Array.from(
				{
					length: 8,
				},
				() => ({
					demand: 1,
					hours: 2,
					drainedFraction: 0.5,
				}),
			);

			const noisy = [0.2, 0.8, 0.3, 0.7, 0.4, 0.9, 0.1, 0.6].map((d) => ({
				demand: 1,
				hours: 2,
				drainedFraction: d,
			}));

			const few = fitDrainRate(consistent.slice(0, 2), 0.35, lawParams);
			const many = fitDrainRate(consistent, 0.35, lawParams);
			const scattered = fitDrainRate(noisy, 0.35, lawParams);
			expect(many.alphaStd!).toBeLessThan(few.alphaStd!);
			expect(scattered.alphaStd!).toBeGreaterThan(many.alphaStd!);
			// Literals for the same reason the ± above carries: DRAIN_NOISE_PRIOR_STD
			// sets the floor these sit on and only a probe mentioned it, against its
			// own value. The two orderings above hold whatever it is set to.
			expect(many.alphaStd!).toBeCloseTo(0.032664, 6);
			expect(scattered.alphaStd!).toBeCloseTo(0.090441, 6);
		});

		it('is deterministic', () => {
			const obs = cleanObs(0.9);
			const a = fitDrainRate(obs, 0.35, lawParams);
			const b = fitDrainRate(obs, 0.35, lawParams);
			expect(a).toEqual(b);
		});
	});

	describe('capacity from the fitted drain rate (MATH.md §8.13)', () => {
		const lawParams = {
			recoveryRate: DEFAULT_ENERGY_PARAMS.recoveryRate,
			restRecoveryMultiplier: DEFAULT_ENERGY_PARAMS.restRecoveryMultiplier,
			microRecoveryFraction: DEFAULT_ENERGY_PARAMS.microRecoveryFraction,
		};

		it('inverts the reservoir law at the floor', () => {
			expect(capacityFromDrainRate(0.35, lawParams)).toBeCloseTo(4.373, 3);
			expect(capacityFromDrainRate(0.3, lawParams)).toBeCloseTo(5.307, 3);
			expect(capacityFromDrainRate(0.7, lawParams)).toBeCloseTo(1.976, 3);
		});

		it('returns no number at all below the pole', () => {
			// A value the fit can actually reach, deep inside the divergent region.
			expect(capacityFromDrainRate(ALPHA_FIT_MIN, lawParams)).toBeNull();
		});

		it('keeps its distance from the pole at any recovery rate', () => {
			// The pole is at r′·b·(1−C*)/C*, so it MOVES with the recovery
			// parameters the fit conditions on: a fixed α floor bounds H only at
			// the default r. At the recovery this repo's own probe fits, α = 0.2
			// sits 3% above the pole and maps to 17.33 h.
			const fitted = {
				...lawParams,
				recoveryRate: 1.0057,
			};

			expect(capacityFromDrainRate(0.2, fitted)).toBeNull();

			// Same margin, same answer, wherever the pole has moved to.
			for (const recoveryRate of [0.4, 0.7, 1.0057, 2]) {
				const params = {
					...lawParams,
					recoveryRate,
				};

				const pole =
					(recoveryRate *
						lawParams.restRecoveryMultiplier *
						lawParams.microRecoveryFraction *
						(1 - 0.28)) /
					0.28;

				expect(capacityFromDrainRate(pole * (CAPACITY_MAP_POLE_MARGIN - 1e-6), params)).toBeNull();

				expect(
					capacityFromDrainRate(pole * (CAPACITY_MAP_POLE_MARGIN + 1e-6), params),
				).not.toBeNull();
			}
		});

		it('returns no number when the recovery sliders lift the floor past C*', () => {
			// C_eq = b·r′/(α + b·r′) is above the floor here, so the day never
			// reaches it — reachable from the Lab's own inputs, not a guard.
			expect(
				capacityFromDrainRate(0.3, {
					...lawParams,
					recoveryRate: 2,
				}),
			).toBeNull();
		});

		it('never maps a larger drain rate to a larger pool', () => {
			let previous = Infinity;

			for (let alpha = 0.25; alpha <= ALPHA_FIT_MAX; alpha += 0.01) {
				const hours = capacityFromDrainRate(alpha, lawParams);

				expect(hours).not.toBeNull();
				expect(hours!).toBeLessThanOrEqual(previous);
				previous = hours!;
			}
		});
	});

	describe('recovery-rate calibration (fitRecoveryRate, MATH.md §8.9)', () => {
		const m = DEFAULT_ENERGY_PARAMS.restRecoveryMultiplier;

		const restParams = {
			restRecoveryMultiplier: m,
		};

		const prior = DEFAULT_ENERGY_PARAMS.recoveryRate;

		// Independent forward model: during pure rest the drained fraction
		// decays exponentially at the corrected recovery rate r·m.
		const pair = (rate: number, before: number, hours: number): RestObservation => ({
			drainedBefore: before,
			drainedAfter: before * Math.exp(-rate * m * hours),
			hours,
		});

		// One logged rest = mind + body, two observations of the same break.
		const loggedRests = (rate: number, count: number): RestObservation[] =>
			Array.from(
				{
					length: count,
				},
				(_, i) => {
					const hours = [0.5, 0.75, 1, 0.5, 0.75, 0.5, 1, 0.75][i % 8];

					return [pair(rate, 0.6, hours), pair(rate, 0.45, hours)];
				},
			).flat();

		it('recovers the prior mean exactly and a nearby true rate closely from clean data', () => {
			const atPrior = fitRecoveryRate(loggedRests(prior, 8), prior, restParams);
			expect(atPrior.fitted).toBe(true);
			expect(atPrior.usedCount).toBe(16);
			expect(atPrior.rate).toBeCloseTo(prior, 3);
			// Away from the prior the ridge shrinks a little; λ was tuned so 8
			// clean logged rests land within ~10% (probe 2026-07-18: 1.4 → 1.31).
			const away = fitRecoveryRate(loggedRests(1.4, 8), prior, restParams);
			expect(away.rate).toBeGreaterThan(1.25);
			expect(away.rate).toBeLessThan(1.4);
		});

		it('falls back with fitted: false on empty or uninformative observations', () => {
			expect(fitRecoveryRate([], prior, restParams)).toEqual({
				rate: prior,
				fitted: false,
				usedCount: 0,
			});

			// Fresh going in (nothing to recover) or a zero-length break (no time
			// to recover in): the prediction is constant in r — no signal.
			const uninformative = fitRecoveryRate(
				[
					{
						drainedBefore: 0,
						drainedAfter: 0,
						hours: 1,
					},
					{
						drainedBefore: 0.5,
						drainedAfter: 0.5,
						hours: 0,
					},
				],
				prior,
				restParams,
			);

			expect(uninformative.fitted).toBe(false);
			expect(uninformative.rate).toBe(prior);
		});

		it('a single logged rest moves r about halfway; more logs move further and tighten the std', () => {
			// Probe-tuned λ (2026-07-18): 1 rest → 51% of the way, 3 → 72%, 10 → 88%.
			const one = fitRecoveryRate(loggedRests(1.4, 1), prior, restParams);
			expect(one.rate).toBeGreaterThan(prior + 0.4 * (1.4 - prior));
			expect(one.rate).toBeLessThan(prior + 0.65 * (1.4 - prior));
			const ten = fitRecoveryRate(loggedRests(1.4, 10), prior, restParams);
			expect(ten.rate).toBeGreaterThan(one.rate);
			expect(ten.rateStd!).toBeLessThan(one.rateStd!);
		});

		it('identifies the product r·m: refitting under a different multiplier rescales r', () => {
			// Rest data cannot separate r from the rest multiplier — the fit
			// conditions on m exactly like the α fit conditions on r. Generate at
			// (r=1.2, m=1.5) and fit under m=1.0: the data now implies r ≈ 1.8
			// (the product), so the fitted rate must land well above 1.2 and head
			// toward 1.8 — short of it only by the ridge shrinkage, which is
			// larger here because the implied rate sits further from the prior.
			const data = loggedRests(1.2, 8);

			const underUnitMultiplier = fitRecoveryRate(data, prior, {
				restRecoveryMultiplier: 1,
			});

			expect(underUnitMultiplier.rate).toBeGreaterThan(1.45);
			expect(underUnitMultiplier.rate).toBeLessThan(1.2 * m);
		});

		it('adversarial pairs (more drained after resting) pin to the lower bound with a wide std', () => {
			const fit = fitRecoveryRate(
				[
					{
						drainedBefore: 0.3,
						drainedAfter: 0.6,
						hours: 0.5,
					},
					{
						drainedBefore: 0.4,
						drainedAfter: 0.7,
						hours: 0.5,
					},
				],
				prior,
				restParams,
			);

			expect(fit.fitted).toBe(true);
			// The literal lower bound, for the reason ALPHA_FIT_MAX carries above:
			// raising RECOVERY_FIT_MIN to 0.6 moved this fit 0.1 -> 0.6 and every
			// other rate with it, and nothing went red.
			expect(fit.rate).toBeCloseTo(0.1, 9);
			expect(fit.rate).toBeLessThan(prior);
			// The residuals are large, so the noise blend must report low confidence.
			// Pinned to the literal because this ± is what the Energy page prints:
			// RECOVERY_NOISE_PRIOR_STD and CALIBRATION_NOISE_PRIOR_WEIGHT both feed
			// it and neither had a fixture (sweep 2026-08-20).
			expect(fit.rateStd!).toBeCloseTo(0.6149, 4);
		});

		it('fitting r first reduces the alpha fit bias it was built to remove (probe 2026-07-18)', () => {
			// True world: fast recoverer (r = 1.4) with true αcog = 0.5. Drain
			// ratings fitted at the default r must bend α down to compensate;
			// conditioning on the r fitted from rest pairs recovers most of it.
			const TRUE_R = 1.4;
			const TRUE_ALPHA = 0.5;

			const drainAt = (recovery: number, w: number, hours: number) => {
				const rec = recovery * m;
				const gate = 1 - (1 - DEFAULT_ENERGY_PARAMS.microRecoveryFraction) * w;
				const rho = TRUE_ALPHA * w + rec * gate;
				const eq = (rec * gate) / rho;

				return 1 - (eq + (1 - eq) * Math.exp(-rho * hours));
			};

			const drainObs = [1.5, 2, 2.5, 2, 1.5].map((hours) => ({
				demand: 0.9,
				hours,
				drainedFraction: drainAt(TRUE_R, 0.9, hours),
			}));

			const lawParams = (recovery: number) => ({
				recoveryRate: recovery,
				restRecoveryMultiplier: m,
				microRecoveryFraction: DEFAULT_ENERGY_PARAMS.microRecoveryFraction,
			});

			const biased = fitDrainRate(drainObs, DEFAULT_ENERGY_PARAMS.alphaCog, lawParams(prior));
			const rFit = fitRecoveryRate(loggedRests(TRUE_R, 5), prior, restParams);

			const conditioned = fitDrainRate(
				drainObs,
				DEFAULT_ENERGY_PARAMS.alphaCog,
				lawParams(rFit.rate),
			);

			expect(Math.abs(conditioned.alpha - TRUE_ALPHA)).toBeLessThan(
				Math.abs(biased.alpha - TRUE_ALPHA),
			);
		});

		it('reads a symmetric error in the before-rating as faster recovery', () => {
			// Errors in variables: the fit takes d_before as exact, so noise on it
			// attenuates the decay factor — scripts/recovery-fit-noise-bias.probe.ts.
			const exact = pair(0.7, 0.3, 1);

			const noised = [-0.1, 0.1].map((error) => ({
				...exact,
				drainedBefore: exact.drainedBefore + error,
			}));

			expect(fitRecoveryRate([exact, exact], prior, restParams).rate).toBeCloseTo(0.7, 3);
			expect(fitRecoveryRate(noised, prior, restParams).rate).toBeGreaterThan(0.72);
		});

		it('is deterministic', () => {
			const obs = loggedRests(1.1, 4);
			const a = fitRecoveryRate(obs, prior, restParams);
			const b = fitRecoveryRate(obs, prior, restParams);
			expect(a).toEqual(b);
		});
	});

	describe('stopping-value calibration (fitStoppingValue, MATH.md §8.10)', () => {
		// The same day `scripts/stop-inversion-margin.probe.ts` declares, field for
		// field; the reachability reasoning is on `PROBE_DAY` itself.
		const day = PROBE_DAY;
		const prior = DEFAULT_ENERGY_PARAMS.freeTimeValue;

		/**
		 * MATH.md §8.10's break-omission witness: sliders 8/3/8 and 0/3/2 through
		 * `toEnergyTask` (difficulty 8 + 0.3·3 and 3, demands slider/10), a 14 h
		 * window, and the three sessions the app's own plan at λ₀ 0.7 works —
		 * 45-minute breaks between them, which is what the log moments carry.
		 */
		const WITNESS_LOGGED: StopObservation = {
			tasks: [makeTask(1, 'deep work', 8.9, 8, 0.8, 0.3), makeTask(2, 'errand', 3, 2, 0, 0.3)],
			windowHours: 14,
			workedHours: [
				{
					taskId: 1,
					hours: 3.75,
					endedAt: LOG_ORIGIN + 3.75 * MS_PER_HOUR,
				},
				{
					taskId: 1,
					hours: 2.25,
					endedAt: LOG_ORIGIN + 6.75 * MS_PER_HOUR,
				},
				{
					taskId: 1,
					hours: 1.5,
					endedAt: LOG_ORIGIN + 9 * MS_PER_HOUR,
				},
			],
		};

		/**
		 * The three censored days §8.10 drops, declared once because two tests below
		 * read them: `EDGE_DAY` worked its whole window so
		 * no step was forgone (`hi` only), `SLIVER_DAY` carries less than one step
		 * so no step can be undone (`lo` only), and `EMPTY_DAY` logged nothing at
		 * all and so reveals neither.
		 */
		const EDGE_DAY: StopObservation = {
			tasks: day,
			windowHours: 6,
			workedHours: [
				{
					taskId: 2,
					hours: 6,
				},
			],
		};

		const EMPTY_DAY: StopObservation = {
			tasks: day,
			windowHours: 8,
			workedHours: [],
		};

		const SLIVER_DAY: StopObservation = {
			tasks: day,
			windowHours: 8,
			workedHours: [
				{
					taskId: 2,
					hours: 0.5,
				},
			],
		};

		/**
		 * A day that ended with every task ticked: hours logged, room left in the
		 * window, and nothing open to extend, so `bestNextStep` has no candidate
		 * and only `λ₀ ≤ hi` survives. §8.10 calls this the ordinary good day the
		 * fit discards whole, and 2026-08-21 measured what using it would cost.
		 */
		const COMPLETED_DAY: StopObservation = {
			tasks: day,
			windowHours: 12,
			workedHours: [
				{
					taskId: 1,
					hours: 2.25,
					endedAt: LOG_ORIGIN + 2.25 * MS_PER_HOUR,
				},
				{
					taskId: 2,
					hours: 1.5,
					endedAt: LOG_ORIGIN + 4.5 * MS_PER_HOUR,
				},
			],
			openTaskIds: new Set(),
		};

		// Synthetic user: work the plan the optimizer builds at the TRUE λ₀ and log
		// each session as it finishes — one 🪫 row per session carrying the moment
		// it ended, which is what the day's breaks survive in. `summed`
		// re-reads the same day with the moments dropped: the reading before
		// 2026-08-19, and still what a batch-logged day gets.
		const dayFromPlan = (trueLambda: number, windowHours: number): StopObservation => {
			const { blocks } = optimizeSchedule(day, windowHours, {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: trueLambda,
			});

			const workedHours: StopObservation['workedHours'] = [];
			let clock = 0;

			for (const b of blocks) {
				clock += b.hours;

				if (b.taskId !== null)
					workedHours.push({
						taskId: b.taskId,
						hours: b.hours,
						endedAt: LOG_ORIGIN + clock * MS_PER_HOUR,
					});
			}

			return {
				tasks: day,
				windowHours,
				workedHours,
			};
		};

		const summed = (observation: StopObservation): StopObservation => ({
			...observation,
			workedHours: observation.workedHours.map(({ taskId, hours }) => ({
				taskId,
				hours,
			})),
		});

		it('recovers the generating λ₀ from synthetic days across windows', () => {
			// Probe 2026-07-19: per-day brackets contain the true λ₀ = 0.9 and
			// midpoints sit at ≈ 1.0; three days ridge-blended with the 0.5 prior
			// land near the truth.
			// An 8 h window is filled at this λ₀ and reveals one side only.
			const days = [10, 12, 14].map((T) => dayFromPlan(0.9, T));
			const fit = fitStoppingValue(days, prior, DEFAULT_ENERGY_PARAMS);
			expect(fit.fitted).toBe(true);
			expect(fit.usedCount).toBe(3);
			expect(fit.value).toBeGreaterThan(0.75);
			expect(fit.value).toBeLessThan(1.05);

			// And the log moments are READ: the same days summed into one contiguous
			// block fit a different λ₀. Which reading lands closer is a population
			// question, not a three-day one — `stop-block-structure.probe.ts` measures
			// it over 441 cells (logged |err| mean 0.086 against summed 0.123, better
			// at every λ₀ level), and on these three days summed happens to land
			// nearer. Asserting the direction here pinned a population property to a
			// sample, and passed only on a fixture the sliders could not produce
			// (MATH.md §8.10, 2026-08-19).
			const flat = fitStoppingValue(days.map(summed), prior, DEFAULT_ENERGY_PARAMS);
			expect(flat.usedCount).toBe(3);
			expect(fit.value).not.toBeCloseTo(flat.value, 3);
		});

		// Both readings, because the reconstruction now has a second input: the log
		// moments. They are wall-clock numbers and no slider can reach them, so the
		// recovered structure is λ₀-free by construction — this is the guard that
		// the fallback predicate never acquires a λ₀ dependence either.
		it('extraction is λ₀-free: the current freeTimeValue slider cannot bias it', () => {
			for (const obs of [dayFromPlan(0.9, 10), summed(dayFromPlan(0.9, 10))]) {
				const at0 = stopIndifferencePoint(obs, {
					...DEFAULT_ENERGY_PARAMS,
					freeTimeValue: 0,
				});

				const at3 = stopIndifferencePoint(obs, {
					...DEFAULT_ENERGY_PARAMS,
					freeTimeValue: 3,
				});

				expect(at0).not.toBeNull();
				expect(at0).toBe(at3);
			}
		});

		// MATH.md §8.10: break omission was listed as absorbed noise and measured as
		// the dominant, one-signed error term. The witness is the ruling's own —
		// sliders 8/3/8 beside 0/3/2 through `toEnergyTask`, a 14 h window, and the
		// app's own plan for it at λ₀ 0.7 (t1 3.75 / rest 0.75 / t1 2.25 / rest 0.75
		// / t1 1.5). Pinned as the PAIR: summed inverts its bracket past the margin
		// and is censored, the logged reading lands 0.032 high and does not invert.
		it('reads the day’s breaks off the 🪫 rows’ own log moments', () => {
			const params = {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: 0.7,
			};

			expect(stopIndifferencePoint(WITNESS_LOGGED, params)!).toBeCloseTo(0.73227, 5);
			expect(stopIndifferencePoint(summed(WITNESS_LOGGED), params)).toBeNull();
		});

		// The fix cannot apply to a day whose sessions were all written down at once,
		// and it must not pretend otherwise: no gap is recoverable, so the day reads
		// exactly as it did before. Same for a row whose moment is unusable — a
		// restored backup can carry one, and the whole DAY falls back, not the row.
		it('falls back to the summed reading when no structure is recoverable', () => {
			// A day whose summed reading survives the censor: the witness above is
			// censored summed, and two nulls would pass as agreement.
			const logged = dayFromPlan(0.9, 12);
			const flat = stopIndifferencePoint(summed(logged), DEFAULT_ENERGY_PARAMS);

			expect(flat).not.toBeNull();
			expect(stopIndifferencePoint(logged, DEFAULT_ENERGY_PARAMS)).not.toBe(flat);

			const batched: StopObservation = {
				...logged,
				workedHours: logged.workedHours.map((row) => ({
					...row,
					endedAt: LOG_ORIGIN + 20 * MS_PER_HOUR,
				})),
			};

			const oneUnusable: StopObservation = {
				...logged,
				workedHours: logged.workedHours.map((row, i) =>
					i === 1
						? {
								taskId: row.taskId,
								hours: row.hours,
							}
						: row,
				),
			};

			expect(stopIndifferencePoint(batched, DEFAULT_ENERGY_PARAMS)).toBe(flat);
			expect(stopIndifferencePoint(oneUnusable, DEFAULT_ENERGY_PARAMS)).toBe(flat);
		});

		// A day whose own log moments describe a span with no room for another step
		// ran out of wall clock, so its stop reveals no price for leisure and the
		// fit censors it whole (MATH.md §8.10). The censor reads the UNCAPPED span:
		// `loggedStructure` scales those 6 h of break down to the 4.25 h the window
		// has left, so the reconstruction the bracket is built on never shows the
		// overrun that drops the day.
		it('censors a day whose logged span leaves no room for another step', () => {
			expect(stopBracket(OVERRUN_DAY, DEFAULT_ENERGY_PARAMS)).toBeNull();
			expect(stopIndifferencePoint(OVERRUN_DAY, DEFAULT_ENERGY_PARAMS)).toBeNull();
		});

		// The censor needs a span to read, and a batch-logged day has none: its rows
		// recover no gap, so it falls back to the summed reading and prices exactly
		// as it did before (MATH.md §8.10's fallback path).
		it('leaves a batch-logged day alone — no span, no censor', () => {
			const batched: StopObservation = {
				...OVERRUN_DAY,
				workedHours: OVERRUN_DAY.workedHours.map((row) => ({
					...row,
					endedAt: LOG_ORIGIN + 20 * MS_PER_HOUR,
				})),
			};

			const bracket = stopBracket(batched, DEFAULT_ENERGY_PARAMS);

			expect(bracket).toEqual(stopBracket(summed(OVERRUN_DAY), DEFAULT_ENERGY_PARAMS));
			expect(bracket!.lo).not.toBeNull();
			expect(bracket!.hi).not.toBeNull();
		});

		/* The days behind the fit that were read as one unbroken stretch, because
		   their rows recover no break — the count that tells a weak fit from a
		   small one (MATH.md §8.10). */
		it('does not count a single-session day — one session has no break to read', () => {
			const oneSession: StopObservation = {
				tasks: day,
				windowHours: 12,
				workedHours: [
					{
						taskId: 1,
						hours: 2.25,
					},
				],
			};

			const fit = fitStoppingValue([oneSession], prior, DEFAULT_ENERGY_PARAMS);

			expect(fit.usedCount).toBe(1);
			expect(fit.unreadBreaksCount).toBe(0);
		});

		it('counts the days the fit USED, not every observation', () => {
			const batch = (observation: StopObservation): StopObservation => ({
				...observation,
				workedHours: observation.workedHours.map((row) => ({
					...row,
					endedAt: LOG_ORIGIN + 20 * MS_PER_HOUR,
				})),
			});

			const fit = fitStoppingValue(
				[batch(dayFromPlan(0.9, 12)), batch(COMPLETED_DAY)],
				prior,
				DEFAULT_ENERGY_PARAMS,
			);

			expect(fit.usedCount).toBe(1);
			expect(fit.unreadBreaksCount).toBe(1);
		});

		it('agrees with the schedule the fit read — a recovered gap is a read break', () => {
			const twoSessions: StopObservation = {
				...WITNESS_LOGGED,
				workedHours: WITNESS_LOGGED.workedHours.slice(0, 2),
			};

			const sameMoment: StopObservation = {
				...twoSessions,
				workedHours: twoSessions.workedHours.map((row) => ({
					...row,
					endedAt: LOG_ORIGIN + 20 * MS_PER_HOUR,
				})),
			};

			expect(fitStoppingValue([twoSessions], prior, DEFAULT_ENERGY_PARAMS)).toMatchObject({
				usedCount: 1,
				unreadBreaksCount: 0,
			});

			expect(fitStoppingValue([sameMoment], prior, DEFAULT_ENERGY_PARAMS)).toMatchObject({
				usedCount: 1,
				unreadBreaksCount: 1,
			});
		});

		it('stopping earlier reveals a higher indifference price (diminishing marginals)', () => {
			const early: StopObservation = {
				tasks: day,
				windowHours: 12,
				workedHours: [
					{
						taskId: 1,
						hours: 2.25,
					},
				],
			};

			const late: StopObservation = {
				tasks: day,
				windowHours: 12,
				workedHours: [
					{
						taskId: 1,
						hours: 3,
					},
					{
						taskId: 2,
						hours: 3,
					},
					{
						taskId: 3,
						hours: 1.5,
					},
				],
			};

			expect(stopIndifferencePoint(early, DEFAULT_ENERGY_PARAMS)!).toBeGreaterThan(
				stopIndifferencePoint(late, DEFAULT_ENERGY_PARAMS)!,
			);
		});

		it('prices the stop against OPEN work only — finished tasks are no forgone step', () => {
			// At 1.5 h one more step of boxing is still the best next step, so
			// closing boxing moves the point; a step later a cold start already is.
			const worked = [
				{
					taskId: 1,
					hours: 1.5,
				},
			];

			const allOpen = stopIndifferencePoint(
				{
					tasks: day,
					windowHours: 12,
					workedHours: worked,
				},
				DEFAULT_ENERGY_PARAMS,
			);

			// The explicit full set is the same day: omitting the field means
			// every task was still open.
			expect(
				stopIndifferencePoint(
					{
						tasks: day,
						windowHours: 12,
						workedHours: worked,
						openTaskIds: new Set([1, 2, 3]),
					},
					DEFAULT_ENERGY_PARAMS,
				),
			).toBe(allOpen);

			// Boxing done, the other two still open: the stop is priced against
			// what was left, so the revealed leisure value is lower.
			expect(
				stopIndifferencePoint(
					{
						tasks: day,
						windowHours: 12,
						workedHours: worked,
						openTaskIds: new Set([2, 3]),
					},
					DEFAULT_ENERGY_PARAMS,
				)!,
			).toBeLessThan(allOpen!);

			// Everything checked off: the day forwent nothing, so it reveals no
			// indifference at all and drops like a worked-to-the-edge day.
			expect(
				stopIndifferencePoint(
					{
						tasks: day,
						windowHours: 12,
						workedHours: worked,
						openTaskIds: new Set(),
					},
					DEFAULT_ENERGY_PARAMS,
				),
			).toBeNull();
		});

		// The reachable fixture above is the one day the 2026-08-12 open-task
		// correction was argued on, logged the way the app logs it (the row carries
		// its moment, `openTaskIds` is the Set `session-history.ts` always builds).
		// The sibling above asserts only that one is smaller, which cannot catch a
		// change that moves both. Here the best next step is a cold start, so
		// closing boxing moves nothing and the two readings coincide.
		it('prices the §8.10 witness day at 1.321 over all tasks and over the two left open alike', () => {
			const observation: StopObservation = {
				tasks: day,
				windowHours: 12,
				workedHours: [
					{
						taskId: 1,
						hours: 2.25,
						endedAt: LOG_ORIGIN + 2.25 * MS_PER_HOUR,
					},
				],
				openTaskIds: new Set([1, 2, 3]),
			};

			const allOpen = stopIndifferencePoint(observation, DEFAULT_ENERGY_PARAMS)!;

			const filtered = stopIndifferencePoint(
				{
					...observation,
					openTaskIds: new Set([2, 3]),
				},
				DEFAULT_ENERGY_PARAMS,
			)!;

			expect(allOpen).toBeCloseTo(1.321, 3);
			expect(filtered).toBeCloseTo(1.321, 3);
			expect(allOpen - filtered).toBeCloseTo(0, 3);
		});

		// `lo` is a max over the open tasks, `hi` never reads them, and the censor
		// fires on max(0, lo) > hi + margin — so shrinking the set can only lower
		// the point and can only un-censor. The empty set is the sibling above.
		it('narrowing the open set can only lower the point, never censor a kept day', () => {
			const compositions = [
				[
					{
						taskId: 1,
						hours: 2.25,
					},
				],
				[
					{
						taskId: 1,
						hours: 3,
					},
					{
						taskId: 2,
						hours: 3,
					},
					{
						taskId: 3,
						hours: 1.5,
					},
				],
			];

			const subsets = [[1], [2], [3], [1, 2], [1, 3], [2, 3], [1, 2, 3]];

			for (const workedHours of compositions) {
				const allOpen = stopIndifferencePoint(
					{
						tasks: day,
						windowHours: 12,
						workedHours,
					},
					DEFAULT_ENERGY_PARAMS,
				)!;

				expect(allOpen).not.toBeNull();

				for (const ids of subsets) {
					const point = stopIndifferencePoint(
						{
							tasks: day,
							windowHours: 12,
							workedHours,
							openTaskIds: new Set(ids),
						},
						DEFAULT_ENERGY_PARAMS,
					);

					expect(point).not.toBeNull();
					expect(point!).toBeLessThanOrEqual(allOpen);
				}
			}
		});

		it('drops censored and uninformative days; all-dropped falls back', () => {
			for (const observation of [EDGE_DAY, EMPTY_DAY, SLIVER_DAY])
				expect(stopIndifferencePoint(observation, DEFAULT_ENERGY_PARAMS)).toBeNull();

			expect(
				fitStoppingValue([EDGE_DAY, EMPTY_DAY, SLIVER_DAY], prior, DEFAULT_ENERGY_PARAMS),
			).toEqual({
				value: prior,
				fitted: false,
				usedCount: 0,
				clockCensoredCount: 0,
				unreadBreaksCount: 0,
			});
		});

		/**
		 * (pin) Which SIDE each censored category reveals, which the midpoint threw
		 * away until `stopBracket` was exported for the probes that had to rebuild
		 * it. Nothing asserted this before, and nothing about it moved: the fit still
		 * reads the midpoint and still drops every day that has no midpoint.
		 */
		it('names the side a censored day reveals, and the midpoint is the bracket’s (pin)', () => {
			// Worked to the window edge, and every task ticked: no forgone step, so
			// only λ₀ ≤ hi. A sliver carries no whole step to undo, so only λ₀ ≥ lo.
			for (const observation of [EDGE_DAY, COMPLETED_DAY]) {
				const bracket = stopBracket(observation, DEFAULT_ENERGY_PARAMS)!;
				expect(bracket.lo).toBeNull();
				expect(bracket.hi).not.toBeNull();
			}

			const sliver = stopBracket(SLIVER_DAY, DEFAULT_ENERGY_PARAMS)!;
			expect(sliver.hi).toBeNull();
			expect(sliver.lo).not.toBeNull();

			expect(stopBracket(EMPTY_DAY, DEFAULT_ENERGY_PARAMS)).toBeNull();

			const twoSided = dayFromPlan(0.9, 10);
			const bracket = stopBracket(twoSided, DEFAULT_ENERGY_PARAMS)!;

			expect(stopIndifferencePoint(twoSided, DEFAULT_ENERGY_PARAMS)).toBe(
				(bracket.lo! + bracket.hi!) / 2,
			);
		});

		it('censors a strongly inverted day (interruption) but keeps a mild inversion at its midpoint', () => {
			// Strong inversion — a long grind on the weakest task while
			// boxing/guitar sat unstarted: the marginal of STARTING a strong task
			// exceeds what the last reading step was worth by far more than
			// STOP_INVERSION_MARGIN. The day's own data contradicts a rational stop,
			// so only the one-sided λ₀ ≤ hi reading survives — censored like a
			// worked-to-the-edge day, NOT averaged into the fit: its midpoint sits
			// at the task curves' characteristic marginal regardless of the user's
			// true λ₀ (MATH.md §8.10). The lo/hi/gap figures that stood here were
			// measured on the unreachable fixture and no arm of
			// `stop-inversion-margin.probe.ts` prints this day, so they are gone
			// rather than re-derived.
			const grind: StopObservation = {
				tasks: day,
				windowHours: 12,
				workedHours: [
					{
						taskId: 3,
						hours: 4.5,
					},
				],
			};

			expect(stopIndifferencePoint(grind, DEFAULT_ENERGY_PARAMS)).toBeNull();
			expect(fitStoppingValue([grind], prior, DEFAULT_ENERGY_PARAMS).fitted).toBe(false);

			// A 1-step interrupted sliver is the practical contamination case —
			// also censored: boxing cut short on the climb, p₀ far under its peak.
			const sliver: StopObservation = {
				tasks: day,
				windowHours: 12,
				workedHours: [
					{
						taskId: 1,
						hours: DEFAULT_STEP_HOURS,
					},
				],
			};

			expect(stopIndifferencePoint(sliver, DEFAULT_ENERGY_PARAMS)).toBeNull();

			// Mild inversion — 3 h of guitar only, inverted by less than the
			// margin (the instrument's own slack): kept at the bracket midpoint
			// and used by the fit. The assertions below rebuild the bracket, so
			// the gap is checked rather than quoted.
			const mild: StopObservation = {
				tasks: day,
				windowHours: 12,
				workedHours: [
					{
						taskId: 2,
						hours: 3,
					},
				],
			};

			const step = DEFAULT_STEP_HOURS;

			const workValue = (blocks: { taskId: number | null; hours: number }[]) => {
				const ev = evaluateSchedule(blocks, day, 12, DEFAULT_ENERGY_PARAMS);

				return ev.satiatedOutput + ev.terminalBonus;
			};

			const base = workValue([
				{
					taskId: 2,
					hours: 3,
				},
			]);

			// Unlogged tasks are probed at their CANONICAL amplitude position.
			// Boxing (10.4) outranks guitar (6.67), so its probe block goes BEFORE
			// it; reading (4.60) ranks below and is appended.
			const lo = Math.max(
				(workValue([
					{
						taskId: 2,
						hours: 3 + step,
					},
				]) -
					base) /
					step,
				(workValue([
					{
						taskId: 1,
						hours: step,
					},
					{
						taskId: 2,
						hours: 3,
					},
				]) -
					base) /
					step,
				(workValue([
					{
						taskId: 2,
						hours: 3,
					},
					{
						taskId: 3,
						hours: step,
					},
				]) -
					base) /
					step,
			);

			const hi =
				(base -
					workValue([
						{
							taskId: 2,
							hours: 3 - step,
						},
					])) /
				step;

			expect(lo).toBeGreaterThan(hi); // inverted...
			expect(lo).toBeLessThanOrEqual(hi + STOP_INVERSION_MARGIN); // ...but within the margin

			expect(stopIndifferencePoint(mild, DEFAULT_ENERGY_PARAMS)).toBeCloseTo(
				(Math.max(0, lo) + hi) / 2,
				10,
			);

			expect(fitStoppingValue([mild], prior, DEFAULT_ENERGY_PARAMS).usedCount).toBe(1);
		});

		it('censoring DOES discard some near-rational days — "zero inversions" was wrong (2026-08-06, §8.10)', () => {
			// Pins the correction from `scripts/stop-inversion-margin.probe.ts`.
			// §8.10 asserted three times that optimizer days and their ±1-lattice-
			// step "mood" variants "produced zero inversions" / "never invert at
			// all", and that is the entire argument that censoring throws away
			// interruptions and not honest days. On a wider grid: 4 of 315
			// optimizer days invert, and 44 of 1179 mood variants do, 6 of them
			// past the margin. One such day, found by search on the slider surface
			// (sliders 3/5/10, 3/8/2 and 9/9/7 through `toEnergyTask`) and frozen.
			//
			// The claim is not that the margin is mis-set — it is that the
			// population it excludes is not empty, so the cost of censoring is a
			// real number rather than zero.
			const params = {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: 0.9,
			};

			const tasks = [
				makeTask(1, 'light', 5.9, 10, 0.3, 0.5),
				makeTask(2, 'chore', 8.9, 2, 0.3, 0.8),
				makeTask(3, 'heavy', 10, 7, 0.9, 0.9),
			];

			const windowHours = 12;
			// The optimizer's own plan for this day: two steps of heavy, six of light.
			const planned = new Map<number, number>();

			for (const b of optimizeSchedule(tasks, windowHours, params).blocks) {
				if (b.taskId !== null) planned.set(b.taskId, (planned.get(b.taskId) ?? 0) + b.hours);
			}

			expect([...planned]).toEqual([
				[3, 1.5],
				[1, 4.5],
			]);

			const rational: StopObservation = {
				tasks,
				windowHours,
				workedHours: [
					{
						taskId: 3,
						hours: 1.5,
					},
					{
						taskId: 1,
						hours: 4.5,
					},
				],
			};

			// That plan reads cleanly.
			expect(stopIndifferencePoint(rational, params)).not.toBeNull();

			// One lattice step of "mood" off it — one step less on the heavy task,
			// cut to a single step on its climb — and the day is censored.
			const mood: StopObservation = {
				tasks,
				windowHours,
				workedHours: [
					{
						taskId: 3,
						hours: 1.5 - DEFAULT_STEP_HOURS,
					},
					{
						taskId: 1,
						hours: 4.5,
					},
				],
			};

			expect(stopIndifferencePoint(mood, params)).toBeNull();
		});

		it('an interrupted day NO margin can censor still reads far above the λ₀ that generated it (2026-08-13, §8.10)', () => {
			// Pins the load-bearing finding of
			// `scripts/stop-margin-fit-error.probe.ts`: the inversion margin cannot
			// price the contamination it exists for, because most interrupted days
			// never invert. This is the optimizer's own plan for a λ₀ = 0.3 user —
			// guitar 3.75h, boxing 3.75h, reading 2.25h on the reachable fixture
			// above — with the last 2.25h of guitar interrupted away. Its bracket is
			// NOT inverted, so no margin at any width censors it, yet its midpoint
			// sits at the task curves' characteristic marginal, far above the λ₀
			// that generated it. (The bracket bounds and the ratio quoted here
			// before were measured on the unreachable fixture, so they are gone
			// rather than re-derived.)
			const params = {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: 0.3,
			};

			const interrupted: StopObservation = {
				tasks: day,
				windowHours: 10,
				workedHours: [
					{
						taskId: 1,
						hours: 3.75,
					},
					{
						taskId: 3,
						hours: 2.25,
					},
					{
						taskId: 2,
						hours: 1.5,
					},
				],
			};

			const point = stopIndifferencePoint(interrupted, params);

			expect(point).not.toBeNull();
			expect(point!).toBeGreaterThan(0.3 + 1);
		});

		it('prior profile is exact arithmetic: one day moves λ₀ halfway to its point', () => {
			const obs = dayFromPlan(1.3, 10);
			const point = stopIndifferencePoint(obs, DEFAULT_ENERGY_PARAMS)!;
			const fit = fitStoppingValue([obs], prior, DEFAULT_ENERGY_PARAMS);
			expect(fit.value).toBeCloseTo((point + prior) / 2, 10);
		});

		it('posterior std shrinks with consistent data', () => {
			const obs = dayFromPlan(0.9, 10);
			const two = fitStoppingValue([obs, obs], prior, DEFAULT_ENERGY_PARAMS);

			const eight = fitStoppingValue(
				Array.from(
					{
						length: 8,
					},
					() => obs,
				),
				prior,
				DEFAULT_ENERGY_PARAMS,
			);

			expect(eight.valueStd!).toBeLessThan(two.valueStd!);
			// Both ± pinned to literals: STOP_NOISE_PRIOR_STD and
			// CALIBRATION_NOISE_PRIOR_WEIGHT reach the Energy page through them and
			// the shrinkage above holds whatever either is set to.
			expect(two.valueStd!).toBeCloseTo(0.12813, 5);
			expect(eight.valueStd!).toBeCloseTo(0.050022, 6);
		});

		it('W*(λ₀) is monotone with a graded response — §8.3’s bang-bang is gone (satiety fixed it)', () => {
			const worked = [0.4, 0.8, 1.2, 1.5].map((l) => {
				const { blocks } = optimizeSchedule(day, 12, {
					...DEFAULT_ENERGY_PARAMS,
					freeTimeValue: l,
				});

				return blocks.reduce((s, b) => s + (b.taskId !== null ? b.hours : 0), 0);
			});

			for (let i = 1; i < worked.length; i++) {
				expect(worked[i]).toBeLessThanOrEqual(worked[i - 1] + 1e-9);
			}

			expect(new Set(worked.map((w) => w.toFixed(2))).size).toBeGreaterThanOrEqual(3);
		});

		/**
		 * §8.10 feasibility 2: V_T is conditioned on, not fitted, BECAUSE it moves
		 * the stop. The 300-day sweep behind that (2026-08-21) reports a median
		 * 1-step span and 5 steps at worst; this pins the cheapest witness of the
		 * mechanism on the day the file already declares, so a change that made V_T
		 * stop mattering could not pass. Literals, not `terminalEnergyValue` — the
		 * point is the gap between the two ends of the sweep, and reading the
		 * default for one end would let both sides move together (ROADMAP M45).
		 */
		it('V_T moves the optimal stop, which is why the fit conditions on it', () => {
			const stop = (terminalEnergyValue: number) =>
				optimizeSchedule(PROBE_DAY, 8, {
					...DEFAULT_ENERGY_PARAMS,
					freeTimeValue: 0.9,
					terminalEnergyValue,
				}).evaluation.workHours;

			expect(stop(0)).toBeCloseTo(7.5, 9);
			expect(stop(6)).toBeCloseTo(6.75, 9);
		});

		/**
		 * The SHIPPED default, which nothing measured until 2026-08-20: the ladder
		 * above samples λ₀ ∈ {0.4, 0.8, 1.2, 1.5} and §8.3's probe
		 * {0.2, 0.4, 0.8, 1.0, 1.2, 1.5}, so 0.5 — the value the app runs on — was
		 * in neither. Pinned to the literal, not to
		 * `DEFAULT_ENERGY_PARAMS.freeTimeValue`, so that moving the default shows
		 * up here as the product decision it is.
		 */
		it('plans all 12 h of a 12-hour window at the shipped default λ₀', () => {
			const { evaluation } = optimizeSchedule(day, 12, DEFAULT_ENERGY_PARAMS);
			expect(DEFAULT_ENERGY_PARAMS.freeTimeValue).toBe(0.5);
			expect(evaluation.workHours).toBeCloseTo(12, 9);
		});

		/**
		 * …and what that default means is a property of the DAY, not of λ₀: the
		 * same 0.5 fills the whole window above and 38% here. That is why the
		 * default cannot be read off one probe day, and why raising it is not a
		 * free tuning move — one slider notch to λ₀ = 1 (the Lab's range is
		 * [0, 3] step 0.1) empties the plan on this portfolio entirely, and that
		 * optimum is real: satiated output over 4.5 h of these tasks is worth less
		 * than 12 h of leisure priced at 1 (§8.3).
		 */
		it('the same default tapers to 4.5 h on a light day, and λ₀ = 1 empties it', () => {
			const light = [makeTask(1, 'errand', 3, 5, 0.2, 0.2), makeTask(2, 'tidy', 2, 4, 0.1, 0.3)];

			for (const windowHours of [8, 10, 12, 14]) {
				expect(
					optimizeSchedule(light, windowHours, DEFAULT_ENERGY_PARAMS).evaluation.workHours,
				).toBeCloseTo(4.5, 9);
			}

			expect(
				optimizeSchedule(light, 12, {
					...DEFAULT_ENERGY_PARAMS,
					freeTimeValue: 1,
				}).evaluation.workHours,
			).toBe(0);
		});

		it('is deterministic', () => {
			const days = [dayFromPlan(0.9, 8), dayFromPlan(0.9, 12)];
			const a = fitStoppingValue(days, prior, DEFAULT_ENERGY_PARAMS);
			const b = fitStoppingValue(days, prior, DEFAULT_ENERGY_PARAMS);
			expect(a).toEqual(b);
		});
	});

	describe('live stop advisor (adviseStop, MATH.md §8.11)', () => {
		const singleTask = [makeTask(1, 'Deep work', 7, 6, 0.8, 0.2)];

		const singleDay = (hours: number, windowHours = 8): StopObservation => ({
			tasks: singleTask,
			windowHours,
			workedHours:
				hours > 0
					? [
							{
								taskId: 1,
								hours,
							},
						]
					: [],
		});

		/** Narrows to the priced arm; a test reaching this on the wrong arm fails. */
		const priced = (advice: StopAdvice | null) => {
			if (advice === null || advice.verdict === 'window-full') {
				throw new Error('expected a priced verdict');
			}

			return advice;
		};

		const workValue = (hours: number, windowHours = 8) => {
			const ev = evaluateSchedule(
				hours > 0
					? [
							{
								taskId: 1,
								hours,
							},
						]
					: [],
				singleTask,
				windowHours,
			);

			return ev.satiatedOutput + ev.terminalBonus;
		};

		it('prices the best next session of a single-task day exactly: max over whole-step durations of the average work-value gain per hour', () => {
			const worked = 1.5;
			const room = Math.floor((8 - worked) / DEFAULT_STEP_HOURS);
			let expected = -Infinity;
			let expectedHours = 0;

			for (let m = 1; m <= room; m++) {
				const hours = m * DEFAULT_STEP_HOURS;
				const avg = (workValue(worked + hours) - workValue(worked)) / hours;

				if (avg > expected) {
					expected = avg;
					expectedHours = hours;
				}
			}

			const advice = priced(adviseStop(singleDay(worked), DEFAULT_ENERGY_PARAMS));

			expect(advice.taskId).toBe(1);
			expect(advice.marginalValue).toBeCloseTo(expected, 12);
			expect(advice.sessionHours).toBeCloseTo(expectedHours, 12);
		});

		// MATH.md §8.11 shares §8.10's reconstruction and applies no censor, so the
		// recovered breaks reach the live card directly: the day's own break is read,
		// the fresh task enters at ITS canonical rank ahead of the logged work, and
		// the session stops at the clock the day has left.
		it('prices the best next session on the day’s own breaks, inside its clock', () => {
			const errand = makeTask(1, 'errand', 3, 2, 0, 0.3);
			const deep = makeTask(2, 'deep work', 9, 10, 0.9, 0.2);

			const observation: StopObservation = {
				tasks: [deep, errand],
				windowHours: 8,
				workedHours: [
					{
						taskId: 1,
						hours: 0.75,
						endedAt: LOG_ORIGIN + 0.75 * MS_PER_HOUR,
					},
					{
						taskId: 1,
						hours: 0.75,
						endedAt: LOG_ORIGIN + 6 * MS_PER_HOUR,
					},
				],
				openTaskIds: new Set([1, 2]),
			};

			const advice = priced(adviseStop(observation, DEFAULT_ENERGY_PARAMS));

			// The day reads [errand 0.75, rest 4.5, errand 0.75], a 6 h span of an 8 h
			// window: two steps is all the clock left, and the marginal is priced on
			// exactly the session offered. Three steps was what this day priced until
			// M42 (2026-08-21) — 2.25 h the day could not hold, and the schedule it
			// was priced on had to pay 2.25 h out of the break to fit.
			expect(advice.taskId).toBe(2);
			expect(advice.sessionHours).toBe(1.5);
			expect(advice.marginalValue).toBeCloseTo(1.42501, 5);
		});

		it('looks ahead past the warm-up ramp: continues when only a longer session clears λ₀ (probe 2026-08-03)', () => {
			// Hard, unloved task: long ϕ, so the first 45 min is mostly ramp and its
			// one-step marginal undersells the session. A one-step advisor stops here.
			const grind = [makeTask(1, 'Grind', 10, 2, 0.6, 0.2)];

			const value = (hours: number) => {
				const ev = evaluateSchedule(
					hours > 0
						? [
								{
									taskId: 1,
									hours,
								},
							]
						: [],
					grind,
					10,
				);

				return ev.satiatedOutput + ev.terminalBonus;
			};

			const oneStep = (value(DEFAULT_STEP_HOURS) - value(0)) / DEFAULT_STEP_HOURS;
			let bestAvg = -Infinity;

			for (let m = 1; m <= Math.floor(10 / DEFAULT_STEP_HOURS); m++) {
				const hours = m * DEFAULT_STEP_HOURS;

				bestAvg = Math.max(bestAvg, (value(hours) - value(0)) / hours);
			}

			// The fixture only tests something while the two straddle a λ₀.
			expect(bestAvg).toBeGreaterThan(oneStep);

			const advice = priced(
				adviseStop(
					{
						tasks: grind,
						windowHours: 10,
						workedHours: [],
					},
					{
						...DEFAULT_ENERGY_PARAMS,
						freeTimeValue: (oneStep + bestAvg) / 2,
					},
				),
			);

			expect(advice.verdict).toBe('continue');
			expect(advice.marginalValue).toBeCloseTo(bestAvg, 12);
		});

		it('continues at a mid-day checkpoint where the one-step arm would cry stop (λ₀ = 0.9, probe 2026-08-06)', () => {
			// scripts/stop-advisor.probe.ts measured the one-step arm false-stopping
			// on 14.2% of mid-day checkpoints at λ₀ = 0.9 against the session arm's
			// 1.3% (MATH.md §8.11). A rate is the sweep; this pins the MECHANISM on
			// one checkpoint of a day built the probe's WAY (not one of its 72
			// seeded days — the probe prints rates and dumps no exemplar) — ground
			// truth is the
			// optimizer's own plan under λ₀ = 0.9 walked chronologically, and the
			// advisor sees only the composition worked so far.
			//
			// Measured here: the one-step arm's best is 0.6924 (B's first step,
			// priced on the climb from p₀) or 0.6374 (one more step of A, well past
			// A's peak), both under λ₀; the session arm prices 3 h of B at 1.1164
			// and continues.
			const lambda = 0.9;

			const params = {
				...DEFAULT_ENERGY_PARAMS,
				freeTimeValue: lambda,
			};

			const windowHours = 12;
			const workedOnA = 6;
			const pair = [makeTask(1, 'Deep A', 9, 8, 0.5, 0.5), makeTask(2, 'Deep B', 9, 4, 0.5, 0.5)];
			// Truth here is CONTINUE: the plan spends its first 6 h on A (3.75 +
			// rest + 2.25) and still has 3.75 h of B to go, so a stop verdict at
			// this checkpoint would be a false stop.
			const plan = optimizeSchedule(pair, windowHours, params);
			let prefixOnA = 0;

			for (const b of plan.blocks) {
				if (b.taskId === null) continue;

				if (b.taskId !== 1) break;

				prefixOnA += b.hours;
			}

			const planWork = plan.blocks.reduce((sum, b) => sum + (b.taskId === null ? 0 : b.hours), 0);
			expect(prefixOnA).toBeGreaterThanOrEqual(workedOnA - 1e-9);
			expect(planWork).toBeGreaterThanOrEqual(workedOnA + DEFAULT_STEP_HOURS - 1e-9);

			const value = (blocks: ScheduleBlock[]) => {
				const ev = evaluateSchedule(blocks, pair, windowHours, params);

				return ev.satiatedOutput + ev.terminalBonus;
			};

			const base = value([
				{
					taskId: 1,
					hours: workedOnA,
				},
			]);

			const perHour = (blocks: ScheduleBlock[], hours: number) => (value(blocks) - base) / hours;

			const advice = priced(
				adviseStop(
					{
						tasks: pair,
						windowHours,
						workedHours: [
							{
								taskId: 1,
								hours: workedOnA,
							},
						],
					},
					params,
				),
			);

			// The one-step replica below is only honest if it shares adviseStop's
			// own base and canonical-rank placement (B ranks under A, so B's block
			// appends). Reproducing the SHIPPED recommendation's price from the
			// replica is that check: same search, two lookaheads.
			expect(advice.taskId).toBe(2);
			expect(advice.sessionHours).toBeCloseTo(3, 12);

			expect(advice.marginalValue).toBeCloseTo(
				perHour(
					[
						{
							taskId: 1,
							hours: workedOnA,
						},
						{
							taskId: 2,
							hours: 3,
						},
					],
					3,
				),
				12,
			);

			const oneStep = Math.max(
				perHour(
					[
						{
							taskId: 1,
							hours: workedOnA + DEFAULT_STEP_HOURS,
						},
					],
					DEFAULT_STEP_HOURS,
				),
				perHour(
					[
						{
							taskId: 1,
							hours: workedOnA,
						},
						{
							taskId: 2,
							hours: DEFAULT_STEP_HOURS,
						},
					],
					DEFAULT_STEP_HOURS,
				),
			);

			// Both halves of the claim: the naive advisor stops here, the shipped
			// one continues. Collapsing adviseStop back to m = 1 fails all three.
			expect(oneStep).toBeLessThan(lambda);
			expect(advice.marginalValue).toBeGreaterThan(lambda);
			expect(advice.verdict).toBe('continue');
		});

		it('verdict flips across the freeTimeValue threshold; the marginal itself is λ₀-free', () => {
			const day = singleDay(1.5);
			const base = priced(adviseStop(day, DEFAULT_ENERGY_PARAMS));

			const at = (freeTimeValue: number) =>
				priced(
					adviseStop(day, {
						...DEFAULT_ENERGY_PARAMS,
						freeTimeValue,
					}),
				);

			const generous = at(base.marginalValue - 0.01);
			const stingy = at(base.marginalValue + 0.01);

			expect(generous.verdict).toBe('continue');
			expect(stingy.verdict).toBe('stop');
			expect(generous.marginalValue).toBe(base.marginalValue);
			expect(stingy.marginalValue).toBe(base.marginalValue);
		});

		it('on a fresh morning it advises starting, and picks the lighter of two curve-twins', () => {
			// Identical curve (same difficulty/enjoyment), different demands: the
			// low-demand twin's first block drains less and gates higher, so the
			// argmax is known without assuming an amplitude order.
			const heavy = makeTask(1, 'Heavy', 8, 5, 0.9, 0.9);
			const light = makeTask(2, 'Light', 8, 5, 0.3, 0.3);

			const advice = priced(
				adviseStop(
					{
						tasks: [heavy, light],
						windowHours: 8,
						workedHours: [],
					},
					DEFAULT_ENERGY_PARAMS,
				),
			);

			expect(advice.verdict).toBe('continue');
			expect(advice.taskId).toBe(2);
		});

		it('degrades to stop as the day wears on: a λ₀ the fresh day clears, a worn day does not', () => {
			const fresh = priced(adviseStop(singleDay(0, 10), DEFAULT_ENERGY_PARAMS));
			const worn = priced(adviseStop(singleDay(6, 10), DEFAULT_ENERGY_PARAMS));

			expect(worn.marginalValue).toBeLessThan(fresh.marginalValue);
			expect(fresh.verdict).toBe('continue');
			expect(worn.verdict).toBe('stop');
		});

		it('recommends only candidate tasks, while non-candidate work still shapes the day', () => {
			// The non-candidate dominates every unfiltered max (higher amplitude,
			// lighter demands), so this test can only pass through the filter.
			const pair = [
				makeTask(1, 'Done already', 8, 8, 0.3, 0.2),
				makeTask(2, 'Still open', 4, 4, 0.5, 0.5),
			];

			const withHistory = priced(
				adviseStop(
					{
						tasks: pair,
						windowHours: 10,
						workedHours: [
							{
								taskId: 1,
								hours: 4.5,
							},
						],
						openTaskIds: new Set([2]),
					},
					DEFAULT_ENERGY_PARAMS,
				),
			);

			const withoutHistory = priced(
				adviseStop(
					{
						tasks: pair,
						windowHours: 10,
						workedHours: [],
						openTaskIds: new Set([2]),
					},
					DEFAULT_ENERGY_PARAMS,
				),
			);

			expect(withHistory.taskId).toBe(2);
			expect(withoutHistory.taskId).toBe(2);
			// The completed task's 4.5 h drained the reservoirs the open task needs,
			// so pricing it as if the day were fresh would be a different number.
			expect(withHistory.marginalValue).not.toBeCloseTo(withoutHistory.marginalValue, 6);
			expect(withHistory.marginalValue).toBeLessThan(withoutHistory.marginalValue);
		});

		// The sibling above ranks the LOGGED task first, so its probe lands last
		// either way. This is the other branch of `growBy`: a
		// candidate probed AHEAD of logged work, which is what makes the forward
		// reading order-dependent (MATH.md §8.11's bounds). Three tasks, with the
		// candidate at rank 1, so the position is the MIDDLE — insert-first,
		// append-last and canonical are three different numbers here, where two
		// tasks would let a constant index 0 pass for canonical.
		it('inserts an unlogged candidate at its canonical rank, between higher- and lower-amplitude logged work', () => {
			const trio = [
				makeTask(1, 'Deep work', 9, 9, 0.8, 0.2), // rank 0 by amplitude a + p₀
				makeTask(2, 'Review', 6, 6, 0.8, 0.2), // rank 1 — the candidate
				makeTask(3, 'Admin', 3, 3, 0.8, 0.2), // rank 2
			];

			const worked: ScheduleBlock[] = [
				{
					taskId: 1,
					hours: 2.25,
				},
				{
					taskId: 3,
					hours: 2.25,
				},
			];

			// Leaves room for exactly one step, so the advice IS the m = 1 probe.
			const windowHours = 4.5 + DEFAULT_STEP_HOURS;

			const value = (blocks: ScheduleBlock[]) => {
				const ev = evaluateSchedule(blocks, trio, windowHours);

				return ev.satiatedOutput + ev.terminalBonus;
			};

			const base = value(worked);
			const probe = (blocks: ScheduleBlock[]) => (value(blocks) - base) / DEFAULT_STEP_HOURS;

			const step: ScheduleBlock = {
				taskId: 2,
				hours: DEFAULT_STEP_HOURS,
			};

			const advice = priced(
				adviseStop(
					{
						tasks: trio,
						windowHours,
						workedHours: worked.map((b) => ({
							taskId: b.taskId!,
							hours: b.hours,
						})),
						openTaskIds: new Set([2]),
					},
					DEFAULT_ENERGY_PARAMS,
				),
			);

			expect(advice.sessionHours).toBeCloseTo(DEFAULT_STEP_HOURS, 12);
			expect(advice.marginalValue).toBeCloseTo(probe([worked[0], step, worked[1]]), 12);
			// Neither end of the day is the same number — which is the point of
			// pinning the convention rather than the value.
			expect(advice.marginalValue).not.toBeCloseTo(probe([step, ...worked]), 6);
			expect(advice.marginalValue).not.toBeCloseTo(probe([...worked, step]), 6);
		});

		it('returns null when no candidate is left to recommend', () => {
			expect(
				adviseStop(
					{
						...singleDay(1.5),
						openTaskIds: new Set(),
					},
					DEFAULT_ENERGY_PARAMS,
				),
			).toBeNull();
		});

		it('reports window-full when no whole step fits, including hours logged past the window', () => {
			expect(adviseStop(singleDay(7.6), DEFAULT_ENERGY_PARAMS)).toEqual({
				verdict: 'window-full',
			});

			expect(adviseStop(singleDay(9), DEFAULT_ENERGY_PARAMS)).toEqual({
				verdict: 'window-full',
			});
		});

		// The session priced must fit the clock the day has LEFT, not the hours it
		// worked (MATH.md §8.11): 3 h worked inside a 6 h logged span of an 8 h
		// window leaves worked-hours room for six steps and span room for two. The
		// second task is UNLOGGED and open, which is the only way a session longer
		// than one step ever wins — growing a warm session has a falling marginal.
		it('never prices a session past the day’s remaining clock', () => {
			const squeezed: StopObservation = {
				tasks: [...singleTask, makeTask(2, 'fresh work', 9, 10, 0.9, 0.2)],
				windowHours: 8,
				workedHours: [
					{
						taskId: 1,
						hours: 1.5,
						endedAt: LOG_ORIGIN + 1.5 * MS_PER_HOUR,
					},
					{
						taskId: 1,
						hours: 1.5,
						endedAt: LOG_ORIGIN + 6 * MS_PER_HOUR,
					},
				],
				openTaskIds: new Set([1, 2]),
			};

			expect(priced(adviseStop(squeezed, DEFAULT_ENERGY_PARAMS)).sessionHours).toBeCloseTo(
				2 * DEFAULT_STEP_HOURS,
				12,
			);

			// Read summed, the same day has no span to read and keeps the longer
			// session its worked hours have room for — the cap is the span's.
			expect(
				priced(
					adviseStop(
						{
							...squeezed,
							workedHours: [
								{
									taskId: 1,
									hours: 3,
								},
							],
						},
						DEFAULT_ENERGY_PARAMS,
					),
				).sessionHours,
			).toBeCloseTo(3 * DEFAULT_STEP_HOURS, 12);
		});

		// The gate is not the cap: `window-full` keeps reading WORKED hours, because
		// a user who still has hours must not be told the window is full on the
		// strength of a gap the reconstruction inferred. A day already past its
		// window is still advised on, at one step — the last checkpoint of the day
		// is the one a user reads to decide whether to keep going.
		it('advises on a day whose span is already past the window, at one step', () => {
			const advice = adviseStop(OVERRUN_DAY, DEFAULT_ENERGY_PARAMS);

			expect(priced(advice).sessionHours).toBeCloseTo(DEFAULT_STEP_HOURS, 12);
		});

		// The censor asymmetry §8.11 argues for, pinned as a witness (ROADMAP M39).
		// Both tasks come off the sliders — mental 1 / physical 0 / enjoyment 1 and
		// mental 9 / physical 2 / enjoyment 9 through `toEnergyTask`, which is where
		// the 9.6 comes from — because this witnesses APP-level behaviour.
		it('advises on a day whose bracket §8.10 censors for inverting', () => {
			const day: StopObservation = {
				tasks: [
					makeTask(1, 'weak errand', 1, 1, 0.1, 0),
					makeTask(2, 'the good work, unstarted', 9.6, 9, 0.9, 0.2),
				],
				windowHours: 8,
				workedHours: [
					{
						taskId: 1,
						hours: 2.25,
					},
				],
			};

			// The whole morning went to the weak task while the good one sat
			// unstarted: no λ₀ rationalizes stopping HERE, so the retrospective
			// reader refuses the day.
			expect(stopBracket(day, DEFAULT_ENERGY_PARAMS)).toBeNull();

			// …and that is exactly when the live card has something worth saying.
			const advice = priced(adviseStop(day, DEFAULT_ENERGY_PARAMS));

			expect(advice.verdict).toBe('continue');
			expect(advice.taskId).toBe(2);
			expect(advice.marginalValue).toBeGreaterThan(DEFAULT_ENERGY_PARAMS.freeTimeValue);
		});

		/* Goal — the stop advisor prices its session at the moment the card is READ,
		   not at the moment the last 🪫 row was written: the rest since that row
		   recovers the reservoirs (and decays the warm-up) before the candidate
		   session is placed, and the idle time counts against the clock the day has
		   left. A drained day that reads `stop` at its log reads `continue` an hour
		   later (MATH.md §8.11). */
		describe('read at a later moment (readAt)', () => {
			/** The day as read at `at` (epoch ms) — the moment the card is looked at. */
			const readAt = (day: StopObservation, at: number) => ({
				...day,
				readAt: at,
			});

			const valueOf = (blocks: ScheduleBlock[], tasks: EnergyTaskInput[], windowHours: number) => {
				const ev = evaluateSchedule(blocks, tasks, windowHours);

				return ev.satiatedOutput + ev.terminalBonus;
			};

			/**
			 * §8.11 run at a later moment: the best whole-step session appended AFTER
			 * `rest` hours of trailing idle time, over the lengths the clock still
			 * holds — worked hours for the room, worked + every break for the span,
			 * floored at one step.
			 */
			const bestSessionAfter = (
				logged: ScheduleBlock[],
				rest: number,
				taskId: number,
				tasks: EnergyTaskInput[],
				windowHours: number,
			) => {
				const worked = logged.filter((b) => b.taskId !== null).reduce((s, b) => s + b.hours, 0);
				const breaks = logged.filter((b) => b.taskId === null).reduce((s, b) => s + b.hours, 0);
				const room = Math.floor((windowHours - worked) / DEFAULT_STEP_HOURS + 1e-9);

				const longest = Math.max(
					1,
					Math.min(
						room,
						Math.floor((windowHours - worked - breaks - rest) / DEFAULT_STEP_HOURS + 1e-9),
					),
				);

				const base = valueOf(logged, tasks, windowHours);
				let best = {
					sessionHours: 0,
					marginalValue: -Infinity,
				};

				for (let m = 1; m <= longest; m++) {
					const hours = m * DEFAULT_STEP_HOURS;

					const grown: ScheduleBlock[] = [
						...logged,
						{
							taskId: null,
							hours: rest,
						},
						{
							taskId,
							hours,
						},
					];

					const marginalValue = (valueOf(grown, tasks, windowHours) - base) / hours;

					if (marginalValue > best.marginalValue)
						best = {
							sessionHours: hours,
							marginalValue,
						};
				}

				return best;
			};

			// 3 h worked in a 6 h logged span of an 8 h window: two steps of clock left,
			// and a fresh second task that outranks the logged one.
			const squeezed: StopObservation = {
				tasks: [...singleTask, makeTask(2, 'fresh work', 9, 10, 0.9, 0.2)],
				windowHours: 8,
				workedHours: [
					{
						taskId: 1,
						hours: 1.5,
						endedAt: LOG_ORIGIN + 1.5 * MS_PER_HOUR,
					},
					{
						taskId: 1,
						hours: 1.5,
						endedAt: LOG_ORIGIN + 6 * MS_PER_HOUR,
					},
				],
				openTaskIds: new Set([1, 2]),
			};

			// One row, so the day reads on the canonical fallback: the two hours since it
			// was written are rest the reservoirs spent recovering, and the session is
			// priced after them. Red today: the reading is the one at the log moment.
			it('prices the next session after the rest since the last log was written', () => {
				const logged: ScheduleBlock[] = [
					{
						taskId: 1,
						hours: 3,
					},
				];

				const day: StopObservation = {
					tasks: singleTask,
					windowHours: 8,
					workedHours: [
						{
							taskId: 1,
							hours: 3,
							endedAt: LOG_ORIGIN + 3 * MS_PER_HOUR,
						},
					],
				};

				const expected = bestSessionAfter(logged, 2, 1, singleTask, 8);

				const advice = priced(
					adviseStop(readAt(day, LOG_ORIGIN + 5 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
				);

				expect(advice.marginalValue).toBeCloseTo(expected.marginalValue, 12);
				expect(advice.sessionHours).toBeCloseTo(expected.sessionHours, 12);
			});

			// Two rows 3 h apart read as the day's own structure; the hour since the second
			// is one more break, and the logged task's session goes AFTER it as a new block
			// rather than extending the one it stopped.
			it('appends the session after the trailing rest on a day whose breaks it also read', () => {
				const logged: ScheduleBlock[] = [
					{
						taskId: 1,
						hours: 1.5,
					},
					{
						taskId: null,
						hours: 3,
					},
					{
						taskId: 1,
						hours: 1.5,
					},
				];

				const day: StopObservation = {
					tasks: singleTask,
					windowHours: 10,
					workedHours: [
						{
							taskId: 1,
							hours: 1.5,
							endedAt: LOG_ORIGIN + 1.5 * MS_PER_HOUR,
						},
						{
							taskId: 1,
							hours: 1.5,
							endedAt: LOG_ORIGIN + 6 * MS_PER_HOUR,
						},
					],
				};

				const expected = bestSessionAfter(logged, 1, 1, singleTask, 10);

				const advice = priced(
					adviseStop(readAt(day, LOG_ORIGIN + 7 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
				);

				expect(advice.marginalValue).toBeCloseTo(expected.marginalValue, 12);
				expect(advice.sessionHours).toBeCloseTo(expected.sessionHours, 12);
			});

			// Boxing and reading were written down together, so the day reads canonically
			// (boxing first) with no break between them; the hour since that one moment is
			// still rest. Guitar outranks reading, and §8.11 would seat it between the two —
			// but at read time its start is known: now, after everything logged.
			it('starts an unlogged candidate now, after the idle time, not at its canonical rank', () => {
				const logged: ScheduleBlock[] = [
					{
						taskId: 1,
						hours: 1.5,
					},
					{
						taskId: 3,
						hours: 1.5,
					},
				];

				const day: StopObservation = {
					tasks: PROBE_DAY,
					windowHours: 8,
					workedHours: [
						{
							taskId: 1,
							hours: 1.5,
							endedAt: LOG_ORIGIN + 3 * MS_PER_HOUR,
						},
						{
							taskId: 3,
							hours: 1.5,
							endedAt: LOG_ORIGIN + 3 * MS_PER_HOUR,
						},
					],
					openTaskIds: new Set([2]),
				};

				const expected = bestSessionAfter(logged, 1, 2, PROBE_DAY, 8);

				const advice = priced(
					adviseStop(readAt(day, LOG_ORIGIN + 4 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
				);

				expect(advice.taskId).toBe(2);
				expect(advice.marginalValue).toBeCloseTo(expected.marginalValue, 12);

				const canonical =
					(valueOf(
						[
							logged[0],
							{
								taskId: 2,
								hours: expected.sessionHours,
							},
							logged[1],
						],
						PROBE_DAY,
						8,
					) -
						valueOf(logged, PROBE_DAY, 8)) /
					expected.sessionHours;

				expect(advice.marginalValue).not.toBeCloseTo(canonical, 6);
			});

			// The `squeezed` day above: 3 h worked in a 6 h span of an 8 h window leaves
			// two steps of clock. Read 1.5 h after its last row, the idle time has used
			// them up — one step, the floor, is all that is priced.
			it('counts the idle time since the last log against the clock the day has left', () => {
				expect(
					priced(
						adviseStop(readAt(squeezed, LOG_ORIGIN + 7.5 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
					).sessionHours,
				).toBeCloseTo(DEFAULT_STEP_HOURS, 12);
			});

			// The cap the session needs: the squeezed day's 3 h of breaks and 1.5 h of
			// idle time exceed the 4.25 h that leave one step of room, so both are
			// scaled by the same 4.25/4.5 and the step fits the window uncut.
			it('scales the idle time with the day’s breaks so the floored step still fits', () => {
				const scale = (8 - 3 - DEFAULT_STEP_HOURS) / (3 + 1.5);

				const logged: ScheduleBlock[] = [
					{
						taskId: 1,
						hours: 1.5,
					},
					{
						taskId: null,
						hours: 3 * scale,
					},
					{
						taskId: 1,
						hours: 1.5,
					},
				];

				const base = valueOf(logged, squeezed.tasks, 8);

				const expected = Math.max(
					...[1, 2].map(
						(taskId) =>
							(valueOf(
								[
									...logged,
									{
										taskId: null,
										hours: 1.5 * scale,
									},
									{
										taskId,
										hours: DEFAULT_STEP_HOURS,
									},
								],
								squeezed.tasks,
								8,
							) -
								base) /
							DEFAULT_STEP_HOURS,
					),
				);

				expect(
					priced(
						adviseStop(readAt(squeezed, LOG_ORIGIN + 7.5 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
					).marginalValue,
				).toBeCloseTo(expected, 12);
			});

			// 7.25 h logged of an 8 h window leaves exactly one step: the idle time since
			// the row has no room to be shown, but the session still starts now — after
			// the logged work, not ahead of it at fresh work's higher canonical rank.
			it('starts the session right after the logged work when the idle time has no room to be shown', () => {
				const tasks = [...singleTask, makeTask(2, 'fresh work', 9, 10, 0.9, 0.2)];

				const day: StopObservation = {
					tasks,
					windowHours: 8,
					workedHours: [
						{
							taskId: 1,
							hours: 7.25,
							endedAt: LOG_ORIGIN + 7.25 * MS_PER_HOUR,
						},
					],
					openTaskIds: new Set([2]),
				};

				const logged: ScheduleBlock[] = [
					{
						taskId: 1,
						hours: 7.25,
					},
				];

				const step: ScheduleBlock = {
					taskId: 2,
					hours: DEFAULT_STEP_HOURS,
				};

				const probe = (blocks: ScheduleBlock[]) =>
					(valueOf(blocks, tasks, 8) - valueOf(logged, tasks, 8)) / DEFAULT_STEP_HOURS;

				const advice = priced(
					adviseStop(readAt(day, LOG_ORIGIN + 8 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
				);

				expect(advice.marginalValue).toBeCloseTo(probe([...logged, step]), 12);
				expect(advice.marginalValue).not.toBeCloseTo(probe([step, ...logged]), 6);
			});

			// The user-facing sentence: a 6 h grind that reads `stop` at its log (the
			// "worn day" above) reads `continue` one hour of rest later.
			it('flips a worn day from stop to continue an hour after its log', () => {
				const worn: StopObservation = {
					tasks: singleTask,
					windowHours: 10,
					workedHours: [
						{
							taskId: 1,
							hours: 6,
							endedAt: LOG_ORIGIN + 6 * MS_PER_HOUR,
						},
					],
				};

				expect(
					adviseStop(readAt(worn, LOG_ORIGIN + 7 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
				).toMatchObject({
					verdict: 'continue',
				});
			});

			// A backup restored from a fast clock can date a row past the moment it is
			// read; a negative delta floors at 0 like every other in `recoveredRest`. The
			// session still starts at the read moment — for a single logged task that is
			// the block it stopped, so the reading is the unread one.
			it('a read moment at or before the last log recovers no rest', () => {
				const day: StopObservation = {
					tasks: singleTask,
					windowHours: 8,
					workedHours: [
						{
							taskId: 1,
							hours: 1.5,
							endedAt: LOG_ORIGIN + 1.5 * MS_PER_HOUR,
						},
						{
							taskId: 1,
							hours: 1.5,
							endedAt: LOG_ORIGIN + 6 * MS_PER_HOUR,
						},
					],
				};

				const unread = adviseStop(day, DEFAULT_ENERGY_PARAMS);

				expect(
					adviseStop(readAt(day, LOG_ORIGIN + 6 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
				).toEqual(unread);

				expect(
					adviseStop(readAt(day, LOG_ORIGIN + 5 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
				).toEqual(unread);
			});

			it('a day whose rows carry no log moment has no clock to read', () => {
				expect(
					adviseStop(readAt(singleDay(1.5), LOG_ORIGIN + 10 * MS_PER_HOUR), DEFAULT_ENERGY_PARAMS),
				).toEqual(adviseStop(singleDay(1.5), DEFAULT_ENERGY_PARAMS));
			});
		});

		it('returns null when there is nothing to advise on', () => {
			expect(adviseStop(singleDay(1, 0), DEFAULT_ENERGY_PARAMS)).toBeNull();

			expect(
				adviseStop(
					{
						tasks: [],
						windowHours: 8,
						workedHours: [],
					},
					DEFAULT_ENERGY_PARAMS,
				),
			).toBeNull();
		});

		it('is deterministic', () => {
			const a = adviseStop(singleDay(1.5), DEFAULT_ENERGY_PARAMS);
			const b = adviseStop(singleDay(1.5), DEFAULT_ENERGY_PARAMS);

			expect(a).toEqual(b);
		});
	});

	describe('numeric verification (closed forms vs independent integration)', () => {
		const p = DEFAULT_ENERGY_PARAMS;

		it('reservoir closed form matches Euler integration of dC/dτ = −αwC + r·m·(1−(1−b)w)(1−C)', () => {
			const task = makeTask(1, 'x', 7, 4, 0.8, 0.3);
			const hours = 2.5;

			const ev = evaluateSchedule(
				[
					{
						taskId: 1,
						hours,
					},
				],
				[task],
				8,
				p,
			);

			const euler = (w: number, alpha: number) => {
				let C = 1;
				const n = 400000;
				const dt = hours / n;
				const rec = p.recoveryRate * p.restRecoveryMultiplier;
				const gate = 1 - (1 - p.microRecoveryFraction) * w;
				for (let i = 0; i < n; i++) C += dt * (-alpha * w * C + rec * gate * (1 - C));

				return C;
			};

			expect(ev.blocks[0].cogAfter).toBeCloseTo(euler(0.8, p.alphaCog), 5);
			expect(ev.blocks[0].physAfter).toBeCloseTo(euler(0.3, p.alphaPhys), 5);
		});

		it('simulateReservoirs agrees with evaluateSchedule end levels (the Burnout Risk core)', () => {
			const tasks = [makeTask(1, 'A', 7, 4, 0.8, 0.1), makeTask(2, 'B', 3, 8, 0.2, 0.7)];

			const blocks = [
				{
					taskId: 1,
					hours: 1.5,
				},
				{
					taskId: null,
					hours: 0.5,
				},
				{
					taskId: 2,
					hours: 2,
				},
			];

			// Window = span, so evaluateSchedule appends no tail rest.
			const ev = evaluateSchedule(blocks, tasks, 4, p);
			const sim = simulateReservoirs(blocks, tasks, p);
			expect(sim.endCog).toBeCloseTo(ev.endCog, 12);
			expect(sim.endPhys).toBeCloseTo(ev.endPhys, 12);
		});

		it('Simpson block output matches an independent fine midpoint integration at the ϕ floor', () => {
			// Near-floor ϕ inside a long block is the worst case for the quadrature's
			// 1024-node cap. Difficulty 1 beside demands 0.9/0.1 is DELIBERATELY off
			// the sliders — those demands project to difficulty 9.3 — because this
			// pins a bound, not a day: `enb-simpson-error.probe.ts` sweeps the
			// reachable surface per block length, and at this 8 h block the worst
			// reachable task reads slightly ABOVE this one — the 1e-4 below is a pin,
			// not the tight bound (ROADMAP M55).
			const fast = makeTask(1, 'fast', 1, 10, 0.9, 0.1);

			const constants = {
				c1: 0.1,
				c2: -0.05,
				c3: 0.05,
			}; // ϕ hits the 0.1h floor

			const hours = 8;

			const ev = evaluateSchedule(
				[
					{
						taskId: 1,
						hours,
					},
				],
				[fast],
				12,
				p,
				constants,
			);

			// Independent replica of the integrand p(s)·C_cog^wc·C_phys^wp, p in
			// its v2 form with §1's cap written out — difficulty 1 puts r = 1/E² at
			// 1, so this fixture exercises the cap as well as the ϕ floor.
			const E = mapEffort(1);
			const beta = mapEnjoyability(10);
			const phi = calculateFlowStateTime(E, beta, constants);
			const a = E * beta;
			const p0 = Math.min(beta / E, 0.9 * a);
			const k = (1 - p0 / a) / phi;
			const rec = p.recoveryRate * p.restRecoveryMultiplier;

			const law = (w: number, alpha: number) => {
				const gate = 1 - (1 - p.microRecoveryFraction) * w;
				const rho = alpha * w + rec * gate;

				return {
					rho,
					eq: (rec * gate) / rho,
				};
			};

			const lc = law(0.9, p.alphaCog);
			const lp = law(0.1, p.alphaPhys);

			const cAt = (l: { rho: number; eq: number }, t: number) =>
				l.eq + (1 - l.eq) * Math.exp(-l.rho * t);

			const n = 500000;
			let sum = 0;

			for (let i = 0; i < n; i++) {
				const u = ((i + 0.5) * hours) / n;

				sum +=
					(a * k * u + p0) *
					Math.exp(-k * u) *
					Math.pow(cAt(lc, u), 0.9) *
					Math.pow(cAt(lp, u), 0.1);
			}

			const numeric = (sum * hours) / n;
			expect(Math.abs(ev.blocks[0].output - numeric) / numeric).toBeLessThan(1e-4);
		});
	});

	describe('budget curve (suggestBudgetCurve, MATH.md §8.12)', () => {
		const tasks = [makeTask(1, 'A', 7, 5, 0.8, 0.2), makeTask(2, 'B', 4, 7, 0.2, 0.8)];

		it('sweeps the whole range on the step lattice, one point per step', () => {
			const curve = suggestBudgetCurve(tasks, DEFAULT_ENERGY_PARAMS, undefined, {
				maxBudgetHours: 6,
			});

			expect(curve.points.map((p) => p.budgetHours)).toEqual([
				0.75, 1.5, 2.25, 3, 3.75, 4.5, 5.25, 6,
			]);

			expect(curve.maxBudgetHours).toBe(6);
			expect(curve.freeTimeValue).toBe(DEFAULT_ENERGY_PARAMS.freeTimeValue);

			// Work never exceeds the budget it was solved under.
			for (const point of curve.points)
				expect(point.workHours).toBeLessThanOrEqual(point.budgetHours + 1e-9);
		});

		it('the recommendation is the SMALLEST budget reaching the best day value', () => {
			// ONE task at the default λ₀, which is where an interior knee actually lives:
			// satiety is per-task (§8.4), so a multi-task day always has a fresh task to
			// move to and runs to the cap. This one recommends 7.5 h of a 12 h sweep, so
			// nine points sit strictly below the best and seven tie it — both loops below
			// run, which is what makes "smallest" a tested claim rather than a
			// restatement. (The e2e's task, at the form's default sliders rather than
			// this one's, crosses at 8.25 h — same shape, different day.)
			const curve = suggestBudgetCurve([tasks[0]], DEFAULT_ENERGY_PARAMS);
			const best = Math.max(...curve.points.map((p) => p.dayValue));

			expect(curve.recommendedHours).toBe(7.5);

			const below = curve.points.filter((p) => p.budgetHours < curve.recommendedHours!);
			const atOrAbove = curve.points.filter((p) => p.budgetHours >= curve.recommendedHours!);

			// Non-vacuity: both sides are populated, so neither loop is skipped.
			expect(below.length).toBe(9);
			expect(atOrAbove.length).toBe(7);

			for (const point of below) expect(point.dayValue).toBeLessThan(best);

			for (const point of atOrAbove) expect(point.dayValue).toBeCloseTo(best, 12);
		});

		it('reports no recommendation when the best value is at the top of the range', () => {
			// λ₀ = 0 prices free time at nothing, so every extra hour is worth working
			// and the day value is still climbing when the sweep runs out. The cap is
			// deliberately not a whole number of steps: the top of the LATTICE is then
			// 4.5 h and not the 5 h cap, and reading the null against the cap would name
			// that last swept budget as a recommendation on a day that never stopped
			// climbing (MATH.md §8.12).
			const curve = suggestBudgetCurve(
				tasks,
				{
					...DEFAULT_ENERGY_PARAMS,
					freeTimeValue: 0,
				},
				undefined,
				{
					maxBudgetHours: 5,
				},
			);

			expect(curve.points[curve.points.length - 1].budgetHours).toBe(4.5);
			expect(curve.recommendedHours).toBeNull();
		});

		it('a high price on free time recommends a short day', () => {
			// λ₀ = 0.93 is where this fixture's knee comes inside a 6 h cap. Pinned
			// with the work and the marginal AT the recommendation, not just the
			// hours: a recommendation that books nothing is the failure mode this
			// test exists to catch, and `recommendedHours < 6` alone passes on it.
			const curve = suggestBudgetCurve(
				tasks,
				{
					...DEFAULT_ENERGY_PARAMS,
					freeTimeValue: 0.93,
				},
				undefined,
				{
					maxBudgetHours: 6,
				},
			);

			expect(curve.recommendedHours).toBe(3.75);

			const at = curve.points.find((p) => p.budgetHours === curve.recommendedHours)!;

			expect(at.workHours).toBeGreaterThan(0);
			expect(at.valuePerHour).toBeGreaterThan(0);
		});

		it('recommends nothing when no window beats not working at all', () => {
			// Priced above the whole board, the optimizer books nothing at any budget.
			// `dayValue` is then flat at the do-nothing day, and the sweep must say so
			// rather than name its first step: seeded from -Infinity the first budget
			// always "rises", which names a 45-minute day booking 0 h of work under
			// copy claiming an hour past it adds nothing (MATH.md §8.12).
			const curve = suggestBudgetCurve(
				tasks,
				{
					...DEFAULT_ENERGY_PARAMS,
					freeTimeValue: 3,
				},
				undefined,
				{
					maxBudgetHours: 6,
				},
			);

			expect(curve.recommendedHours).toBeNull();
			expect(curve.points.every((p) => p.workHours === 0)).toBe(true);
			expect(curve.points.every((p) => p.valuePerHour === 0)).toBe(true);
		});

		it('day value never falls as the budget grows — the running max', () => {
			// A fixture that ACTUALLY dips, found by search: `plan(b)` maximizes the
			// objective at its own window rather than this score, so the raw
			// common-horizon sweep falls 9.7947 → 9.7130 between 8.25 h and 9 h here.
			// Most fixtures never dip at all (§8.12 measures 0.4% of steps) and pass this
			// assertion with the running max deleted — mutation-verified, so keep THIS
			// fixture: it is the one that fails when the floor goes.
			const dipping = [makeTask(1, 'A', 5, 9, 0.2, 0.2), makeTask(2, 'B', 5, 5, 0.3, 0.7)];

			const curve = suggestBudgetCurve(dipping, DEFAULT_ENERGY_PARAMS, undefined, {
				maxBudgetHours: 9,
			});

			for (let i = 1; i < curve.points.length; i++)
				expect(curve.points[i].dayValue).toBeGreaterThanOrEqual(curve.points[i - 1].dayValue);

			// The flat step the floor produces, pinned by value: without it this point
			// reads below its predecessor and `valuePerHour` goes negative.
			const flat = curve.points.find((p) => p.budgetHours === 9)!;
			expect(flat.valuePerHour).toBe(0);
		});

		// The three properties the card's copy rests on. `plan(b)` books whole
		// steps, so `dayValue` is a staircase and its RAW difference is a spike
		// train: zero wherever a step failed to seat another block, then back up.
		// Measured on the raw definition, 0 of 60 seeded days fell monotonically
		// and 32 returned above zero after touching it. The majorant slope is what
		// makes "it never rises" and "the last positive step is the recommendation"
		// true statements (MATH.md §8.12, scripts/curve-shape.probe.ts).
		it('values an hour of window at the concave-majorant slope, which never rises', () => {
			const curve = suggestBudgetCurve(tasks, DEFAULT_ENERGY_PARAMS, undefined, {
				maxBudgetHours: 6,
			});

			// Every point, including the first: its predecessor is the do-nothing day,
			// so the shortest window swept carries a real marginal rather than a zero
			// standing in for a missing one.
			expect(curve.points[0].valuePerHour).toBeGreaterThan(0);

			for (let i = 0; i < curve.points.length; i++) {
				expect(curve.points[i].valuePerHour).toBeGreaterThanOrEqual(0);

				if (i > 0)
					expect(curve.points[i].valuePerHour).toBeLessThanOrEqual(
						curve.points[i - 1].valuePerHour + 1e-12,
					);
			}
		});

		it('redistributes the gain without inventing any: the slopes telescope to the level', () => {
			const curve = suggestBudgetCurve(tasks, DEFAULT_ENERGY_PARAMS, undefined, {
				maxBudgetHours: 6,
			});

			const summed = curve.points.reduce((sum, p) => sum + p.valuePerHour * DEFAULT_STEP_HOURS, 0);
			// From the do-nothing day, which is where the majorant starts — the same
			// score on the same horizon with an empty schedule, exactly as §8.12
			// writes it.
			const doNothing = evaluateSchedule([], tasks, 6, DEFAULT_ENERGY_PARAMS).objective;
			const climbed = curve.points[curve.points.length - 1].dayValue - doNothing;

			expect(summed).toBeCloseTo(climbed, 12);
		});

		it('is still above zero at the recommendation, and zero after it', () => {
			// One task satiates, so this day has a recommendation inside the range.
			const curve = suggestBudgetCurve([tasks[0]], DEFAULT_ENERGY_PARAMS);

			expect(curve.recommendedHours).not.toBeNull();

			for (const p of curve.points) {
				if (p.budgetHours <= curve.recommendedHours! - DEFAULT_STEP_HOURS / 2) continue;

				if (p.budgetHours < curve.recommendedHours! + DEFAULT_STEP_HOURS / 2)
					expect(p.valuePerHour).toBeGreaterThan(0);
				else expect(p.valuePerHour).toBe(0);
			}
		});

		it('has nothing to sweep with no tasks', () => {
			const curve = suggestBudgetCurve([], DEFAULT_ENERGY_PARAMS, undefined, {
				maxBudgetHours: 6,
			});

			expect(curve.points).toEqual([]);
			expect(curve.recommendedHours).toBeNull();
		});
	});

	describe('sampleTrajectory', () => {
		it('a cold start produces from the first minute: the first sample is p₀, every sample the classic curve behind the gate (MATH.md §8.2, §2)', () => {
			const task = makeTask(1, 'A', 7, 5, 0.7, 0);
			const { a, p0, k } = calculateTaskParams(task);

			const traj = sampleTrajectory(
				[
					{
						taskId: 1,
						hours: 1,
					},
				],
				[task],
				8,
			);

			expect(p0).toBeGreaterThan(0);
			expect(traj[0].rate).toBeCloseTo(p0, 12);

			for (const point of traj.filter((q) => q.taskId === 1)) {
				expect(point.rate).toBeCloseTo(
					productivity(point.t, a, p0, k) * Math.pow(point.cog, 0.7),
					12,
				);
			}
		});

		it('stays in [0,1] energy bounds, is time-ordered, and spans the window', () => {
			const tasks = [makeTask(1, 'A', 7, 5, 0.8, 0.2), makeTask(2, 'B', 4, 7, 0.2, 0.8)];
			const { blocks } = optimizeSchedule(tasks, 8);
			const traj = sampleTrajectory(blocks, tasks, 8);
			expect(traj[0].t).toBe(0);
			expect(traj[traj.length - 1].t).toBeCloseTo(8, 9);

			for (let i = 0; i < traj.length; i++) {
				expect(traj[i].cog).toBeGreaterThanOrEqual(0);
				expect(traj[i].cog).toBeLessThanOrEqual(1);
				expect(traj[i].phys).toBeGreaterThanOrEqual(0);
				expect(traj[i].phys).toBeLessThanOrEqual(1);
				expect(traj[i].rate).toBeGreaterThanOrEqual(0);

				if (i > 0) expect(traj[i].t).toBeGreaterThanOrEqual(traj[i - 1].t - 1e-12);
			}
		});
	});
});
