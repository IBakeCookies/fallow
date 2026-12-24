<script lang="ts">
	import { resolve } from '$app/paths';
	import { localizedHref } from '#lib/presentation/utils/localized-href.ts';
	import * as m from '#lib/paraglide/messages.js';
	import { cn } from '#lib/presentation/utils/index.ts';

	interface Props {
		class?: string;
	}

	let { class: className }: Props = $props();

	const links = [
		{
			href: resolve('contact'),
			label: () => m.footer_contact(),
		},
		{
			href: resolve('privacy'),
			label: () => m.footer_privacy(),
		},
		{
			href: 'https://ko-fi.com/ibakecookies',
			label: () => m.footer_coffee(),
			external: true,
		},
	];
</script>

<footer
	class={cn(
		'border-t border-line-soft bg-surface-float text-xs text-ty-silent backdrop-blur',
		className,
	)}
>
	<div class="page-column flex items-center gap-text-md py-box-md">
		{#each links as link (link.href)}
			<!-- internal hrefs are resolve()d in the links array; the rule can't trace through it -->
			<a
				href={link.external ? link.href : localizedHref(link.href)}
				target={link.external ? '_blank' : undefined}
				rel={link.external ? 'noopener' : undefined}
				class="transition-colors hover:text-ty-secondary">{link.label()}</a
			>
		{/each}
	</div>
</footer>
