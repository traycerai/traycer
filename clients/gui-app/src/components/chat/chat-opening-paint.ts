import { queryMountedChatRowRoot } from "./chat-find-highlighter";

/** A mounted overscan row can be outside the scroller or behind its dock. */
export function visibleOpeningChatRow(
  transcript: HTMLElement,
  rowKey: string,
  bottomInset: number,
): HTMLElement | null {
  if (
    !transcript.isConnected ||
    document.hidden ||
    transcript.dataset.openRow !== rowKey
  )
    return null;
  const row = queryMountedChatRowRoot(transcript, rowKey);
  if (!row) return null;
  // Seeing only the sender header of a collapsed message is insufficient.
  const body = row.querySelector("[data-chat-message-preview]") ?? row;
  if (
    !body.hasChildNodes() ||
    body.closest('[inert], [aria-hidden="true"], [data-paint-held]') ||
    (typeof body.checkVisibility === "function" &&
      !body.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      }))
  )
    return null;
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
  if (right - left < 2 || bottom - top < 3) return null;
  const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  return body.contains(hit) ? row : null;
}
