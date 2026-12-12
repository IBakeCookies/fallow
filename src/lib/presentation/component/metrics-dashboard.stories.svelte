<script module lang="ts">
	import { defineMeta } from '@storybook/addon-svelte-csf';
	import { expect } from 'storybook/test';
	import type { Metric } from '#lib/presentation/type/index.ts';
	import MetricsDashboard from '#lib/presentation/component/metrics-dashboard.svelte';

	/* The band is the banding policy's output (utils/band.ts) — the component owns
	   the colour and the screen-reader wording it renders from it. */
	const metrics: Metric[] = [
		// The four headline readings: the strip draws them as tiles, and they read
		// again here under the question each answers.
		{
			headline: true,
			group: 'worth',
			label: 'Completion Rate',
			value: '45%',
			description: 'Priority-weighted progress through the plan.',
			band: 'neutral',
		},
		{
			headline: true,
			group: 'worth',
			label: 'Flow Coverage',
			value: '3/4',
			description: 'Tasks funded past their time-to-flow.',
			band: 'neutral',
		},
		{
			headline: true,
			group: 'fit',
			label: 'Human Capacity',
			value: '104%',
			description: 'Planned load against the capacity pools — may read over 100%.',
			band: 'warning',
		},
		{
			headline: true,
			group: 'endurance',
			label: 'Burnout Risk',
			value: 'Critical',
			description: 'Sustained load against recovery over the trailing window.',
			band: 'critical',
		},
		{
			group: 'worth',
			label: 'Fallow Gain',
			value: '+18%',
			description: 'Improvement over a naive equal split of the same hours.',
			band: 'success',
		},
		{
			group: 'worth',
			label: 'Yield Index',
			value: '82%',
			description: 'Share of the achievable output this allocation reaches.',
			band: 'success',
		},
		{
			group: 'fit',
			label: 'Time Scarcity',
			value: '62%',
			description: 'How stretched the time budget is against demand.',
			band: 'warning',
		},
		{
			group: 'fit',
			label: 'Primary Bottleneck',
			// A task title, so this is the row that stress-tests a long value against
			// its label. Neutral on purpose: naming a task is not a verdict on it.
			value: 'Write the quarterly report',
			description: 'Largest draw on the capacity pool that binds the day.',
			band: 'neutral',
		},
	];

	const { Story } = defineMeta({
		title: 'Component/Metrics Dashboard',
		component: MetricsDashboard,
		tags: ['autodocs'],
		args: {
			metrics,
		},
	});
</script>

<Story
	name="Four questions"
	play={async ({ canvas, canvasElement }) => {
		// Open, with no disclosure to click: the four question headings are the
		// hierarchy that the fold used to buy, so the click bought nothing.
		expect(canvasElement.querySelector('details')).toBeNull();
		await expect(canvas.getByText('Does the day fit?')).toBeVisible();
		await expect(canvas.getByText('Is the time well spent?')).toBeVisible();
		await expect(canvas.getByText('Can I keep doing this?')).toBeVisible();

		// A headline reading reads here too — the tiles are a screen away above the
		// day's setup, so the column that promises the answer carries it.
		await expect(canvas.getByText('Human Capacity')).toBeVisible();
		await expect(canvas.getByText('Yield Index')).toBeVisible();
		await expect(canvas.getByText('82%')).toBeVisible();

		// No reading in this fixture answers the cost question, so the column is
		// absent rather than a title standing over nothing.
		expect(canvas.queryByText('What is it costing?')).toBeNull();

		// Each judged band carries text a screen reader hears; the neutral readings
		// (Completion Rate, Flow Coverage, and Primary Bottleneck — which names a
		// task rather than judging one) are the default value colour, make no
		// claim, and stay silent.
		await expect(canvas.getByText('(Critical)')).toBeInTheDocument();
		expect(canvasElement.querySelectorAll('.sr-only')).toHaveLength(5);
	}}
/>

<Story
	name="No metrics"
	args={{
		metrics: [],
	}}
	play={async ({ canvas }) => {
		// Nothing to answer with, so no question is asked.
		expect(canvas.queryByText('Does the day fit?')).toBeNull();
	}}
/>
