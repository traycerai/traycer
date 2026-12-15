import { useSyncExternalStore } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Shared client-side coordination state for a secret grant request across all
 * mounted surfaces (Needs you drawer, Activity, Notification center, Mobile
 * sheet). Keyed by `(userId, requestId)` with an optional verified
 * `environmentId` fence so:
 *
 *  - competing controls across views disable together while a write is in
 *    flight;
 *  - a network drop / timeout marks the request `deliveryUncertain` everywhere,
 *    switching views to status-first `Check status` recovery rather than
 *    allowing blind re-submission;
 *  - once a canonical read or resolution confirms a terminal status, every
 *    surface stops offering actions immediately and late pending events cannot
 *    reopen it;
 *  - switching accounts or signing out isolates state per `userId` and clears
 *    signed-out entries so privileged metadata never crosses identities.
 *
 * Never stores secret values, headers, or bearer tokens.
 */

export interface SecretRequestTerminalOutcome {
  readonly status: string;
  readonly resolutionKind: string | null;
  readonly secretName: string | null;
  readonly linkedAccessMode: string | null;
  readonly linkedPatterns: readonly string[] | null;
  readonly decidedBy: string | null;
  readonly settledAt: number;
}

export interface SecretRequestSharedEntry {
  readonly environmentId: string | null;
  readonly inFlight: boolean;
  readonly activeAction: string | null;
  readonly terminal: SecretRequestTerminalOutcome | null;
  readonly deliveryUncertain: boolean;
  readonly uncertainSubject: string | null;
}

const IDLE_SHARED_ENTRY: SecretRequestSharedEntry = {
  environmentId: null,
  inFlight: false,
  activeAction: null,
  terminal: null,
  deliveryUncertain: false,
  uncertainSubject: null,
};

const entriesByAccount = new Map<
  string,
  Map<string, SecretRequestSharedEntry>
>();
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function matchesEnvironmentFence(
  storedEnvironmentId: string | null,
  environmentId: string | null,
): boolean {
  if (storedEnvironmentId === null || environmentId === null) {
    return true;
  }
  return storedEnvironmentId === environmentId;
}

function accountBucket(
  userId: string,
  create: boolean,
): Map<string, SecretRequestSharedEntry> | null {
  const existing = entriesByAccount.get(userId);
  if (existing !== undefined) return existing;
  if (!create) return null;
  const created = new Map<string, SecretRequestSharedEntry>();
  entriesByAccount.set(userId, created);
  return created;
}

export function readSecretRequestSharedState(
  userId: string | null,
  environmentId: string | null,
  requestId: string,
): SecretRequestSharedEntry {
  if (userId === null || requestId.length === 0) return IDLE_SHARED_ENTRY;
  const bucket = accountBucket(userId, false);
  const entry = bucket?.get(requestId);
  if (entry === undefined) return IDLE_SHARED_ENTRY;
  if (!matchesEnvironmentFence(entry.environmentId, environmentId)) {
    return IDLE_SHARED_ENTRY;
  }
  return entry;
}

function updateEntry(
  userId: string | null,
  environmentId: string | null,
  requestId: string,
  updater: (current: SecretRequestSharedEntry) => SecretRequestSharedEntry,
): void {
  if (userId === null || requestId.length === 0) return;
  const bucket = accountBucket(userId, true);
  if (bucket === null) return;
  const current = bucket.get(requestId) ?? IDLE_SHARED_ENTRY;
  if (!matchesEnvironmentFence(current.environmentId, environmentId)) {
    return;
  }
  const next = updater({
    ...current,
    environmentId: environmentId ?? current.environmentId,
  });
  bucket.set(requestId, next);
  notifyListeners();
}

export function beginSecretRequestInFlight(input: {
  readonly userId: string | null;
  readonly environmentId: string | null;
  readonly requestId: string;
  readonly action: string;
}): void {
  updateEntry(
    input.userId,
    input.environmentId,
    input.requestId,
    (current) => ({
      ...current,
      inFlight: true,
      activeAction: input.action,
    }),
  );
}

export function endSecretRequestInFlight(input: {
  readonly userId: string | null;
  readonly environmentId: string | null;
  readonly requestId: string;
}): void {
  updateEntry(
    input.userId,
    input.environmentId,
    input.requestId,
    (current) => ({
      ...current,
      inFlight: false,
      activeAction: null,
    }),
  );
}

export function recordSecretRequestUncertain(input: {
  readonly userId: string | null;
  readonly environmentId: string | null;
  readonly requestId: string;
  readonly subject: string | null;
}): void {
  updateEntry(
    input.userId,
    input.environmentId,
    input.requestId,
    (current) => ({
      ...current,
      inFlight: false,
      activeAction: null,
      deliveryUncertain: current.terminal === null,
      uncertainSubject:
        current.terminal === null ? input.subject : current.uncertainSubject,
    }),
  );
}

export function clearSecretRequestUncertain(input: {
  readonly userId: string | null;
  readonly environmentId: string | null;
  readonly requestId: string;
}): void {
  updateEntry(
    input.userId,
    input.environmentId,
    input.requestId,
    (current) => ({
      ...current,
      inFlight: false,
      activeAction: null,
      deliveryUncertain: false,
      uncertainSubject: null,
    }),
  );
}

/**
 * A later canonical read fills fields an earlier settle left unknown but never
 * erases one it already named, and the first settle time stays the card's.
 */
function mergeTerminalOutcome(
  previous: SecretRequestTerminalOutcome | null,
  next: SecretRequestTerminalOutcome,
): SecretRequestTerminalOutcome {
  if (previous === null) return next;
  return {
    status: next.status,
    resolutionKind: next.resolutionKind ?? previous.resolutionKind,
    secretName: next.secretName ?? previous.secretName,
    linkedAccessMode: next.linkedAccessMode ?? previous.linkedAccessMode,
    linkedPatterns: next.linkedPatterns ?? previous.linkedPatterns,
    decidedBy: next.decidedBy ?? previous.decidedBy,
    settledAt: previous.settledAt,
  };
}

export function recordSecretRequestTerminal(input: {
  readonly userId: string | null;
  readonly environmentId: string | null;
  readonly requestId: string;
  readonly status: string;
  readonly resolutionKind: string | null;
  readonly secretName: string | null;
  readonly linkedAccessMode: string | null;
  readonly linkedPatterns: readonly string[] | null;
  readonly decidedBy: string | null;
  readonly settledAt: number;
}): void {
  const outcome: SecretRequestTerminalOutcome = {
    status: input.status,
    resolutionKind: input.resolutionKind,
    secretName: input.secretName,
    linkedAccessMode: input.linkedAccessMode,
    linkedPatterns: input.linkedPatterns,
    decidedBy: input.decidedBy,
    settledAt: input.settledAt,
  };
  updateEntry(
    input.userId,
    input.environmentId,
    input.requestId,
    (current) => ({
      ...current,
      inFlight: false,
      activeAction: null,
      deliveryUncertain: false,
      uncertainSubject: null,
      terminal: mergeTerminalOutcome(current.terminal, outcome),
    }),
  );
}

/** Test and sign-out reset helper so no shared request state leaks across runs. */
export function resetSecretRequestSharedState(): void {
  if (entriesByAccount.size === 0) return;
  entriesByAccount.clear();
  notifyListeners();
}

export function useSecretRequestSharedState(
  environmentId: string | null,
  requestId: string,
): SecretRequestSharedEntry {
  const userId = useAuthStore((state) =>
    state.status === "signed-in"
      ? (state.contextMetadata?.userId ?? "__signed-in__")
      : null,
  );
  return useSyncExternalStore(
    subscribe,
    () => readSecretRequestSharedState(userId, environmentId, requestId),
    () => IDLE_SHARED_ENTRY,
  );
}
