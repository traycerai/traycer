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

let webApp = false;

/**
 * PRODUCT signal: "is this the Traycer website?" (the `clients/web` bundle in
 * a browser tab, on a phone as much as on a computer). Set once by that
 * bundle's entry before the first render, and false in every other shell. Read
 * this, never the user agent.
 */
export function setWebApp(value: boolean): void {
  webApp = value;
}

export function isWebApp(): boolean {
  return webApp;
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
 * The mobile entry sets both. Keep them apart all the same: a surface that is
 * phone-only without being the installed app, or the reverse, must not have to
 * lie to one to get the other.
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
 * the Capacitor entry and `null` everywhere else.
 *
 * Use the platform for store-specific update copy and keep null store-neutral.
 */
export function setMobileAppPlatform(value: MobileAppPlatform | null): void {
  mobileAppPlatform = value;
}

export function getMobileAppPlatform(): MobileAppPlatform | null {
  return mobileAppPlatform;
}
