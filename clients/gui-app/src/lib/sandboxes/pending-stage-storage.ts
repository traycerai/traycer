import type { StateStorage } from "zustand/middleware";
import { v4 as uuidv4 } from "uuid";
import {
  recordMapStorageKey,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import { createRecordMapStorage } from "@/lib/persist/record-map-storage";
import { createDesktopRecordMapStorage } from "@/lib/persist/desktop-record-map-storage";
import {
  desktopUndeliveredSends,
  readUndeliveredSend,
  readUndeliveredSendAt,
  writeUndeliveredSends,
} from "@/lib/persist/undelivered-sends-port";
import {
  dispatchRetryHolds,
  stageRetryHolds,
  type UndeliveredSendStoreName,
  type UndeliveredSendWrite,
} from "@traycer-clients/shared/undelivered-sends-operations";

import type { PendingStageRetryAction } from "./pending-sandbox-send-transition";

export interface PendingStageRetryRequest {
  readonly action?: PendingStageRetryAction;
  readonly id: string;
  readonly userId: string | null;
  readonly clientRequestId: string | null;
}

/** Only named wake evidence or an exact resting offer can cross windows. */
export interface PendingRetryAcceptance {
  readonly sandboxId: string;
  readonly environmentId: string | null;
  readonly operationId: string | null;
  readonly resting: "stopped" | "suspended" | null;
  readonly lastTransitionAt: number;
  readonly deadline: number;
  readonly allowance: number;
}

export interface PendingDispatchRetryRequest {
  readonly accepted?: PendingRetryAcceptance;
  readonly id: string;
  readonly userId: string | null;
  readonly chatId: string;
  readonly hostId: string;
}

const RETRY_REGISTER_PREFIX = "retry-request:";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parse(value: string | null): unknown {
  return value === null ? null : JSON.parse(value);
}

function retryFor(stage: Record<string, unknown>, value: unknown): boolean {
  return record(value) && value.clientRequestId === stage.clientRequestId;
}

function normalizeSavedStage(
  stage: Record<string, unknown>,
): Record<string, unknown> {
  const { failure } = stage;
  return record(failure) && failure.kind === "agent-not-offered"
    ? { ...stage, failure: { kind: "no-provider" } }
    : stage;
}

/**
 * Retry is a mailbox, not permission to mutate the owner's stage. Its separate
 * record survives stale stage writes and never overwrites creation progress.
 * Hydration presents it as part of that stage; an acknowledgement belongs to
 * the owning stage and cannot erase a later mailbox request.
 */
function createPendingRetryStorage(
  field: "bySurface" | "sends",
  matches: (item: Record<string, unknown>, retry: unknown) => boolean,
  extraWrites: (
    name: UndeliveredSendStoreName,
  ) => readonly UndeliveredSendWrite[],
): StateStorage<void> {
  // The desktop keeps these records in main, where each is a compare-and-set.
  const desktop = desktopUndeliveredSends();
  const storage = desktop
    ? createDesktopRecordMapStorage(field, extraWrites)
    : createRecordMapStorage(field);
  const read = (key: string): string | null =>
    desktop ? readUndeliveredSend(key) : localStorage.getItem(key);
  return {
    getItem: (name) => {
      const snapshot: unknown = parse(storage.getItem(name));
      if (
        !record(snapshot) ||
        !record(snapshot.state) ||
        !record(snapshot.state[field])
      )
        return null;
      const stages: Record<string, unknown> = {};
      const records = snapshot.state[field];
      for (const [key, stored] of Object.entries(records)) {
        if (key.startsWith(RETRY_REGISTER_PREFIX) || !record(stored)) continue;
        let stage = stored;
        if (field === "bySurface") stage = normalizeSavedStage(stored);
        else if (record(stored.stopStage))
          stage = {
            ...stored,
            stopStage: normalizeSavedStage(stored.stopStage),
          };
        const retry = records[`${RETRY_REGISTER_PREFIX}${key}`];
        stages[key] = matches(stage, retry)
          ? { ...stage, retryRequest: retry }
          : stage;
      }
      return JSON.stringify({
        ...snapshot,
        state: { ...snapshot.state, [field]: stages },
      });
    },
    setItem: (name, value) => {
      const snapshot: unknown = parse(value);
      if (
        !record(snapshot) ||
        !record(snapshot.state) ||
        !record(snapshot.state[field])
      )
        return;
      const records: Record<string, unknown> = {};
      for (const [key, stage] of Object.entries(snapshot.state[field])) {
        if (!record(stage)) continue;
        const { retryRequest: _request, ...progress } = stage;
        records[key] = progress;
        const registerId = `${RETRY_REGISTER_PREFIX}${key}`;
        const retry: unknown = parse(
          read(recordMapStorageKey(name, registerId)),
        );
        if (matches(stage, retry)) records[registerId] = retry;
      }
      storage.setItem(
        name,
        JSON.stringify({
          ...snapshot,
          state: { ...snapshot.state, [field]: records },
        }),
      );
    },
    removeItem: (name) => storage.removeItem(name),
  };
}

export function createPendingStageStorage(): StateStorage<void> {
  return createPendingRetryStorage("bySurface", retryFor, () => []);
}

/**
 * Pending claims keep their mailbox separate from receipt/progress writes too.
 * On the desktop main keeps the newest `deliveredKept` delivered sends of the
 * live store, so two windows never trim different sets.
 */
export function createPendingSendStorage(
  deliveredKept: number,
): StateStorage<void> {
  return createPendingRetryStorage("sends", dispatchRetryHolds, (name) => [
    { kind: "cap-delivered", name, keep: deliveredKept },
  ]);
}

function dispatchMailbox(id: string): string {
  return recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    RETRY_REGISTER_PREFIX + id,
  );
}

// Web Storage lacks compare-and-set. Each UUID has its own one-bit witness
// so retiring a previous acceptance never rewrites a newer request.
function witness(id: string): string {
  return persistKey(STORE_KEYS.pendingSandboxSend) + ":active-retry:" + id;
}

export function dispatchRetryAccepted(id: string, retryId: string): boolean {
  try {
    const key = dispatchMailbox(id);
    const desktop = desktopUndeliveredSends();
    const request: unknown = parse(
      desktop ? readUndeliveredSend(key) : localStorage.getItem(key),
    );
    return (
      record(request) &&
      request.id === retryId &&
      record(request.accepted) &&
      localStorage.getItem(witness(retryId)) === "1"
    );
  } catch {
    return false;
  }
}

// Retire independently of the main journal. Its last saved bytes may
// still carry the original acceptance after a failed write or recovery.
export function retireRetryWitness(id: string): void {
  try {
    localStorage.removeItem(witness(id));
  } catch {
    /* Reads without storage already refuse issue. */
  }
}

/** Keep the UUID for acknowledgement, but remove its authority. Desktop
 * compares the exact prior value and clear revision in the owning process. */
export function revokeDispatchRetry(id: string, retryId: string): void {
  try {
    retireRetryWitness(retryId);
    if (!desktopUndeliveredSends()) return;
    const key = dispatchMailbox(id);
    const { value, revision } = readUndeliveredSendAt(key);
    const prior: unknown = parse(value);
    if (!record(prior) || prior.id !== retryId || !record(prior.accepted))
      return;
    const { accepted: _accepted, ...held } = prior;
    writeUndeliveredSends(
      [{ kind: "put", key, expected: value, value: JSON.stringify(held) }],
      revision,
    );
  } catch {
    // Local authority is already retired. No failed write may trigger a retry.
  }
}

function retirePreviousRetry(prior: unknown, id: string): void {
  if (record(prior) && typeof prior.id === "string" && prior.id !== id)
    retireRetryWitness(prior.id);
}

/** No writer of a Retry request can replace an immutable claim or resurrect a receipt. */
export function requestPendingDispatchRetry(
  input: {
    readonly id: string;
    readonly userId: string | null;
    readonly chatId: string;
    readonly hostId: string;
  },
  beforePublish:
    | ((
        request: PendingDispatchRetryRequest,
      ) => PendingDispatchRetryRequest | null)
    | null,
): string | null {
  const name = persistKey(STORE_KEYS.pendingSandboxSend);
  const recordKey = recordMapStorageKey(name, input.id);
  const allocated: PendingDispatchRetryRequest = { ...input, id: uuidv4() };
  const request = beforePublish ? beforePublish(allocated) : allocated;
  if (request === null) return null;
  const key = recordMapStorageKey(name, `${RETRY_REGISTER_PREFIX}${input.id}`);
  let published = false;
  let prior: unknown;
  try {
    const desktop = desktopUndeliveredSends();
    const expectedRetry = desktop
      ? readUndeliveredSend(key)
      : localStorage.getItem(key);
    prior = parse(expectedRetry);
    if (request.accepted) localStorage.setItem(witness(request.id), "1");
    if (desktop) {
      const written = writeRetryRequest(
        {
          kind: "put-retry",
          key,
          value: JSON.stringify(request),
          guard: { kind: "dispatch", sendKey: recordKey, expectedRetry },
        },
        request.id,
      );
      published = written !== null;
      return written;
    }
    const before: unknown = parse(localStorage.getItem(recordKey));
    if (!record(before) || !dispatchRetryHolds(before, request)) return null;
    localStorage.setItem(key, JSON.stringify(request));
    const saved: unknown = parse(localStorage.getItem(key));
    const after: unknown = parse(localStorage.getItem(recordKey));
    published =
      record(saved) &&
      saved.id === request.id &&
      record(after) &&
      dispatchRetryHolds(after, request);
    return published ? request.id : null;
  } catch {
    return null;
  } finally {
    if (!published) retireRetryWitness(request.id);
    else retirePreviousRetry(prior, request.id);
  }
}

/** A same-account UI request writes no stage progress and performs no host work. */
export function requestPendingStageRetry(input: {
  readonly name: string;
  readonly surfaceKey: string;
  readonly userId: string | null;
  readonly clientRequestId: string | null;
  readonly sendId: string;
  readonly action: PendingStageRetryAction;
}): string | null {
  const { name, surfaceKey, userId, clientRequestId, sendId } = input;
  if (desktopUndeliveredSends()) {
    const id = uuidv4();
    return writeRetryRequest(
      {
        kind: "put-retry",
        key: recordMapStorageKey(name, `${RETRY_REGISTER_PREFIX}${surfaceKey}`),
        value: JSON.stringify({
          id,
          action: input.action,
          userId,
          clientRequestId,
        } satisfies PendingStageRetryRequest),
        guard: {
          kind: "stage",
          sendKey: recordMapStorageKey(
            persistKey(STORE_KEYS.pendingSandboxSend),
            sendId,
          ),
          stageKey: recordMapStorageKey(name, surfaceKey),
          userId,
          clientRequestId,
        },
      },
      id,
    );
  }
  try {
    const send: unknown = parse(
      localStorage.getItem(
        recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), sendId),
      ),
    );
    const stage: unknown = parse(
      localStorage.getItem(recordMapStorageKey(name, surfaceKey)),
    );
    const request = {
      id: uuidv4(),
      action: input.action,
      userId,
      clientRequestId,
    } satisfies PendingStageRetryRequest;
    if (
      !record(send) ||
      !record(stage) ||
      !stageRetryHolds(send, stage, userId, clientRequestId, request)
    )
      return null;
    const key = recordMapStorageKey(
      name,
      `${RETRY_REGISTER_PREFIX}${surfaceKey}`,
    );
    localStorage.setItem(key, JSON.stringify(request));
    return request.id;
  } catch {
    return null;
  }
}

/**
 * The desktop's mailbox write: main writes it only while the request it
 * names still holds, in the same step that checks it. A request is for a
 * record that exists now, so it takes the live clear revision: a clear in
 * between removed that record, and the guard refuses it.
 */
function writeRetryRequest(
  write: Extract<UndeliveredSendWrite, { kind: "put-retry" }>,
  id: string,
): string | null {
  try {
    const { revision } = readUndeliveredSendAt(write.guard.sendKey);
    const result = writeUndeliveredSends([write], revision);
    return result.kind === "written" && result.outcomes[0] === "written"
      ? id
      : null;
  } catch {
    return null;
  }
}
