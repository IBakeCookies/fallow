<script lang="ts">
	/* One calibrated parameter over the days its fit was recorded.
	   The DEFAULT is part of the drawn range: scaling to the data alone turns a fit
	   that has barely moved into a dramatic climb, and there is no axis to say so. */

	import { cn } from '#lib/presentation/utils/index.ts';

	interface Props {
		/** Ascending by recorded day; at least two, or the caller renders nothing */
		values: number[];
		defaultValue: number;
		ariaLabel: string;
		class?: string;
	}

	let { values, defaultValue, ariaLabel, class: className }: Props = $props();

	const CHART = {
		w: 64,
		h: 18,
		pad: 2,
	};

	const scale = $derived.by(() => {
		const low = Math.min(defaultValue, ...values);
		const high = Math.max(defaultValue, ...values);
		const span = high - low;
		const plotH = CHART.h - 2 * CHART.pad;

		// A fit that never moved off its default has zero span: pin it to the middle
		// rather than dividing by it, which would draw every y as NaN.
		return (value: number) =>
			span > 0 ? CHART.pad + (1 - (value - low) / span) * plotH : CHART.h / 2;
	});

	const xAt = $derived(
		(index: number) => CHART.pad + (index / (values.length - 1)) * (CHART.w - 2 * CHART.pad),
	);

	const path = $derived(
		values
			.map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${scale(v).toFixed(1)}`)
			.join(''),
	);

	const defaultY = $derived(scale(defaultValue).toFixed(1));
</script>

<svg
	viewBox="0 0 {CHART.w} {CHART.h}"
	class={cn('h-4.5 w-16 shrink-0', className)}
	role="img"
	aria-label={ariaLabel}
>
	<line
		x1={CHART.pad}
		x2={CHART.w - CHART.pad}
		y1={defaultY}
		y2={defaultY}
		class="stroke-line-strong"
		stroke-width="1"
		stroke-dasharray="3 2"
	/>
	<path d={path} fill="none" stroke-width="1.5" stroke-linejoin="round" class="stroke-brand" />
</svg>
