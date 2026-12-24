/**
 * The whole dashboard in one call: the day's plan plus every derived metric,
 * computed from one consistent set of inputs.
 *
 * This exists so the main page doesn't have to. Each metric below is scoped to
 * one of two task sets — the PLAN (every row the day holds) or the OPEN work
 * (the plan minus completed) — and
 * that choice is load-bearing math: a page that wires up twenty-five calls by
 * hand can silently mix them, and nothing can unit-test it there.
 * Numbers only: labels, thresholds and colors are presentation policy and live
 * in `#lib/presentation/utils/metric-descriptor.ts`.
 */

import type { CapacityPools, FitPosterior, UserConstants } from '#lib/business/model/zenith.ts';
import type { EnergyParams } from '#lib/business/model/zenith-energy.ts';
import type { Task } from '#lib/data/type/index.ts';
import {
	calculateAverageEnjoyment,
	calculateAverageMentalDifficulty,
	calculateAveragePhysicalDifficulty,
	calculateBottleneckTask,
	calculateLongestWarmUp,
	calculateBurnoutRisk,
	calculateCognitiveLoad,
	calculateCompletionRate,
	calculateDailyQuadrant,
	calculateDeepWorkRatio,
	calculateEnergyBalance,
	calculateFlowCoverage,
	calculateFrictionIndex,
	calculateGrindDensity,
	calculateHumanCapacity,
	calculateInterleavedOrder,
	calculateMomentum,
	calculatePhysicalLoad,
	calculatePlanSlackHours,
	calculatePlanSwitchHours,
	calculateQuickWins,
	calculateRecoveryRatio,
	calculateRewardDensity,
	calculateScheduleIntegrity,
	calculateTaskPlan,
	calculateTimeScarcity,
	calculateYieldIndex,
	calculateZenithGain,
	type DailyQuadrant,
	type SuggestedTask,
	type ZenithGain,
} from '#lib/business/model/metric/calculation.ts';

export interface DailyMetricsInput {
	tasks: Task[];
	availableHours: number;
	switchCost: number;
	pools: CapacityPools;
	constants: UserConstants;
	/** Makes the allocator hedge ϕ-uncertainty (MATH.md §5.1). */
	posterior?: FitPosterior;
	/** Energy params for Burnout Risk — defaults refined by the user's logs. */
	energyParams: EnergyParams;
}

export interface DailyMetrics {
	// ----- The plan -----
	/** The day's plan: every row it holds, with the hours the allocator gave it. */
	suggestedTasks: SuggestedTask[];
	activeTasks: SuggestedTask[];
	/** Task id → 1-based position in the suggested run order. */
	runOrder: Map<number, number>;
	/** Hours the plan deliberately leaves unspent (optimal stopping + pools). */
	planSlackHours: number;
	/** Hours the funded plan spends on transitions between its tasks. */
	planSwitchHours: number;
	remainingSuggestedHours: number;
	totalTasks: number;
	completedTasks: number;
	budgetHours: number;

	// ----- Metrics -----
	zenithGain: ZenithGain;
	completionRate: number;
	yieldIndex: number | null;
	flowCoverage: { reached: number; total: number };
	humanCapacity: ReturnType<typeof calculateHumanCapacity>;
	bottleneckTask: ReturnType<typeof calculateBottleneckTask>;
	longestWarmUp: ReturnType<typeof calculateLongestWarmUp>;
	timeScarcity: number;
	burnoutRisk: number;
	cognitiveLoad: number;
	physicalLoad: number;
	energyBalance: number;
	frictionIndex: number;
	/** `null` on a plan that books no hours — no allocated time, no character. */
	dailyQuadrant: DailyQuadrant | null;
	scheduleIntegrity: number;
	/** `null` when no task is left to do. */
	momentum: number | null;
	deepWorkRatio: number;
	quickWins: number;
	grindDensity: ReturnType<typeof calculateGrindDensity>;
	rewardDensity: number | null;
	recoveryRatio: { easy: number; hard: number } | null;
	averagePhysicalDifficulty: number;
	averageMentalDifficulty: number;
	averageEnjoyment: number;
}

export function calculateDailyMetrics(input: DailyMetricsInput): DailyMetrics {
	const { tasks, availableHours, switchCost, pools, constants, posterior, energyParams } = input;

	// One solve for the whole dashboard. Zenith Gain describes this same plan, so
	// it is handed the allocation rather than re-deriving it: the enumeration is
	// ~55ms at n = 12 and this runs inside a `$derived`, i.e. on every keystroke
	// in the budget field — and once more per candidate when the advisor
	// re-solves the day.
	const { suggestedTasks: plan, allocatedHours } = calculateTaskPlan(
		tasks,
		availableHours,
		switchCost,
		pools,
		constants,
		posterior,
	);

	const budget = Number(availableHours) || 0;
	const activeTasks = plan.filter((task) => !task.completed);
	const planSlackHours = calculatePlanSlackHours(plan, availableHours, switchCost);
	const planSwitchHours = calculatePlanSwitchHours(plan, switchCost);
	const cognitiveLoad = calculateCognitiveLoad(plan, availableHours);
	const physicalLoad = calculatePhysicalLoad(plan, availableHours);

	return {
		suggestedTasks: plan,
		activeTasks,
		// Alternates cognitive/physical tasks so the resting energy system
		// recovers (dual-pool model). Over the FUNDED PLAN, completed tasks
		// included: it is the sequence the list renders rows in, so an order that
		// depleted as work got done moved rows out from under the user.
		runOrder: new Map(calculateInterleavedOrder(plan).map((task, i) => [task.id, i + 1])),
		planSlackHours,
		planSwitchHours,
		remainingSuggestedHours: activeTasks.reduce((sum, task) => sum + task.suggestedHours, 0),
		totalTasks: tasks.length,
		completedTasks: tasks.filter((task) => task.completed).length,
		budgetHours: budget,

		// Task-set split: metrics describing the DAY'S PLAN take `plan` (completed
		// rows in — completing one must not move them, since its hours stay
		// allocated); remaining-work metrics take `activeTasks`. Feeding
		// activeTasks against the full
		// budget/pools mixes scopes: e.g. burnout risk ROSE when a task was checked
		// done (its T* left the overhang sum but the budget didn't shrink).
		zenithGain: calculateZenithGain(
			tasks,
			availableHours,
			switchCost,
			pools,
			constants,
			posterior,
			allocatedHours,
		),
		completionRate: calculateCompletionRate(plan),
		yieldIndex: calculateYieldIndex(plan),
		flowCoverage: calculateFlowCoverage(plan),
		humanCapacity: calculateHumanCapacity(plan, pools),
		// Next-up: both name something in the work still AHEAD, so both
		// deplete as the day is checked off — axis included. The bottleneck solves
		// its own binding pool from `activeTasks`, so it never points at a pool the
		// remaining work no longer draws on.
		bottleneckTask: calculateBottleneckTask(activeTasks, pools),
		longestWarmUp: calculateLongestWarmUp(activeTasks),
		// Plan-scoped like the rest of this family — the plan holds every task,
		// completed included — but it reads the ALLOCATION and not the bare list:
		// its switch bill is over the tasks the plan funds.
		timeScarcity: calculateTimeScarcity(plan, availableHours, switchCost),
		// Simulates the planned day through the reservoir law.
		burnoutRisk: calculateBurnoutRisk(plan, availableHours, switchCost, energyParams),
		cognitiveLoad,
		physicalLoad,
		energyBalance: calculateEnergyBalance(cognitiveLoad, physicalLoad),
		frictionIndex: calculateFrictionIndex(plan),
		dailyQuadrant: calculateDailyQuadrant(plan),
		scheduleIntegrity: calculateScheduleIntegrity(plan, availableHours, switchCost),
		// Momentum and quick wins are deliberately active-scoped ("what's ahead"):
		// completing a task removes it, so they respond as the day progresses
		// (2026-07-20).
		momentum: calculateMomentum(activeTasks),
		deepWorkRatio: calculateDeepWorkRatio(plan, availableHours),
		quickWins: calculateQuickWins(activeTasks),
		grindDensity: calculateGrindDensity(plan),
		rewardDensity: calculateRewardDensity(plan),
		recoveryRatio: calculateRecoveryRatio(plan),
		averagePhysicalDifficulty: calculateAveragePhysicalDifficulty(tasks),
		averageMentalDifficulty: calculateAverageMentalDifficulty(tasks),
		averageEnjoyment: calculateAverageEnjoyment(tasks),
	};
}
