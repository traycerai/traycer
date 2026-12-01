import type { PerWindowState } from "./per-window-state";

/**
 * The landing composer's placement pin of a window, as the renderer keys it
 * (`surfaceHostKey("composer", windowId)`).
 */
function landingPinKey(windowId: string): string {
  return `composer\u001f${windowId}`;
}

/** The host and draft a landing staging slot names; `null` for another surface's slot. */
function landingSlot(
  slot: string,
): { readonly hostId: string; readonly draftId: string } | null {
  const match = /^landing:([^:]+):(.+)$/u.exec(slot);
  if (match === null) return null;
  return { hostId: decodeURIComponent(match[1]), draftId: match[2] };
}

/**
 * Whether a window other than `windowId` still shows the landing draft
 * `slot` names on `slot`'s host: it holds the draft, and the draft is named
 * for that host or the window's landing pin rests on it. A window following
 * the app-wide host has moved with it, so only a named draft or a pin can
 * keep one on the host a following window left. A pin whose host left the
 * fleet is not honored, so it keeps nothing.
 */
export function landingStagingShownElsewhere(
  windows: Pick<PerWindowState, "savedLandingSnapshots"> | null,
  windowId: string | null,
  pinHostAbsent: (hostId: string) => boolean,
): (slot: string, pins: ReadonlyMap<string, string>) => boolean {
  return (slot, pins) => {
    const landing = landingSlot(slot);
    if (windows === null || landing === null) return false;
    for (const [other, snapshot] of windows.savedLandingSnapshots()) {
      if (other === windowId) continue;
      const draft = snapshot.landingDrafts.find(
        ({ id }) => id === landing.draftId,
      );
      if (draft === undefined) continue;
      if (draft.namedHostId === landing.hostId) return true;
      const pinned = pins.get(landingPinKey(other));
      if (pinned === landing.hostId && !pinHostAbsent(pinned)) return true;
    }
    return false;
  };
}
