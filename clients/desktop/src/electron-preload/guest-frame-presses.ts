import { ipcRenderer } from "electron";
import {
  GUEST_EMBED_ANSWER_CHANNEL,
  GUEST_EMBED_QUESTION_CHANNEL,
  type GuestEmbedAnswer,
  type GuestEmbedPlace,
  type GuestEmbedQuestion,
} from "../ipc-contracts/guest-embed-channel";
import {
  GUEST_FRAME_PRESS_CHANNEL,
  type GuestFramePress,
} from "../ipc-contracts/guest-frame-press-channel";
import {
  GUEST_FRAMES_KEY,
  isOnFrameContent,
  type GuestFrames,
} from "../ipc-contracts/guest-frames";
import { claimButtonOf, claimPresses, pressedAt } from "./press-claims";

/**
 * Right after the guest's box changed size, Chromium can hand a press on a page
 * embedded in the tab to the tab's own page. There it reaches the element that
 * holds the embedded page, which a press inside that page never does. It is
 * stopped before the page acts on it, and main sends it to the embedded page.
 */
export function claimFramePresses(): void {
  claimPresses({
    isClaimed: (event, joinsClaimed) =>
      // One that joins a press already down goes where that one went.
      event.type === "pointerdown"
        ? isFrameUnder(
            event.composedPath()[0] ?? null,
            event.clientX,
            event.clientY,
          )
        : joinsClaimed,
    onClaimed: (event) => {
      const button = claimButtonOf(event);
      if (button === undefined) return;
      const view = window.visualViewport;
      const scale = view?.scale ?? 1;
      const press: GuestFramePress = {
        button,
        pressedAt: pressedAt(event),
        x: (event.clientX - (view?.offsetLeft ?? 0)) * scale,
        y: (event.clientY - (view?.offsetTop ?? 0)) * scale,
      };
      ipcRenderer.send(GUEST_FRAME_PRESS_CHANNEL, press);
    },
  });
}

/** Lets main ask, and name to the page's closed roots, what is asked here. */
export function offerGuestFrames(): void {
  const frames: GuestFrames = {
    question,
    isFrameAt: (x, y) => {
      const view = window.visualViewport;
      const scale = view?.scale ?? 1;
      const at = {
        x: x / scale + (view?.offsetLeft ?? 0),
        y: y / scale + (view?.offsetTop ?? 0),
      };
      return isFrameUnder(elementAt(at.x, at.y), at.x, at.y);
    },
  };
  Object.assign(globalThis, { [GUEST_FRAMES_KEY]: frames });
}

/** Tells main, also while the next page loads, what a finger would land on. */
export function answerEmbedQuestions(): void {
  let found: {
    readonly id: string;
    readonly frame: Element | null;
    readonly place: GuestEmbedPlace | null;
  } | null = null;
  ipcRenderer.on(
    GUEST_EMBED_QUESTION_CHANNEL,
    (_event, { id, hasNestedEmbed, again, ...point }: GuestEmbedQuestion) => {
      const tell = (isEmbed: boolean, place: GuestEmbedPlace | null): void => {
        const answer: GuestEmbedAnswer = { id, isEmbed, place };
        ipcRenderer.send(GUEST_EMBED_ANSWER_CHANNEL, answer);
      };
      if (again === null) {
        const view = window.visualViewport;
        const x = point.x + (view?.offsetLeft ?? 0);
        const y = point.y + (view?.offsetTop ?? 0);
        const target = elementAt(x, y);
        const isEmbed =
          (hasNestedEmbed || !isInThisProcess(target)) &&
          isFrameUnder(target, x, y);
        const frame = isEmbed ? target : null;
        const place = placeOf(frame);
        found = { id, frame, place };
        tell(isEmbed, place);
        return;
      }
      const first = found?.id === again.id ? found : null;
      const tellPlace = (): void => {
        const place = placeOf(first?.frame ?? null);
        const hasMoved =
          place?.left !== first?.place?.left ||
          place?.top !== first?.place?.top;
        tell(true, hasMoved && isZoomedIn() ? null : place);
      };
      if (!again.mayHaveScrolled) tellPlace();
      // The next frame can have begun before the scroll. Sent to a place from
      // before it, the finger would shake the page.
      else
        requestAnimationFrame(() => {
          requestAnimationFrame(tellPlace);
        });
    },
  );
}

/**
 * Such a page goes the finger's way only when the app moves it, which it cannot
 * during a load. A finger that begins to scroll it from an embedded page has to
 * end there.
 */
function isZoomedIn(): boolean {
  const width = window.visualViewport?.width ?? Infinity;
  return width < document.documentElement.clientWidth - 1;
}

/**
 * Where the page `frame` holds is. Null for one the window does not list, and
 * for one drawn other than upright, which can begin under the finger.
 */
function placeOf(frame: Element | null): GuestEmbedPlace | null {
  if (
    !(
      frame instanceof HTMLIFrameElement || frame instanceof HTMLFrameElement
    ) ||
    frame.contentWindow === null ||
    !isUpright(frame)
  )
    return null;
  // Those in shadow roots are left out of the window's list.
  const index = Array.from(
    { length: window.length },
    (_, at) => window[at],
  ).indexOf(frame.contentWindow);
  if (index === -1) return null;
  const box = frame.getBoundingClientRect();
  const style = getComputedStyle(frame);
  const view = window.visualViewport;
  const scaleX = box.width / frame.offsetWidth;
  const scaleY = box.height / frame.offsetHeight;
  return {
    index,
    count: window.length,
    left:
      box.left +
      (frame.clientLeft + parseFloat(style.paddingLeft)) * scaleX -
      (view?.offsetLeft ?? 0),
    top:
      box.top +
      (frame.clientTop + parseFloat(style.paddingTop)) * scaleY -
      (view?.offsetTop ?? 0),
    scaleX,
    scaleY,
    pageScale: view?.scale ?? 1,
  };
}

/** A computed `transform` that does more than move and enlarge. */
const TURNS = /^matrix(3d|\((?!\d\S*, 0, 0, \d))/;

/** Whether `element` is drawn neither turned, mirrored nor slanted. */
function isUpright(element: Element | null): boolean {
  for (let at = element; at !== null; at = outerElement(at)) {
    const { offsetPath, rotate, scale, transform } = getComputedStyle(at);
    if (
      TURNS.test(transform) ||
      /[1-9]/.test(rotate) ||
      /-/.test(scale) ||
      /\(/.test(offsetPath)
    )
      return false;
  }
  return true;
}

/** The element `element` is drawn in, also from inside an open shadow root. */
function outerElement(element: Element): Element | null {
  if (element.assignedSlot !== null) return element.assignedSlot;
  const parent = element.parentNode;
  return parent instanceof ShadowRoot ? parent.host : element.parentElement;
}

/** Whether `target` holds a page this one can read, which shares its process. */
function isInThisProcess(target: Element | null): boolean {
  return (
    (target instanceof HTMLIFrameElement ||
      target instanceof HTMLFrameElement) &&
    target.contentDocument !== null
  );
}

const question = Array.from(
  crypto.getRandomValues(new Uint32Array(4)),
  (part) => part.toString(36),
).join("-");

/** The innermost element at a point, inside open shadow roots too. */
function elementAt(x: number, y: number): Element | null {
  let found = document.elementFromPoint(x, y);
  while (found?.shadowRoot) {
    const inner = found.shadowRoot.elementFromPoint(x, y);
    if (inner === null || inner === found) break;
    found = inner;
  }
  return found;
}

/** Whether `target`, which the mouse is on, holds an embedded page there. */
function isFrameUnder(
  target: EventTarget | null,
  x: number,
  y: number,
): boolean {
  if (
    target instanceof HTMLElement &&
    (target.localName === "iframe" || target.localName === "frame")
  )
    return isOnFrameContent(target, x, y);
  // An element with a closed shadow root stands for all that is in it.
  return !window.dispatchEvent(
    new CustomEvent(question, { cancelable: true, detail: { x, y } }),
  );
}
