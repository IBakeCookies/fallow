import { PUBLIC_SITE_URL } from '$app/env/public';
import { type Locale, localizeUrl } from '#lib/paraglide/runtime.js';
import { toServedAddress } from '#lib/presentation/utils/localized-href.ts';

/** `PUBLIC_SITE_URL` where it is set, so previews and *.vercel.app aliases point
 *  crawlers at production; the request's own origin otherwise. */
export function publicOrigin(requestOrigin: string): string {
	return (PUBLIC_SITE_URL || requestOrigin).replace(/\/$/, '');
}

/**
 * A page's absolute address in one locale, as it is served.
 *
 * @param path de-localized, from the root
 */
export function publicPageUrl(path: string, locale: Locale, requestOrigin: string): string {
	// A URL object, not a string: localizeUrl() only consults getUrlOrigin() for
	// string input, and the sitemap runs outside any request-scoped origin.
	const { origin, pathname } = localizeUrl(new URL(publicOrigin(requestOrigin) + path), {
		locale,
	});

	return origin + toServedAddress(pathname);
}
