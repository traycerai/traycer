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
 *   before the person's next key, and the frames written into it by then
 *   are covered too.
 * - A page listener ahead of it calls `stopImmediatePropagation`, which
 *   only one added after a reopen can be. That call checks the key itself.
 * A same-origin frame inside the page may hear nothing of its own: an
 * `about:blank` one runs no preload, and one sandboxed without scripts runs
 * it but may run none of its listeners. This one covers every such frame as
 * it loads, before a key can reach it, in the page's document or in a shadow
 * root the page attaches, and each key is reported once. Every document a
 * check covers carries `Symbol.for(coveredMark)`, for main to read.
 * The page's answer is read in a later task: for a key the browser
 * dispatches, microtasks run after each listener, so a microtask would read
 * it before the page's own listeners have run.
 *
 * `contextBridge.executeInMainWorld` serializes it, so it reads nothing from
 * outside its own body.
 */
export function installPageKeyCheck(
  report: (report: GuestPageKeyReport) => void,
  coveredMark: string,
): void {
  // What it reads, it reads through the browser's own accessors, taken
  // before any page script can redefine them: a page's redefined `key`
  // would make another chord read as Ctrl+R. They work on events and
  // windows of any realm, so they serve every frame this covers.
  const apply = Reflect.apply;
  const addEventListener = EventTarget.prototype.addEventListener;
  const stopImmediately = Event.prototype.stopImmediatePropagation;
  const createEvent = Document.prototype.createEvent;
  const createElementNS = Document.prototype.createElementNS;
  const prototypeOf = Object.getPrototypeOf;
  const later = window.setTimeout.bind(window);
  const isModifier = Set.prototype.has.bind(
    new Set(["Control", "Meta", "Shift", "Alt"]),
  );
  // Marks a key one of the checks, in any frame, has reported.
  const reported = Symbol.for("traycer.guestPageKeyCheck");
  const covers = Symbol.for(coveredMark);
  // A frame keeps its window for every document it loads.
  const covered = new WeakSet<Document>();
  const isCovered = WeakSet.prototype.has.bind(covered);
  const cover = WeakSet.prototype.add.bind(covered);
  const accessor = (
    target: object,
    name: string,
  ): ((of: unknown) => unknown) => {
    const get = Object.getOwnPropertyDescriptor(target, name)?.get;
    // Read from anything else, it answers undefined: a throw here would
    // reach the page's own error listeners.
    return (of) => {
      if (get === undefined) return undefined;
      try {
        return apply(get, of, []);
      } catch {
        return undefined;
      }
    };
  };
  // A frame element's document, null for one of another origin, which runs
  // its own check where it may run script.
  const frameDocument = {
    iframe: accessor(HTMLIFrameElement.prototype, "contentDocument"),
    frame: accessor(HTMLFrameElement.prototype, "contentDocument"),
  };
  const localName = accessor(Element.prototype, "localName");
  const select = Document.prototype.querySelectorAll;
  const countOf = accessor(NodeList.prototype, "length");
  const itemOf = NodeList.prototype.item;
  const isWindow = (value: unknown): value is Window =>
    typeof value === "object" && value !== null;
  const windowOf = accessor(Document.prototype, "defaultView");
  const read = {
    type: accessor(Event.prototype, "type"),
    target: accessor(Event.prototype, "target"),
    defaultPrevented: accessor(Event.prototype, "defaultPrevented"),
    key: accessor(KeyboardEvent.prototype, "key"),
    code: accessor(KeyboardEvent.prototype, "code"),
    control: accessor(KeyboardEvent.prototype, "ctrlKey"),
    meta: accessor(KeyboardEvent.prototype, "metaKey"),
    shift: accessor(KeyboardEvent.prototype, "shiftKey"),
    alt: accessor(KeyboardEvent.prototype, "altKey"),
    isAutoRepeat: accessor(KeyboardEvent.prototype, "repeat"),
  };
  /** Covers the frame `element` holds, when its document is reachable. */
  const coverFrame = (element: unknown): void => {
    const name = localName(element);
    if (name !== "iframe" && name !== "frame") return;
    const document = frameDocument[name](element);
    if (document === null) return;
    const inner = windowOf(document);
    if (isWindow(inner)) check(inner);
  };
  /** Covers every frame `document` holds now. */
  const coverFramesIn = (document: Document): void => {
    const frames: unknown = apply(select, document, ["iframe, frame"]);
    const count = countOf(frames);
    if (typeof count !== "number") return;
    for (let index = 0; index < count; index += 1) {
      coverFrame(apply(itemOf, frames, [index]));
    }
  };
  /** Checks the keys typed in `page`, this frame's or one of its origin. */
  const check = (page: Window): void => {
    if (isCovered(page.document)) return;
    // The page's own `Event` global may be redefined already.
    const eventPrototype: object = prototypeOf(
      apply(createEvent, page.document, ["Event"]),
    );
    // An element of no namespace is an `Element`, of the page's realm.
    const elementPrototype: object = prototypeOf(
      apply(createElementNS, page.document, [null, "element"]),
    );
    cover(page.document);
    Reflect.defineProperty(page.document, covers, { value: true });
    // `isTrusted` is the event's own, and no page can redefine it; a
    // trusted key-down is always a `KeyboardEvent`.
    const onKey = (event: Event): void => {
      if (!event.isTrusted || read.type(event) !== "keydown") return;
      const key = read.key(event);
      const control = read.control(event) === true;
      const meta = read.meta(event) === true;
      if (typeof key !== "string" || !(control || meta) || isModifier(key)) {
        return;
      }
      if (Reflect.has(event, reported)) return;
      Reflect.defineProperty(event, reported, { value: true });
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
    // A frame's document loading inside this one. Its `load` reaches this
    // frame's document, not its window; so does every image's.
    const onLoad = (event: Event): void => {
      // A page may fire its own `load` at anything; the browser's reaches
      // here only from an element.
      if (event.isTrusted) coverFrame(read.target(event));
    };
    const listenForLoads = (target: unknown): void => {
      apply(addEventListener, target, ["load", onLoad, { capture: true }]);
    };
    // Adding them again while they are still there changes nothing. A frame
    // written into a reopened document loaded while they were gone.
    const listen = (): void => {
      apply(addEventListener, page, ["keydown", onKey, { capture: true }]);
      listenForLoads(page.document);
      coverFramesIn(page.document);
    };
    listen();
    // After `document.open()`, before any key.
    new MutationObserver(listen).observe(page.document, { childList: true });
    // A frame's `load` stays inside the shadow root holding it.
    const attach: unknown = Reflect.get(elementPrototype, "attachShadow");
    if (typeof attach === "function") {
      Reflect.set(
        elementPrototype,
        "attachShadow",
        function attachShadow(this: unknown, init: unknown): unknown {
          const root: unknown = apply(attach, this, [init]);
          listenForLoads(root);
          return root;
        },
      );
    }
    Reflect.set(
      eventPrototype,
      "stopImmediatePropagation",
      function stopImmediatePropagation(this: Event): void {
        onKey(this);
        apply(stopImmediately, this, []);
      },
    );
  };
  check(window);
}
