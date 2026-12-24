<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect, fireEvent, fn } from 'storybook/test';
	import NumberInput from './number-input.svelte';

	const { Story } = defineMeta({
		title: 'UI/Number Input',
		component: NumberInput,
		tags: ['autodocs'],
		args: {
			min: 0,
			max: 24,
			step: 0.25,
			unit: 'hrs',
			accent: 'focus-within:border-brand-line',
			ariaLabel: 'Available hours',
		},
	});
</script>

<script lang="ts">
	// The component is controlled (value + onchange), so the story owns the value
	let hours = $state(6);
	let minutes = $state(0);
	let bounded = $state(6);
	let moved = $state(6);
	let record = $state.raw({
		hours: 4,
	});
</script>

<Story name="Hours">
	{#snippet template(args)}
		<div class="max-w-48">
			<NumberInput {...args} value={hours} onchange={(next) => (hours = next)} />
		</div>
	{/snippet}
</Story>

<Story
	name="Stepping"
	args={{
		value: 6,
		step: 0.5,
		onchange: fn(),
	}}
	play={async ({ args, canvas, userEvent }) => {
		// The steppers report in the field's own increments; the component is controlled, so with
		// nothing writing the value back both steps start from the same 6
		await userEvent.click(
			canvas.getByRole('button', {
				name: 'Increase',
			}),
		);

		await expect(args.onchange).toHaveBeenCalledOnce();
		await expect(args.onchange).toHaveBeenCalledWith(6.5);

		await userEvent.click(
			canvas.getByRole('button', {
				name: 'Decrease',
			}),
		);

		await expect(args.onchange).toHaveBeenLastCalledWith(5.5);
	}}
/>

<Story
	name="Leaving the field"
	args={{
		value: 6,
		onchange: fn(),
	}}
	play={async ({ args, canvas, userEvent }) => {
		// Typing is never clamped, so the bounds are applied when the user leaves
		const field = canvas.getByRole('spinbutton', {
			name: 'Available hours',
		});

		await userEvent.clear(field);
		await userEvent.type(field, '30');
		await expect(args.onchange).toHaveBeenLastCalledWith(30);

		await userEvent.tab();
		await expect(args.onchange).toHaveBeenLastCalledWith(24);
	}}
/>

<Story
	name="An owner that bounds"
	play={async ({ canvas, userEvent }) => {
		// The stores hold only what is in range, so the value stops moving while the user
		// types on: the field keeps their digits, and still lets go of them when left
		const field = canvas.getByRole('spinbutton', {
			name: 'Available hours',
		});

		await userEvent.clear(field);
		await userEvent.type(field, '240');
		await expect(field).toHaveValue(240);

		await userEvent.tab();
		await expect(field).toHaveValue(24);
	}}
>
	{#snippet template(args)}
		<div class="max-w-48">
			<NumberInput {...args} value={bounded} onchange={(next) => (bounded = Math.min(next, 24))} />
		</div>
	{/snippet}
</Story>

<Story
	name="An owner moved from elsewhere"
	play={async ({ canvas, userEvent }) => {
		// Another tab can move the number under a field still holding what was typed: the
		// field follows it, or leaving it would write the old digits over the new number
		const field = canvas.getByRole('spinbutton', {
			name: 'Available hours',
		});

		const move = canvas.getByRole('button', {
			name: 'Move',
		});

		await userEvent.clear(field);
		await userEvent.type(field, '7');
		await fireEvent.click(move);
		await expect(field).toHaveValue(10);

		// And under one already left, as the budget slider does
		await userEvent.clear(field);
		await userEvent.type(field, '7');
		await userEvent.tab();
		await fireEvent.click(move);
		await expect(field).toHaveValue(10);
	}}
>
	{#snippet template(args)}
		<div class="max-w-48">
			<NumberInput {...args} value={moved} onchange={(next) => (moved = next)} />
			<button onclick={() => (moved = 10)}>Move</button>
		</div>
	{/snippet}
</Story>

<Story
	name="An owner saved mid-typing"
	play={async ({ canvas, userEvent }) => {
		// An autosave replaces the day the number is read from, with the number unmoved:
		// the emptied field stays empty, or the next digit joins the old ones
		const field = canvas.getByRole('spinbutton', {
			name: 'Available hours',
		});

		await userEvent.clear(field);

		await fireEvent.click(
			canvas.getByRole('button', {
				name: 'Save',
			}),
		);

		await expect(field).toHaveValue(null);
	}}
>
	{#snippet template(args)}
		<div class="max-w-48">
			<NumberInput
				{...args}
				value={record.hours}
				onchange={(hours) =>
					(record = {
						hours,
					})}
			/>
			<button
				onclick={() =>
					(record = {
						...record,
					})}>Save</button
			>
		</div>
	{/snippet}
</Story>

<Story
	name="At minimum"
	args={{
		// At the minimum the − stepper disables; the field itself stays editable
		min: 0,
		max: 60,
		step: 5,
		unit: 'min',
		ariaLabel: 'Switch cost',
	}}
>
	{#snippet template(args)}
		<div class="max-w-48">
			<NumberInput {...args} value={minutes} onchange={(next) => (minutes = next)} />
		</div>
	{/snippet}
</Story>

<Story
	name="Keyboard focus"
	args={{
		value: 6,
		onchange: fn(),
	}}
	play={async ({ canvas, userEvent }) => {
		// The state axe never sees: it reads a story at rest, so the ring is asserted here or
		// nowhere. The ring is a box-shadow on the WRAPPER, and the field's own shadow chain
		// stays all-zero — `@tailwindcss/forms` gives it one, which `focus:ring-0` zeroes.
		const field = canvas.getByRole('spinbutton', {
			name: 'Available hours',
		});

		const wrapper = field.parentElement!.parentElement!;

		await expect(getComputedStyle(wrapper).boxShadow).not.toContain('0px 0px 0px 2px');

		// The steppers are `tabindex={-1}`, so the field takes the first tab
		await userEvent.tab();

		await expect(field).toHaveFocus();
		await expect(field.matches(':focus-visible')).toBe(true);
		await expect(getComputedStyle(wrapper).boxShadow).toContain('0px 0px 0px 2px');
		await expect(getComputedStyle(field).boxShadow).not.toMatch(/[1-9]\d*px/);
	}}
/>

<Story name="Accents" asChild>
	<div class="flex flex-wrap gap-grid-sm">
		<div class="max-w-40">
			<NumberInput
				value={8}
				onchange={() => {}}
				min={0}
				max={16}
				step={0.5}
				unit="hrs"
				ariaLabel="Cognitive pool"
				accent="focus-within:border-mind-line"
			/>
		</div>
		<div class="max-w-40">
			<NumberInput
				value={4}
				onchange={() => {}}
				min={0}
				max={16}
				step={0.5}
				unit="hrs"
				ariaLabel="Physical pool"
				accent="focus-within:border-body-line"
			/>
		</div>
	</div>
</Story>
