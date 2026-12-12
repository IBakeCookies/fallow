import { defineEnvVars } from '@sveltejs/kit/env';

// Both optional: `schema` passes an unset value through as `undefined`, where
// omitting it would make SvelteKit refuse to start without the variable.
const allowUnset = (value: string | undefined) => value;

export const variables = defineEnvVars({
	PUBLIC_SITE_URL: {
		public: true,
		schema: allowUnset,
	},
	VERCEL: {
		schema: allowUnset,
	},
});
