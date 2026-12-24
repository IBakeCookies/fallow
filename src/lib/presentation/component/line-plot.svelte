<script lang="ts">
	/* The one plot behind the two analytics line charts: a fixed 0–100 axis, a reading
	   per slot and a legend. A caller says where its slots stand and what each reads.

	   Fixed viewBox at `w-full`. Colours are utility classes, not raw `var()` (STYLE.md). */

	import type { TrendSeries } from '#lib/presentation/utils/metric-trend-series.ts';
	import { runsOf } from '#lib/presentation/utils/series-runs.ts';
	import { cn } from '#lib/presentation/utils/index.ts';

	interface Slot {
		/** Where it stands on the axis: 0 is the left edge, 1 the right. */
		at: number;
		/** `''` where the axis prints none */
		label: string;
		/** Its readings in words, for the tooltip and for a screen reader. */
		reading: string;
	}

	interface Props {
		slots: Slot[];
		/** In the legend's order. A value's index is the slot it belongs to. */
		series: TrendSeries[];
		/** Names the whole plot — an <svg role="img"> has no other accessible name */
		ariaLabel: string;
		class?: string;
	}

	let { slots, series, ariaLabel, class: className }: Props = $props();

	const CHART = {
		w: 800,
		h: 180,
		top: 12,
		right: 8,
		bottom: 26,
		left: 34,
	};
	const innerW = CHART.w - CHART.left - CHART.right;
	const innerH = CHART.h - CHART.top - CHART.bottom;
	const yTicks = [0, 25, 50, 75, 100];
	const xPos = (at: number) => CHART.left + at * innerW;
	const yPos = (value: number) => CHART.top + innerH - (value / 100) * innerH;

	// The LAST line drawn is the one in front, and a SOLID line in front hides whatever
	// it crosses outright. So the solid ones go to the bottom, and the dotted and dashed
	// lines over them cut only where their own strokes land.
	const drawn = $derived(
		[...series]
			.sort((a, b) => Number(a.dash !== undefined) - Number(b.dash !== undefined))
			.map((line) => {
				const runs = runsOf(line.values, (index) => xPos(slots[index].at), yPos);

				return {
					...line,
					paths: runs
						.filter((run) => run.length > 1)
						.map((run) =>
							run
								.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
								.join(''),
						),
					dots: runs.filter((run) => run.length === 1).map((run) => run[0]),
				};
			}),
	);

	// A label centred ON a plot edge hangs half outside the viewBox and is clipped —
	// "Jul 31" rendering as "Jul" — so only those two turn.
	const anchorAt = (at: number) => {
		if (at <= 0) return 'start';

		return at >= 1 ? 'end' : 'middle';
	};

	// Each slot is hovered up to halfway to its neighbours, the first and last to the edge.
	const edgeAt = (index: number) => {
		if (index === 0) return xPos(0);

		if (index === slots.length) return xPos(1);

		return xPos((slots[index - 1].at + slots[index].at) / 2);
	};

	// Per-instance, because a document can hold more than one plot — the autodocs
	// page mounts every story of a file at once — and a shared mask id would have
	// the second plot cut against the first one's lines (STYLE.md on `$props.id()`).
	const maskId = $props.id();
</script>

<svg
	viewBox="0 0 {CHART.w} {CHART.h}"
	class={cn('mt-text-md w-full', className)}
	role="img"
	aria-label={ariaLabel}
>
	{#each yTicks as tick (tick)}
		<line
			x1={CHART.left}
			x2={CHART.w - CHART.right}
			y1={yPos(tick)}
			y2={yPos(tick)}
			class="stroke-line-soft"
			stroke-width="1"
		/>
		<text
			x={CHART.left - 6}
			y={yPos(tick) + 3}
			class="fill-ty-silent"
			font-size="9"
			text-anchor="end">{tick}</text
		>
	{/each}

	{#each slots as slot, i (i)}
		{#if slot.label !== ''}
			<text
				x={xPos(slot.at)}
				y={CHART.h - 8}
				class="fill-ty-silent"
				font-size="9"
				text-anchor={anchorAt(slot.at)}>{slot.label}</text
			>
		{/if}
	{/each}

	<!-- Each line is cut by a fat copy of every line ABOVE it, so a crossing shows
	     which is in front (STYLE.md, "mask out the lower one"). Each cut repeats its own
	     line's dasharray, which is what keeps two readings that coincide both visible: the
	     gaps cut nothing, so the line underneath shows through them. The topmost line is
	     cut by nothing. -->
	{#each drawn as line, i (line.label)}
		{@const above = drawn.slice(i + 1)}
		{#if above.length > 0}
			<mask
				id="{maskId}-{i}"
				maskUnits="userSpaceOnUse"
				x="0"
				y="0"
				width={CHART.w}
				height={CHART.h}
			>
				<!-- `white`/`black` are the mask's keep/cut channel, not colours to tokenise.
				     The ground is a path, since the stories count the plot's rects. -->
				<path d="M0,0H{CHART.w}V{CHART.h}H0Z" fill="white" />
				{#each above as over (over.label)}
					{#each over.paths as path (path)}
						<path
							d={path}
							fill="none"
							stroke="black"
							stroke-width="4.4"
							stroke-linejoin="round"
							stroke-dasharray={over.dash}
						/>
					{/each}
				{/each}
			</mask>
		{/if}

		<g mask={above.length > 0 ? `url(#${maskId}-${i})` : undefined}>
			{#each line.paths as path (path)}
				<path
					d={path}
					fill="none"
					stroke-width="1.8"
					stroke-linecap="round"
					stroke-linejoin="round"
					stroke-dasharray={line.dash}
					class={line.strokeClass}
				/>
			{/each}
			{#each line.dots as dot (dot.x)}
				<circle cx={dot.x} cy={dot.y} r="2.2" class={line.fillClass} />
			{/each}
		</g>
	{/each}

	<!-- Last, so the hover targets stay above the lines: a pointer needs no aim at 2px. -->
	{#each slots as slot, i (i)}
		<rect
			x={edgeAt(i)}
			y={CHART.top}
			width={edgeAt(i + 1) - edgeAt(i)}
			height={innerH}
			fill="transparent"
		>
			<title>{slot.reading}</title>
		</rect>
	{/each}
</svg>

<!-- `role="img"` prunes the plot's own subtree, tooltips included, so the per-slot
     readings are announced here or nowhere. -->
<div class="sr-only">
	{#each slots as slot, i (i)}
		<p>{slot.reading}</p>
	{/each}
</div>

{#if series.length > 1}
	<div class="mt-text-2xs flex flex-wrap gap-grid-md text-xs text-ty-silent">
		{#each series as line (line.label)}
			<span class="flex items-center gap-grid-2xs">
				<!-- The same stroke with the same dasharray: a `bg-*` bar cannot draw a dotted
				     line. 20 wide so `dashed` reads as dash-gap-dash. -->
				<svg width="20" height="4" aria-hidden="true" class="shrink-0">
					<line
						x1="0"
						y1="2"
						x2="20"
						y2="2"
						stroke-width="2"
						stroke-linecap="round"
						stroke-dasharray={line.dash}
						class={line.strokeClass}
					/>
				</svg>
				{line.label}
			</span>
		{/each}
	</div>
{/if}
