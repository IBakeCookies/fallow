<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { cn } from '#lib/presentation/utils/index.ts';
	import type { EvaluatedBlock } from '#lib/business/model/zenith-energy.ts';
	import { formatDuration, formatOffset } from '#lib/presentation/utils/duration-format.ts';
	import { formatDecimals } from '#lib/presentation/utils/number-format.ts';
	import { FREE_EPSILON, isBlockDone } from '#lib/presentation/utils/plan-block.ts';
	import type { SeriesColors } from '#lib/presentation/utils/series-color.ts';

	interface Props {
		/** In schedule order; `taskId: null` is a rest block. */
		blocks: EvaluatedBlock[];
		/** The day's length, which is where the free-time row ends. */
		windowHours: number;
		/** The tail the optimizer left unplanned. */
		trailingFreeHours: number;
		/** Where the plan stops — the free-time row starts there, not at the last block. */
		plannedHours: number;
		colors: SeriesColors;
		/** The reader's locale tag: each block's output is a decimal. */
		locale: string;
		/** Ticked-off tasks. A reading over the plan: the allocator never sees
		 *  `completed` (business/model/AGENTS.md), so no block moves and no figure changes. */
		completedTaskIds: number[];
		class?: string;
	}

	let {
		blocks,
		windowHours,
		trailingFreeHours,
		plannedHours,
		colors,
		locale,
		completedTaskIds,
		class: className,
	}: Props = $props();
</script>

{#if blocks.length === 0}
	<p class={cn('mt-text-md text-sm text-ty-silent', className)}>{m.energy_nothing_scheduled()}</p>
{:else}
	<ul class={cn('mt-text-md space-y-text-xs', className)}>
		{#each blocks as block (block.start)}
			{@const isDone = isBlockDone(block, completedTaskIds)}
			<li class="flex items-center gap-grid-xs text-sm" class:opacity-60={isDone}>
				<!-- The ring, not the fill, is what makes a 10px dot visible: a series fill
				     sits close to its surface by design (STYLE.md). -->
				<span
					class="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-series-divider"
					style="background-color: {colors.colorOf(block.taskId)}"
				></span>
				<span class="w-28 shrink-0 tabular-nums text-ty-silent">
					{formatOffset(block.start)}–{formatOffset(block.start + block.hours)}
				</span>
				<span
					class="min-w-0 flex-1 truncate {block.taskId === null
						? 'text-ty-silent italic'
						: isDone
							? 'capitalize text-ty-silent line-through'
							: 'capitalize text-ty-primary'}"
				>
					{block.title}
				</span>
				{#if isDone}
					<!-- The bar says this in a `title`, which is not an accessible name; the list
					     is the announced reading of the same block. -->
					<span class="sr-only">{m.energy_block_done()}</span>
				{/if}
				<span class="shrink-0 text-xs text-ty-silent">{formatDuration(block.hours)}</span>
				{#if block.taskId === null}
					<!-- Rest has no output to report; it is what makes the next block's output
					     possible, which the column cannot say in a number. -->
					<span class="w-20 shrink-0 text-right text-xs text-ty-silent">{m.energy_recovery()}</span>
				{:else}
					<span class="w-20 shrink-0 text-right text-xs tabular-nums text-brand-strong">
						{m.energy_output_suffix({
							output: formatDecimals(block.output, 2, locale),
						})}
					</span>
				{/if}
			</li>
		{/each}
		{#if trailingFreeHours > FREE_EPSILON}
			<li class="flex items-center gap-grid-xs text-sm">
				<span class="h-2.5 w-2.5 shrink-0 rounded-full border border-line-strong"></span>
				<span class="w-28 shrink-0 tabular-nums text-ty-silent">
					{formatOffset(plannedHours)}–{formatOffset(windowHours)}
				</span>
				<span class="flex-1 text-ty-silent italic">{m.energy_free_time()}</span>
				<span class="shrink-0 text-xs text-ty-silent">{formatDuration(trailingFreeHours)}</span>
				<span class="w-20"></span>
			</li>
		{/if}
	</ul>
{/if}
