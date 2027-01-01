import type { Input } from "electron";
import {
  isValidChordString,
  normalizeCode,
  parseChordString,
  type ChordParts,
  type ChordString,
} from "@traycer-clients/shared/keybindings/chord-core";
import type { BrowserViewReservedChord } from "@traycer-clients/shared/platform/browser-view";
import { isTextHistoryShortcut } from "@traycer-clients/shared/keybindings/text-history-shortcut";
import { RunnerHostEvent } from "../../../ipc-contracts/ipc-channels";
import { log } from "../../app/logger";
import {
  toTileKey,
  type BrowserViewEntry,
  type BrowserViewSend,
} from "./browser-view-entry";
import type {
  BrowserViewInputModifier,
  BrowserViewWindow,
} from "../browser-view-port";

/**
 * Each renderer registers through preload which chords take priority over the
 * guest. Main matches `before-input-event` with the shared chord-core
 * vocabulary. The caller prevents both guest handling and menu accelerators. A
 * null command replays the key in the host renderer. Named commands target the
 * focused tile's session tab. On macOS `mod` means Command and `ctrl` means
 * Control. Elsewhere both name Control and collapse at registration.
 */

export type HostPlatform = "darwin" | "other";

/** Structural subset of Electron Input passed directly by the manager. */
export interface BrowserViewKeyInput {
  readonly key: string;
  /**
   * Electron supplies the physical code. Synthetic events without one must
   * explicitly pass `undefined` to fall back to `key`.
   */
  readonly code: string | undefined;
  readonly control: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  /** Held-key repeat. A reserved chord is a COMMAND, so it fires once. */
  readonly isAutoRepeat: boolean;
}

export function hostPlatformFromProcessPlatform(
  processPlatform: string,
): HostPlatform {
  return processPlatform === "darwin" ? "darwin" : "other";
}

const BARE_MODIFIER_KEYS = new Set<string>([
  "meta",
  "control",
  "shift",
  "alt",
  "altgraph",
  "os",
  "metaleft",
  "metaright",
  "controlleft",
  "controlright",
  "shiftleft",
  "shiftright",
  "altleft",
  "altright",
]);

export function isBareModifierKey(key: string): boolean {
  return BARE_MODIFIER_KEYS.has(key.toLowerCase());
}

export function isActivationKey(input: Pick<Input, "type" | "key">): boolean {
  return (
    input.type === "keyDown" &&
    input.key !== "Escape" &&
    !isBareModifierKey(input.key)
  );
}

/**
 * Named keys forwardable to the host via `sendInputEvent`. This is Electron's
 * keyCode vocabulary, NOT the accelerator one chord-core's `toAccelerator`
 * uses (`Esc` vs `Escape`, `Enter` vs `Return`), so it stays a local table.
 */
const KEY_TO_SEND_CODE: Readonly<Record<string, string>> = {
  space: "Space",
  enter: "Enter",
  escape: "Esc",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
};

/**
 * Return the Electron `sendInputEvent` keyCode for replay. Leave unmappable
 * app shortcuts with the guest to avoid swallowing them.
 */
export function hostSendKeyCodeForToken(key: string): string | null {
  if (key.length === 1) return key.toUpperCase();
  if (/^f([1-9]|1\d|2[0-4])$/.test(key)) return key.toUpperCase();
  return KEY_TO_SEND_CODE[key] ?? null;
}

/**
 * Match the renderer's `normalizeCode` on physical keys. AZERTY prints `&` at
 * Digit1, for example. Fall back to the layout character when the code is
 * absent or unrecognised.
 */
function chordKeyFromInput(input: BrowserViewKeyInput): string | null {
  const code = input.code;
  if (code !== undefined && code.length > 0) {
    const normalized = normalizeCode(code);
    if (normalized !== null) return normalized;
  }
  const key = input.key.trim().toLowerCase();
  if (key.length === 0 || isBareModifierKey(key)) return null;
  return key;
}

function chordFromKeyEvent(
  input: BrowserViewKeyInput,
  platform: HostPlatform,
): ChordParts | null {
  const key = chordKeyFromInput(input);
  if (key === null) return null;
  return {
    key,
    mod: platform === "darwin" ? input.meta : input.control,
    ctrl: platform === "darwin" ? input.control : false,
    shift: input.shift,
    alt: input.alt,
  };
}

/**
 * Fold a registered chord into its platform-physical form: off macOS Control
 * IS the primary modifier, so `ctrl+k` collapses onto `mod+k`. Run once at
 * registration; matching is then plain field equality.
 */
function resolveChordForPlatform(
  chord: ChordParts,
  platform: HostPlatform,
): ChordParts {
  if (platform === "other" && chord.ctrl) {
    return { ...chord, mod: true, ctrl: false };
  }
  return chord;
}

function chordsEqual(a: ChordParts, b: ChordParts): boolean {
  return (
    a.key === b.key &&
    a.mod === b.mod &&
    a.ctrl === b.ctrl &&
    a.shift === b.shift &&
    a.alt === b.alt
  );
}

/**
 * Whether a key is `chord` on `platform`, read as the native menu reads its
 * accelerators: a Latin letter by the letter it types, whatever the layout
 * (`windowsKeyCode` in `held-key-events.ts`), and any other key as the guest
 * seam reads it.
 */
export function keyTypesChord(
  input: BrowserViewKeyInput,
  chord: ChordString,
  platform: HostPlatform,
): boolean {
  const wanted = parseChordString(chord);
  const pressed = chordFromKeyEvent(input, platform);
  if (wanted === null || pressed === null) return false;
  const typed = /^[a-z]$/i.test(input.key)
    ? { ...pressed, key: input.key.toLowerCase() }
    : pressed;
  return chordsEqual(resolveChordForPlatform(wanted, platform), typed);
}

export interface MatchedReservedChord extends ChordParts {
  readonly command: BrowserViewReservedChord["command"];
}

interface BrowserViewChordsOptions {
  readonly getWindow: (windowId: string) => BrowserViewWindow | null;
  readonly hostPlatform: HostPlatform;
  readonly send: BrowserViewSend;
}

/** Only claim chords the app can intercept, leaving others to the guest. */
export class BrowserViewChords {
  private readonly getWindow: (windowId: string) => BrowserViewWindow | null;
  private readonly hostPlatform: HostPlatform;
  private readonly send: BrowserViewSend;
  /**
   * The shared manager needs a table per window. Start Page panels reserve
   * extra chords that canvas guests need to keep, and OS focus changes do not
   * trigger registration.
   */
  private readonly chordsByWindow = new Map<
    string,
    readonly MatchedReservedChord[]
  >();

  constructor(options: BrowserViewChordsOptions) {
    this.getWindow = options.getWindow;
    this.hostPlatform = options.hostPlatform;
    this.send = options.send;
  }

  /**
   * Replace one window's policy. There is no teardown hook and closed windows
   * cannot register again, so prune them when any window registers.
   */
  setReservedChords(
    windowId: string,
    reserved: readonly BrowserViewReservedChord[],
  ): void {
    const parsed: MatchedReservedChord[] = [];
    for (const { token, command } of reserved) {
      if (!isValidChordString(token)) continue;
      const base = parseChordString(token);
      if (base === null) continue;
      // Unmodified chords would swallow ordinary typing inside the page.
      if (!base.mod && !base.ctrl && !base.shift && !base.alt) continue;
      // App-forwarded chords are claimed only if they can be replayed; a
      // browser-scoped one never travels as a keystroke, so it has no such
      // requirement.
      if (command === null && hostSendKeyCodeForToken(base.key) === null) {
        continue;
      }
      parsed.push({
        ...resolveChordForPlatform(base, this.hostPlatform),
        command,
      });
    }
    this.chordsByWindow.set(windowId, parsed);
    for (const known of [...this.chordsByWindow.keys()]) {
      if (known !== windowId && this.getWindow(known) === null) {
        this.chordsByWindow.delete(known);
      }
    }
    log.info("[browser-view] reserved chords updated", {
      window: windowId,
      count: parsed.length,
      windows: this.chordsByWindow.size,
      tokens: reserved.map((entry) => entry.token),
    });
  }

  /**
   * Claim repeats too, or a menu accelerator can fire while an asynchronous
   * tab close is pending. `handleBeforeInputEvent` dispatches only the first
   * press.
   */
  match(
    windowId: string | null,
    input: BrowserViewKeyInput,
  ): MatchedReservedChord | null {
    // Let Chromium/the site's editor own undo and redo, including when a
    // layout puts Z on a reserved physical key or the app binding was changed.
    if (
      isTextHistoryShortcut(
        {
          key: input.key,
          ctrlKey: input.control,
          metaKey: input.meta,
          shiftKey: input.shift,
          altKey: input.alt,
        },
        this.hostPlatform === "darwin",
      )
    ) {
      return null;
    }
    // Without a window, leave the key with the page. Another window's table
    // could swallow a keystroke.
    if (windowId === null) return null;
    const chords = this.chordsByWindow.get(windowId) ?? [];
    if (chords.length === 0) return null;
    const event = chordFromKeyEvent(input, this.hostPlatform);
    if (event === null) return null;
    return chords.find((chord) => chordsEqual(chord, event)) ?? null;
  }

  /**
   * Replay app chords in the host renderer or ask it to run a named command on
   * this tile's session tab.
   */
  dispatch(
    surface: BrowserViewEntry["surface"],
    chord: MatchedReservedChord,
  ): void {
    if (surface === null) return;
    const window = this.getWindow(surface.windowId);
    const hostWebContents =
      window === null || window.isDestroyed() ? null : window.webContents;
    if (chord.command !== null) {
      // The guest owns OS keyboard focus. Anything that hands the user a
      // caret in the host chrome has to take that focus first, or they type
      // into the page while the field looks focused.
      if (chord.command === "focusAddressBar") hostWebContents?.focus();
      this.send(surface.windowId, RunnerHostEvent.browserViewTileCommand, {
        ...toTileKey(surface),
        command: chord.command,
      });
      return;
    }
    const keyCode = hostSendKeyCodeForToken(chord.key);
    if (keyCode === null) return;
    if (hostWebContents === null) return;
    const modifiers: BrowserViewInputModifier[] = [];
    if (chord.mod)
      modifiers.push(this.hostPlatform === "darwin" ? "meta" : "control");
    if (chord.ctrl) modifiers.push("control");
    if (chord.shift) modifiers.push("shift");
    if (chord.alt) modifiers.push("alt");
    hostWebContents.sendInputEvent({
      type: "keyDown",
      keyCode,
      modifiers,
    });
  }
}
