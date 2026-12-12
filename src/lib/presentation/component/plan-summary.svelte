<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { cn } from '#lib/presentation/utils/index.ts';
	import * as Tooltip from '#lib/presentation/component/ui/tooltip/index.ts';
	import { BAND_TEXT_CLASS, getBandValueVsClassic } from '#lib/presentation/utils/band.ts';
	import { formatDuration } from '#lib/presentation/utils/duration-format.ts';
	import { formatDecimals, formatSignedPercent } from '#lib/presentation/utils/number-format.ts';

	interface Props {
		totalOutput: number;
		/** Fractions of full as the last worked block leaves them, before the
		 *  evening's recovery */
		endCog: number;
		endPhys: number;
		workHours: number;
		/** This plan against the classic allocator's, under the model's own objective, in per cent */
		valueVsClassic: number | null;
		/** The reader's locale tag the total output and the vs-classic percent print in. */
		locale: string;
		class?: string;
	}

	let {
		totalOutput,
		endCog,
		endPhys,
		workHours,
		valueVsClassic,
		locale,
		class: className,
	}: Props = $props();
</script>

<div
	class={cn(
		'mt-text-lg grid grid-cols-2 gap-grid-md border-t border-line-soft pt-box-md sm:grid-cols-4',
		className,
	)}
>
	<div>
		<p class="text-lg font-semibold text-ty-primary">{formatDecimals(totalOutput, 1, locale)}</p>
		<p class="text-xs text-ty-silent">{m.energy_total_output()}</p>
	</div>
	<div>
		<!-- Floor, not round: 100% has to mean untouched, and rounding printed it from
		     99.5% up. Erring down is the honest direction for a depletion reading. -->
		<p class="text-lg font-semibold text-ty-primary">
			{Math.floor(endCog * 100)}% / {Math.floor(endPhys * 100)}%
		</p>
		<p class="text-xs text-ty-silent">{m.energy_end_energy()}</p>
	</div>
	<div>
		<p class="text-lg font-semibold text-ty-primary">{formatDuration(workHours)}</p>
		<p class="text-xs text-ty-silent">{m.energy_planned_work()}</p>
	</div>
	<div>
		{#if valueVsClassic === null}
			<p class="text-lg font-semibold text-ty-silent">—</p>
			<p class="text-xs text-ty-silent">{m.energy_no_classic()}</p>
		{:else}
			<p class="text-lg font-semibold {BAND_TEXT_CLASS[getBandValueVsClassic(valueVsClassic)]}">
				{formatSignedPercent(valueVsClassic, locale)}
			</p>
			<!-- Switch cost and the capacity pools reach this number and nothing else on
			     the page, so it moves when they are edited elsewhere — hence the tooltip.
			     `child` keeps the tile's <p>value</p><p>label</p> shape, which the e2e
			     reads by preceding sibling. -->
			<Tooltip.Provider>
				<Tooltip.Root>
					<Tooltip.Trigger>
						{#snippet child({ props })}
							<p {...props} class="hint-underline w-fit text-xs text-ty-silent">
								{m.energy_vs_classic()}
							</p>
						{/snippet}
					</Tooltip.Trigger>
					<Tooltip.Content class="max-w-md">
						<p>{m.energy_vs_classic_title()}</p>
					</Tooltip.Content>
				</Tooltip.Root>
			</Tooltip.Provider>
		{/if}
	</div>
</div>
