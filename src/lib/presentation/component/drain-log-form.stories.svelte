<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect, fn } from 'storybook/test';
	import DrainLogForm from '#lib/presentation/component/drain-log-form.svelte';

	const { Story } = defineMeta({
		title: 'Component/Drain Log Form',
		component: DrainLogForm,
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
		// The 🪫 editor as it hangs under a task row: how long the session ran, and how spent each
		// capacity feels now. Blank, as it opens on an unrated task. The play walks the save policy: an
		// editor that opened itself leaves the caret alone, ✕ discards without reporting, no length and
		// blank ratings both refuse (an empty rating is not a rating of 0), minutes report as hours,
		// and 0 is legitimate.
		const minutes = canvas.getByPlaceholderText('min');
		const mind = canvas.getByLabelText('Mind');
		const body = canvas.getByLabelText('Body');

		const save = canvas.getByRole('button', {
			name: 'Save',
		});

		// Opened itself on completion, so it must not yank the caret out of the list
		await expect(minutes).not.toHaveFocus();

		// 🗑 is the caller's, and this caller passed none
		await expect(
			canvas.queryByRole('button', {
				name: 'Delete this drain rating',
			}),
		).not.toBeInTheDocument();

		// ✕ discards the draft without reporting it
		await userEvent.type(minutes, '90');

		await userEvent.click(
			canvas.getByRole('button', {
				name: 'Cancel',
			}),
		);

		await expect(args.oncancel).toHaveBeenCalledOnce();
		await expect(args.onsave).not.toHaveBeenCalled();

		// No session length: nothing to report
		await userEvent.clear(minutes);
		await userEvent.type(mind, '7');
		await userEvent.type(body, '3');
		await userEvent.click(save);
		await expect(args.onsave).not.toHaveBeenCalled();

		// Blank ratings refuse — ✓ with only the minutes would bias α toward no drain
		await userEvent.type(minutes, '90');
		await userEvent.clear(mind);
		await userEvent.clear(body);
		await userEvent.click(save);
		await expect(args.onsave).not.toHaveBeenCalled();

		// Minutes in, hours out: the store and the §8.7 α fit both work in hours
		await userEvent.type(mind, '7');
		await userEvent.type(body, '3');
		await userEvent.click(save);

		await expect(args.onsave).toHaveBeenCalledExactlyOnceWith({
			hours: 1.5,
			mind: 7,
			body: 3,
		});

		// 0 is a legitimate rating — the refusal keys on emptiness, not falsiness
		await userEvent.clear(minutes);
		await userEvent.type(minutes, '30');
		await userEvent.clear(mind);
		await userEvent.type(mind, '0');
		await userEvent.clear(body);
		await userEvent.type(body, '0');
		await userEvent.click(save);
		await expect(args.onsave).toHaveBeenCalledTimes(2);

		await expect(args.onsave).toHaveBeenLastCalledWith({
			hours: 0.5,
			mind: 0,
			body: 0,
		});
	}}
/>

<Story
	name="Amending today's rating"
	args={{
		seed: {
			minutes: 45,
			mind: 6,
			body: 2,
		},
		focusMinutes: true,
		onsave: fn(),
		oncancel: fn(),
		ondelete: fn(),
	}}
	play={async ({ args, canvas, userEvent }) => {
		// Re-opened from the ✎ on a stored rating: correcting THAT session, not starting a new one —
		// the row 🪫 button opens the empty form instead
		await expect(canvas.getByPlaceholderText('min')).toHaveValue(45);
		await expect(canvas.getByLabelText('Mind')).toHaveValue(6);
		await expect(canvas.getByLabelText('Body')).toHaveValue(2);

		// Nothing here is still open, so the caret stays on the length — landing it on a
		// rating that already reads 6 would turn a corrected 7 into 67
		await expect(canvas.getByPlaceholderText('min')).toHaveFocus();

		// Whether 🗑 is offered is the caller's call, not re-derived from `seed` here,
		// and it is named — the emoji alone tells a screen reader nothing
		await userEvent.click(
			canvas.getByRole('button', {
				name: 'Delete this drain rating',
			}),
		);

		await expect(args.ondelete).toHaveBeenCalledOnce();
	}}
/>

<Story
	name="Opened by the row"
	args={{
		focusMinutes: true,
		onsave: fn(),
		oncancel: fn(),
	}}
	play={async ({ canvas, userEvent }) => {
		// Opened by the row's own 🪫 button: the only opening that takes the caret
		await expect(canvas.getByPlaceholderText('min')).toHaveFocus();

		// One Tab per field: the tooltip belongs to the rating, and hung on the <label>
		// instead it made a roleless stop the caret hit on the way to it.
		await userEvent.tab();
		await expect(canvas.getByLabelText('Mind')).toHaveFocus();
	}}
/>

<Story
	name="Opened with the timed minutes"
	args={{
		seed: {
			minutes: 45,
			mind: null,
			body: null,
		},
		focusMinutes: true,
		onsave: fn(),
		oncancel: fn(),
	}}
	play={async ({ canvas }) => {
		// Opened on a stopped timer's reading: the length is already measured, so the caret goes to the
		// first question still open. A focused field holding 45 would turn the first rating keystroke
		// into 456.
		await expect(canvas.getByLabelText('Mind')).toHaveFocus();
	}}
/>
