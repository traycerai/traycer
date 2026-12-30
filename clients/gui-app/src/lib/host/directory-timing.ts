import { directoryGetsSince } from "@traycer-clients/shared/host-client/directory-get-timing";

type Step =
  | "create"
  | "awake"
  | "registration"
  | "proof"
  | "paced"
  | "directoryIssued"
  | "directoryJoined"
  | "authIssued"
  | "authJoined";
export type DirectoryTiming = {
  counts: Partial<Record<Step, number>>;
  reads: Array<{ step: Step; ms: number }>;
  origin?: number;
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
  data.origin = start;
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

export function directoryStep(source: object, step: Step): void {
  const entries = observing.get(source);
  if (!entries?.size) return;
  const now = Date.now();
  for (const { start, data } of entries) {
    data.counts[step] = (data.counts[step] ?? 0) + 1;
    if (data.reads.length < 20) data.reads.push({ step, ms: now - start });
  }
}

/** Snapshot at emission, after the directory subscriptions have ended. */
export function deliveryDirectory(data: DirectoryTiming) {
  const { origin } = data;
  if (origin === undefined)
    return { counts: data.counts, reads: data.reads, gets: [] };
  const { gets, counts } = directoryGetsSince(origin);
  return { counts: { ...data.counts, ...counts }, reads: data.reads, gets };
}
