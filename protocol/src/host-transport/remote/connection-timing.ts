/** Passive first boundaries for a single host. No payloads or identifiers leave this map. */
type Boundary =
  | "grantMs"
  | "grantEndMs"
  | "socketOpenMs"
  | "negotiatedMs"
  | "settingsWireMs"
  | "settingsAnswerMs";
export type ConnectionTiming = Partial<Record<Boundary, number>>;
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
