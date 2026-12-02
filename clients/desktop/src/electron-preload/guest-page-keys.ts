import type { GuestPageKeyReport } from "../ipc-contracts/guest-page-channels";

/**
 * Reports each key-down this frame's page is given while Ctrl or Cmd is held,
 * and whether the page took it, as Chrome reads the page's answer before its
 * own shortcuts: a page that calls `preventDefault` keeps the key (a web
 * terminal's reverse search), and any other key is the browser's. Main
 * decides which of them is a menu command, and whose key it was.
 *
 * It runs in the page's own world, before any page script, so its capture
 * listener on `window` is the first to hear a key. Two things can keep a
 * window listener from running, and both are covered:
 * - A page's `document.open()` erases every listener on its window. The
 *   listener is added again when the document's children are replaced,
 *   before the person's next key.
 * - A page listener ahead of it calls `stopImmediatePropagation`, which
 *   only one added after a reopen can be. That call checks the key itself.
 * The page's answer is read in a later task: for a key the browser
 * dispatches, microtasks run after each listener, so a microtask would read
 * it before the page's own listeners have run.
 *
 * `contextBridge.executeInMainWorld` serializes it, so it reads nothing from
 * outside its own body.
 */
export function installPageKeyCheck(
  report: (report: GuestPageKeyReport) => void,
): void {
  const page = window;
  // What it reads, it reads through the browser's own accessors, taken
  // before any page script can redefine them: a page's redefined `key`
  // would make another chord read as Ctrl+R.
  const apply = Reflect.apply;
  const accessor = (
    target: object,
    name: string,
  ): ((event: Event) => unknown) => {
    const get = Object.getOwnPropertyDescriptor(target, name)?.get;
    return (event) => (get === undefined ? undefined : apply(get, event, []));
  };
  const keyboard = KeyboardEvent.prototype;
  const read = {
    type: accessor(Event.prototype, "type"),
    defaultPrevented: accessor(Event.prototype, "defaultPrevented"),
    key: accessor(keyboard, "key"),
    code: accessor(keyboard, "code"),
    control: accessor(keyboard, "ctrlKey"),
    meta: accessor(keyboard, "metaKey"),
    shift: accessor(keyboard, "shiftKey"),
    alt: accessor(keyboard, "altKey"),
    isAutoRepeat: accessor(keyboard, "repeat"),
  };
  const later = page.setTimeout.bind(page);
  const stopImmediately = Event.prototype.stopImmediatePropagation;
  const isModifier = Set.prototype.has.bind(
    new Set(["Control", "Meta", "Shift", "Alt"]),
  );
  const checked = new WeakSet<Event>();
  const wasChecked = WeakSet.prototype.has.bind(checked);
  const markChecked = WeakSet.prototype.add.bind(checked);
  // `isTrusted` is the event's own, and no page can redefine it; a trusted
  // key-down is always a `KeyboardEvent`.
  const check = (event: Event): void => {
    if (!event.isTrusted || read.type(event) !== "keydown") return;
    const key = read.key(event);
    const control = read.control(event) === true;
    const meta = read.meta(event) === true;
    if (typeof key !== "string" || !(control || meta) || isModifier(key)) {
      return;
    }
    if (wasChecked(event)) return;
    markChecked(event);
    later(() => {
      const code = read.code(event);
      report({
        key: {
          key,
          code: typeof code === "string" ? code : "",
          control,
          meta,
          shift: read.shift(event) === true,
          alt: read.alt(event) === true,
          isAutoRepeat: read.isAutoRepeat(event) === true,
        },
        prevented: read.defaultPrevented(event) === true,
      });
    }, 0);
  };
  // Adding it again while it is still there changes nothing.
  const listen = (): void => {
    page.addEventListener("keydown", check, { capture: true });
  };
  listen();
  new MutationObserver(listen).observe(page.document, { childList: true });
  Event.prototype.stopImmediatePropagation = function stopImmediatePropagation(
    this: Event,
  ): void {
    check(this);
    apply(stopImmediately, this, []);
  };
}
