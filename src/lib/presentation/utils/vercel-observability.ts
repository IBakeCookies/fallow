import { page } from '$app/state';
import { inject, pageview } from '@vercel/analytics';
import { injectSpeedInsights } from '@vercel/speed-insights';

/**
 * Vercel Web Analytics and Speed Insights, wired the way the packages' own
 * `/sveltekit` entries wire them — those subscribe to `$app/stores`, which
 * SvelteKit 3 removed (vercel/analytics#221). Returns what to run inside an
 * `$effect`: reporting each route the page lands on.
 */
export function injectVercelObservability() {
	const basePath = import.meta.env.VITE_VERCEL_OBSERVABILITY_BASEPATH;
	const config = import.meta.env.VITE_VERCEL_OBSERVABILITY_CLIENT_CONFIG;

	inject(
		{
			basePath,
			disableAutoTrack: true,
			framework: 'sveltekit',
		},
		config,
	);

	const speedInsights = injectSpeedInsights(
		{
			basePath,
			framework: 'sveltekit',
			route: page.route.id,
		},
		config,
	);

	return () => {
		const route = page.route.id;

		if (!route) return;

		pageview({
			path: page.url.pathname,
			route,
		});

		speedInsights?.setRoute(route);
	};
}
