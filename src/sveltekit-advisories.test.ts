/* SvelteKit runs past the last release `npm audit` flags (3.1.0), so the audit
   reads clean; nothing the user sees moves.

   Tests: src/sveltekit-advisories.test.ts, e2e/version-update.e2e.ts
   Pins: every test in e2e/version-update.e2e.ts (the new 'a tab left open for
     hours never checks for a new build on its own' included),
     e2e/service-worker.e2e.ts, e2e/error-page.e2e.ts, e2e/nav.e2e.ts and
     e2e/theme-language.e2e.ts; src/routes/seo.test.ts; the storybook project,
     read per file: a full run times out one or two stories at random on the
     old deps too, so a story is red only if it fails run alone.
   Out of scope:
   - `$env/*` → `$app/env/*`: deprecated in kit 3, not removed.
   - kit 3 features nobody asked for: remote functions, tracing, instrumentation.
   - dependencies kit 3's peers do not force.
   Read before building:
   - https://svelte.dev/docs/kit/migrating-to-sveltekit-3 — run
     `npx sv migrate sveltekit-3` first; it covers part of what follows.
   - docs/deployment.md — "A stale tab is offered the new build on refocus"
     (rewrite its mechanism at land and name the new pin), "The adapter is
     Vercel's unless ADAPTER=node" (adapter-node 6 serves statics from a
     build-time list, GET/HEAD only), the service-worker decision.
   - src/lib/presentation/utils/version-update.ts — its visibilitychange
     listener goes; the toast, its fixed id and its Reload action stay.
   - vite.config.ts — `sveltekit()` options: add `version.pollInterval: 0`
     (kit 3 defaults to one hour); confirm `paths.relative` survives.
   - svelte.config.js, docs/testing.md "Three notes on `check`" — kit 3 drops
     the file, and svelte-check and eslint-plugin-svelte read runes mode from it.
   - src/service-worker.ts, tsconfig.worker.json — `$service-worker` is gone:
     `version` from `$app/env`; `assets`, `immutable` and `prerendered` from
     `$app/manifest` replace `build`/`files`; the worker tsconfig extends
     `$app/tsconfig/service-worker`. tsconfig.json extends `$app/tsconfig`.
   - `$lib` → `#lib` with file extensions, every import under src/, scripts/
     and e2e/ (the package.json `imports` field declares it), and
     vitest.probe.config.ts's own `$lib` alias.
   - eslint.config.js — the layer rules' `no-restricted-imports` groups match
     the `$lib/...` string; left as they are they stop matching and stay
     green. Rewrite them, and compare `npm run depcheck`'s cruised module and
     dependency counts before and after: a drop means `#lib` stopped resolving.
   - `$app/environment` → `$app/env`: src/routes/+layout.svelte,
     src/routes/(app)/+layout.svelte, src/routes/(app)/+page.svelte,
     src/lib/business/state/today.svelte.ts, src/lib/business/AGENTS.md.
   - `goto` options: src/routes/+layout.svelte (`replaceState` → `replace`),
     src/routes/(app)/+page.svelte (`noScroll`/`keepFocus` → `reset: false`).
   - src/hooks.client.ts — `handleError` now also receives `error(...)` throws.
   - src/lib/data/storage/cookie.ts — the `cookies.set` attributes; kit 3 uses
     cookie v2.
   - package.json — kit ^3, adapter-node ^6, adapter-vercel ^7, svelte ≥5.57.1,
     `engines.node` ">=22.17 <25" (kit 3's floor); delete the
     `@sveltejs/kit` → cookie override, which would pin kit 3 to cookie 0.7.
   - .storybook/ — `@storybook/sveltekit` and the `$env/dynamic/public` mock.
   Decisions:
   - Kit's own focus detection replaces our listener, `pollInterval: 0` keeps
     "never polled" (user, 2026-12-12). Rejected keeping the listener: kit 3
     would check twice per refocus. The pins dispatch `visibilitychange`; if
     kit's detection does not answer it, stop and report — do not edit a pin.
   - The gate reads the installed version, not `npm audit`, which needs the
     network and changes daily. Land still runs `npm audit`: 0 is the outcome
     asked for.
   - Storybook stays on 10 while the storybook project passes under kit 3; 11
     (the first `@storybook/sveltekit` to declare kit ^3) only if it does not.
   Roadmap: none */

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
