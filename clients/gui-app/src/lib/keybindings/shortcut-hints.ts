import { isFramelessDesktop } from "@/components/layout/header/title-bar-drag";
import { canonicalChord, type ChordString } from "@/lib/keybindings/chord";
import { isMac } from "@/lib/keybindings/platform";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";

/**
 * Whether keyboard-shortcut hints may be shown. The single place this policy
 * is decided - every surface that advertises a chord asks here (directly, or
 * through `<ShortcutHint>` / a self-gating hint component) rather than
 * carrying its own condition.
 *
 * The installed mobile app is the one shell whose primary input has no
 * modifier keys at all, so a `⌘↩` chip there names keys the user cannot press.
 * It is the PRODUCT signal, not a viewport one: a narrow desktop window still
 * has a keyboard and keeps its hints (see `lib/mobile-app.ts`).
 *
 * The website is opened on phones too, and there the touch pointer is what says
 * no keyboard is at hand.
 *
 * This hides the hint only. Every binding stays registered and dispatchable,
 * because a tablet running the installed app can have a hardware keyboard
 * attached - the keys work, they are just not advertised.
 */
export function shortcutHintsVisible(): boolean {
  return !isMobileApp() && !(isWebApp() && isCoarsePointer());
}

/**
 * Chords a browser keeps for its own windows and tabs: the keystroke opens or
 * closes a window or tab and never reaches the page.
 */
const BROWSER_KEPT_CHORDS: ReadonlySet<ChordString> = new Set(
  ["mod+n", "mod+shift+n", "mod+t", "mod+shift+t", "mod+w", "mod+shift+w"].map(
    canonicalChord,
  ),
);

/** A Mac browser's own "next tab" and "previous tab", kept the same way. */
const MAC_BROWSER_KEPT_CHORDS: ReadonlySet<ChordString> = new Set([
  "mod+shift+]",
  "mod+shift+[",
  "mod+alt+arrowright",
  "mod+alt+arrowleft",
]);

/**
 * Display modes of a page installed as an app (Chrome's "Install" or "Open as
 * window", with or without a manifest). Chromium reserves no keys in an app
 * window, so the page receives every chord there.
 */
const APP_WINDOW_DISPLAY_MODES = [
  "standalone",
  "minimal-ui",
  "window-controls-overlay",
] as const;

function isAppWindow(): boolean {
  if (typeof window.matchMedia !== "function") return false;
  return APP_WINDOW_DISPLAY_MODES.some(
    (mode) => window.matchMedia(`(display-mode: ${mode})`).matches,
  );
}

/**
 * Whether this is the app in a browser tab and the browser keeps `chord`, so
 * pressing it can never reach the app. The desktop shell, the installed mobile
 * app and an installed app window are not browser tabs.
 */
export function browserKeepsChord(chord: ChordString): boolean {
  const canonical = canonicalChord(chord);
  const kept =
    BROWSER_KEPT_CHORDS.has(canonical) ||
    (isWebApp() && isMac() && MAC_BROWSER_KEPT_CHORDS.has(canonical));
  return kept && !isFramelessDesktop() && !isMobileApp() && !isAppWindow();
}

/**
 * The chord a surface may advertise for an action bound to `chord`: `null`
 * when the shell cannot deliver it. Display only, like
 * `shortcutHintsVisible()`: the binding stays registered.
 */
export function advertisedChord(chord: ChordString | null): ChordString | null {
  return chord === null || browserKeepsChord(chord) ? null : chord;
}
