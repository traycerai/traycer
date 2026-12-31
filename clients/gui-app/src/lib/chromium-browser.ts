/**
 * Chromium: the desktop app, Chrome, Edge and Android. Every browser on iOS is
 * WebKit and carries no `Chrome/` token.
 */
export function isChromiumBrowser(): boolean {
  return /(Chrome|Chromium|Edg)\//.test(window.navigator.userAgent);
}
