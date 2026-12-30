import { isRemoteHostDirectoryEntry, type RemoteHostFetchOutcome } from "@traycer-clients/shared/host-client/remote-fetcher";
import { directoryGetsSince } from "@traycer-clients/shared/host-client/directory-get-timing";

type Step =
  | "create"
  | "trailing"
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

type Listing = {
  read: number;
  startMs: number;
  receiptMs?: number;
  answerMs?: number;
  status?: string;
  discarded?: boolean;
};
type Target = { hostId: string; origin: number; answers: Listing[] };
const targets = new WeakMap<object, Set<Target>>();

// Carry pin omissions through both renderer filters without changing a list
// response or putting the blocked row in the directory.
const omissions = new WeakMap<object, { received: number; rejected: Set<string> }>();

export function noteDirectoryPins(
  result: object,
  { offered, kept, blocked }: {
    offered: readonly { hostId: string }[];
    kept: readonly { hostId: string }[];
    blocked: readonly { hostId: string }[];
  },
  received: number,
): void {
  const rejected = new Set(blocked.map((item) => item.hostId));
  if (offered.length !== kept.length) {
    const allowed = new Set(kept.map((item) => item.hostId));
    for (const item of offered) if (!allowed.has(item.hostId)) rejected.add(item.hostId);
  }
  omissions.set(result, { received, rejected });
}

export function noteMappedDirectory(
  response: { hosts: readonly { hostId: string }[] },
  entries: readonly { hostId: string }[],
): void {
  const pins = omissions.get(response);
  if (!pins) return;
  if (entries.length !== response.hosts.length) {
    const allowed = new Set(entries.map((item) => item.hostId));
    for (const item of response.hosts)
      if (!allowed.has(item.hostId)) pins.rejected.add(item.hostId);
  }
  omissions.set(entries, pins);
}

export interface DirectoryAnswers {
  answers: Listing[];
  stop(): void;
}

export function observeAnswers(directory: object, hostId: string, origin: number): DirectoryAnswers {
  const target: Target = { hostId, origin, answers: [] };
  const active = targets.get(directory) ?? new Set<Target>();
  active.add(target);
  targets.set(directory, active);
  return { answers: target.answers, stop: () => active.delete(target) };
}

function listing(target: Target, read: number, started: number): Listing {
  const existing = target.answers.find((entry) => entry.read === read);
  if (existing) return existing;
  const item = { read, startMs: started - target.origin };
  target.answers.push(item);
  return item;
}

export function directoryReading(source: object, read: number, started: number): void {
  const active = targets.get(source);
  if (active) for (const target of active) listing(target, read, started);
}

export function directoryAnswer(
  source: object,
  { read, started }: { read: number; started: number },
  outcome: RemoteHostFetchOutcome,
  discarded: boolean,
): void {
  const active = targets.get(source);
  if (!active?.size) return;
  const now = Date.now();
  for (const target of active) {
    const item = listing(target, read, started);
    item.answerMs = now - target.origin;
    item.discarded = discarded;
    item.status = outcome.kind;
    if (outcome.kind !== "hosts" && outcome.kind !== "hosts-in-fleet") continue;
    const pins = omissions.get(outcome.entries);
    if (pins) item.receiptMs = pins.received - target.origin;
    const row = outcome.entries.find((entry) => entry.hostId === target.hostId);
    if (row && isRemoteHostDirectoryEntry(row)) item.status = row.remoteStatus.connectivity;
    else item.status = pins?.rejected.has(target.hostId) ? "keys-rejected" : "missing";
  }
}
