/**
 * Banding policy: a reading → one of four bands, and a band → the tokens and
 * the words that render it.
 *
 * Presentation policy on purpose — calling a number good or bad is a display
 * decision, not domain math, so the thresholds live here and not with the
 * metric model. Nothing in this file computes a reading.
 *
 * A view model carries the **band** (`Metric.band`, `AdviceRow.beforeBand`),
 * never a class string. Keying anything off `text-success` makes renaming a
 * token a silent behaviour change: that is how the dashboard's screen-reader
 * band text was wired, and a `-strong` swap would have dropped it with nothing
 * failing.
 */

import type { AdviceAxis } from '#lib/business/model/metric/plan-advice.ts';
import * as m from '#lib/paraglide/messages.js';

export const BANDS = ['success', 'neutral', 'warning', 'critical'] as const;

export type Band = (typeof BANDS)[number];

/** Value colour per band: `-strong`, the rung that is text (STYLE.md). */
export const BAND_TEXT_CLASS: Record<Band, string> = {
	success: 'text-success-strong',
	neutral: 'text-ty-primary',
	warning: 'text-warning-strong',
	critical: 'text-danger-strong',
};

/**
 * Ink for the diagonal stripes of the `hatch` utility, which paints in
 * `currentColor` — the day's rails warm up in their block's band. `neutral` is
 * `ty-ghost` rather than `BAND_TEXT_CLASS`'s primary ink: a hatch is a texture
 * behind nothing, so the bandless one goes quiet instead of loud.
 */
export const BAND_HATCH_CLASS: Record<Band, string> = {
	success: 'text-success-line',
	neutral: 'text-ty-ghost',
	warning: 'text-warning-line',
	critical: 'text-danger-line',
};

/** Fill per band, for completion bars — the same bands, so the same thresholds. */
export const BAND_BAR_CLASS: Record<Band, string> = {
	success: 'bg-success',
	neutral: 'bg-ty-secondary',
	warning: 'bg-warning',
	critical: 'bg-danger',
};

/** Badge fill per band: the tint and its `-strong` ink. Neutral is empty; the caller picks the outline variant. */
export const BAND_BADGE_CLASS: Record<Band, string> = {
	success: 'bg-success-tint text-success-strong',
	neutral: '',
	warning: 'bg-warning-tint text-warning-strong',
	critical: 'bg-danger-tint text-danger-strong',
};

/**
 * The band in words, for the text a screen reader hears where colour is
 * otherwise the only carrier (WCAG 1.4.1). Read per call rather than baked into
 * a table, so it follows a locale switch.
 *
 * Neutral is `null` on purpose: `text-ty-primary` is the default value colour
 * and says nothing, so silence is the honest equivalent.
 */
export function bandLabel(band: Band): string | null {
	switch (band) {
		case 'success':
			return m.metric_band_optimal();
		case 'neutral':
			return null;
		case 'warning':
			return m.metric_band_caution();
		case 'critical':
			return m.metric_band_critical();
	}
}

export function getBandBiggerBetter(value: number): Band {
	if (value >= 75) return 'success';

	if (value >= 50) return 'neutral';

	if (value >= 25) return 'warning';

	return 'critical';
}

/**
 * A day's completion, on every screen that bands one. The reading is honest at 0%
 * but the band is not: an untouched day is the starting state, not a critical one,
 * and colouring it red on first paint is what makes every other warning easy to
 * ignore.
 */
export function getBandCompletion(completionRate: number, completedTasks: number): Band {
	return completedTasks > 0 ? getBandBiggerBetter(completionRate) : 'neutral';
}

export function getBandSmallerBetter(value: number): Band {
	if (value <= 25) return 'success';

	if (value <= 50) return 'neutral';

	if (value <= 75) return 'warning';

	return 'critical';
}

/**
 * Deep Work has an interior optimum, so neither monotone band fits: a quarter
 * to 60% of the budget in sustained focus is the shape the row is for — 60 is
 * where Burnout Risk starts bending upward over seeded days — and
 * `getBandBiggerBetter` used to colour a day that is three quarters deep work
 * 'Optimal' beside a Cognitive Load warning about the same hours.
 *
 * It never warns. Outside the optimum the row goes quiet, because a shallow day
 * is a shape rather than a defect, and depletion above it belongs to Burnout
 * Risk — the split that took the burnout claim off Momentum for the same
 * reason.
 */
export function getBandDeepWork(value: number): Band {
	return value >= 25 && value <= 60 ? 'success' : 'neutral';
}

/**
 * Flow Coverage's own criterion — hours ≥ ϕ — narrowed to one task, so the
 * timeline block, the Longest Warm-Up row and the draft panel cannot disagree
 * about whether an allocation reaches flow (AGENTS.md R3).
 */
export function getBandFlowReached(hours: number, flowStateTime: number): Band {
	return hours >= flowStateTime ? 'success' : 'warning';
}

export function getBandZenithGain(gainPercent: number): Band {
	if (gainPercent >= 15) return 'success';

	if (gainPercent >= 5) return 'neutral';

	return 'warning';
}

export function getBandQuickWins(quickWins: number): Band {
	return quickWins > 0 ? 'success' : 'neutral';
}

/**
 * The ratio has to hold, not merely be non-zero: one easy task against thirty
 * hard ones is not a day that funds its own recovery.
 */
export function getBandRecoveryRatio(easy: number, hard: number): Band {
	return easy >= hard ? 'success' : 'warning';
}

/**
 * A signed change in three bands, not two: a rounded small loss arrives as -0,
 * which `>= 0` would read as a win. A tie is neither. Only the loss's severity
 * differs per caller.
 */
function getBandBySign(value: number, lossBand: Band): Band {
	if (value > 0) return 'success';

	if (value < 0) return lossBand;

	return 'neutral';
}

export function getBandValueVsClassic(valueVsClassic: number): Band {
	return getBandBySign(valueVsClassic, 'warning');
}

/** `null` is a day with nothing left to do. */
export function getBandMomentum(momentum: number | null): Band {
	return momentum === null ? 'neutral' : getBandBySign(momentum, 'warning');
}

export function getBandCompletionRateDelta(delta: number): Band {
	return getBandBySign(delta, 'critical');
}

/**
 * Which pool the day leans on, from the cognitive share. The word on the row
 * and the colour behind it are the same call: two copies of `> 60 / < 40` drift
 * into a day labelled "Balanced" and banded a warning.
 */
export function energyBalanceSkew(value: number): 'cognitive' | 'physical' | 'balanced' {
	if (value > 60) return 'cognitive';

	if (value < 40) return 'physical';

	return 'balanced';
}

/**
 * That word AND the share behind it — "Cognitive Heavy 71%" — because the word
 * alone is coarser than the number the advisor searches on, and both the metric
 * row and the advice card print it.
 *
 * Measured, not assumed (`adv3-advice-display-resolution.probe.ts`,
 * 2026-08-08): on 600 seeded days the advice card rendered 593 Energy Balance
 * options, and 365 of them — 61.6% — printed the same word as the row they sat
 * under, hiding a median 1.7 and up to 39.3 points of improvement. The worst
 * case moved the share 0.0 → 39.3 and read "Physical Heavy" on both sides, an
 * option that looks like a no-op and is not. No other axis lost a single option
 * this way (0 of 811), because the rest print percentages already.
 *
 * Shown rather than suppressed: dropping those options would have emptied 99 of
 * 274 Energy Balance rows outright, discarding the largest improvement the day
 * had on the axis (median 6.2, max 39.3) on a day that still reads badly.
 *
 * One definition for both callers (AGENTS.md R3) — the three words were already
 * spelled twice, which is how the card and the dashboard could have come apart.
 * The number is the caller's, because whole percent hides a real move of its own
 * and only the card can see the reading it would collide with.
 */
export function energyBalanceReading(
	value: number,
	// The rendered number, so the one caller that needs more than whole percent
	// can widen it without this module taking a locale (`plan-advice-descriptor`).
	percent: string = String(Math.round(value)),
): string {
	return m.metric_energy_balance_reading({
		skew: {
			cognitive: m.metric_cognitive_heavy(),
			physical: m.metric_physical_heavy(),
			balanced: m.metric_balanced(),
		}[energyBalanceSkew(value)],
		percent,
	});
}

/**
 * The band policy for every reading the plan advisor can search on, exported
 * because the advice card decides WHICH findings to surface from exactly the
 * good/bad call the metric rows are coloured by (AGENTS.md R3 — one definition,
 * not two copies of the same thresholds). `satisfies` keeps it total over the
 * axes.
 *
 * Plus `grindDensity`, which the dashboard row bands but the advisor does not
 * search on. The two sets came apart when that axis was
 * retired; a row still needs a colour.
 */
export const AXIS_BAND = {
	burnoutRisk: (value: number) => getBandSmallerBetter(value),
	humanCapacity: (value: number): Band =>
		value <= 75 ? 'success' : value <= 100 ? 'neutral' : 'critical',
	// Load only reads as a problem past 70%; below that it is just how the day is
	// shaped.
	cognitiveLoad: (value: number) => getBandSmallerBetter(value > 70 ? value : 0),
	physicalLoad: (value: number) => getBandSmallerBetter(value > 70 ? value : 0),
	energyBalance: (value: number): Band =>
		energyBalanceSkew(value) === 'balanced' ? 'success' : 'warning',
	frictionIndex: (value: number) => getBandSmallerBetter(value),
	grindDensity: (value: number) => getBandSmallerBetter(value),
	timeScarcity: (value: number) => getBandSmallerBetter(value),
	scheduleIntegrity: (value: number) => getBandBiggerBetter(value),
	// Anything short of full means some task in the plan never reaches ϕ — the
	// condition the advisor searches on. Never critical: on 89% of
	// seeded days this already bands warning, and a headline row that shouts daily
	// is a row nobody reads.
	flowCoverage: (value: number): Band => (value >= 100 ? 'success' : 'warning'),
} satisfies Record<AdviceAxis | 'grindDensity', (value: number) => Band>;

/** Whether a reading is bad enough to be worth advice about. */
export function isOutOfBand(axis: AdviceAxis, value: number): boolean {
	const band = AXIS_BAND[axis](value);

	return band === 'warning' || band === 'critical';
}
