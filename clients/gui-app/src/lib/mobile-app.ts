/**
 * PRODUCT signal: "is this the installed Traycer mobile app?" (the Capacitor
 * bundle) - as opposed to Electron desktop or a plain browser tab.
 *
 * Use isMobileApp for product decisions such as composer drafts. For layout use
 * useIsMobileViewport, which can change on resize even in a desktop browser.
 * Check IRunnerHost capabilities for features like native folder picking.
 */

let mobileApp = false;

/**
 * Called exactly once, by the mobile (Capacitor) bundle's entry point,
 * before the first render. Tests may flip it back.
 */
export function setMobileApp(value: boolean): void {
  mobileApp = value;
}

export function isMobileApp(): boolean {
  return mobileApp;
}

let phoneLayoutOnly = false;

/**
 * LAYOUT policy: "is this a bundle that ships only the phone layout?"
 *
 * A fourth signal, and deliberately not a synonym for the one above. The
 * installed app is a phone-layout product on every device, an iPad as much as
 * an iPhone, and its stylesheet disables every Tailwind breakpoint to match
 * (`clients/mobile/src/web/index.native.css`). This flag is how JS agrees
 * with that CSS, so `useIsMobileViewport()` reads it and `isMobileApp()`
 * keeps deciding no layout at all.
 *
 * The mobile entry sets both from `Capacitor.isNativePlatform()`, because it
 * is served to TWO runtimes: the installed Capacitor app, and a plain browser
 * tab, which the internal launcher serves as its `gui-app` dev stream. That
 * tab gets neither flag - it is not the product, and it loads the stylesheet
 * with the real breakpoints, so width decides its layout like any other
 * window. Keep the two flags apart all the same: a surface that is phone-only
 * without being the installed app, or the reverse, must not have to lie to one
 * to get the other.
 */
export function setPhoneLayoutOnly(value: boolean): void {
  phoneLayoutOnly = value;
}

export function isPhoneLayoutOnly(): boolean {
  return phoneLayoutOnly;
}

/** The native shells the installed app ships in. */
export type MobileAppPlatform = "ios" | "android";

let mobileAppPlatform: MobileAppPlatform | null = null;

/**
 * WHICH native shell this installed app is, set alongside `setMobileApp` by
 * the Capacitor entry and `null` everywhere else - including the mobile
 * stream's dev browser tab, which is native to neither store.
 *
 * Use the platform for store-specific update copy and keep null store-neutral.
 */
export function setMobileAppPlatform(value: MobileAppPlatform | null): void {
  mobileAppPlatform = value;
}

export function getMobileAppPlatform(): MobileAppPlatform | null {
  return mobileAppPlatform;
}
