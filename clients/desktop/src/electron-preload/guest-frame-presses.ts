import { ipcRenderer } from "electron";
import {
  GUEST_EMBED_ANSWER_CHANNEL,
  GUEST_EMBED_QUESTION_CHANNEL,
  type GuestEmbedAnswer,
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
  ipcRenderer.on(
    GUEST_EMBED_QUESTION_CHANNEL,
    (_event, { id, hasNestedEmbed, ...point }: GuestEmbedQuestion) => {
      const view = window.visualViewport;
      const x = point.x + (view?.offsetLeft ?? 0);
      const y = point.y + (view?.offsetTop ?? 0);
      const target = elementAt(x, y);
      const answer: GuestEmbedAnswer = {
        id,
        isEmbed:
          (hasNestedEmbed || !isInThisProcess(target)) &&
          isFrameUnder(target, x, y),
      };
      ipcRenderer.send(GUEST_EMBED_ANSWER_CHANNEL, answer);
    },
  );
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
