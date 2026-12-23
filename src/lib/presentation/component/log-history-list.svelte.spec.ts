import { page } from 'vitest/browser';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import LogHistoryList from '#lib/presentation/component/log-history-list.svelte';
import type { LogHistoryRow } from '#lib/presentation/utils/log-history.ts';

/** An open correction closes when its own row leaves the list, and for no other
 *  row's sake. A spec and not a story `play`: a row leaving is a rerender with
 *  different props, which a play function cannot drive (docs/testing.md). */
describe('log-history-list.svelte', () => {
	const drain: LogHistoryRow = {
		key: 'drain-12',
		id: 12,
		kind: 'drain',
		date: '2026-08-09',
		taskTitle: 'writing',
		hours: 1.5,
		mind: 6,
		mindAfter: null,
		body: 2,
		bodyAfter: null,
	};

	const flow: LogHistoryRow = {
		key: 'flow-3',
		id: 3,
		kind: 'flow',
		date: '2026-08-08',
		taskTitle: 'boxing',
		hours: 0.4,
		mind: null,
		mindAfter: null,
		body: null,
		bodyAfter: null,
	};

	const props = {
		rows: [drain, flow],
		allTime: false,
		ondelete: () => {},
		onsaveflow: () => {},
		onsavedrain: () => {},
		onsaverest: () => {},
	};

	const without = (row: LogHistoryRow) => ({
		...props,
		rows: props.rows.filter((other) => other !== row),
	});

	const mind = () =>
		page.getByLabelText('Mind', {
			exact: true,
		});

	const openDrainEditor = () =>
		page
			.getByRole('button', {
				name: 'Correct Session rating logged on 2026-08-09',
			})
			.click();

	it('keeps an unsaved correction when another row leaves', async () => {
		const { rerender } = render(LogHistoryList, props);

		await openDrainEditor();
		await mind().fill('3');
		await rerender(without(flow));

		await expect.element(mind()).toHaveValue(3);
	});

	it('closes a correction whose row left, and leaves it closed when the row returns', async () => {
		const { rerender } = render(LogHistoryList, props);

		await openDrainEditor();
		await expect.element(mind()).toBeVisible();

		await rerender(without(drain));
		await rerender(props);

		await expect.element(mind()).not.toBeInTheDocument();
	});
});
