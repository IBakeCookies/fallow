<script lang="ts">
	import type { TaskImportance } from '#lib/business/type/index.ts';
	import * as m from '#lib/paraglide/messages.js';
	import { cn } from '#lib/presentation/utils/index.ts';
	import { buttonVariants } from '#lib/presentation/component/ui/button/index.ts';

	interface Props {
		importance: TaskImportance;
		class?: string;
	}

	let { importance = $bindable(), class: className }: Props = $props();

	// `$props.id()`, because both forms can be mounted at once (the add dialog and a
	// row's editor) and one shared name would make them a single radio group.
	const name = $props.id();

	const levels = [
		{
			value: 'low',
			label: m.form_importance_low(),
		},
		{
			value: 'normal',
			label: m.form_importance_normal(),
		},
		{
			value: 'high',
			label: m.form_importance_high(),
		},
	] as const;
</script>

<!-- `input-overlay` three times: a real radio keeps the group's roving tabindex and its
     arrow keys, while the label around it carries the button recipe. A
     `<fieldset>`/`<legend>` is what names the group.

     The legend is VISIBLE and sits ABOVE the three options, reading like the slider
     labels beside it — three bare buttons in a form say nothing about what they set.
     Above rather than beside because `<legend>` is not a flex item in its own
     fieldset, and because that is how the sliders label themselves. -->
<fieldset title={m.form_importance_title()} class={cn('block space-y-text-xs', className)}>
	<legend class="text-xs font-medium text-ty-secondary">{m.form_importance()}</legend>
	<!-- Joined, not three buttons with gaps between them: one control set to one of
	     three values. The segments share a border (`-ms-px`), only the ends are
	     rounded, and a focused one is lifted so its ring is not clipped by the
	     neighbour overlapping it. -->
	<div class="flex items-center">
		{#each levels as level (level.value)}
			<label
				class={cn(
					buttonVariants({
						variant: importance === level.value ? 'secondary' : 'outline',
					}),
					'has-focus-visible:border-ring has-focus-visible:ring-ring relative -ms-px flex-1 rounded-none first:ms-0 first:rounded-s-md last:rounded-e-md has-focus-visible:z-10 has-focus-visible:ring-3',
				)}
			>
				<input
					type="radio"
					{name}
					value={level.value}
					bind:group={importance}
					class="input-overlay"
				/>
				{level.label}
			</label>
		{/each}
	</div>
</fieldset>
