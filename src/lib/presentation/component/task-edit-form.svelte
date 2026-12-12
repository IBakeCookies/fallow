<script lang="ts">
	import * as m from '#lib/paraglide/messages.js';
	import { cn } from '#lib/presentation/utils/index.ts';
	import { Button } from '#lib/presentation/component/ui/button/index.ts';
	import MustDoToggle from '#lib/presentation/component/must-do-toggle.svelte';
	import TaskFormFields, {
		type TaskEdit,
	} from '#lib/presentation/component/task-form-fields.svelte';

	interface Props {
		seed: TaskEdit;
		/** The user's past tags, for the field's `<datalist>` — see
		 *  `task-form-fields.svelte`. */
		tagVocabulary?: string[];
		withMustDoToday?: boolean;
		onsave: (edit: TaskEdit) => void;
		oncancel: () => void;
		class?: string;
	}

	let {
		seed,
		tagVocabulary = [],
		withMustDoToday = true,
		onsave,
		oncancel,
		class: className,
	}: Props = $props();

	const id = $props.id();

	// Why a copy, and why re-opening is a remount: presentation/AGENTS.md, "A seeded editor
	// copies its seed at mount".
	// svelte-ignore state_referenced_locally -- deliberately initial-value only
	let draft = $state({
		...seed,
	});

	function save() {
		const title = draft.title.trim();

		// Enter in the title field submits a form whose Save is out of reach, and
		// `required` counts three spaces as a title.
		if (!title) return;

		onsave({
			...draft,
			title,
		});
	}
</script>

<form
	class={cn(
		'mt-text-sm space-y-grid-lg rounded-lg border border-line-soft bg-surface-wash p-box-lg',
		className,
	)}
	onsubmit={(e) => (e.preventDefault(), save())}
>
	<TaskFormFields bind:draft {tagVocabulary}>
		{#snippet title()}
			<label class="block text-xs font-medium text-ty-secondary">
				{m.task_title_label()}
				<input
					id="{id}-title"
					type="text"
					bind:value={draft.title}
					placeholder={m.form_task_placeholder()}
					required
					class="field-input"
				/>
			</label>
		{/snippet}
	</TaskFormFields>

	<!-- One line: the flag pushed out by its own margin, the verbs in the corner —
	     so the buttons keep that corner in the mode with no flag to show. -->
	<div class="flex flex-wrap items-center justify-end gap-grid-sm">
		{#if withMustDoToday}
			<MustDoToggle bind:mustDoToday={draft.mustDoToday} class="mr-auto" />
		{/if}
		<span class="flex items-center gap-grid-xs">
			<Button variant="ghost" type="button" onclick={oncancel}>
				{m.common_cancel()}
			</Button>
			<Button type="submit" disabled={!draft.title.trim()}>
				{m.common_save()}
			</Button>
		</span>
	</div>
</form>
