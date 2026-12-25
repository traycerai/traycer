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
  pointInFrame,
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
        const before = first?.place ?? null;
        const isGone =
          place !== null &&
          before !== null &&
          isZoomedIn() &&
          hasMoved(before, place);
        tell(true, isGone ? null : place);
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

/** How far measured corners may differ without a movement. */
const MOVED_PX = 0.5;

/** Whether the corner of the embedded page moved. Its size alone can change. */
function hasMoved(before: GuestEmbedPlace, now: GuestEmbedPlace): boolean {
  const was = cornerOf(before);
  const is = cornerOf(now);
  return !(Math.hypot(is.x - was.x, is.y - was.y) <= MOVED_PX);
}

/** Where in the window the embedded page's own corner is drawn. */
function cornerOf({ origin, perX, perY }: GuestEmbedPlace): {
  readonly x: number;
  readonly y: number;
} {
  const area = perX.x * perY.y - perX.y * perY.x;
  return {
    x: (origin.y * perY.x - origin.x * perY.y) / area,
    y: (origin.x * perX.y - origin.y * perX.x) / area,
  };
}

/**
 * Where the page `frame` holds is. Null for one the window does not list, for
 * one drawn with no size, and for one in perspective, which no
 * `GuestEmbedPlace` can tell.
 */
function placeOf(frame: Element | null): GuestEmbedPlace | null {
  if (
    !(
      frame instanceof HTMLIFrameElement || frame instanceof HTMLFrameElement
    ) ||
    frame.contentWindow === null
  )
    return null;
  // Those in shadow roots are left out of the window's list.
  const index = Array.from(
    { length: window.length },
    (_, at) => window[at],
  ).indexOf(frame.contentWindow);
  const box = frame.getBoundingClientRect();
  if (index === -1 || box.width === 0 || box.height === 0) return null;
  const corner = pointInFrame(frame, box.left, box.top);
  const across = pointInFrame(frame, box.right, box.top);
  const below = pointInFrame(frame, box.left, box.bottom);
  const opposite = pointInFrame(frame, box.right, box.bottom);
  const bend = Math.hypot(
    corner.x + opposite.x - across.x - below.x,
    corner.y + opposite.y - across.y - below.y,
  );
  if (bend > MAX_BEND_PX) return null;
  const perX = {
    x: (across.x - corner.x) / box.width,
    y: (across.y - corner.y) / box.width,
  };
  const perY = {
    x: (below.x - corner.x) / box.height,
    y: (below.y - corner.y) / box.height,
  };
  const view = window.visualViewport;
  const right = (view?.offsetLeft ?? 0) - box.left;
  const down = (view?.offsetTop ?? 0) - box.top;
  return {
    index,
    count: window.length,
    origin: {
      x: corner.x + right * perX.x + down * perY.x,
      y: corner.y + right * perX.y + down * perY.y,
    },
    perX,
    perY,
    pageScale: view?.scale ?? 1,
  };
}

/** Four corners told to a 64th of a pixel each miss a flat drawing by less. */
const MAX_BEND_PX = 1;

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
    return isOnFrameContent(target, pointInFrame(target, x, y));
  // An element with a closed shadow root stands for all that is in it.
  return !window.dispatchEvent(
    new CustomEvent(question, { cancelable: true, detail: { x, y } }),
  );
}
