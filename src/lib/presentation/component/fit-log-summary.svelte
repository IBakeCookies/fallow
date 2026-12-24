<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '#lib/paraglide/messages.js';
	import { localizedHref } from '#lib/presentation/utils/localized-href.ts';
	import { cn } from '#lib/presentation/utils/index.ts';

	interface Props {
		label: string;
		count: number;
		confirmLabel: string;
		resetLabel: string;
		resetTitle?: string;
		withHistoryLink?: boolean;
		onreset?: () => void;
		class?: string;
	}

	let {
		label,
		count,
		confirmLabel,
		resetLabel,
		resetTitle,
		withHistoryLink = true,
		onreset,
		class: className,
	}: Props = $props();

	const id = $props.id();

	// Confirm focuses Cancel, so a stray Enter cannot wipe the logs; cancel hands focus
	// back to the trigger. Plain `let`, not `$state`: it must not re-run the attachment.
	let confirmingReset = $state(false);
	let returningFromCancel = false;

	// The confirm pair lives inside `count > 0`; the row above can drop the last log while
	// it is open, and it would re-arm itself, focused, on the next log.
	$effect(() => {
		if (count === 0) confirmingReset = false;
	});
</script>

<div
	class={cn('flex flex-wrap items-center justify-between gap-x-grid-xs gap-y-text-2xs', className)}
>
	<p class="text-xs text-ty-silent">{label}</p>

	{#if count > 0}
		<!-- Wraps rather than shrinks: the confirm sentence sits in a quarter-width
		     card on the root page, and `shrink-0` pushed “Cancel” past its padding. -->
		<span class="flex flex-wrap items-center gap-grid-xs text-xs">
			{#if confirmingReset}
				<span id="{id}-confirm" class="text-ty-silent">{confirmLabel}</span>
				<!-- Described by the question, not renamed to it: a name without its own visible
				     "Reset" in it fails WCAG 2.5.3. -->
				<button
					type="button"
					aria-describedby="{id}-confirm"
					class="font-medium text-danger hover:text-danger-strong"
					onclick={() => {
						onreset?.();
						confirmingReset = false;
					}}
				>
					{m.common_reset()}
				</button>
				<button
					type="button"
					class="text-ty-silent hover:text-ty-secondary"
					{@attach (node) => node.focus()}
					onclick={() => {
						returningFromCancel = true;
						confirmingReset = false;
					}}
				>
					{m.common_cancel()}
				</button>
			{:else}
				{#if withHistoryLink}
					<a
						href={`${localizedHref(resolve('analytics'))}#log-history`}
						class="hint-underline text-ty-silent transition hover:text-ty-secondary"
					>
						{m.fit_logs_open_history()}
					</a>
				{/if}
				{#if onreset}
					<button
						type="button"
						class="text-ty-silent transition hover:text-danger"
						title={resetTitle}
						{@attach (node) => {
							if (returningFromCancel) {
								returningFromCancel = false;
								node.focus();
							}
						}}
						onclick={() => (confirmingReset = true)}
					>
						{resetLabel}
					</button>
				{/if}
			{/if}
		</span>
	{/if}
</div>
