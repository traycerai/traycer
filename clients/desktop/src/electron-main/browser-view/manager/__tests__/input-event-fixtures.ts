import type { BrowserFieldReaderSample } from "@traycer/protocol/host/browser/field-reader";
import type { Input } from "electron";

/**
 * Chromium's `blink::WebInputEvent::kFromDebugger`, as Electron reports it in
 * `_modifiers`. Pinned here on its own, so a wrong production value fails.
 */
export const FROM_DEBUGGER = 8388608;

export function personKey(key: string, code: string): Input {
  return {
    type: "keyDown",
    key,
    code,
    isAutoRepeat: false,
    isComposing: false,
    shift: false,
    control: false,
    alt: false,
    meta: false,
    location: 0,
    modifiers: [],
  };
}

export function debuggerKey(key: string, code: string): Input {
  const input = personKey(key, code);
  Reflect.set(input, "_modifiers", FROM_DEBUGGER);
  return input;
}

export const FIELD_SAMPLE: BrowserFieldReaderSample = {
  documentToken: "document-1",
  sampleSeq: 0,
  targetToken: "target-1",
  mode: "mirrored",
  inputType: "text",
  inputMode: null,
  enterKeyHint: null,
  autocapitalize: null,
  autocorrect: null,
  spellcheck: null,
  multiline: false,
  text: "current field contents",
  windowStart: 0,
  selectionStart: 4,
  selectionEnd: 4,
  composingStart: null,
  composingEnd: null,
  rect: null,
  caret: null,
};
