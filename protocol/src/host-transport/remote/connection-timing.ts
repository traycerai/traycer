/** Passive first boundaries for a single host. No payloads or identifiers leave this map. */
type Boundary = "grantMs" | "grantEndMs" | "socketOpenMs" | "negotiatedMs";
export type ConnectionTiming = Partial<Record<Boundary, number>> & {
  settingsWireMs?: number;
  settingsAnswerMs?: number;
};
const firstSettings = new WeakMap<ConnectionTiming, object>();
const watching = new Map<string, Map<ConnectionTiming, number>>();

export function observeConnectionTiming(
  hostId: string,
  start: number,
  timing: ConnectionTiming,
): () => void {
  const entries = watching.get(hostId) ?? new Map<ConnectionTiming, number>();
  entries.set(timing, start);
  watching.set(hostId, entries);
  return () => {
    entries.delete(timing);
    if (!entries.size) watching.delete(hostId);
  };
}

export function connectionBoundary(hostId: string, key: Boundary): void {
  const entries = watching.get(hostId);
  if (!entries) return;
  const now = Date.now();
  for (const [timing, start] of entries) timing[key] ??= now - start;
}

/** Concurrent status requests can finish in either order. Only the first
 * written request can supply the matching answer. */
export function settingsBoundary(
  hostId: string,
  request: object,
  key: "settingsWireMs" | "settingsAnswerMs",
): void {
  const entries = watching.get(hostId);
  if (!entries) return;
  const now = Date.now();
  for (const [timing, start] of entries) {
    if (key === "settingsWireMs" && !firstSettings.has(timing))
      firstSettings.set(timing, request);
    if (firstSettings.get(timing) === request) timing[key] ??= now - start;
  }
}
