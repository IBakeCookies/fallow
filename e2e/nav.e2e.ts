import { expect, test } from '@playwright/test';

test('nav reaches all four sections and back to Today', async ({ page }) => {
	await page.goto('/');

	// Every section's <h1> is `sr-only` — the nav's active link draws the page's
	// name, so the heading is there for the document outline only. Attached is all
	// "the section painted" can assert; a 1px clipped box would satisfy `toBeVisible`
	// and prove nothing.
	await expect(
		page.getByRole('heading', {
			name: 'Fallow',
			exact: true,
		}),
	).toBeAttached();

	await page
		.getByRole('link', {
			name: 'Calendar',
		})
		.click();

	await expect(
		page.getByRole('heading', {
			name: 'Calendar',
		}),
	).toBeAttached();

	await page
		.getByRole('link', {
			name: 'Analytics',
		})
		.click();

	await expect(
		page.getByRole('heading', {
			name: 'Analytics',
		}),
	).toBeAttached();

	await page
		.getByRole('link', {
			name: 'Energy Lab',
		})
		.click();

	await expect(
		page.getByRole('heading', {
			name: 'Energy Lab',
		}),
	).toBeAttached();

	await page
		.getByRole('link', {
			name: 'Today',
		})
		.click();

	await expect(
		page.getByRole('heading', {
			name: 'Fallow',
			exact: true,
		}),
	).toBeAttached();
});

/* Raw HTML, so JS never runs: the path the nav matches on has to be a route path
   in both locales. `deLocalizeHref` returns an ABSOLUTE url during SSR, which
   matches nothing — every item renders inactive and the viewed day reads "Today"
   until hydration repairs it. Only the server response can catch that. */
test('the server-rendered nav marks the section and the viewed day in both locales', async ({
	request,
}) => {
	const english = await (await request.get('/?date=2020-01-01')).text();

	expect(english).toContain('aria-current="page"');
	expect(english).toContain('Viewing Jan 1 — return to today');

	const german = await (await request.get('/de?date=2020-01-01')).text();

	expect(german).toContain('aria-current="page"');
	expect(german).toContain('1. Jan. wird angezeigt — zurück zu heute');
});

test('the footer reaches the contact page and the privacy policy from a subpage', async ({
	page,
}) => {
	await page.goto('/analytics');

	await page
		.getByRole('link', {
			name: 'Contact',
		})
		.click();

	await expect(
		page.getByRole('heading', {
			name: 'Contact',
			level: 1,
		}),
	).toBeVisible();

	await expect(
		page.getByText('Fallow is a free, non-commercial hobby project by Shadi Muma.'),
	).toBeVisible();

	await expect(
		page.getByRole('link', {
			name: 'muma.shadi@gmail.com',
		}),
	).toHaveAttribute('href', 'mailto:muma.shadi@gmail.com');

	await page
		.getByRole('link', {
			name: 'Privacy Policy',
		})
		.click();

	await expect(
		page.getByRole('heading', {
			name: 'Privacy Policy',
			level: 1,
		}),
	).toBeVisible();

	await expect(page.getByText('Your data stays in your browser')).toBeVisible();
});

test('the contact page is in German under /de', async ({ page }) => {
	await page.goto('/de/contact');

	await expect(
		page.getByRole('heading', {
			name: 'Kontakt',
			level: 1,
		}),
	).toBeVisible();

	await expect(
		page.getByText('Fallow ist ein kostenloses, nichtkommerzielles Hobbyprojekt von Shadi Muma.'),
	).toBeVisible();
});
