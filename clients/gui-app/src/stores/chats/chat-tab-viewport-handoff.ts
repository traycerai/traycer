/**
 * Canvas actions flush chat view ids through the same capture registry
 * that owns registrations and storage for other views.
 */
import {
  flushLiveReadingPositionViews,
  registerReadingPositionCapture,
} from "@/lib/reading-position/service";
import type { ReadingPositionIdentity } from "@/lib/reading-position/types";

type ChatTabViewportCapture = () => void;

export function registerChatTabViewportCapture(
  instanceId: string,
  capture: ChatTabViewportCapture,
  identity: ReadingPositionIdentity,
): () => void {
  return registerReadingPositionCapture({
    captureKey: instanceId,
    identity: { ...identity, viewKey: instanceId },
    capture,
  });
}

export function flushChatTabViewportHandoff(
  instanceIds: ReadonlyArray<string>,
): void {
  flushLiveReadingPositionViews(instanceIds);
}
