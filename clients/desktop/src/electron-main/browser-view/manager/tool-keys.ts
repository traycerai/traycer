import type { Input, InputEvent } from "electron";

/**
 * Chromium's `blink::WebInputEvent::kFromDebugger` (1 << 23, 8388608): its
 * mark on input a DevTools client dispatched (`Input.dispatch*`; the
 * `Input.synthesize*` gestures go unmarked). Electron passes it in
 * `_modifiers` on keys and on `input-event`'s `mouseWheel` and touch events,
 * not on a press, nor on the scroll gestures a wheel or touch starts.
 */
const FROM_DEBUGGER = 1 << 23;

/** A key, wheel or touch a DevTools client dispatched (`FROM_DEBUGGER`). */
export function isFromDebugger(input: Input | InputEvent): boolean {
  const modifiers: unknown = Reflect.get(input, "_modifiers");
  return typeof modifiers === "number" && (modifiers & FROM_DEBUGGER) !== 0;
}

/**
 * By page, the person's keys main is sending on there through its debugger,
 * from just before each goes until its dispatch is answered: Chromium hands
 * it to the page's `before-input-event` in between.
 */
const personsKeysSendingOn = new WeakMap<object, Input[]>();

/**
 * Notes `input`, a key of the person's, as sent on to `page` from now; the
 * call returned ends that, once its dispatch is answered.
 */
export function sendingPersonsKeyOn(page: object, input: Input): () => void {
  const sending = personsKeysSendingOn.get(page) ?? [];
  personsKeysSendingOn.set(page, sending);
  sending.push(input);
  return () => {
    const at = sending.indexOf(input);
    if (at !== -1) sending.splice(at, 1);
  };
}

/**
 * Whether `input`, a key that reached `page`'s `before-input-event`, is the
 * person's own: unmarked, or one of theirs main is sending on there, which
 * this takes. Any other marked key is a DevTools client's that carries a
 * native key code.
 */
export function takePersonsKey(page: object, input: Input): boolean {
  if (!isFromDebugger(input)) return true;
  const sending = personsKeysSendingOn.get(page);
  if (sending === undefined) return false;
  const at = sending.findIndex(
    (key) =>
      key.type === input.type &&
      key.key === input.key &&
      key.code === input.code &&
      key.control === input.control &&
      key.meta === input.meta &&
      key.shift === input.shift &&
      key.alt === input.alt,
  );
  if (at === -1) return false;
  sending.splice(at, 1);
  return true;
}

/**
 * `page`'s `before-input-event`, ahead of anything else there: drops a
 * DevTools client's key-down or key-up, which carries a native key code and
 * would run the window's menu if the page left it. Such a key types nothing.
 * A client that sends none (Playwright, the app's own agents) never reaches
 * here. Whether it dropped `input`.
 */
export function dropToolKey(
  page: object,
  event: { preventDefault(): void },
  input: Input,
): boolean {
  if (takePersonsKey(page, input)) return false;
  event.preventDefault();
  return true;
}
