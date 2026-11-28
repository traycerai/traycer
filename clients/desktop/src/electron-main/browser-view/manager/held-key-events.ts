import type { Input } from "electron";

/** `KeyboardEvent.location` of a keypad key. */
const KEYPAD_LOCATION = 3;

/**
 * A held key sent on as the events Chromium makes of the typed one, so it
 * does there what typing it does: a key-down Electron's `before-input-event`
 * sees, with the key code Blink's editing commands and the app's
 * accelerators read, then the character it types.
 */
export function heldKeyEvents(input: Input): Record<string, unknown>[] {
  const modifiers =
    (input.alt ? 1 : 0) |
    (input.control ? 2 : 0) |
    (input.meta ? 4 : 0) |
    (input.shift ? 8 : 0);
  const keyCode = windowsKeyCode(input);
  const nativeCode = nativeKeyCode(input.code);
  const base = {
    key: input.key,
    code: input.code,
    modifiers,
    autoRepeat: input.isAutoRepeat,
    isKeypad: input.location === KEYPAD_LOCATION,
    // Left or right; CDP's location has no keypad.
    location: input.location === KEYPAD_LOCATION ? 0 : input.location,
    ...(keyCode === null ? {} : { windowsVirtualKeyCode: keyCode }),
    // Chromium passes an injected key to the browser's own handling, a
    // tile's reserved chords and the app menu's accelerators, only when it
    // carries a native key code. Electron reports none; the platform's code
    // for the physical key is Chromium's own. macOS numbers the A key 0,
    // which Chromium reads as none, so a held A reaches the page alone; its
    // one menu item goes as a command (`macEditCommands`).
    ...(nativeCode === null ? {} : { nativeVirtualKeyCode: nativeCode }),
  };
  if (input.type === "keyUp") return [{ type: "keyUp", ...base }];
  const commands = process.platform === "darwin" ? macEditCommands(input) : [];
  const keyDown = {
    type: "rawKeyDown",
    ...base,
    ...(commands.length === 0 ? {} : { commands }),
  };
  const text = keyText(input.key);
  if (text === null) return [keyDown];
  // Its characters are also what a macOS menu matches a shortcut on.
  const down = { ...keyDown, text, unmodifiedText: text };
  if (typesNothing(input)) return [down];
  return [down, { type: "char", text, unmodifiedText: text, ...base }];
}

/**
 * The platform makes no character of the key: on macOS with Command, or
 * Control without Option; on Windows with Control or Alt alone, both being
 * AltGr; on Linux with Control or Alt. Blink would type some of these from
 * an injected character.
 */
function typesNothing(input: Input): boolean {
  switch (process.platform) {
    case "darwin":
      return input.meta || (input.control && !input.alt);
    case "win32":
      return input.control !== input.alt;
    default:
      return input.control || input.alt;
  }
}

/**
 * macOS: the Cocoa editing commands Chromium sends with a typed key, from
 * `interpretKeyEvents:` and the standard key bindings; an injected key gets
 * none. Chromium leaves out the ones that insert text, which the character
 * does, and `noop:`. Command-A adds the app menu's Select All, which a held
 * Command-A cannot reach: Chromium reads macOS's code for the A key as none.
 * A key whose command Blink's own key handling gives it anyway goes without:
 * Chromium sends no arrow key's command in vertical text, and Blink's
 * handling turns an arrow by the writing mode.
 */
function macEditCommands(input: Input): readonly string[] {
  const chord: string[] = [];
  if (input.control) chord.push("ctrl");
  if (input.alt) chord.push("alt");
  if (input.shift) chord.push("shift");
  if (input.meta) chord.push("meta");
  // A letter's binding is by the letter, Shift aside.
  chord.push(/^[a-z]$/i.test(input.key) ? input.key.toLowerCase() : input.key);
  return MAC_KEY_BINDINGS.get(chord.join("+")) ?? [];
}

/**
 * From AppKit's `StandardKeyBinding.dict`, by Electron's modifiers and key,
 * each selector named as Chromium passes it on (`CommandNameForSelector`):
 * without its colon, and the page moves by Blink's names. Left out: the
 * arrows that Blink's key handling moves the same way (`macEditCommands`).
 */
const MAC_KEY_BINDINGS = new Map<string, readonly string[]>([
  ["Backspace", ["deleteBackward"]],
  ["Clear", ["delete"]],
  ["Delete", ["deleteForward"]],
  ["End", ["scrollToEndOfDocument"]],
  ["Escape", ["cancelOperation"]],
  ["F5", ["complete"]],
  ["Home", ["scrollToBeginningOfDocument"]],
  ["PageDown", ["scrollPageDown"]],
  ["PageUp", ["scrollPageUp"]],
  ["alt+ArrowDown", ["moveForward", "moveToEndOfParagraph"]],
  ["alt+ArrowUp", ["moveBackward", "moveToBeginningOfParagraph"]],
  ["alt+Backspace", ["deleteWordBackward"]],
  ["alt+Delete", ["deleteWordForward"]],
  ["alt+Escape", ["complete"]],
  ["alt+PageDown", ["MovePageDown"]],
  ["alt+PageUp", ["MovePageUp"]],
  ["alt+meta+ ", ["cycleToNextInputKeyboardLayout"]],
  ["alt+shift+ArrowDown", ["moveParagraphForwardAndModifySelection"]],
  ["alt+shift+ArrowUp", ["moveParagraphBackwardAndModifySelection"]],
  ["ctrl+ArrowDown", ["scrollPageDown"]],
  ["ctrl+ArrowLeft", ["moveToLeftEndOfLine"]],
  ["ctrl+ArrowRight", ["moveToRightEndOfLine"]],
  ["ctrl+ArrowUp", ["scrollPageUp"]],
  ["ctrl+Backspace", ["deleteBackwardByDecomposingPreviousCharacter"]],
  ["ctrl+Tab", ["selectNextKeyView"]],
  ["ctrl+a", ["moveToBeginningOfParagraph"]],
  ["ctrl+alt+Backspace", ["deleteWordBackward"]],
  ["ctrl+alt+b", ["moveWordBackward"]],
  ["ctrl+alt+f", ["moveWordForward"]],
  ["ctrl+alt+meta+ArrowDown", ["makeTextWritingDirectionNatural"]],
  ["ctrl+alt+meta+ArrowLeft", ["makeTextWritingDirectionRightToLeft"]],
  ["ctrl+alt+meta+ArrowRight", ["makeTextWritingDirectionLeftToRight"]],
  ["ctrl+alt+shift+b", ["moveWordBackwardAndModifySelection"]],
  ["ctrl+alt+shift+f", ["moveWordForwardAndModifySelection"]],
  ["ctrl+b", ["moveBackward"]],
  ["ctrl+d", ["deleteForward"]],
  ["ctrl+e", ["moveToEndOfParagraph"]],
  ["ctrl+f", ["moveForward"]],
  ["ctrl+h", ["deleteBackward"]],
  ["ctrl+k", ["deleteToEndOfParagraph"]],
  ["ctrl+l", ["centerSelectionInVisibleArea"]],
  ["ctrl+meta+ ", ["togglePlatformInputSystem"]],
  ["ctrl+meta+ArrowDown", ["makeBaseWritingDirectionNatural"]],
  ["ctrl+meta+ArrowLeft", ["makeBaseWritingDirectionRightToLeft"]],
  ["ctrl+meta+ArrowRight", ["makeBaseWritingDirectionLeftToRight"]],
  ["ctrl+n", ["moveDown"]],
  ["ctrl+o", ["moveBackward"]],
  ["ctrl+p", ["moveUp"]],
  ["ctrl+shift+ArrowLeft", ["moveToLeftEndOfLineAndModifySelection"]],
  ["ctrl+shift+ArrowRight", ["moveToRightEndOfLineAndModifySelection"]],
  ["ctrl+shift+Tab", ["selectPreviousKeyView"]],
  ["ctrl+shift+a", ["moveToBeginningOfParagraphAndModifySelection"]],
  ["ctrl+shift+b", ["moveBackwardAndModifySelection"]],
  ["ctrl+shift+e", ["moveToEndOfParagraphAndModifySelection"]],
  ["ctrl+shift+f", ["moveForwardAndModifySelection"]],
  ["ctrl+shift+n", ["moveDownAndModifySelection"]],
  ["ctrl+shift+p", ["moveUpAndModifySelection"]],
  ["ctrl+shift+v", ["MovePageDownAndModifySelection"]],
  ["ctrl+t", ["transpose"]],
  ["ctrl+v", ["MovePageDown"]],
  ["ctrl+y", ["yank"]],
  ["meta+ ", ["cycleToNextInputScript"]],
  ["meta+.", ["cancelOperation"]],
  ["meta+ArrowDown", ["moveToEndOfDocument"]],
  ["meta+ArrowLeft", ["moveToLeftEndOfLine"]],
  ["meta+ArrowRight", ["moveToRightEndOfLine"]],
  ["meta+ArrowUp", ["moveToBeginningOfDocument"]],
  ["meta+Backspace", ["deleteToBeginningOfLine"]],
  ["meta+a", ["selectAll"]],
  ["shift+End", ["moveToEndOfDocumentAndModifySelection"]],
  ["shift+Home", ["moveToBeginningOfDocumentAndModifySelection"]],
  ["shift+PageDown", ["MovePageDownAndModifySelection"]],
  ["shift+PageUp", ["MovePageUpAndModifySelection"]],
  ["shift+meta+ArrowDown", ["moveToEndOfDocumentAndModifySelection"]],
  ["shift+meta+ArrowLeft", ["moveToLeftEndOfLineAndModifySelection"]],
  ["shift+meta+ArrowRight", ["moveToRightEndOfLineAndModifySelection"]],
  ["shift+meta+ArrowUp", ["moveToBeginningOfDocumentAndModifySelection"]],
]);

/** What a key types: Enter's carriage return, or a printable key's value. */
function keyText(key: string): string | null {
  if (key === "Enter") return "\r";
  return Array.from(key).length === 1 ? key : null;
}

/**
 * The key's Windows key code as Chromium gives it: a letter's from the
 * letter it types, whatever the layout; a named key's from its name; any
 * other from where it sits on a US layout.
 */
function windowsKeyCode(input: Input): number | null {
  const { key, code } = input;
  if (/^[a-z]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
  const named = NAMED_KEY_CODES.get(key);
  if (named !== undefined) return named;
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter !== undefined) return letter.charCodeAt(0);
  const digit = /^Digit(\d)$/.exec(code)?.[1];
  if (digit !== undefined) return 0x30 + Number(digit);
  const keypadDigit = /^Numpad(\d)$/.exec(code)?.[1];
  if (keypadDigit !== undefined) return 0x60 + Number(keypadDigit);
  const functionKey = Number(/^F(\d{1,2})$/.exec(code)?.[1]);
  if (functionKey >= 1 && functionKey <= 24) return 0x6f + functionKey;
  return LOCATED_KEY_CODES.get(code) ?? null;
}

/** By `key`: keys that type nothing, a keypad's with Num Lock off included. */
const NAMED_KEY_CODES = new Map<string, number>([
  ["Backspace", 0x08],
  ["Tab", 0x09],
  ["Clear", 0x0c],
  ["Enter", 0x0d],
  ["Shift", 0x10],
  ["Control", 0x11],
  ["Alt", 0x12],
  ["Pause", 0x13],
  ["CapsLock", 0x14],
  ["Escape", 0x1b],
  ["PageUp", 0x21],
  ["PageDown", 0x22],
  ["End", 0x23],
  ["Home", 0x24],
  ["ArrowLeft", 0x25],
  ["ArrowUp", 0x26],
  ["ArrowRight", 0x27],
  ["ArrowDown", 0x28],
  ["PrintScreen", 0x2c],
  ["Insert", 0x2d],
  ["Delete", 0x2e],
  ["Meta", 0x5b],
  ["ContextMenu", 0x5d],
  ["NumLock", 0x90],
  ["ScrollLock", 0x91],
]);

/** By `code`, on a US layout: Chromium's `DomCodeToUsLayoutKeyboardCode`. */
const LOCATED_KEY_CODES = new Map<string, number>([
  ["Space", 0x20],
  ["NumpadMultiply", 0x6a],
  ["NumpadAdd", 0x6b],
  ["NumpadSubtract", 0x6d],
  ["NumpadDecimal", 0x6e],
  ["NumpadDivide", 0x6f],
  ["NumpadComma", 0xbc],
  ["Semicolon", 0xba],
  ["Equal", 0xbb],
  ["Comma", 0xbc],
  ["Minus", 0xbd],
  ["Period", 0xbe],
  ["Slash", 0xbf],
  ["Backquote", 0xc0],
  ["BracketLeft", 0xdb],
  ["Backslash", 0xdc],
  ["BracketRight", 0xdd],
  ["Quote", 0xde],
  ["IntlBackslash", 0xe2],
  ["IntlRo", 0xe2],
  ["IntlYen", 0xdc],
]);

/** The platform's own code for the physical key, as Chromium numbers it; null for none. */
function nativeKeyCode(code: string): number | null {
  const codes = NATIVE_KEY_CODES.get(code);
  if (codes === undefined) return null;
  const [linux, windows, mac] = codes;
  let native: number | null = linux;
  if (process.platform === "darwin") native = mac;
  else if (process.platform === "win32") native = windows;
  return native === 0 ? null : native;
}

/**
 * By `code`: the XKB keycode, the Windows scan code and the macOS virtual key
 * code, from Chromium's `ui/events/keycodes/dom/dom_code_data.inc`; null where
 * macOS has no such key.
 */
const NATIVE_KEY_CODES = new Map<
  string,
  readonly [linux: number, windows: number, mac: number | null]
>([
  ["KeyA", [0x26, 0x1e, 0x00]],
  ["KeyB", [0x38, 0x30, 0x0b]],
  ["KeyC", [0x36, 0x2e, 0x08]],
  ["KeyD", [0x28, 0x20, 0x02]],
  ["KeyE", [0x1a, 0x12, 0x0e]],
  ["KeyF", [0x29, 0x21, 0x03]],
  ["KeyG", [0x2a, 0x22, 0x05]],
  ["KeyH", [0x2b, 0x23, 0x04]],
  ["KeyI", [0x1f, 0x17, 0x22]],
  ["KeyJ", [0x2c, 0x24, 0x26]],
  ["KeyK", [0x2d, 0x25, 0x28]],
  ["KeyL", [0x2e, 0x26, 0x25]],
  ["KeyM", [0x3a, 0x32, 0x2e]],
  ["KeyN", [0x39, 0x31, 0x2d]],
  ["KeyO", [0x20, 0x18, 0x1f]],
  ["KeyP", [0x21, 0x19, 0x23]],
  ["KeyQ", [0x18, 0x10, 0x0c]],
  ["KeyR", [0x1b, 0x13, 0x0f]],
  ["KeyS", [0x27, 0x1f, 0x01]],
  ["KeyT", [0x1c, 0x14, 0x11]],
  ["KeyU", [0x1e, 0x16, 0x20]],
  ["KeyV", [0x37, 0x2f, 0x09]],
  ["KeyW", [0x19, 0x11, 0x0d]],
  ["KeyX", [0x35, 0x2d, 0x07]],
  ["KeyY", [0x1d, 0x15, 0x10]],
  ["KeyZ", [0x34, 0x2c, 0x06]],
  ["Digit0", [0x13, 0x0b, 0x1d]],
  ["Digit1", [0x0a, 0x02, 0x12]],
  ["Digit2", [0x0b, 0x03, 0x13]],
  ["Digit3", [0x0c, 0x04, 0x14]],
  ["Digit4", [0x0d, 0x05, 0x15]],
  ["Digit5", [0x0e, 0x06, 0x17]],
  ["Digit6", [0x0f, 0x07, 0x16]],
  ["Digit7", [0x10, 0x08, 0x1a]],
  ["Digit8", [0x11, 0x09, 0x1c]],
  ["Digit9", [0x12, 0x0a, 0x19]],
  ["F1", [0x43, 0x3b, 0x7a]],
  ["F2", [0x44, 0x3c, 0x78]],
  ["F3", [0x45, 0x3d, 0x63]],
  ["F4", [0x46, 0x3e, 0x76]],
  ["F5", [0x47, 0x3f, 0x60]],
  ["F6", [0x48, 0x40, 0x61]],
  ["F7", [0x49, 0x41, 0x62]],
  ["F8", [0x4a, 0x42, 0x64]],
  ["F9", [0x4b, 0x43, 0x65]],
  ["F10", [0x4c, 0x44, 0x6d]],
  ["F11", [0x5f, 0x57, 0x67]],
  ["F12", [0x60, 0x58, 0x6f]],
  ["F13", [0xbf, 0x64, 0x69]],
  ["F14", [0xc0, 0x65, 0x6b]],
  ["F15", [0xc1, 0x66, 0x71]],
  ["F16", [0xc2, 0x67, 0x6a]],
  ["F17", [0xc3, 0x68, 0x40]],
  ["F18", [0xc4, 0x69, 0x4f]],
  ["F19", [0xc5, 0x6a, 0x50]],
  ["F20", [0xc6, 0x6b, 0x5a]],
  ["F21", [0xc7, 0x6c, null]],
  ["F22", [0xc8, 0x6d, null]],
  ["F23", [0xc9, 0x6e, null]],
  ["F24", [0xca, 0x76, null]],
  ["Numpad0", [0x5a, 0x52, 0x52]],
  ["Numpad1", [0x57, 0x4f, 0x53]],
  ["Numpad2", [0x58, 0x50, 0x54]],
  ["Numpad3", [0x59, 0x51, 0x55]],
  ["Numpad4", [0x53, 0x4b, 0x56]],
  ["Numpad5", [0x54, 0x4c, 0x57]],
  ["Numpad6", [0x55, 0x4d, 0x58]],
  ["Numpad7", [0x4f, 0x47, 0x59]],
  ["Numpad8", [0x50, 0x48, 0x5b]],
  ["Numpad9", [0x51, 0x49, 0x5c]],
  ["NumpadMultiply", [0x3f, 0x37, 0x43]],
  ["NumpadAdd", [0x56, 0x4e, 0x45]],
  ["NumpadSubtract", [0x52, 0x4a, 0x4e]],
  ["NumpadDecimal", [0x5b, 0x53, 0x41]],
  ["NumpadDivide", [0x6a, 0xe035, 0x4b]],
  ["NumpadEnter", [0x68, 0xe01c, 0x4c]],
  ["NumpadEqual", [0x7d, 0x59, 0x51]],
  ["NumpadComma", [0x81, 0x7e, 0x5f]],
  ["Space", [0x41, 0x39, 0x31]],
  ["Semicolon", [0x2f, 0x27, 0x29]],
  ["Equal", [0x15, 0x0d, 0x18]],
  ["Comma", [0x3b, 0x33, 0x2b]],
  ["Minus", [0x14, 0x0c, 0x1b]],
  ["Period", [0x3c, 0x34, 0x2f]],
  ["Slash", [0x3d, 0x35, 0x2c]],
  ["Backquote", [0x31, 0x29, 0x32]],
  ["BracketLeft", [0x22, 0x1a, 0x21]],
  ["Backslash", [0x33, 0x2b, 0x2a]],
  ["BracketRight", [0x23, 0x1b, 0x1e]],
  ["Quote", [0x30, 0x28, 0x27]],
  ["IntlBackslash", [0x5e, 0x56, 0x0a]],
  ["IntlRo", [0x61, 0x73, 0x5e]],
  ["IntlYen", [0x84, 0x7d, 0x5d]],
  ["Enter", [0x24, 0x1c, 0x24]],
  ["Tab", [0x17, 0x0f, 0x30]],
  ["Backspace", [0x16, 0x0e, 0x33]],
  ["Escape", [0x09, 0x01, 0x35]],
  ["ArrowLeft", [0x71, 0xe04b, 0x7b]],
  ["ArrowUp", [0x6f, 0xe048, 0x7e]],
  ["ArrowRight", [0x72, 0xe04d, 0x7c]],
  ["ArrowDown", [0x74, 0xe050, 0x7d]],
  ["Home", [0x6e, 0xe047, 0x73]],
  ["End", [0x73, 0xe04f, 0x77]],
  ["PageUp", [0x70, 0xe049, 0x74]],
  ["PageDown", [0x75, 0xe051, 0x79]],
  ["Insert", [0x76, 0xe052, 0x72]],
  ["Delete", [0x77, 0xe053, 0x75]],
  ["CapsLock", [0x42, 0x3a, 0x39]],
  ["PrintScreen", [0x6b, 0xe037, null]],
  ["ScrollLock", [0x4e, 0x46, null]],
  ["Pause", [0x7f, 0x45, null]],
  ["NumLock", [0x4d, 0xe045, 0x47]],
  ["ContextMenu", [0x87, 0xe05d, 0x6e]],
  ["ShiftLeft", [0x32, 0x2a, 0x38]],
  ["ShiftRight", [0x3e, 0x36, 0x3c]],
  ["ControlLeft", [0x25, 0x1d, 0x3b]],
  ["ControlRight", [0x69, 0xe01d, 0x3e]],
  ["AltLeft", [0x40, 0x38, 0x3a]],
  ["AltRight", [0x6c, 0xe038, 0x3d]],
  ["MetaLeft", [0x85, 0xe05b, 0x37]],
  ["MetaRight", [0x86, 0xe05c, 0x36]],
]);
