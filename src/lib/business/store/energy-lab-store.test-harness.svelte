<script lang="ts">
	// Test-only host: the store needs a component context (onMount, $effect).
	import { EnergyLabStore } from '#lib/business/store/energy-lab-store.svelte.ts';
	import {
		mockObservations,
		mockSession,
	} from '#lib/business/store/layout-store-mock.test-utils.svelte.ts';
	import type { SessionStore } from '#lib/business/store/session-store.svelte.ts';
	import type { EnergyObservationStore } from '#lib/business/store/energy-observation-store.svelte.ts';
	import { StorageStatusStore } from '#lib/business/store/storage-status.svelte.ts';

	let {
		onstore,
		onparamsloadfailed = () => {},
		status = new StorageStatusStore(),
	}: {
		onstore: (s: EnergyLabStore) => void;
		/** Stands in for the route's toast, so a spec can assert the store raised it. */
		onparamsloadfailed?: () => void;
		/** The real banner store, so a spec can assert a failed param save reaches it. */
		status?: StorageStatusStore;
	} = $props();

	// The Lab reads both stores through plain getters, so reactive stand-ins are
	// enough — and keep six repository mocks out of this spec.
	// svelte-ignore state_referenced_locally -- deliberate one-shot handoff
	onstore(
		new EnergyLabStore(
			mockSession as unknown as SessionStore,
			mockObservations as unknown as EnergyObservationStore,
			status,
			onparamsloadfailed,
		),
	);
</script>
