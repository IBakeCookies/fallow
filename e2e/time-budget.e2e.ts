import { expect, test, type Page } from '@playwright/test';
import {
	addTask,
	AUTOSAVE_MS,
	budgetField,
	isoDate,
	logDrain,
	openTimeBudget,
	setBudget,
	statValue,
	timeBudgetBar,
} from './helpers';

test('setting the time budget feeds the plan', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Deep work');

	// a fresh profile has no history to prefill from, so the day opens on 0 — and
	// the card, having something to ask for, opens with it
	await setBudget(page, 8);

	// Metrics leave N/A once tasks + budget exist. Human Capacity is the witness:
	// it is one of the four headline tiles, so it is on screen without opening
	// anything, and it is undefined without both inputs. Fallow Gain used to
	// stand in for this and no longer can — it judges the allocator rather than
	// the day, so it is not a tile and reads only in the lower card.
	// The label reads twice — a tile, and again in the lower card under the
	// question it answers. The tile is the one drawing its value in a `<p>`, and
	// that `<p>` has to be a DIRECT child: every wrapper holding both cards has one
	// somewhere inside it.
	const humanCapacity = page.locator('div:has(> p)').filter({
		has: page.getByText('Human Capacity', {
			exact: true,
		}),
	});

	await expect(humanCapacity.getByText(/^\d+%$/)).toBeVisible();

	// summary renders only while the card is collapsed
	await page
		.getByText('Day Setup', {
			exact: true,
		})
		.click();

	await expect(page.getByText(/8h budget/)).toBeVisible();
});

/* The field reports every digit and bounds the number when it is left, and a closed tab
   never leaves it. The save and the read each bound it, so the reload cannot say which
   half held: session-store.svelte.spec.ts pins the first and persisted.test.ts the second. */
test('hours past the end of the day are not what the day keeps', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Deep work');
	await setBudget(page, 8);

	await budgetField(page).fill('30');
	await expect(budgetField(page)).toBeFocused();
	await page.waitForTimeout(AUTOSAVE_MS);
	await page.reload();
	await openTimeBudget(page, /h budget/);

	await expect(budgetField(page)).toHaveValue('24');
});

/* The budget has a slider so the day can be explored by dragging it. The whole
   plan is one `$derived`, so each step re-solves it — which is the thing only an
   e2e can see: the store and the allocator have to be in the loop, and the drag
   commits nothing but the value the field already holds. */
test('the budget slider re-solves the plan live', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Deep work');
	await setBudget(page, 8);

	const allocated = page.getByText(/h planned \+/);
	await expect(allocated).not.toContainText('0.00 h planned');

	// No blur: the plan follows the drag itself, and the field is the same value.
	await page.getByLabel('Budget hours').fill('0');

	await expect(budgetField(page)).toHaveValue('0');
	await expect(allocated).toContainText('0.00 h planned');
});

/* The session lives in client-side IndexedDB, so the server cannot know whether
   the day has hours — and must not guess. Guessing "unset" opened the panel in
   the SSR'd HTML for every visitor, including one whose day is set, who then
   watched it collapse once the read landed. */
test.describe('server-rendered, before the day is read', () => {
	test.use({
		javaScriptEnabled: false,
	});

	test('the time budget bar is collapsed', async ({ page }) => {
		await page.goto('/');

		await expect(timeBudgetBar(page)).not.toHaveAttribute('open');

		await expect(budgetField(page)).toBeHidden();
	});
});

/* The bar opens itself while the viewed day has no hours, so the input that fixes
   that is never hidden behind a disclosure. That has to track the day on screen:
   it used to be a snapshot of whichever day the tab booted on, which outlived
   every date change for the life of the session.

   Since ROADMAP item 16 a day with no session of its own is not such a day — it
   opens on what that weekday's hours usually are — so the day that still has
   something to ask for is one whose 0 the user typed. Staging it is what proves
   the prefill reaches the page at all. */
test('the bar follows the day on screen, not the day the tab booted on', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Deep work');
	await setBudget(page, 8);
	await page.waitForTimeout(AUTOSAVE_MS);

	// Tomorrow has no session, so it opens on today's 8h and stays collapsed.
	await page.goto(`/?date=${isoDate(1)}`);
	await openTimeBudget(page, /8h budget/);
	await expect(budgetField(page)).toHaveValue('8');

	// A 0 the user typed, which no prefill overwrites.
	await addTask(page, 'Nothing planned');
	await setBudget(page, 0);
	await page.waitForTimeout(AUTOSAVE_MS);

	// Boot on that day: hours at 0, so the bar opens itself.
	await page.goto(`/?date=${isoDate(1)}`);
	await expect(budgetField(page)).toHaveValue('0');

	// Today has 8h — the bar has nothing left to ask for, so it gets out of the way.
	// The nav's first item is the way back: it shows the viewed date and returns.
	await page
		.getByRole('link', {
			name: /return to today/,
		})
		.click();

	await expect(timeBudgetBar(page)).not.toHaveAttribute('open');
});

/** One of the bar's stepper fields, set the way the user does: type, then blur. */
async function setConstraint(page: Page, id: string, value: number) {
	const field = page.locator(id);

	await field.fill(String(value));
	await field.blur();
}

/* ROADMAP item 32: the switch cost and the pools carry over to a day with no
   session of its own, the way item 16's hours do — from the last day that
   declared them, not from that weekday. Staging a second day is what proves the
   fold reaches the page, and the collapsed summary is where a day the user has
   not opened shows all three. */
test('an unseen day opens on the last declared switch cost and pools', async ({ page }) => {
	await page.goto('/');
	// No task: touching a constraint is itself what saves the day, which is the
	// half of the rule the store's spec states as "saved for a reason of its own".
	await setBudget(page, 8);
	await setConstraint(page, '#switch-cost', 45);
	await setConstraint(page, '#cognitive-pool', 3);
	await setConstraint(page, '#physical-pool', 7);
	await page.waitForTimeout(AUTOSAVE_MS);

	// Tomorrow has no session, so it opens on today's constraints and stays
	// collapsed — 8h is the overall median, tomorrow's own weekday having none.
	await page.goto(`/?date=${isoDate(1)}`);

	const header = page.locator('summary');
	await expect(header).toContainText(/3h\s*mind/);
	await expect(header).toContainText(/7h\s*body/);
	await expect(header).toContainText(/45min\s*per switch/);
});

/* docs/features/the-pool-the-drain-logs-offer.md: a 🪫 rating with a day behind
   it fits α, and MATH.md §8.13's map turns that into the pool the field offers.
   The press is a declaration through the field's own setter, so it is saved like
   a typed value and item 32 carries it to the days after. */
test('a rating with a day behind it offers a pool, and the press outlives the day', async ({
	page,
}) => {
	await page.clock.install({
		time: new Date('2026-08-19T08:00:00'),
	});

	await page.goto('/');
	await addTask(page, 'Deep work');
	await setBudget(page, 8);
	await logDrain(page, 120, 9, 5);
	await page.clock.runFor(AUTOSAVE_MS);

	// Midnight: the rating now has a day behind it, which is all the fit was waiting for.
	await page.clock.fastForward('25:00:00');
	await page.goto('/');
	await openTimeBudget(page, /8h budget/);

	// The offer sits on the hint line of the field it is for.
	const offer = page
		.locator('p', {
			has: page.locator('label[for="cognitive-pool"]'),
		})
		.getByRole('button', {
			name: /Use fitted [\d.]+ h/,
		});

	const hours = (await offer.textContent())!.match(/[\d.]+/)![0];
	await offer.click();

	const pool = page.locator('#cognitive-pool');
	await expect(pool).toHaveValue(hours);
	await expect(offer).toHaveCount(0);

	await page.clock.runFor(AUTOSAVE_MS);
	await page.reload();
	await openTimeBudget(page, /8h budget/);
	await expect(pool).toHaveValue(hours);

	// Tomorrow has no session, so it opens on the pool the press declared.
	await page.goto('/?date=2026-08-21');
	await expect(page.locator('summary')).toContainText(new RegExp(`${hours}h\\s*mind`));
});

/* Fallow allocates durations, not appointments: the model has no notion of when
   the day begins, so the strip prints no time of day at all. It once carried a
   per-day start time that anchored one label and nothing else
   (docs/features/the-plan-that-had-no-clock.md); the field and the label are
   both gone. `availableHours` is intended work, not a span of the clock, so any
   clock read off the axis is one nobody computed (presentation/AGENTS.md). */
test('the day axis prints no clock', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Deep work');
	await setBudget(page, 8);

	const timeline = page.locator('section').filter({
		has: page.getByRole('heading', {
			name: 'The day',
			exact: true,
		}),
	});

	await expect(timeline.getByText('0h')).toBeVisible();
	await expect(timeline.getByText(/\d{2}:\d{2}/)).toHaveCount(0);
});

// The window field is the one thing standing between a fresh profile and a plan,
// and it is a card away on a desktop and three on a phone. The prompt in the
// empty plan card is the only thing pointing at it, so it has to go there.
test('the empty plan card sends you to the day window', async ({ page }) => {
	await page.goto('/energy');
	await addTask(page, 'Deep work');

	// The plan card carries no work/free summary and no chart/schedule switch yet:
	// both read a plan that does not exist.
	await expect(page.getByText('0m work · 0m free')).toHaveCount(0);

	await expect(
		page.getByRole('button', {
			name: 'Chart',
		}),
	).toHaveCount(0);

	await page
		.getByRole('button', {
			name: 'Set a day window above 0 hours.',
		})
		.click();

	await expect(page.getByLabel('Day window')).toBeFocused();
});

// Settled 2026-07-29: neither mode is the better one, so neither owns the day's
// hours. The window and Available Hours are one persisted value — the Lab's
// PARAMS stay its own, which the reload test below still pins.
test('the day window and the main page’s budget are one value', async ({ page }) => {
	await page.goto('/');
	await addTask(page, 'Deep work');
	await setBudget(page, 8);
	await page.waitForTimeout(AUTOSAVE_MS);

	await page.goto('/energy');
	await expect(page.getByLabel('Day window')).toHaveValue('8');

	await page.getByLabel('Day window').fill('5');
	await page.getByLabel('Day window').blur();
	await expect(statValue(page, 'Planned work')).toBeVisible();
	await page.waitForTimeout(AUTOSAVE_MS);

	// It reached the session, not just the Lab's own view of it. The bar collapses
	// itself on a day that has hours, so open it to read the field.
	await page.goto('/');
	await openTimeBudget(page, /5h budget/);
	await expect(budgetField(page)).toHaveValue('5');
});

// One value edited by two steppers, so they must agree on its granularity: the
// number input rounds to its own step's decimals, so a coarser step here would
// round a quarter-hour day set on the main page (6.25 → 6.75 → "6.8") and write
// that back. Neither page can afford to mangle the other's number.
test('the window stepper moves the shared budget in the main page’s increments', async ({
	page,
}) => {
	await page.goto('/');
	await addTask(page, 'Deep work');
	await setBudget(page, 6.25);
	await page.waitForTimeout(AUTOSAVE_MS);

	await page.goto('/energy');
	await expect(page.getByLabel('Day window')).toHaveValue('6.25');

	// The steppers flank the input, so its grandparent is the one control.
	await page
		.locator('#window-hours')
		.locator('xpath=../..')
		.getByRole('button', {
			name: 'Increase',
		})
		.click();

	await expect(page.getByLabel('Day window')).toHaveValue('6.5');
	await page.waitForTimeout(AUTOSAVE_MS);

	await page.goto('/');
	await openTimeBudget(page, /6\.5h budget/);
	await expect(budgetField(page)).toHaveValue('6.5');
});
