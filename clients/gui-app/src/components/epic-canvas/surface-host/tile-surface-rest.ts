import "./tile-surface-rest.css";

/**
 * Keeps a covered record out of reach.
 *
 * A record at rest is covered, and of what is in it only the boxes that take
 * text aren't visible (`tile-surface-rest.css`). The rest still computes as
 * visible, because hiding it restyles every element of the chat, which is what
 * a switch must not do. Three things could reach in there:
 *
 * - Tab. The record is a shadow host, and while it rests its `tabindex` is -1.
 *   The browser then goes round everything in its slot: controls, wide blocks
 *   of code, shadow roots, embedded pages. A Tab starts where the focus was
 *   last, though. If that is in here, it starts beside the record instead.
 * - `focus()` in code, as when a closing menu gives the focus back to its
 *   button. The focus is handed back at once to what had it, and no other
 *   listener is told.
 * - A selection. The record is closed, all of it `visibility: hidden`, as long
 *   as it rests: a hidden chat's text is neither copied nor read.
 */

const CLOSED_ATTRIBUTE = "data-closed";

const restingRecords = new Set<HTMLElement>();
let stopListening = (): void => undefined;
/** The record at rest the focus was in last, if nothing had it or was clicked since. */
let leftIn: HTMLElement | null = null;

/** Makes `record` a host whose content Tab can go round (`restTileSurface`). */
export function hostTileSurface(record: HTMLElement): void {
  if (record.shadowRoot !== null) return;
  record.attachShadow({ mode: "open" }).append(document.createElement("slot"));
}

function restingRecordOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Node)) return null;
  for (const record of restingRecords) {
    if (record.contains(target)) return record;
  }
  return null;
}

function handFocusBack(event: FocusEvent): void {
  // The window's own `focus`, as it comes to the front, moves no focus in it.
  if (!(event.target instanceof Node)) return;
  leftIn = restingRecordOf(event.target);
  if (leftIn === null) return;
  // Whoever hears of a focus takes it for the person's: a pane becomes the
  // active one, a caret on its way to the message box is given up.
  event.stopImmediatePropagation();
  const { relatedTarget } = event;
  if (
    relatedTarget instanceof HTMLElement &&
    restingRecordOf(relatedTarget) === null
  ) {
    relatedTarget.focus({ preventScroll: true });
  }
  // Nothing had it, or what had it is in a shadow root and can't be named here.
  const { activeElement } = document;
  if (
    activeElement instanceof HTMLElement &&
    restingRecordOf(activeElement) !== null
  ) {
    activeElement.blur();
  }
}

function noteFocusLeft(event: FocusEvent): void {
  if (event.relatedTarget === null) leftIn = restingRecordOf(event.target);
}

function forgetFocusLeft(): void {
  leftIn = null;
}

function startTabBeside(event: KeyboardEvent): void {
  if (event.key !== "Tab" || event.defaultPrevented || leftIn === null) return;
  const start = document.createElement("span");
  start.tabIndex = -1;
  if (event.shiftKey) leftIn.before(start);
  else leftIn.after(start);
  start.focus({ preventScroll: true });
  // The browser moves the focus on from it when this event is over.
  setTimeout(() => {
    start.remove();
  }, 0);
}

/** `node`, or the element of the page whose shadow tree it is in. */
function inPage(node: Node): Node {
  const root = node.getRootNode();
  return root instanceof ShadowRoot ? inPage(root.host) : node;
}

function closeSelected(): void {
  const selection = document.getSelection();
  // `isCollapsed` also says true for text selected inside a shadow root.
  if (selection?.type !== "Range") return;
  const selected = selection.getRangeAt(0);
  const start = inPage(selected.startContainer);
  for (const record of restingRecords) {
    if (record.contains(start) || selected.intersectsNode(record)) {
      record.setAttribute(CLOSED_ATTRIBUTE, "");
    }
  }
}

function listen(): () => void {
  const stopped = new AbortController();
  const { signal } = stopped;
  // Before every other listener. `focus` comes first, and once it is handed
  // back there, no `focusin` follows.
  for (const type of ["focus", "focusin"] as const) {
    window.addEventListener(type, handFocusBack, { capture: true, signal });
  }
  document.addEventListener("focusout", noteFocusLeft, { signal });
  document.addEventListener("pointerdown", forgetFocusLeft, {
    capture: true,
    signal,
  });
  window.addEventListener("keydown", startTabBeside, { signal });
  document.addEventListener("selectionchange", closeSelected, { signal });
  return () => {
    stopped.abort();
  };
}

/** Keeps `record`, at rest from this commit on, out of reach until the returned stop runs. */
export function restTileSurface(record: HTMLElement): () => void {
  if (restingRecords.size === 0) stopListening = listen();
  restingRecords.add(record);
  record.tabIndex = -1;
  // After the frame: with nothing selected, asking for the selection works
  // the whole page's layout out, which is done by then.
  requestAnimationFrame(() => {
    setTimeout(closeSelected, 0);
  });
  return () => {
    restingRecords.delete(record);
    if (leftIn === record) leftIn = null;
    record.removeAttribute("tabindex");
    record.removeAttribute(CLOSED_ATTRIBUTE);
    if (restingRecords.size === 0) stopListening();
  };
}
