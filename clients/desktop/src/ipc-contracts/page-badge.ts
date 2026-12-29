/**
 * Takes the Badging API away from a browser guest's page or service worker.
 * Electron answers `navigator.setAppBadge` by writing the page's number on the
 * app's own icon, over the count of what waits in Traycer, and has no switch
 * for it. Without the methods a site sees a browser that does not offer them.
 * Main and the preload send this function's source into the page, so it uses
 * nothing from outside itself.
 */
export function removePageBadge(): void {
  const prototype = Reflect.getPrototypeOf(navigator);
  if (prototype === null) return;
  Reflect.deleteProperty(prototype, "setAppBadge");
  Reflect.deleteProperty(prototype, "clearAppBadge");
}
