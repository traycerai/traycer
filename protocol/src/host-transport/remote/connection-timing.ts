/** Passive first boundaries for a single host. No payloads or identifiers leave this map. */
type Boundary = "grantMs" | "grantEndMs" | "socketOpenMs" | "negotiatedMs";
export type ConnectionTiming = Partial<Record<Boundary, number>> & {
  settingsWireMs?: number;
  settingsAnswerMs?: number;
};
// A timing record can outlive the RPC and its entire session.
const requestTokens = new WeakMap<object, symbol>();
const firstSettings = new WeakMap<ConnectionTiming, symbol>();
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
    firstSettings.delete(timing);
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
    if (key === "settingsWireMs" && timing.settingsWireMs === undefined) {
      const token = requestTokens.get(request) ?? Symbol();
      requestTokens.set(request, token);
      firstSettings.set(timing, token);
      timing.settingsWireMs = now - start;
    } else if (
      key === "settingsAnswerMs" &&
      firstSettings.has(timing) &&
      firstSettings.get(timing) === requestTokens.get(request)
    ) {
      timing.settingsAnswerMs = now - start;
      firstSettings.delete(timing);
    }
  }
}
