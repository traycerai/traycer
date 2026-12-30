import type { DirectoryGetTiming } from "@traycer-clients/shared/host-client/remote-fetcher";

type Step =
  | "create"
  | "awake"
  | "registration"
  | "proof"
  | "paced"
  | "directoryIssued"
  | "directoryJoined"
  | "authIssued"
  | "authJoined"
  | "get";
export type DirectoryTiming = {
  counts: Partial<Record<Step, number>>;
  reads: Array<{ step: Step; ms: number }>;
  gets: Array<{ ms: number; endMs: number }>;
};
type Observation = { start: number; data: DirectoryTiming };
const observing = new WeakMap<object, Set<Observation>>();

/** Every listing of the same directory can admit this host, including a
 * background read. Only the desktop's HTTP receipt counts as a GET. */
export function observeDirectoryReads(
  directory: object,
  auth: object,
  start: number,
  data: DirectoryTiming,
): () => void {
  const entry = { start, data };
  const sources = [directory, auth];
  for (const source of sources) {
    const entries = observing.get(source) ?? new Set<Observation>();
    entries.add(entry);
    observing.set(source, entries);
  }
  return () => {
    for (const source of sources) observing.get(source)?.delete(entry);
  };
}

export function directoryStep(
  source: object,
  step: Exclude<Step, "get">,
): void {
  const entries = observing.get(source);
  if (!entries?.size) return;
  const now = Date.now();
  for (const { start, data } of entries) {
    data.counts[step] = (data.counts[step] ?? 0) + 1;
    if (data.reads.length < 20) data.reads.push({ step, ms: now - start });
  }
}

export function directoryGet(
  source: object,
  get: DirectoryGetTiming | undefined,
): void {
  const entries = observing.get(source);
  if (!entries || !get) return;
  for (const { start, data } of entries) {
    data.counts.get = (data.counts.get ?? 0) + 1;
    if (data.gets.length < 20)
      data.gets.push({
        ms: get.start - start,
        endMs: get.end - start,
      });
  }
}
