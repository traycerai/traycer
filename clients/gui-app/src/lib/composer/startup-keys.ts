import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

/**
 * Text typed while the window is starting, kept for the restored chat's
 * message box and delivered into it, in order, once its editor is ready.
 *
 * - Keys are kept only while nothing is focused (the page body). A key typed
 *   into a focused field goes there as it always did and ends keeping.
 * - A kept key is one that produces one printable character with no Ctrl or
 *   Meta: Space, shifted letters and AltGr characters included. Bare Shift,
 *   CapsLock and AltGraph presses neither keep nor end anything.
 * - Any other key (a shortcut, paste, Enter, Escape, Tab, Backspace, Delete,
 *   arrows, Home/End, PageUp/PageDown, function keys), a pointer press, a
 *   composition start or a dead key ends keeping. That key is not kept and
 *   goes wherever focus is. What is delivered is therefore always an unbroken
 *   prefix of what was typed.
 * - Delivered only into the restored chat's own composer, only when that
 *   composer is what mounts, and only for the account the restored tab was
 *   bound under. Anything else drops the kept text. Nothing is ever sent.
 *
 * Installed by the desktop renderer's first module, before the app loads, so
 * no store is reachable from here: the app binds the restored chat and the
 * account, and the chat composer takes the text.
 */

/** Presses that are part of typing a character, not keys of their own. */
const PART_OF_TYPING: ReadonlySet<string> = new Set([
  "Shift",
  "CapsLock",
  "AltGraph",
]);

type Binding =
  | { readonly kind: "unbound" }
  | { readonly kind: "chat"; readonly address: ChatDraftAddress };

interface Keeper {
  text: string;
  keeping: boolean;
  /** Delivered or dropped: nothing is kept or delivered again. */
  finished: boolean;
  binding: Binding;
  /** The account the window was first seen signed in as. */
  userId: string | null;
  readonly stopListening: () => void;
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
  // AltGr reaches Windows and Linux as Ctrl+Alt; the character it produces is text.
  return !event.ctrlKey || event.getModifierState("AltGraph");
}

function endKeeping(current: Keeper): void {
  if (!current.keeping) return;
  current.keeping = false;
  current.stopListening();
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
    if (PART_OF_TYPING.has(event.key)) return;
    if (!isTextKey(event)) return endKeeping(current);
    current.text += event.key;
    // The key now belongs to the message box: no other listener acts on it.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onEnd = (): void => {
    if (keeper !== null) endKeeping(keeper);
  };
  win.addEventListener("keydown", onKeyDown, { capture: true });
  win.addEventListener("pointerdown", onEnd, { capture: true });
  win.addEventListener("compositionstart", onEnd, { capture: true });
  keeper = {
    text: "",
    keeping: true,
    finished: false,
    binding: { kind: "unbound" },
    userId: null,
    stopListening: () => {
      win.removeEventListener("keydown", onKeyDown, { capture: true });
      win.removeEventListener("pointerdown", onEnd, { capture: true });
      win.removeEventListener("compositionstart", onEnd, { capture: true });
    },
  };
}

/** Ends keeping and forgets the kept text. Nothing is shown. */
function finish(current: Keeper): void {
  endKeeping(current);
  current.finished = true;
  current.text = "";
}

function live(): Keeper | null {
  return keeper === null || keeper.finished ? null : keeper;
}

/**
 * Names the chat the window restored as its selected tab, or `null` when the
 * restored tab is not a chat, which drops the kept text.
 */
export function bindStartupKeysToChat(address: ChatDraftAddress | null): void {
  const current = live();
  if (current === null || current.binding.kind !== "unbound") return;
  if (address === null) return finish(current);
  current.binding = { kind: "chat", address };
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

/** Drops the kept text: the window signed out. */
export function dropStartupKeys(): void {
  const current = live();
  if (current !== null) finish(current);
}

function sameChat(left: ChatDraftAddress, right: ChatDraftAddress): boolean {
  return left.epicId === right.epicId && left.chatId === right.chatId;
}

/**
 * Drops the kept text unless `address` is the restored chat. Called when the
 * window's focused chat changes (`null`: it focuses something that is not a
 * chat). Before the window has restored its tabs there is nothing to move off.
 */
export function dropStartupKeysUnless(address: ChatDraftAddress | null): void {
  const current = live();
  if (current === null || current.binding.kind !== "chat") return;
  if (address !== null && sameChat(address, current.binding.address)) return;
  finish(current);
}

/**
 * Drops the kept text when `address` is the restored chat: the chat has loaded
 * and shows something other than its composer (read-only, a question to
 * answer, a notice).
 */
export function dropStartupKeysFor(address: ChatDraftAddress): void {
  const current = live();
  if (current === null || current.binding.kind !== "chat") return;
  if (sameChat(address, current.binding.address)) finish(current);
}

/**
 * The kept text for the composer of `address`, signed in as `userId`, once
 * its editor is ready; this ends the keeping. `null` when there is nothing to
 * deliver to this composer. A composer for another chat leaves the kept text
 * in place; the bound chat under another account drops it.
 */
export function takeStartupKeys(
  address: ChatDraftAddress,
  userId: string | null,
): string | null {
  const current = live();
  if (current === null || current.binding.kind !== "chat") return null;
  if (!sameChat(address, current.binding.address)) return null;
  const text = userId !== null && userId === current.userId ? current.text : "";
  finish(current);
  return text.length > 0 ? text : null;
}
