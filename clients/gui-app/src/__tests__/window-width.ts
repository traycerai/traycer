/**
 * The window width the viewport hooks read (`useIsMobileViewport`,
 * `isMobileViewport`): the test shim answers the width media query from
 * `window.innerWidth`, so assigning it moves a suite between the phone shell
 * and the desktop one. Call `restoreWindowWidth` in `afterEach`.
 */
export const PHONE_WIDTH = 375;
export const DESKTOP_WIDTH = 1280;

const originalInnerWidth = window.innerWidth;

export function setWindowWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
}

export function restoreWindowWidth(): void {
  setWindowWidth(originalInnerWidth);
}
