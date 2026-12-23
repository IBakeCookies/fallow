<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { cn } from '#lib/presentation/utils/index.ts';
	import MeasurementFormActions from '#lib/presentation/component/measurement-form-actions.svelte';
	import {
		MEASUREMENT_FORM_CLASS,
		MEASUREMENT_MINUTES_CLASS,
	} from '#lib/presentation/utils/measurement-prompt.ts';

	interface Props {
		seed?: number | null;
		focusMinutes?: boolean;
		onsave: (minutes: number) => void;
		oncancel: () => void;
		ondelete?: () => void;
		class?: string;
	}

	let {
		seed = null,
		focusMinutes = false,
		onsave,
		oncancel,
		ondelete,
		class: className,
	}: Props = $props();

	const id = $props.id();

	// Why a copy, and why re-opening is a remount: presentation/AGENTS.md, "A seeded editor
	// copies its seed at mount".
	// svelte-ignore state_referenced_locally -- deliberately initial-value only
	let minutes = $state<number | null>(seed);

	function save() {
		const value = Number(minutes);

		if (!value || value <= 0) return;

		onsave(value);
	}
</script>

<form class={cn(MEASUREMENT_FORM_CLASS, className)} onsubmit={(e) => (e.preventDefault(), save())}>
	<label class="flex items-center gap-grid-2xs">
		<span class="text-ty-secondary">{m.task_flow_form_title()}</span>
		<!-- Half the 🪫 form's: one ⚡ log much past 8h can make the planner stop a task short of
		     its best hours (MATH.md §5.1). -->
		<input
			id="{id}-minutes"
			type="number"
			min="1"
			max="480"
			placeholder={m.task_minutes_placeholder()}
			{@attach (node) => {
				if (focusMinutes) node.focus();
			}}
			bind:value={minutes}
			required
			class={MEASUREMENT_MINUTES_CLASS.flow}
		/>
	</label>
	<MeasurementFormActions
		{oncancel}
		{ondelete}
		deleteLabel={m.budget_delete_log_aria()}
		deleteTitle={m.budget_delete_log_title()}
	/>
</form>
