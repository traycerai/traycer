import { loggableIpcError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { appLogger } from "@/lib/logger";
import type { DesktopWindowsBridge } from "@/lib/windows/types";
import {
  hasBrowserMediaEntries,
  subscribeBrowserMediaPresence,
} from "./webrtc-media-registry";

/**
 * Throttling hidden, minimized or (on macOS) covered windows stalls stats
 * timers and video frame callbacks. The sender can then reduce capture
 * speed for the rest of the session. Keep rendering for any media entry,
 * including negotiation, JPEG fallback and release grace.
 * Report initial demand for each new document and changes thereafter.
 * Main controls throttling. Older preloads lack backgroundRendering
 * because their main process leaves GUI windows unthrottled.
 */
export function installDesktopBackgroundRendering(
  bridge: DesktopWindowsBridge,
): () => void {
  const channel = bridge.backgroundRendering;
  if (channel === undefined) return () => undefined;
  let lastSent: boolean | null = null;
  const send = (required: boolean): void => {
    if (lastSent === required) return;
    lastSent = required;
    void channel.setRequired(required).catch((cause: unknown) => {
      // Unknown again, so the next edge is sent rather than deduplicated
      // against an answer main never applied.
      if (lastSent === required) lastSent = null;
      appLogger.warn("[browser-view] could not set background rendering", {
        required,
        cause: loggableIpcError(cause),
      });
    });
  };
  send(hasBrowserMediaEntries());
  const unsubscribe = subscribeBrowserMediaPresence(send);
  return () => {
    unsubscribe();
    send(false);
  };
}
