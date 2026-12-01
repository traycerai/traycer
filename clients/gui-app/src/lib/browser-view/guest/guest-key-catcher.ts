const KEY_CATCHER_ATTRIBUTE = "data-browser-guest-key-catcher";

/**
 * An invisible element that holds keyboard focus in place of a guest that gets
 * no keys. A key pressed in it was typed at that guest's page.
 */
export function createGuestKeyCatcher(): HTMLElement {
  const catcher = document.createElement("div");
  catcher.setAttribute(KEY_CATCHER_ATTRIBUTE, "");
  catcher.tabIndex = -1;
  catcher.style.cssText = [
    "position: absolute",
    "width: 0",
    "height: 0",
    "outline: none",
    "pointer-events: none",
  ].join(";");
  return catcher;
}

export function isGuestKeyCatcher(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.hasAttribute(KEY_CATCHER_ATTRIBUTE)
  );
}
