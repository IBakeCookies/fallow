import { expect, test } from '@playwright/test';
import { AUTOSAVE_MS, addTask, isoDate, setBudget } from './helpers';

/* The calendar reads a whole visible range out of IndexedDB and reloads on every
   view/anchor change, none of which happens during SSR. Its cells are also the
   only links that carry a ?date= back to the planner. */

test('an empty profile shows the hint, not a blank grid', async ({ page }) => {
	await page.goto('/calendar');

	await expect(
		page.getByRole('heading', {
			name: 'Calendar',
		}),
	).toBeVisible();

	await expect(page.getByText(/No data in this month yet/)).toBeVisible();
});

test('a planned day shows on the grid and links back to that day', async ({ page }) => {
	// A future day, so its cell href carries ?date= rather than collapsing to /.
	const planned = isoDate(2);
	await page.goto(`/?date=${planned}`);
	await addTask(page, 'Boxing training');
	await page.waitForTimeout(AUTOSAVE_MS);

	await page.goto('/calendar');

	// The month grid is padded to whole weeks, which is not the same as showing the
	// next two days: on the last days of a month the planned day belongs to the next
	// one, and July 2026 stops at Aug 1. One step at most — `planned` is two days out.
	if (planned.slice(0, 7) !== isoDate(0).slice(0, 7))
		await page
			.getByRole('button', {
				name: 'Next',
			})
			.click();

	await expect(page.getByText(/No data in this month yet/)).not.toBeVisible();

	const cell = page.locator(`a[href$="?date=${planned}"]`);
	await expect(cell).toContainText('Boxing training');
	// Future days are plans: a count, and no completion bar to read yet.
	await expect(cell).toContainText('planned');

	await cell.click();
	await expect(page).toHaveURL(new RegExp(`\\?date=${planned}$`));
	await expect(page.getByText('Boxing training').first()).toBeVisible();
});

/* The page reads storage once, as it opens, so an edit still inside the auto-save's
   debounce has to be written on the way out. In-app links throughout: a `goto` is a
   page load, which flushes on its own. */
test('an edit made just before leaving the planner is on the calendar', async ({ page }) => {
	const nav = page.getByRole('navigation').first();

	const calendarLink = nav.getByRole('link', {
		name: 'Calendar',
	});

	await page.goto('/');
	await addTask(page, 'Boxing training');
	await page.waitForTimeout(AUTOSAVE_MS);

	// Opened once first, so the second arrival is not held back by loading the page.
	await calendarLink.click();

	const cell = page.locator('a').filter({
		hasText: 'Boxing training',
	});

	await expect(cell).toContainText('0/1');

	await nav
		.getByRole('link', {
			name: 'Today',
		})
		.click();

	await page
		.getByRole('checkbox', {
			name: /^Mark Boxing training/,
		})
		.check();

	await calendarLink.click();
	await expect(cell).toContainText('1/1');
});

test('the week view reslices the same range', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Boxing training');
	await page.waitForTimeout(AUTOSAVE_MS);

	await page.goto('/calendar');

	await page
		.getByRole('button', {
			name: 'week',
			exact: true,
		})
		.click();

	// Week cells carry the per-day detail the month cells drop. Paged one week
	// forward so every cell is a future day: empty cells read "Nothing planned"
	// only for future days ("No tasks" for past ones), so the current week's
	// wording depends on which weekday the test runs on — on a Saturday it has
	// no future day at all.
	await page
		.getByRole('button', {
			name: 'Next week',
		})
		.click();

	await expect(page.getByText('Nothing planned').first()).toBeVisible();
});

/* `/` bands a day nothing was ticked off on as neutral, the starting state rather than
   a critical one, and the calendar bands the same day. Week view, because a 0% bar has
   no fill to colour: the rate's text is where the band shows. */
test('a day with nothing ticked off reads neutral, as it does on its own page', async ({
	page,
}) => {
	await page.goto('/');
	await addTask(page, 'Boxing training');
	await page.waitForTimeout(AUTOSAVE_MS);

	await page.goto('/calendar');

	await page
		.getByRole('button', {
			name: 'week',
			exact: true,
		})
		.click();

	await expect(
		page.getByText('0%', {
			exact: true,
		}),
	).toHaveClass(/\btext-ty-primary\b/);
});

test('the week view prints the day’s budget in the reader’s own decimals', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Boxing training');
	await setBudget(page, 6.5);
	await page.waitForTimeout(AUTOSAVE_MS);

	await page.goto('/de/calendar');

	await page
		.getByRole('button', {
			name: 'Woche',
			exact: true,
		})
		.click();

	await expect(page.getByText('6,5h Budget')).toBeVisible();
});

test('paging away from the seeded month empties the grid, and Today returns', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Boxing training');
	await page.waitForTimeout(AUTOSAVE_MS);

	await page.goto('/calendar');
	await expect(page.getByText('Boxing training').first()).toBeVisible();

	// Two months back is unambiguously outside the seeded range, whatever day of
	// the month the test runs on.
	await page
		.getByRole('button', {
			name: 'Previous month',
		})
		.click();

	await page
		.getByRole('button', {
			name: 'Previous month',
		})
		.click();

	await expect(page.getByText(/No data in this month yet/)).toBeVisible();

	await page
		.getByRole('button', {
			name: 'Today',
			exact: true,
		})
		.click();

	await expect(page.getByText('Boxing training').first()).toBeVisible();
});
