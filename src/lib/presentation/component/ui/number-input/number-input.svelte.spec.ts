import { page } from 'vitest/browser';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import NumberInput from './number-input.svelte';

// Everything else lives in number-input.stories.svelte as play functions; this one
// has to unmount the field while it holds the focus.
describe('number-input.svelte', () => {
	// Midnight replaces the day's bar under a focused field, and what the old field
	// says must not reach the store once it holds the new day.
	it('reports nothing when it is removed while focused', async () => {
		const onchange = vi.fn();

		const { unmount } = await render(NumberInput, {
			value: 6,
			max: 24,
			ariaLabel: 'Available hours',
			onchange,
		});

		const field = page.getByRole('spinbutton', {
			name: 'Available hours',
		});

		await field.fill('30');
		await expect.element(field).toHaveFocus();
		onchange.mockClear();

		await unmount();
		await new Promise((resolve) => setTimeout(resolve));

		expect(onchange).not.toHaveBeenCalled();
	});
});
