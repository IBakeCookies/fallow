<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect } from 'storybook/test';
	import Footer from '#lib/presentation/component/footer.svelte';

	const { Story } = defineMeta({
		title: 'Component/Footer',
		component: Footer,
		tags: ['autodocs'],
	});
</script>

<Story
	name="Default"
	play={async ({ canvas }) => {
		await expect(
			canvas.getByRole('link', {
				name: 'Contact',
			}),
		).toHaveAttribute('href', '/contact');

		await expect(
			canvas.getByRole('link', {
				name: 'Privacy Policy',
			}),
		).toHaveAttribute('href', '/privacy');

		// The Ko-fi link leaves the app, so it opens a new tab
		const coffee = canvas.getByRole('link', {
			name: /Buy me a coffee/,
		});

		await expect(coffee).toHaveAttribute('href', expect.stringContaining('ko-fi.com'));
		await expect(coffee).toHaveAttribute('target', '_blank');
		await expect(coffee).toHaveAttribute('rel', 'noopener');
	}}
/>
