import { hostChange } from "@/lib/sandboxes/sandbox-delivery-timing";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { create } from "zustand";
import {
  noteSandboxListReadStarted as nextListRead,
  sandboxListReadBoundary,
} from "./record-answered-destroy-state";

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

const noRegistration: HostRegistrationSnapshot = { signature: null, epoch: 0 };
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

function registrationFor(
  current: HostRegistrationSnapshot,
  entry: HostRegistrationFields | null | undefined,
): HostRegistrationSnapshot {
  const signature = hostRegistrationSignature(entry);
  return signature === current.signature
    ? current
    : { signature, epoch: current.epoch + 1 };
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
  const before = hostRegistrations.get(hostId) ?? noRegistration;
  const next = registrationFor(before, entry);
  if (next !== before) {
    hostRegistrations.set(hostId, next);
    hostChange(hostId, "registration", { registration: next.epoch });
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
  useLayoutEffect(() => {
    if (hostId === null) return;
    observeHostDirectory(directory);
    observeHostRegistration(
      hostId,
      directory === null ? observedEntry : directory.findById(hostId),
    );
  }, [directory, hostId, observedEntry]);
  const subscribe = useCallback(
    (listener: () => void) =>
      hostId === null
        ? () => undefined
        : subscribeHostRegistration(hostId, listener),
    [hostId],
  );
  // A subscriber can still have the previous render's entry during a
  // synchronous directory notification. Only read the published epoch here.
  const getSnapshot = useCallback(
    () =>
      hostId === null
        ? noRegistration
        : (hostRegistrations.get(hostId) ?? noRegistration),
    [hostId],
  );
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (hostId === null) return 0;
  // The initial read must use the same key that the layout effect will publish.
  // Otherwise subscribing starts a second settings request on the same host.
  const entry = directory === null ? observedEntry : directory.findById(hostId);
  return registrationFor(current, entry).epoch;
}

export { nextListRead, sandboxListReadBoundary };

// Concurrent reads for different accounts do not supersede one another.
// A change of the active account, including A → B → A, retires them all.
let latestReadByUser = new Map<string | null, number>();
let latestRowReadBySandbox = new Map<string, number>();

export function beginSandboxListRead(userId: string | null) {
  const sequence = nextListRead();
  const lifetime = latestReadByUser;
  lifetime.set(userId, sequence);
  return {
    sequence,
    sameLifetime: () => lifetime === latestReadByUser,
    current: () => latestReadByUser.get(userId) === sequence,
  };
}

/**
 * A one-row read shares the list's monotonic sequence counter and account
 * lifetime, superseding only older one-row reads of the same sandbox.
 */
export function beginSandboxRowRead(userId: string | null, sandboxId: string) {
  const sequence = nextListRead();
  const lifetime = latestReadByUser;
  const rows = latestRowReadBySandbox;
  const rowKey = `${userId ?? ""}\0${sandboxId}`;
  rows.set(rowKey, sequence);
  return {
    sequence,
    sameLifetime: () => lifetime === latestReadByUser,
    current: () =>
      lifetime === latestReadByUser && rows.get(rowKey) === sequence,
  };
}

export function captureSandboxSetupLifetime(): () => boolean {
  const lifetime = latestReadByUser;
  return () => lifetime === latestReadByUser;
}

export function resetSandboxSetupOwner(): void {
  latestReadByUser = new Map();
  latestRowReadBySandbox = new Map();
  newerRows.clear();
  lastSetupListSeq = -1;
  useSetupAfter.setState(new Map(), true);
}

// A null proof marks an outage. A negative boundary precedes any outage.
type Guard = {
  since: number;
  proof: WeakSet<object> | null;
  report?: SandboxSummary;
  stamp?: number;
};
export const useSetupAfter = create(() => new Map<string, Guard>());

// Only a row newer than the last successful list needs a separate boundary.
// Keep it even when the setup report didn't change, or the host was destroyed.
const newerRows = new Map<string, { row: SandboxSummary; sequence: number }>();
let lastSetupListSeq = -1;

function traceSetupRow(row: SandboxSummary): void {
  if (row.state === "awake")
    hostChange(row.hostId, "seen", {
      operationAt: row.operation?.at ?? null,
      frozen: !!row.frozen,
    });
  if (row.wakeOperationId)
    hostChange(row.hostId, "wakeOperation", { operation: row.wakeOperationId });
}

function applySetupRow(
  next: Map<string, Guard>,
  row: SandboxSummary,
  seq: number,
): boolean {
  const { hostId, guestConfigured } = row;
  traceSetupRow(row);
  const old = next.get(hostId);
  const guard: Guard = old ?? { since: -1, proof: new WeakSet() };
  if (seq <= guard.since || !guard.proof) return false;
  const ready = needsSetup(row) && guestConfigured && row.phase === "ready";
  if (ready && admitted(row)) return false;
  const report = ready || guestConfigured === false ? row : undefined;
  next.set(hostId, { ...guard, report, stamp: ready ? seq : undefined });
  if (ready) hostChange(hostId, "setupAccepted", { stamp: seq });
  else if (guard.stamp !== undefined)
    hostChange(hostId, "setupInvalidated", { stamp: guard.stamp });
  return true;
}

/** An older list still speaks for every host except those read more recently. */
export function recordSetupRead(rows: readonly SandboxSummary[], seq: number) {
  lastSetupListSeq = seq;
  for (const [host, read] of newerRows) {
    if (seq > read.sequence) newerRows.delete(host);
  }
  const next = new Map(useSetupAfter.getState());
  const listed = new Set(rows.map((row) => row.hostId));
  for (const [host, guard] of next) {
    // An omission is not a return observation. Keep the outage boundary
    // until the directory reopens it for a new read.
    if (
      !listed.has(host) &&
      !newerRows.has(host) &&
      guard.proof !== null &&
      seq > guard.since
    )
      next.delete(host);
  }
  for (const row of rows) {
    if (!newerRows.has(row.hostId)) applySetupRow(next, row, seq);
  }
  useSetupAfter.setState(next, true);
}

/** Only stores consuming whole answers need a combined view. The list
 * retains its original rows and dispatch time in the query cache. */
export function latestSandboxRows(
  rows: readonly SandboxSummary[],
): readonly SandboxSummary[] {
  if (newerRows.size === 0) return rows;
  return [
    ...rows.filter((row) => !newerRows.has(row.hostId)),
    ...Array.from(newerRows.values(), (read) => read.row),
  ];
}

/** One row can change its own host's admission only. */
export function recordSetupRowRead(row: SandboxSummary, seq: number): boolean {
  if (
    seq <= lastSetupListSeq ||
    seq <= (newerRows.get(row.hostId)?.sequence ?? -1)
  )
    return false;
  newerRows.set(row.hostId, { row, sequence: seq });
  const next = new Map(useSetupAfter.getState());
  if (row.state === "destroyed") {
    const guard = next.get(row.hostId);
    if (guard !== undefined && guard.proof !== null && seq > guard.since) {
      next.delete(row.hostId);
      useSetupAfter.setState(next, true);
    }
  } else if (applySetupRow(next, row, seq)) {
    useSetupAfter.setState(next, true);
  }
  return true;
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
  list: { isError: boolean } | null,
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
