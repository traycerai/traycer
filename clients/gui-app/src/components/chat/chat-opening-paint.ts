import { queryMountedChatRowRoot } from "./chat-find-highlighter";

export type OpeningChatRowRejectReason =
  | "disconnected"
  | "document-hidden"
  | "open-row-mismatch"
  | "row-not-mounted"
  | "body-empty"
  | "ancestor-hidden"
  | "not-visible"
  | "clipped-or-empty-rect"
  | "occluded";

export type OpeningChatRowInspection =
  | {
      readonly row: HTMLElement;
      readonly reason: null;
      readonly occludedBy: null;
    }
  | {
      readonly row: null;
      readonly reason: OpeningChatRowRejectReason;
      readonly occludedBy: string | null;
    };

function describeHitElement(element: Element | null): string {
  if (element === null) return "null";
  const tag = element.tagName.toLowerCase();
  const testId = element.getAttribute("data-testid");
  if (testId !== null && testId !== "") return `${tag}[data-testid=${testId}]`;
  for (const attr of [
    "data-chat-composer",
    "data-chat-lower-surfaces-overlay",
    "data-restored-chat-dock-pane",
    "data-chat-transcript",
    "data-row-key",
    "data-courier-bubble",
  ]) {
    if (element.hasAttribute(attr)) return `${tag}[${attr}]`;
  }
  return tag;
}

/** A mounted overscan row can be outside the scroller or behind its dock. */
export function inspectOpeningChatRow(
  transcript: HTMLElement,
  rowKey: string,
  bottomInset: number,
): OpeningChatRowInspection {
  if (!transcript.isConnected) {
    return { row: null, reason: "disconnected", occludedBy: null };
  }
  if (document.hidden) {
    return { row: null, reason: "document-hidden", occludedBy: null };
  }
  if (transcript.dataset.openRow !== rowKey) {
    return { row: null, reason: "open-row-mismatch", occludedBy: null };
  }
  const row = queryMountedChatRowRoot(transcript, rowKey);
  if (!row) {
    return { row: null, reason: "row-not-mounted", occludedBy: null };
  }
  // Seeing only the sender header of a collapsed message is insufficient.
  const body = row.querySelector("[data-chat-message-preview]") ?? row;
  if (!body.hasChildNodes()) {
    return { row: null, reason: "body-empty", occludedBy: null };
  }
  if (body.closest('[inert], [aria-hidden="true"], [data-paint-held]')) {
    return { row: null, reason: "ancestor-hidden", occludedBy: null };
  }
  if (
    typeof body.checkVisibility === "function" &&
    !body.checkVisibility({
      opacityProperty: true,
      visibilityProperty: true,
      contentVisibilityAuto: true,
    })
  ) {
    return { row: null, reason: "not-visible", occludedBy: null };
  }
  const bounds = transcript.getBoundingClientRect();
  const box = body.getBoundingClientRect();
  const left = Math.max(0, bounds.left, box.left);
  const right = Math.min(window.innerWidth, bounds.right, box.right);
  const top = Math.max(0, bounds.top, box.top);
  const bottom = Math.min(
    window.innerHeight,
    bounds.bottom - bottomInset,
    box.bottom,
  );
  if (right - left < 2 || bottom - top < 3) {
    return { row: null, reason: "clipped-or-empty-rect", occludedBy: null };
  }
  const cy = (top + bottom) / 2;
  const width = right - left;
  // Probe center first so unobstructed rows perform a single hit-test. If a
  // narrow centered overlay (such as the scroll-to-end pill) covers only the
  // horizontal midpoint, check left/right quartiles before rejecting.
  const centerHit = document.elementFromPoint(left + width / 2, cy);
  if (body.contains(centerHit)) {
    return { row, reason: null, occludedBy: null };
  }
  const leftHit = document.elementFromPoint(left + width * 0.25, cy);
  if (body.contains(leftHit)) {
    return { row, reason: null, occludedBy: null };
  }
  const rightHit = document.elementFromPoint(left + width * 0.75, cy);
  if (body.contains(rightHit)) {
    return { row, reason: null, occludedBy: null };
  }
  return {
    row: null,
    reason: "occluded",
    occludedBy: describeHitElement(centerHit),
  };
}

/** A mounted overscan row can be outside the scroller or behind its dock. */
export function visibleOpeningChatRow(
  transcript: HTMLElement,
  rowKey: string,
  bottomInset: number,
): HTMLElement | null {
  return inspectOpeningChatRow(transcript, rowKey, bottomInset).row;
}
