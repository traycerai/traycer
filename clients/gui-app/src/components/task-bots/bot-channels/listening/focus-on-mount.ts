/** For a control that takes the place of the one that led to it. */
export function focusOnMount(node: HTMLElement | null): void {
  node?.focus();
}
