import type { StorybookConfig } from '@storybook/sveltekit';
import { fileURLToPath } from 'node:url';

const config: StorybookConfig = {
	// Stories live beside the component they document.
	stories: ['../src/**/*.stories.svelte'],
	addons: [
		'@storybook/addon-svelte-csf',
		'@chromatic-com/storybook',
		'@storybook/addon-vitest',
		'@storybook/addon-a11y',
		'@storybook/addon-docs',
	],
	framework: '@storybook/sveltekit',

	// SvelteKit's client runtime reads `__SVELTEKIT_PAYLOAD__`, which only SvelteKit's
	// own build and dev server define, so `storybook build` would ship a bare global
	// that throws on load. Defined empty, as on a server with nothing set: `$app/paths`
	// falls back to the configured base, and the build's `$app/env/public` reads
	// PUBLIC_SITE_URL as unset. Under a dev server, the story tests included, that
	// module reads a global only SvelteKit's server sets, so it is pointed at a stub.
	viteFinal: (config) => ({
		...config,
		define: {
			...config.define,
			__SVELTEKIT_PAYLOAD__: '{"env":{}}',
		},
		resolve: {
			...config.resolve,
			alias: {
				...config.resolve?.alias,
				'$app/env/public': fileURLToPath(new URL('./app-env-public.ts', import.meta.url)),
			},
		},
	}),
};

export default config;
