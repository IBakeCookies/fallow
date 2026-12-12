<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import type { EvaluatedBlock } from '#lib/business/model/zenith-energy.ts';
	import { cn } from '#lib/presentation/utils/index.ts';
	import { formatDuration, formatOffset } from '#lib/presentation/utils/duration-format.ts';
	import { FREE_EPSILON, isBlockDone } from '#lib/presentation/utils/plan-block.ts';
	import type { SeriesColors } from '#lib/presentation/utils/series-color.ts';

	interface Props {
		/** In schedule order; `taskId: null` is a rest block. */
		blocks: EvaluatedBlock[];
		/** The day's length, and the denominator of every width. Positive: a zero
		 *  window has no bar to draw, and the page offers the window field instead. */
		windowHours: number;
		/** The tail the optimizer left unplanned — it stopped before the day did. */
		trailingFreeHours: number;
		colors: SeriesColors;
		/** Ticked-off tasks. A reading over the plan: the allocator never sees
		 *  `completed` (business/model/AGENTS.md), so no block moves. */
		completedTaskIds: number[];
		class?: string;
	}

	let {
		blocks,
		windowHours,
		trailingFreeHours,
		colors,
		completedTaskIds,
		class: className,
	}: Props = $props();

	// Under this share a title truncates to an ellipsis, which reads as a rendering
	// fault rather than as a short block. The tooltip still names it.
	const LABEL_MIN_SHARE = 0.07;

	const share = (hours: number) => hours / windowHours;
	const width = (hours: number) => `width: ${share(hours) * 100}%`;
</script>

<div class={cn('flex h-12 w-full overflow-hidden rounded-lg border', className)}>
	{#each blocks as block (block.start)}
		{@const isDone = isBlockDone(block, completedTaskIds)}
		{@const tooltip = {
			title: block.title,
			start: formatOffset(block.start),
			end: formatOffset(block.start + block.hours),
			duration: formatDuration(block.hours),
		}}
		<div
			class="flex min-w-0 items-center justify-center border-r border-series-divider last:border-r-0"
			style="{width(block.hours)}; background-color: {colors.colorOf(block.taskId)}"
			title={isDone ? m.energy_block_tooltip_done(tooltip) : m.energy_block_tooltip(tooltip)}
		>
			{#if share(block.hours) > LABEL_MIN_SHARE}
				<!-- series-ink, not ty-primary: the ink is paired with the fill, which
				     each theme's own text colour is not. Capitalized like the task list
				     — one title, one casing. -->
				<span
					class="truncate px-box-3xs text-xs font-medium capitalize text-series-ink"
					class:line-through={isDone}
				>
					{isDone ? `✓${block.title}` : block.title}
				</span>
			{/if}
		</div>
	{/each}
	{#if trailingFreeHours > FREE_EPSILON}
		<div
			class="flex min-w-0 items-center justify-center bg-transparent"
			style={width(trailingFreeHours)}
			title={m.energy_free_time_tooltip({
				duration: formatDuration(trailingFreeHours),
			})}
		>
			{#if share(trailingFreeHours) > LABEL_MIN_SHARE}
				<span class="truncate px-box-3xs text-xs text-ty-silent">{m.energy_free()}</span>
			{/if}
		</div>
	{/if}
</div>
<div class="mt-text-2xs flex justify-between text-2xs text-ty-silent">
	<span>{formatOffset(0)}</span>
	<span>{formatOffset(windowHours)}</span>
</div>
