import { describe, expect, it } from 'vitest';
import { localizedHref } from '#lib/presentation/utils/localized-href.ts';

describe('localizedHref', () => {
	// `/de/` answers with a redirect to `/de`, query or not.
	it.each([
		['/', '/de'],
		['/?date=2026-07-31', '/de?date=2026-07-31'],
		['/#log-history', '/de#log-history'],
		['/calendar', '/de/calendar'],
		['/calendar?from=/', '/de/calendar?from=/'],
	])('spells %s the way its German page is served', (path, served) => {
		expect(
			localizedHref(path, {
				locale: 'de',
			}),
		).toBe(served);
	});

	it.each(['/', '/?date=2026-07-31', '/calendar'])('leaves the unprefixed %s alone', (path) => {
		expect(
			localizedHref(path, {
				locale: 'en',
			}),
		).toBe(path);
	});
});
