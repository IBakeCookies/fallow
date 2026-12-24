<script lang="ts">
	/* The analytics Load trend card: one slot per label, every series on the same
	   0–100% axis its readings are already given on. What a slot stands for is
	   `metricTrendSeries`' to decide — a day, or a 7-day block on the year range. */

	import type { TrendSeries } from '#lib/presentation/utils/metric-trend-series.ts';
	import LinePlot from '#lib/presentation/component/line-plot.svelte';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		/** One per slot; `''` on the slots the axis does not print. The slot count every
		 *  series is drawn against — a value's index is the slot it belongs to. */
		labels: string[];
		/** Every slot in full, one per label: what its readings are said under. */
		names: string[];
		series: TrendSeries[];
		/** Names the whole plot — an <svg role="img"> has no other accessible name */
		ariaLabel: string;
		class?: string;
	}

	let { labels, names, series, ariaLabel, class: className }: Props = $props();

	const readingAt = (index: number) => {
		const read = series.flatMap(({ label, values }) =>
			values[index] == null ? [] : `${label} ${Math.round(values[index])}%`,
		);

		return `${names[index]} — ${read.length > 0 ? read.join(' · ') : m.ana_no_data()}`;
	};

	// Spread edge to edge. A single slot has no interval to spread over, so it sits in
	// the middle rather than at a division by zero.
	const slots = $derived(
		labels.map((label, index) => ({
			at: labels.length === 1 ? 0.5 : index / (labels.length - 1),
			label,
			reading: readingAt(index),
		})),
	);
</script>

<LinePlot {slots} {series} {ariaLabel} class={className} />
