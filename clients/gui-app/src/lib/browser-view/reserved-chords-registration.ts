import {
  formatChord,
  type ChordString,
} from "@traycer-clients/shared/keybindings/chord-core";
import type { BrowserViewReservedChord } from "@traycer-clients/shared/platform/browser-view";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import {
  ACTION_META,
  effectiveBinding,
  type ActionId,
} from "@/lib/keybindings/actions";
import { parseModifierChord } from "@/lib/keybindings/chord";
import { ignoreError } from "./ignore-error";
import { DESKTOP_MENU_ITEMS } from "@/lib/windows/desktop-menu-items";
import {
  resolveDesktopMenuPopupBridge,
  resolveDesktopPlatform,
} from "@/lib/windows/desktop-capabilities";

/**
 * THE guest-focused input policy. When a native browser tile has keyboard
 * focus, key delivery is guest `before-input-event` -> macOS app-menu
 * accelerator -> the page; the app renderer's keybinding registry is never in
 * the chain. Every chord that must still mean something in that state is
 * listed here, and nowhere else. Anything absent belongs to the page.
 * Text-history conventions are always page-owned: `isTextHistoryShortcut`
 * guards both native and streamed matching before physical app chords, so
 * undo/redo also survive a keyboard-layout collision or an app rebind.
 *
 * Two dispositions, and the `command` field is the whole distinction:
 *
 * - BROWSER-SCOPED (`command` set) - the chord acts on the BROWSER, matching
 *   what every other browser does with it. Main claims the keystroke and names
 *   the command back to the focused tile, which runs it against its own
 *   session tab (`agent-browser-tile.tsx`). Without this, Cmd+W would reach
 *   nothing: the guest keeps the key and no tab of any kind closes.
 * - APP-FORWARDED (`command: null`) - the app must win even over the page.
 *   Main replays the keystroke into the host renderer so the renderer's
 *   existing binding runs. Shared rows cover app navigation; native-only rows
 *   can also use a tile capability such as local Find.
 *
 * Not listed, deliberately: the zoom chords (Cmd +/-/0), which the guest
 * handler claims for the page's own zoom factor
 * (`browser-view-entry-factory.ts`), the native Reload menu commands (which
 * resolve the owning window's focused frame), and Electron's editing roles
 * (cut/copy/paste, select-all).
 *
 * `@/lib/keybindings/conflicts.ts` reads the browser-scoped rows so the
 * rebinding UI can warn about a chord a focused browser tile would swallow -
 * the two sides cannot drift.
 *
 * NATIVE ONLY, and there is a second half. A tile whose pixels are STREAMED
 * (`BrowserPeekTile`) has no main process in its input path: the app's own
 * keybinding registry is skipped for every action on a key pressed inside an
 * armed tile (`keybinding-provider.tsx`), and everything the screencast controller does
 * not claim is forwarded to the remote page. That controller is where the
 * browser-scoped rows have to be honoured for a streamed tile, and it now
 * claims every one of them: `focusAddressBar` (`mod+l`), reload (`mod+r`),
 * `newTab` (`mod+t`) and `closeTab` (`mod+w`), the last two through the
 * hosting surface's own handler and only where it has one. That gate is what
 * keeps a canvas viewer out of both: it opens no tabs and retires no row, so
 * it hands the controller nothing and those chords stay the page's.
 * Address focus also runs in the renderer's keybinding provider through the
 * visible tile registry, so chrome and start pages work before a guest exists
 * or a stream is armed. That route reads the same browser-scoped table.
 *
 * Shared APP-FORWARDED rows also run while a streamed tile is armed: its
 * renderer already holds the key, so `keybinding-provider.tsx` exempts the
 * null-command tokens from `streamedBrowserChordsFor`. Native-only actions
 * stay with the page there. Find is available in local browser tiles, but not
 * streamed ones; the provider also checks the actual winning action so a
 * rebound Find cannot borrow a shared token's exemption.
 *
 * The LANDING rows ride the same mechanism and keep their surface gate, which
 * on the streamed side is what the rule asks for - the gate is in this
 * function, so a canvas-armed tile is never offered them and its ⌘J stays the
 * page's. The plain APP-FORWARDED rows are surface-independent on both halves
 * alike, because the palette and epic/tab navigation have handlers wherever
 * the reader is.
 *
 * Browser shortcuts are fixed. The rebinding UI uses browserScopedChordLabel
 * to warn that a focused tile claims them even after an app rebind.
 */
const BROWSER_SCOPED_CHORDS: readonly BrowserViewReservedChord[] = [
  { token: "mod+w", command: "closeTab" },
  { token: "mod+t", command: "newTab" },
  { token: "mod+l", command: "focusAddressBar" },
];

// Resolve live bindings by action. With a native guest focused, the renderer
// cannot correct stale defaults or recover rebound chords sent to the page.
const APP_FORWARDED_ACTIONS: readonly ActionId[] = [
  "app.palette.open",
  "tab.reopen",
  "epic.close",
  "tab.next",
  "tab.prev",
  "attention.next",
  "attention.prev",
  "attention.unread",
  "attention.needsYou",
  "epic.next",
  "epic.prev",
];

const NATIVE_ONLY_FORWARDED_ACTIONS: readonly ActionId[] = [
  "tile.find.open",
  "tile.find.next",
];

export function isNativeOnlyBrowserAction(action: ActionId): boolean {
  return NATIVE_ONLY_FORWARDED_ACTIONS.includes(action);
}

/**
 * Native guests intercept keys before the renderer, so terminalPolicy
 * cannot help. Cover all gated panel actions except browser shortcuts
 * (new and close tab) and shared app actions (next and previous tab).
 * The registration test scans `landing-terminal-panel.tsx` for omissions.
 *
 * Forwarded only WHILE the Start Page surface is active, which is the same gate
 * the panel registers their handlers under (`useLandingTerminalSurfaceActive`).
 * Main's table is per window, not per tile: with an epic canvas on screen the
 * replayed key would reach a renderer with no handler for it, so the chord
 * would be taken from the page - a canvas guest's ⌘J, say - for nothing.
 *
 * Main keys the table by sender window so each window keeps its own policy.
 */
const LANDING_FORWARDED_ACTIONS: readonly ActionId[] = [
  "app.browser.new",
  "app.terminal.new",
  "app.terminal.toggle",
  "app.terminal.maximize",
  "tab.close-all",
  "tab.switch.byDigit",
];

/**
 * The digits a leader action reserves: `1`-`9`, the range every leader scope
 * dispatches (`0` maps to index -1 and falls through).
 */
const LEADER_DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

// A digit leader binds a modifier mask that cannot match a full keystroke.
// Expand it here to the nine chords used by native and streamed guests.
// Native-only actions use the same expansion but stay out of streamed policy.
function forwardedTokensFor(
  action: ActionId,
  chord: ChordString,
): readonly ChordString[] {
  if (ACTION_META[action].kind !== "digit") return [chord];
  const mask = parseModifierChord(chord);
  if (mask === null) return [];
  return LEADER_DIGITS.map((digit) =>
    formatChord({
      mod: mask.mod,
      ctrl: false,
      shift: mask.shift,
      alt: mask.alt,
      key: String(digit),
    }),
  );
}

/** Which surfaces are on screen, as far as the reserved set depends on them. */
export interface ReservedChordSurfaces {
  /** `selectLandingTerminalSurfaceActive`: the Start Page owns the screen. */
  readonly landingSurfaceActive: boolean;
}

/** Native guests forward Find as well as the shared app actions. */
export function reservedBrowserChordsFor(
  bindings: Readonly<Record<ActionId, ChordString | null>>,
  surfaces: ReservedChordSurfaces,
): readonly BrowserViewReservedChord[] {
  return deriveReservedBrowserChords(bindings, surfaces, true);
}

/** Streamed guests keep native-only actions with the page. */
export function streamedBrowserChordsFor(
  bindings: Readonly<Record<ActionId, ChordString | null>>,
  surfaces: ReservedChordSurfaces,
): readonly BrowserViewReservedChord[] {
  return deriveReservedBrowserChords(bindings, surfaces, false);
}

/**
 * The policy for one set of bindings on the surfaces currently on screen.
 *
 * An action the reader has UNBOUND reserves nothing - there is no chord to
 * claim, and reserving its old default would take a key away from the page for
 * an action that can no longer run. An app-forwarded binding that collides with
 * a browser-scoped row is dropped rather than duplicated: the browser row wins,
 * which is what the rebinding UI already warns will happen.
 */
function deriveReservedBrowserChords(
  bindings: Readonly<Record<ActionId, ChordString | null>>,
  surfaces: ReservedChordSurfaces,
  includeNativeOnly: boolean,
): readonly BrowserViewReservedChord[] {
  const browserScoped = new Set(
    BROWSER_SCOPED_CHORDS.map((reserved) => reserved.token),
  );
  const seen = new Set<string>();
  const sharedActions = surfaces.landingSurfaceActive
    ? [...APP_FORWARDED_ACTIONS, ...LANDING_FORWARDED_ACTIONS]
    : APP_FORWARDED_ACTIONS;
  const actions = includeNativeOnly
    ? [...sharedActions, ...NATIVE_ONLY_FORWARDED_ACTIONS]
    : sharedActions;
  const forwarded = actions.flatMap((action): BrowserViewReservedChord[] => {
    // An action this build does not have reserves nothing, whatever a
    // profile from another build stored for it.
    const chord = effectiveBinding(bindings, action);
    if (chord === null) return [];
    // Filtered per TOKEN rather than per action, which only matters once an
    // action reserves more than one: a leader whose ⌘3 collides with a
    // browser-scoped row loses ⌘3, not ⌘1-⌘9.
    return forwardedTokensFor(action, chord).flatMap((token) => {
      if (browserScoped.has(token) || seen.has(token)) return [];
      seen.add(token);
      return [{ token, command: null }];
    });
  });
  return [...BROWSER_SCOPED_CHORDS, ...forwarded];
}

/**
 * Chords a focused browser tile claims for the browser rather than the app.
 *
 * Reads the BROWSER-SCOPED rows only, which is the whole of what this answers:
 * an app-forwarded chord is not swallowed, it is replayed, so the rebinding UI
 * has nothing to warn about there. That is also why this needs no bindings
 * argument even though the reserved set now depends on them.
 */
export function browserScopedChordLabel(chord: ChordString): string | null {
  const command = browserScopedCommandForChord(chord);
  return command === null ? null : BROWSER_SCOPED_CHORD_LABELS[command];
}

/** The chords last pushed to main, which its guest seam claims. */
let registeredChords: readonly BrowserViewReservedChord[] = [];

/** Whether a focused guest's `chord` is replayed into the app. */
export function isAppForwardedChord(chord: ChordString): boolean {
  return registeredChords.some(
    (row) => row.command === null && row.token === chord,
  );
}

export function browserScopedCommandForChord(
  chord: ChordString,
): BrowserViewReservedChord["command"] {
  return (
    BROWSER_SCOPED_CHORDS.find((row) => row.token === chord)?.command ?? null
  );
}

const BROWSER_SCOPED_CHORD_LABELS = {
  closeTab: "Close the focused browser tab.",
  newTab: "New browser tab in the focused session.",
  focusAddressBar: "Focus the browser address bar.",
} as const;

/**
 * Push the policy for these bindings into the complete desktop preload bridge
 * when present.
 *
 * Idempotent and HMR-safe: main REPLACES its whole table on every call, so a
 * re-registration after hot reload can never duplicate or drift - which is also
 * what makes it safe to call again on every rebind and every surface change,
 * and why the caller subscribes rather than diffing.
 */
export function registerReservedBrowserChords(
  runnerHost: IRunnerHost,
  bindings: Readonly<Record<ActionId, ChordString | null>>,
  surfaces: ReservedChordSurfaces,
): void {
  const browserView = runnerHost.browserView;
  if (browserView === null) return;
  const platform = resolveDesktopPlatform(runnerHost);
  const menuChords: readonly BrowserViewReservedChord[] =
    (platform === "linux" || platform === "win32") &&
    resolveDesktopMenuPopupBridge(runnerHost) !== null
      ? DESKTOP_MENU_ITEMS.map(({ mnemonic }) => ({
          token: formatChord({
            mod: false,
            ctrl: false,
            shift: false,
            alt: true,
            key: mnemonic.toLowerCase(),
          }),
          command: null,
        }))
      : [];
  // Guest key events cannot reach the menubar's renderer listener. Reuse the
  // existing app-forwarding path while preserving macOS/page Option shortcuts.
  registeredChords = [
    ...reservedBrowserChordsFor(bindings, surfaces),
    ...menuChords,
  ];
  void browserView.setReservedChords(registeredChords).catch(ignoreError);
}
