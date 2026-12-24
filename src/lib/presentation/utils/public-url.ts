import { PUBLIC_SITE_URL } from '$app/env/public';
import { type Locale, localizeUrl } from '#lib/paraglide/runtime.js';

/** `PUBLIC_SITE_URL` where it is set, so previews and *.vercel.app aliases point
 *  crawlers at production; the request's own origin otherwise. */
export function publicOrigin(requestOrigin: string): string {
	return (PUBLIC_SITE_URL || requestOrigin).replace(/\/$/, '');
}

/**
 * A page's absolute address in one locale, spelled the way it is served: a
 * prefixed home is `/de`, because `/de/` answers with a redirect.
 *
 * @param path de-localized, from the root
 */
export function publicPageUrl(path: string, locale: Locale, requestOrigin: string): string {
	// A URL object, not a string: localizeUrl() only consults getUrlOrigin() for
	// string input, and the sitemap runs outside any request-scoped origin.
	const url = localizeUrl(new URL(publicOrigin(requestOrigin) + path), {
		locale,
	});

	return url.pathname === '/' ? url.href : url.href.replace(/\/$/, '');
}
