import { expect, test } from '@playwright/test';
import { addTask, AUTOSAVE_MS, logFlow } from './helpers.ts';

test('theme switch applies the chosen theme to <html>', async ({ page }) => {
	await page.goto('/');
	const html = page.locator('html');

	await page
		.getByRole('button', {
			name: 'Switch theme',
		})
		.click();

	await page
		.getByRole('menuitemradio', {
			name: 'Terminal',
		})
		.click();

	await expect(html).toHaveClass(/terminal/);
});

/* What the browser paints itself — an unchecked box, the date picker's glyph, the
   page's scrollbar — follows `color-scheme` and no token of ours, so a dark theme
   that leaves it unsaid gets a white slab in every row. The theme decides it and
   the OS does not: both halves run against the opposite system setting. */
for (const { theme, scheme, system } of [
	{
		theme: 'noir',
		scheme: 'dark',
		system: 'light',
	},
	{
		theme: 'parchment',
		scheme: 'light',
		system: 'dark',
	},
] as const) {
	test(`the ${theme} theme has the browser draw its own controls ${scheme}`, async ({
		page,
		context,
	}) => {
		await page.emulateMedia({
			colorScheme: system,
		});

		await context.addCookies([
			{
				name: 'theme',
				value: theme,
				url: 'http://localhost:4173',
			},
		]);

		await page.goto('/');

		await expect(page.locator('html')).toHaveCSS('color-scheme', scheme);
	});
}

test('language switch moves between the unprefixed and the /de URL', async ({ page }) => {
	await page.goto('/');
	const html = page.locator('html');
	await expect(html).toHaveAttribute('lang', 'en');

	await page
		.getByRole('button', {
			name: 'Switch language',
		})
		.click();

	await page
		.getByRole('menuitemradio', {
			name: 'Deutsch',
		})
		.click();

	await expect(page).toHaveURL(/\/de\/?$/);
	await expect(html).toHaveAttribute('lang', 'de');

	await expect(
		page.getByRole('link', {
			name: 'Kalender',
		}),
	).toBeVisible();

	// switch back — the trigger label is German now ("Sprache wechseln")
	await page
		.getByRole('button', {
			name: 'Sprache wechseln',
		})
		.click();

	await page
		.getByRole('menuitemradio', {
			name: 'English',
		})
		.click();

	await expect(page).toHaveURL(/:\d+\/$/);
	await expect(html).toHaveAttribute('lang', 'en');

	await expect(
		page.getByRole('link', {
			name: 'Calendar',
		}),
	).toBeVisible();
});

/* The point of the `url` strategy: German is a URL a crawler can index, not a
   cookie state. A cold GET must serve German copy and a self-consistent set of
   canonical/hreflang tags — before this, /de/analytics 200'd with English. */
test('/de/* is a real German page with honest canonical and hreflang', async ({ page }) => {
	const response = await page.goto('/de/analytics');

	expect(response?.status()).toBe(200);
	await expect(page.locator('html')).toHaveAttribute('lang', 'de');

	await expect(
		page.getByRole('heading', {
			name: 'Analysen',
		}),
	).toBeVisible();

	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/de\/analytics$/);
	await expect(page.locator('link[hreflang="de"]')).toHaveAttribute('href', /\/de\/analytics$/);
	await expect(page.locator('link[hreflang="en"]')).toHaveAttribute('href', /\/analytics$/);
	await expect(page.locator('link[hreflang="x-default"]')).toHaveAttribute('href', /\/analytics$/);
});

/* A page that names a redirecting URL as its own tells a crawler to index an
   address the app does not serve: `/de/` answers 308 to `/de`. */
test('every address a home page names for itself is served without a redirect', async ({
	page,
	request,
}) => {
	await page.goto('/de');

	const named = await page
		.locator('link[rel="canonical"], link[hreflang]')
		.evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''));

	// The canonical, the five locales and x-default.
	expect(named).toHaveLength(7);

	for (const address of new Set(named)) {
		const response = await request.get(new URL(address).pathname, {
			maxRedirects: 0,
		});

		expect(response.status(), address).toBe(200);
	}
});

/* The same rule for the links a reader follows, on each page that builds one of its own. */
test('no in-app link on a German page goes through a redirect', async ({ page, request }) => {
	const followed = new Set<string>();

	const collect = async (address: string, own: string) => {
		await page.goto(address);
		await expect(page.locator(own).first()).toBeVisible();

		const links = await page
			.locator('a[href^="/"]')
			.evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute('href') ?? ''));

		links.forEach((link) => followed.add(link));
	};

	// Before anything is planned: the way into the example day is on the empty list alone.
	await collect('/de', 'a[href*="?demo"]');
	await collect('/de?demo', '[role="alert"] a');
	await collect('/de/no-such-page', 'main a');

	await page.goto('/');
	await addTask(page, 'Deep work');
	await page.waitForTimeout(AUTOSAVE_MS);
	await logFlow(page, 90);
	await expect(page.getByText('⚡ 90m').first()).toBeVisible();

	await collect('/de/calendar', 'a[href*="?date="]');
	await collect('/de/analytics', 'a[href*="?date="]');

	for (const link of followed) {
		const response = await request.get(link, {
			maxRedirects: 0,
		});

		expect.soft(response.status(), link).toBe(link.includes('no-such-page') ? 404 : 200);
	}
});

/* Regression: the root layout keys the app subtree on the locale, so a
   language switch destroys and recreates everything inside it. The theme
   store must live OUTSIDE that boundary (root +layout.svelte) — when it was
   owned by the keyed subtree, a language switch rebuilt it from the
   load-time cookie snapshot and reset any theme picked since page load. */
test('theme picked at runtime survives a language switch', async ({ page }) => {
	await page.context().addCookies([
		{
			name: 'theme',
			value: 'glass-dark',
			url: 'http://localhost:4173',
		},
	]);

	await page.goto('/');

	const html = page.locator('html');
	await expect(html).toHaveClass(/glass-dark/);

	// switch theme in-app: cookie now says terminal, but layout data still says glass-dark
	await page
		.getByRole('button', {
			name: 'Switch theme',
		})
		.click();

	await page
		.getByRole('menuitemradio', {
			name: 'Terminal',
		})
		.click();

	await expect(html).toHaveClass(/terminal/);

	await page
		.getByRole('button', {
			name: 'Switch language',
		})
		.click();

	await page
		.getByRole('menuitemradio', {
			name: 'Deutsch',
		})
		.click();

	await expect(html).toHaveAttribute('lang', 'de');

	// the keyed remount must not reset the theme to the load-time snapshot —
	// and the switch must stay a client-side goto(), not a document reload
	await expect(html).toHaveClass(/terminal/);
	await expect(html).not.toHaveClass(/glass-dark/);
});

/* First visit (no theme cookie) on a dark-preferring OS: app.html's pre-paint
   script must swap the SSR-stamped default theme's classes for the dark
   default's before first paint. Pins the script end-to-end — if the classes it
   swaps ever drift from the catalogue (or a placeholder goes unreplaced and
   the script throws), the page stays on the light default. */
test.describe('dark-preferring first visit', () => {
	test.use({
		colorScheme: 'dark',
	});

	test('gets the dark default theme, not the light one', async ({ page }) => {
		await page.goto('/');
		const html = page.locator('html');

		await expect(html).toHaveClass(/dark/);
		await expect(html).not.toHaveClass(/fallow/);
	});
});
