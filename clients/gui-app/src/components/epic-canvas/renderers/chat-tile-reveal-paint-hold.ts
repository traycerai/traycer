import { useLayoutEffect, useRef, type RefObject } from "react";
import type { ChatTranscriptLayoutHandle } from "@/components/chat/chat-messages";
import { holdTileSurfacePaint } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { appLogger } from "@/lib/logger";
import type { SurfaceReveal } from "@/stores/chats/surface-view-store";

/**
 * Paint even mid-layout at the first frame past the cap to avoid a blank
 * tile. Reaching the cap indicates a missing whenLaidOut signal.
 */
export const REVEAL_PAINT_HOLD_CAP_MS = 250;

/**
 * Holds a hidden chat's record unpainted from the commit that reveals it until
 * its transcript has laid out the rows it caught up on, so the first frame a
 * person sees is the current transcript in place, never the one it showed
 * while hidden. Taken only when the reveal had something to catch up on
 * (`reveal.behind`); released when the transcript answers, on hide, on
 * unmount, or by the first frame past {@link REVEAL_PAINT_HOLD_CAP_MS}.
 */
export function useChatTileRevealPaintHold(input: {
  readonly instanceId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly visible: boolean;
  readonly reveal: SurfaceReveal | null;
  readonly layoutHandleRef: RefObject<ChatTranscriptLayoutHandle | null>;
}): void {
  const { instanceId, epicId, chatId, visible, reveal, layoutHandleRef } =
    input;
  const heldRevealRef = useRef<SurfaceReveal | null>(null);
  useLayoutEffect(() => {
    if (!visible || reveal === null || !reveal.behind) return;
    if (heldRevealRef.current === reveal) return;
    const layout = layoutHandleRef.current;
    if (layout === null) return;
    heldRevealRef.current = reveal;
    const releaseHold = holdTileSurfacePaint(instanceId);
    const takenAt = performance.now();
    let held = true;
    let capFrame: number | null = null;
    function release(): void {
      if (!held) return;
      held = false;
      if (capFrame !== null) cancelAnimationFrame(capFrame);
      releaseHold();
    }
    // Timers can run after paint under load, leaving extra blank frames.
    // Register layout first so its callback and release microtask can finish
    // before the cap check in the same frame.
    void layout.whenLaidOut().then(release);
    function checkCapOnFrame(): void {
      capFrame = null;
      if (performance.now() - takenAt < REVEAL_PAINT_HOLD_CAP_MS) {
        capFrame = requestAnimationFrame(checkCapOnFrame);
        return;
      }
      appLogger.debug(
        "[chat-tile] revealed transcript painted before laid out",
        {
          epicId,
          chatId,
          capMs: REVEAL_PAINT_HOLD_CAP_MS,
        },
      );
      release();
    }
    capFrame = requestAnimationFrame(checkCapOnFrame);
    return release;
  }, [chatId, epicId, instanceId, layoutHandleRef, reveal, visible]);
}
