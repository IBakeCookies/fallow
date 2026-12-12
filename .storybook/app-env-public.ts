/* Stands in for SvelteKit's $app/env/public inside Storybook — see main.ts.
   Unset, so components fall back to the same defaults they use in production
   with no PUBLIC_* variable set. */
export const PUBLIC_SITE_URL: string | undefined = undefined;
