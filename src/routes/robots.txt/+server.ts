import type { RequestHandler } from './$types';
import { PUBLIC_SITE_URL } from '$app/env/public';
import { publicOrigin } from '#lib/presentation/utils/public-url.ts';

export const GET: RequestHandler = ({ url }) => {
	const body = `User-agent: *
Allow: /

Sitemap: ${publicOrigin(url.origin)}/sitemap.xml
`;

	return new Response(body, {
		headers: {
			'Content-Type': 'text/plain',
			'Cache-Control': 'public, max-age=3600',
		},
	});
};

// Same build-time-origin condition as sitemap.xml — the `Sitemap:` line has
// to be absolute, so a prerender without PUBLIC_SITE_URL would point crawlers
// at `http://sveltekit-prerender/sitemap.xml`.
export const prerender = Boolean(PUBLIC_SITE_URL);
