import { updated } from '$app/state';
import * as m from '#lib/paraglide/messages.js';
import { showUpdateToast } from '#lib/presentation/utils/toast.ts';

/**
 * Offer the new build once SvelteKit has seen one — it checks when the tab
 * regains focus and reads every server-data response's build. Run inside an
 * `$effect` so it re-runs when `updated` flips. Why never a timer:
 * docs/deployment.md.
 */
export function offerVersionUpdate() {
	if (updated.current) {
		showUpdateToast(m.version_update(), m.version_update_reload(), () => location.reload());
	}
}
