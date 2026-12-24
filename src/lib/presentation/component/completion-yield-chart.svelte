<script lang="ts">
	/* The analytics Completion & yield card: one slot per day, or per 7-day
	   block in the year view, with both readings drawn the same way on the same 0–100 axis.

	   The same mark for both is the point — the card asks whether a day's yield
	   tracked what was finished, and that comparison is what two lines make cheap
	   and a bar against a line makes work. They are told apart by hue AND by the
	   dash, because several themes give the pair the same lightness.

	   The slot's reading is the only place the tasks-done count is printed. */

	import type { ChartPoint } from '#lib/presentation/utils/completion-chart-points.ts';
	import type { TrendSeries } from '#lib/presentation/utils/metric-trend-series.ts';
	import { DASH } from '#lib/presentation/utils/series-runs.ts';
	import LinePlot from '#lib/presentation/component/line-plot.svelte';
	import * as m from '#lib/paraglide/messages.js';

	interface Props {
		points: ChartPoint[];
		/** Names the whole plot — an <svg role="img"> has no other accessible name */
		ariaLabel: string;
		class?: string;
	}

	let { points, ariaLabel, class: className }: Props = $props();

	// Centred on its slot, so a reading sits over the label it belongs to — unlike
	// `metric-trend-chart`, which spreads its points edge to edge. The empty case says
	// "no data" itself rather than reusing `sub`, which happens to hold the same words: a
	// caller passing an empty `sub` would otherwise leave a tooltip that is a dangling dash.
	const slots = $derived(
		points.map((point, index) => ({
			at: (index + 0.5) / points.length,
			label: point.showLabel ? point.label : '',
			reading: `${point.full} — ${point.value === null ? m.ana_no_data() : `${point.value}% · ${point.sub}`}`,
		})),
	);

	const series = $derived<TrendSeries[]>([
		{
			label: m.metric_completion_rate(),
			values: points.map((point) => point.value),
			strokeClass: 'stroke-brand',
			fillClass: 'fill-brand',
			dash: DASH.dashed,
		},
		{
			label: m.metric_yield_index(),
			values: points.map((point) => point.line),
			strokeClass: 'stroke-brand-counter',
			fillClass: 'fill-brand-counter',
		},
	]);
</script>

<LinePlot {slots} {series} {ariaLabel} class={className} />
