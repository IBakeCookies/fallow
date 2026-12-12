/* SvelteKit runs past the last release `npm audit` flags (3.1.0), so the audit
   reads clean. */

import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const LAST_FLAGGED_KIT = '3.1.0';

const installedKit = JSON.parse(
	readFileSync(new URL('../node_modules/@sveltejs/kit/package.json', import.meta.url), 'utf8'),
).version as string;

it('runs a SvelteKit release past the last one npm audit flags', () => {
	expect(
		installedKit.localeCompare(LAST_FLAGGED_KIT, undefined, {
			numeric: true,
		}),
	).toBe(1);
});
