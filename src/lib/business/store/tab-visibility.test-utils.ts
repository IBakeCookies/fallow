/** Hide the tab or bring it back, as switching browser tabs does. A spec that calls it
 *  deletes `document.hidden` again afterwards, which restores the prototype getter. */
export function setTabHidden(isHidden: boolean) {
	Object.defineProperty(document, 'hidden', {
		value: isHidden,
		configurable: true,
	});

	document.dispatchEvent(new Event('visibilitychange'));
}
