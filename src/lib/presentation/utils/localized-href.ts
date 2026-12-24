// eslint-disable-next-line no-restricted-syntax -- the one place that corrects what it spells
import { localizeHref, type Locale } from '#lib/paraglide/runtime.js';

/** An address as it is served: a prefixed home is `/de`, because `/de/`, which paraglide
 *  spells, answers with a redirect. Only the unprefixed home is a slash. */
export function toServedAddress(address: string): string {
	return address.replace(/^([^?#]+)\/(?=$|[?#])/, '$1');
}

/** An in-app link in the reader's language, or in the one asked for. */
export function localizedHref(
	path: string,
	options?: {
		locale?: Locale;
	},
): string {
	return toServedAddress(localizeHref(path, options));
}
