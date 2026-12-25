import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { isMac } from "@/lib/keybindings/platform";

/**
 * Text typed while the window is starting, kept for the restored chat's
 * message box and delivered into it, in order, once its editor is ready.
 *
 * - Keys are kept only while nothing is focused (the page body). A key typed
 *   into a focused field goes there as it always did and ends keeping.
 * - A kept key is one that produces one printable character with no Ctrl or
 *   Meta: Space, shifted letters and AltGr characters included. Bare Shift,
 *   CapsLock and AltGraph presses neither keep nor end anything, nor does a
 *   bare Control press: Windows sends one ahead of every AltGr character.
 *   Control with a character is still a shortcut and ends keeping.
 * - On a Mac, Option is how most non-US layouts type characters such as
 *   `@ [ ] { } | \ ~`: a bare Option press neither keeps nor ends anything,
 *   and Option with one printable character is text, except Option with a
 *   digit key, the app's own shortcut (`epic.switch.byDigit`), which ends
 *   keeping. It is told by the physical key, since the character differs by
 *   layout, so a character a layout types with Option and a digit (German
 *   `[ ] { } |`, Spanish `@`) ends keeping too.
 * - Any other key (a shortcut, paste, Enter, Escape, Tab, Backspace, Delete,
 *   arrows, Home/End, PageUp/PageDown, function keys), a pointer press, a
 *   composition start or a dead key ends keeping. That key is not kept and
 *   goes wherever focus is. What is delivered is therefore always an unbroken
 *   prefix of what was typed.
 * - Once the person opens something else before the window has restored its
 *   tabs, keeping ends and the text is dropped: it was not meant for that.
 * - Delivered only into the composer of the chat tile the window restored
 *   with focus, only when that composer is what mounts there, and only for
 *   the account the restored tab was bound under. Anything else drops the
 *   kept text. Nothing is ever sent.
 * - The message box can take the text before the chat has answered. Should that
 *   box go while the chat is still awaited, keeping starts again, for the
 *   chat's own box (`keepStartupKeysAgain`).
 * - Once the text is delivered or dropped, a key still held from before does
 *   not repeat into the app: it acts again only when pressed again, so a held
 *   Enter cannot send what was delivered.
 *
 * Installed by the desktop renderer's first module, before the app loads, so
 * no store is reachable from here: the app binds the restored tile and the
 * account, and the chat composer takes the text.
 */

/** The chat tile a window restored with focus: its chat, view and tile. */
export interface StartupChatTile extends ChatDraftAddress {
  /** The task view (canvas tab) the tile is in. */
  readonly viewTabId: string;
  /** The tile within that view; a chat can be open in more than one. */
  readonly tileInstanceId: string;
}

/** Presses that are part of typing a character, not keys of their own. */
const PART_OF_TYPING: ReadonlySet<string> = new Set([
  "Shift",
  "CapsLock",
  "AltGraph",
  "Control",
]);

function isPartOfTyping(event: KeyboardEvent): boolean {
  return PART_OF_TYPING.has(event.key) || (event.key === "Alt" && isMac());
}

const DIGIT_KEY_CODE = /^Digit\d$/;

type Binding =
  | { readonly kind: "unbound" }
  | { readonly kind: "chat"; readonly tile: StartupChatTile };

interface Keeper {
  text: string;
  keeping: boolean;
  /** Delivered or dropped: nothing is kept until keeping starts again. */
  finished: boolean;
  binding: Binding;
  /** The account the window was first seen signed in as. */
  userId: string | null;
  /**
   * Keys pressed before the keeper finished, other than kept text, that are
   * still down. Their auto-repeats are swallowed once it has finished.
   */
  readonly held: Set<string>;
  readonly startListening: () => void;
  readonly stopKeeping: () => void;
  readonly stopGuarding: () => void;
}

let keeper: Keeper | null = null;

function nothingFocused(doc: Document): boolean {
  const active = doc.activeElement;
  return (
    active === null || active === doc.body || active === doc.documentElement
  );
}

function isTextKey(event: KeyboardEvent): boolean {
  if ([...event.key].length !== 1) return false;
  if (event.metaKey) return false;
  if (event.altKey && isMac() && DIGIT_KEY_CODE.test(event.code)) return false;
  // AltGr reaches Windows and Linux as Ctrl+Alt; the character it produces is text.
  return !event.ctrlKey || event.getModifierState("AltGraph");
}

function endKeeping(current: Keeper): void {
  if (!current.keeping) return;
  current.keeping = false;
  current.stopKeeping();
}

/**
 * Starts keeping text typed into `win` while nothing is focused. Once per
 * window; later calls change nothing.
 */
export function keepStartupKeys(win: Window): void {
  if (keeper !== null) return;
  const doc = win.document;
  const onKeyDown = (event: KeyboardEvent): void => {
    const current = keeper;
    if (current === null || !current.keeping) return;
    if (!nothingFocused(doc)) return endKeeping(current);
    if (event.isComposing || event.key === "Process" || event.key === "Dead") {
      return endKeeping(current);
    }
    if (isPartOfTyping(event)) return;
    if (!isTextKey(event)) return endKeeping(current);
    current.text += event.key;
    current.held.delete(event.code);
    // The key now belongs to the message box: no other listener acts on it.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onEnd = (): void => {
    if (keeper !== null) endKeeping(keeper);
  };
  // Registered before `onKeyDown`, so a key's press is recorded as held and
  // `onKeyDown` takes kept text back off it.
  const onGuardKeyDown = (event: KeyboardEvent): void => {
    const current = keeper;
    if (current === null) return;
    if (!current.finished) {
      if (isPartOfTyping(event)) return;
      current.held.add(event.code);
      return;
    }
    if (!current.held.has(event.code)) return;
    // A fresh press means the key went up since, even where no keyup came
    // (macOS sends none for a key released while Meta is down).
    if (!event.repeat) {
      current.held.delete(event.code);
      if (current.held.size === 0) current.stopGuarding();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onGuardKeyUp = (event: KeyboardEvent): void => {
    const current = keeper;
    if (current === null) return;
    current.held.delete(event.code);
    if (current.finished && current.held.size === 0) current.stopGuarding();
  };
  // A key released while the window is in the background sends no keyup here.
  const onGuardBlur = (): void => {
    const current = keeper;
    if (current === null) return;
    current.held.clear();
    if (current.finished) current.stopGuarding();
  };
  const startListening = (): void => {
    win.addEventListener("keydown", onGuardKeyDown, { capture: true });
    win.addEventListener("keyup", onGuardKeyUp, { capture: true });
    win.addEventListener("blur", onGuardBlur);
    win.addEventListener("keydown", onKeyDown, { capture: true });
    win.addEventListener("pointerdown", onEnd, { capture: true });
    win.addEventListener("compositionstart", onEnd, { capture: true });
  };
  startListening();
  keeper = {
    text: "",
    keeping: true,
    finished: false,
    binding: { kind: "unbound" },
    userId: null,
    held: new Set(),
    startListening,
    stopKeeping: () => {
      win.removeEventListener("keydown", onKeyDown, { capture: true });
      win.removeEventListener("pointerdown", onEnd, { capture: true });
      win.removeEventListener("compositionstart", onEnd, { capture: true });
    },
    stopGuarding: () => {
      win.removeEventListener("keydown", onGuardKeyDown, { capture: true });
      win.removeEventListener("keyup", onGuardKeyUp, { capture: true });
      win.removeEventListener("blur", onGuardBlur);
    },
  };
}

/**
 * Starts keeping again for `tile`, signed in as `userId`: its message box took
 * what was typed so far and then went, with the chat still to come. Changes
 * nothing while text is still kept.
 */
export function keepStartupKeysAgain(
  tile: StartupChatTile,
  userId: string,
): void {
  const current = keeper;
  if (current === null || current.keeping || current.text.length > 0) return;
  current.keeping = true;
  current.finished = false;
  current.binding = { kind: "chat", tile };
  current.userId = userId;
  current.startListening();
}

/** Ends keeping and forgets the kept text. Nothing is shown. */
function finish(current: Keeper): void {
  endKeeping(current);
  current.finished = true;
  current.text = "";
  if (current.held.size === 0) current.stopGuarding();
}

function live(): Keeper | null {
  return keeper === null || keeper.finished ? null : keeper;
}

/**
 * Names the chat tile the window restored with focus, or `null` when the
 * restored tab does not show a chat, which drops the kept text.
 */
export function bindStartupKeysToChat(tile: StartupChatTile | null): void {
  const current = live();
  if (current === null || current.binding.kind !== "unbound") return;
  if (tile === null) return finish(current);
  current.binding = { kind: "chat", tile };
}

/**
 * Records the account the window is signed in as. The first account seen is
 * the one the restored chat is delivered under; a different account drops
 * the kept text.
 */
export function bindStartupKeysToAccount(userId: string): void {
  const current = live();
  if (current === null) return;
  if (current.userId === null) {
    current.userId = userId;
    return;
  }
  if (current.userId !== userId) finish(current);
}

/**
 * Drops the kept text: the window signed out, or the person opened something
 * else while it was starting.
 */
export function dropStartupKeys(): void {
  const current = live();
  if (current !== null) finish(current);
}

function sameTile(left: StartupChatTile, right: StartupChatTile): boolean {
  return (
    left.epicId === right.epicId &&
    left.chatId === right.chatId &&
    left.viewTabId === right.viewTabId &&
    left.tileInstanceId === right.tileInstanceId
  );
}

/**
 * Drops the kept text unless `tile` is the restored one. Called when the
 * window's focused tile changes (`null`: it focuses something that is not a
 * chat). Before the window has restored its tabs there is nothing to move off.
 */
export function dropStartupKeysUnless(tile: StartupChatTile | null): void {
  const current = live();
  if (current === null || current.binding.kind !== "chat") return;
  if (tile !== null && sameTile(tile, current.binding.tile)) return;
  finish(current);
}

/**
 * Drops the kept text when `tile` is the restored one: its chat has loaded
 * and the tile shows something other than its composer (read-only, a
 * question to answer, a notice).
 */
export function dropStartupKeysFor(tile: StartupChatTile): void {
  const current = live();
  if (current === null || current.binding.kind !== "chat") return;
  if (sameTile(tile, current.binding.tile)) finish(current);
}

/**
 * The kept text for the composer in `tile`, signed in as `userId`, once its
 * editor is ready; this ends the keeping. `null` when there is nothing to
 * deliver to this composer. A composer in another tile leaves the kept text
 * in place; the restored tile under another account drops it.
 */
export function takeStartupKeys(
  tile: StartupChatTile,
  userId: string | null,
): string | null {
  const current = live();
  if (current === null || current.binding.kind !== "chat") return null;
  if (!sameTile(tile, current.binding.tile)) return null;
  const text = userId !== null && userId === current.userId ? current.text : "";
  finish(current);
  return text.length > 0 ? text : null;
}
