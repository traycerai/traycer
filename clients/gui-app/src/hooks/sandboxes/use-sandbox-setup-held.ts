import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { create } from "zustand";

export interface HostRegistrationFields {
  readonly websocketUrl: string | null;
  readonly version?: string | null;
  readonly transportDialability: string;
  readonly publicKey?: string | null;
  readonly pqPublicKey?: string | null;
}

export interface HostRegistrationDirectory {
  readonly findById: (hostId: string) => HostDirectoryEntry | null;
  readonly snapshot?: () => readonly HostDirectoryEntry[];
  readonly onChange?: (
    listener: (entries: readonly HostDirectoryEntry[]) => void,
  ) => { readonly dispose: () => void };
}

export interface HostRegistrationSnapshot {
  readonly signature: string | null;
  readonly epoch: number;
}

let nextHostRegistrationEpoch = 0;
const hostRegistrations = new Map<string, HostRegistrationSnapshot>();
const hostRegistrationListeners = new Map<string, Set<() => void>>();
const observedDirectories = new WeakMap<object, Set<string>>();

export function hostRegistrationSignature(
  entry: HostRegistrationFields | null | undefined,
): string | null {
  if (entry === null || entry === undefined) return null;
  return JSON.stringify([
    entry.websocketUrl,
    entry.version ?? null,
    entry.transportDialability,
    "publicKey" in entry ? (entry.publicKey ?? null) : null,
    "pqPublicKey" in entry ? (entry.pqPublicKey ?? null) : null,
  ]);
}

function recordHostRegistrationInPlace(
  hostId: string,
  entry: HostRegistrationFields | null | undefined,
): HostRegistrationSnapshot {
  const signature = hostRegistrationSignature(entry);
  const current = hostRegistrations.get(hostId);
  if (current === undefined) {
    if (signature === null) return { signature: null, epoch: 0 };
    const created: HostRegistrationSnapshot = {
      signature,
      epoch: ++nextHostRegistrationEpoch,
    };
    hostRegistrations.set(hostId, created);
    return created;
  }
  if (current.signature === signature) return current;
  const updated: HostRegistrationSnapshot = {
    signature,
    epoch: ++nextHostRegistrationEpoch,
  };
  hostRegistrations.set(hostId, updated);
  return updated;
}

function notifyHostRegistrationListeners(hostId: string): void {
  const listeners = hostRegistrationListeners.get(hostId);
  if (listeners === undefined) return;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** Records a host's registration and advances its monotonic epoch on every change. */
export function observeHostRegistration(
  hostId: string,
  entry: HostRegistrationFields | null | undefined,
): HostRegistrationSnapshot {
  const before = hostRegistrations.get(hostId)?.epoch ?? 0;
  const next = recordHostRegistrationInPlace(hostId, entry);
  if (next.epoch !== before) {
    notifyHostRegistrationListeners(hostId);
  }
  return next;
}

export function readHostRegistrationEpoch(hostId: string): number {
  return hostRegistrations.get(hostId)?.epoch ?? 0;
}

export function subscribeHostRegistration(
  hostId: string,
  listener: () => void,
): () => void {
  let listeners = hostRegistrationListeners.get(hostId);
  if (listeners === undefined) {
    listeners = new Set();
    hostRegistrationListeners.set(hostId, listeners);
  }
  listeners.add(listener);
  return () => {
    const current = hostRegistrationListeners.get(hostId);
    if (current === undefined) return;
    current.delete(listener);
    if (current.size === 0) {
      hostRegistrationListeners.delete(hostId);
    }
  };
}

/** Hooks into a directory's synchronous emissions once per directory instance. */
export function observeHostDirectory(
  directory: HostRegistrationDirectory | null,
): void {
  if (directory === null || observedDirectories.has(directory)) return;
  const knownHostIds = new Set<string>();
  observedDirectories.set(directory, knownHostIds);
  const syncEntries = (entries: readonly HostDirectoryEntry[]): void => {
    const present = new Set<string>();
    for (const entry of entries) {
      present.add(entry.hostId);
      knownHostIds.add(entry.hostId);
      observeHostRegistration(entry.hostId, entry);
    }
    for (const hostId of [...knownHostIds]) {
      if (present.has(hostId)) continue;
      const found = directory.findById(hostId);
      observeHostRegistration(hostId, found);
      if (found === null) knownHostIds.delete(hostId);
    }
  };
  if (typeof directory.snapshot === "function") {
    syncEntries(directory.snapshot());
  }
  if (typeof directory.onChange === "function") {
    directory.onChange((entries) => {
      syncEntries(entries);
    });
  }
}

export function useHostRegistrationEpoch(
  hostId: string | null,
  directory: HostRegistrationDirectory | null,
  observedEntry: HostRegistrationFields | null,
): number {
  const effectiveEntry =
    observedEntry ??
    (hostId !== null &&
    directory !== null &&
    typeof directory.onChange !== "function"
      ? (directory.findById(hostId) ?? null)
      : null);
  useLayoutEffect(() => {
    observeHostDirectory(directory);
  }, [directory]);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (hostId === null) return () => undefined;
      observeHostDirectory(directory);
      return subscribeHostRegistration(hostId, listener);
    },
    [directory, hostId],
  );
  const getSnapshot = useCallback(() => {
    if (hostId === null) return 0;
    return recordHostRegistrationInPlace(hostId, effectiveEntry).epoch;
  }, [effectiveEntry, hostId]);
  const epoch = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const notifiedEpochRef = useRef(epoch);
  useLayoutEffect(() => {
    if (hostId === null || notifiedEpochRef.current === epoch) return;
    notifiedEpochRef.current = epoch;
    notifyHostRegistrationListeners(hostId);
  }, [epoch, hostId]);
  return epoch;
}

let sequence = 0;
export const nextListRead = () => ++sequence;
export const sandboxListReadBoundary = () => sequence;

// A null proof marks an outage. A negative boundary precedes any outage.
type Guard = {
  since: number;
  proof: WeakSet<object> | null;
  report?: SandboxSummary;
  stamp?: number;
};
export const useSetupAfter = create(() => new Map<string, Guard>());

/** Only the latest admitted list can supply a guest report for this wake. */
export function recordSetupRead(rows: readonly SandboxSummary[], seq: number) {
  const next = new Map(useSetupAfter.getState());
  for (const [host, guard] of next) {
    const listed = rows.some((r) => r.hostId === host);
    if (!listed && seq > guard.since) next.delete(host);
  }
  for (const row of rows) {
    const { hostId, guestConfigured } = row;
    const old = next.get(hostId);
    const guard: Guard = old ?? { since: -1, proof: new WeakSet() };
    if (seq <= guard.since || !guard.proof) continue;
    const ready = needsSetup(row) && guestConfigured && row.phase === "ready";
    if (ready && admitted(row)) continue;
    const report = ready || guestConfigured === false ? row : undefined;
    next.set(hostId, { ...guard, report, stamp: ready ? seq : undefined });
  }
  useSetupAfter.setState(next, true);
}

export const setupFor = (host: string) => useSetupAfter.getState().get(host);
export const needsSetup = (row: SandboxSummary) =>
  row.state === "awake" && !row.frozen;

const key = (r: SandboxSummary | undefined) =>
  r && JSON.stringify([r.id, r.lastTransitionAt, r.guestConfigured, r.phase]);
export const admitted = (r: SandboxSummary) =>
  key(setupFor(r.hostId)?.report) === key(r);

export function useSandboxSetupHeld(
  row: SandboxSummary | null | undefined,
  list: { isError: boolean; data?: object | null } | null,
  stage: StagedSandbox | null,
): "held" | "recovered" | null {
  const guard = useSetupAfter((state) =>
    state.get(stage?.createdHostId ?? row?.hostId ?? ""),
  );
  if (!guard) return null;
  const held = list?.isError || !row || !admitted(row);
  if (!stage) return held ? "held" : null;
  if (stage.failure?.kind !== "settings" || guard.proof?.has(stage.failure))
    return null;
  if (held || row.hostId !== stage.createdHostId) return "held";
  return recovery(row, guard);
}

function recovery(row: SandboxSummary, guard: Guard) {
  if (!needsSetup(row) || row.guestConfigured === null) return "held";
  return row.guestConfigured && guard.since >= 0 ? "recovered" : null;
}
