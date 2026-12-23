<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect, fn } from 'storybook/test';
	import FlowLogForm from '#lib/presentation/component/flow-log-form.svelte';

	const { Story } = defineMeta({
		title: 'Component/Flow Log Form',
		component: FlowLogForm,
		tags: ['autodocs'],
	});
</script>

<Story
	name="Blank"
	args={{
		onsave: fn(),
		oncancel: fn(),
	}}
	play={async ({ args, canvas, userEvent }) => {
		// The ⚡ editor as it hangs under a task row: how long the ramp-up to flow took, which is what
		// personalizes ϕ. Blank, as it opens on a task with no measurement today. The play walks the
		// save policy: an editor that opened itself leaves the caret alone, ✕ discards without
		// reporting, and an empty length refuses.
		const minutes = canvas.getByPlaceholderText('min');

		const save = canvas.getByRole('button', {
			name: 'Save',
		});

		// Opened itself on completion, so it must not yank the caret out of the list
		await expect(minutes).not.toHaveFocus();

		// 🗑 is the caller's, and this caller passed none
		await expect(
			canvas.queryByRole('button', {
				name: 'Delete this flow log',
			}),
		).not.toBeInTheDocument();

		// Nothing measured: nothing to report
		await userEvent.click(save);
		await expect(args.onsave).not.toHaveBeenCalled();

		// ✕ discards the draft without reporting it
		await userEvent.type(minutes, '25');

		await userEvent.click(
			canvas.getByRole('button', {
				name: 'Cancel',
			}),
		);

		await expect(args.oncancel).toHaveBeenCalledOnce();
		await expect(args.onsave).not.toHaveBeenCalled();

		// Minutes in, minutes out — the store converts, since ⚡ is stored per day
		await userEvent.click(save);
		await expect(args.onsave).toHaveBeenCalledExactlyOnceWith(25);
	}}
/>

<Story
	name="Amending today's measurement"
	args={{
		seed: 40,
		focusMinutes: true,
		onsave: fn(),
		oncancel: fn(),
		ondelete: fn(),
	}}
	play={async ({ args, canvas, userEvent }) => {
		// Re-opened on a task already measured today: ⚡ is one number per day, so the editor amends
		// that number rather than adding a second one
		const minutes = canvas.getByPlaceholderText('min');

		await expect(minutes).toHaveValue(40);

		// Opened by the row's own ⚡ button: the only opening that takes the caret
		await expect(minutes).toHaveFocus();

		// Whether 🗑 is offered is the caller's call, not re-derived from `seed` here,
		// and it is named — the emoji alone tells a screen reader nothing
		await userEvent.click(
			canvas.getByRole('button', {
				name: 'Delete this flow log',
			}),
		);

		await expect(args.ondelete).toHaveBeenCalledOnce();
	}}
/>

<Story
	name="Longest reading"
	args={{
		onsave: fn(),
		oncancel: fn(),
	}}
	play={async ({ args, canvas, userEvent }) => {
		// Eight hours is the most the field takes, and a longer reading is refused rather than clamped
		const minutes = canvas.getByPlaceholderText('min');

		const save = canvas.getByRole('button', {
			name: 'Save',
		});

		await userEvent.type(minutes, '481');
		await userEvent.click(save);
		await expect(args.onsave).not.toHaveBeenCalled();

		await userEvent.clear(minutes);
		await userEvent.type(minutes, '480');
		await userEvent.click(save);
		await expect(args.onsave).toHaveBeenCalledExactlyOnceWith(480);
	}}
/>

<Story
	name="Keyboard focus"
	args={{
		seed: 40,
		focusMinutes: true,
		onsave: fn(),
		oncancel: fn(),
	}}
	play={async ({ canvas }) => {
		// `MEASUREMENT_MINUTES_CLASS.flow`, the tint the ☕ editor's own story cannot
		// reach. The state axe never sees, so the ring is asserted here or nowhere.
		const minutes = canvas.getByPlaceholderText('min');

		await expect(minutes).toHaveFocus();

		const style = getComputedStyle(minutes);

		await expect(style.boxShadow).toContain(`${style.borderColor} 0px 0px 0px 1px`);
		// blue-600, which is what `@tailwindcss/forms` rings a focused input in
		await expect(style.boxShadow).not.toContain('oklch(0.546 0.245 262.881)');
	}}
/>
