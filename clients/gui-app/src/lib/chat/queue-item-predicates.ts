import type { OpenChatQueuedItem } from "@traycer/protocol/host/agent/gui/subscribe";

export function queueItemSteerLocked(item: OpenChatQueuedItem): boolean {
  return item.status === "steer_requested" || item.status === "steering";
}

/** Mirrors the host's human backlog predicate for settling legacy pause actions. */
export function queueItemCanPauseForUser(item: OpenChatQueuedItem): boolean {
  if (item.kind !== "prompt") return false;
  if (item.sender.type !== "user") return false;
  if (item.status === "paused") return false;
  if (item.status === "steering" || item.status === "injected") return false;
  if (
    item.status === "steer_requested" &&
    item.steerRequest?.mode !== "safe_point"
  ) {
    return false;
  }
  return true;
}
