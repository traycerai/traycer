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
  parseReturnedSandbox,
  returnedSandboxToJson,
  sameStoredReturnedSandbox,
  type StoredReturnedSandbox,
} from "@/lib/sandboxes/returned-sandbox";
import {
  desktopUndeliveredSends,
  readUndeliveredSend,
  readUndeliveredSendAt,
  writeUndeliveredSends,
} from "@/lib/persist/undelivered-sends-port";
import {
  dispatchRetryHolds,
  stageRetryHolds,
  UNDELIVERED_SEND_TOMBSTONE,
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

export interface PendingDispatchRetryRequest {
  readonly id: string;
  readonly userId: string | null;
  readonly chatId: string;
  readonly hostId: string;
}

const RETRY_REGISTER_PREFIX = "retry-request:";
const TERMINAL_REQUEST_PREFIX = "terminal-request:";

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
  owns: (id: string) => boolean,
): StateStorage<void> {
  // The desktop keeps these records in main, where each is a compare-and-set.
  const desktop = desktopUndeliveredSends();
  const storage = desktop
    ? createDesktopRecordMapStorage(field, extraWrites, owns)
    : createRecordMapStorage(field, owns);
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
  return createPendingRetryStorage(
    "bySurface",
    retryFor,
    () => [],
    (id) => !id.startsWith(TERMINAL_REQUEST_PREFIX),
  );
}

/**
 * Pending claims keep their mailbox separate from receipt/progress writes too.
 * On the desktop main keeps the newest `deliveredKept` delivered sends of the
 * live store, so two windows never trim different sets.
 */
export function createPendingSendStorage(
  deliveredKept: number,
): StateStorage<void> {
  return createPendingRetryStorage(
    "sends",
    dispatchRetryHolds,
    (name) => [{ kind: "cap-delivered", name, keep: deliveredKept }],
    () => true,
  );
}

/** No writer of a Retry request can replace an immutable claim or resurrect a receipt. */
export function requestPendingDispatchRetry(input: {
  readonly id: string;
  readonly userId: string | null;
  readonly chatId: string;
  readonly hostId: string;
}): string | null {
  const name = persistKey(STORE_KEYS.pendingSandboxSend);
  const recordKey = recordMapStorageKey(name, input.id);
  const request: PendingDispatchRetryRequest = { ...input, id: uuidv4() };
  const key = recordMapStorageKey(name, `${RETRY_REGISTER_PREFIX}${input.id}`);
  if (desktopUndeliveredSends()) {
    return writeRetryRequest(
      {
        kind: "put-retry",
        key,
        value: JSON.stringify(request),
        guard: { kind: "dispatch", sendKey: recordKey },
      },
      request.id,
    );
  }
  try {
    const before: unknown = parse(localStorage.getItem(recordKey));
    if (!record(before) || !dispatchRetryHolds(before, request)) return null;
    localStorage.setItem(key, JSON.stringify(request));
    const saved: unknown = parse(localStorage.getItem(key));
    const after: unknown = parse(localStorage.getItem(recordKey));
    return record(saved) &&
      saved.id === request.id &&
      record(after) &&
      dispatchRetryHolds(after, request)
      ? request.id
      : null;
  } catch {
    return null;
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

/**
 * One account's saved terminal request on one draft or task tab (`anchor`: a
 * draft's id, or the tab's surface key). It sits in the staged map's
 * namespace, but the map never holds it: only these functions write it, one
 * record at a time, against the value they read.
 */
function terminalRequestKey(userId: string, anchor: string): string {
  return recordMapStorageKey(
    persistKey(STORE_KEYS.stagedSandboxSend),
    `${TERMINAL_REQUEST_PREFIX}${userId}:${anchor}`,
  );
}

/** The create a repeated Open terminal on `anchor` sends again, if `userId` saved one. */
export function readTerminalRequest(
  userId: string | null,
  anchor: string,
): StoredReturnedSandbox | null {
  if (userId === null) return null;
  try {
    const key = terminalRequestKey(userId, anchor);
    const saved = parseReturnedSandbox(
      parse(
        desktopUndeliveredSends()
          ? readUndeliveredSend(key)
          : localStorage.getItem(key),
      ),
    );
    return saved?.userId === userId &&
      saved.clientRequestId !== null &&
      saved.target.kind === "new"
      ? saved
      : null;
  } catch {
    return null;
  }
}

/**
 * Replaces `userId`'s saved request on `anchor` with `next` (`null` removes
 * it) only while it still holds `expected`: main's compare-and-set on the
 * desktop, under a lock no other window holds at once on the web. Resolves
 * whether storage now holds `next`. Without Web Locks nothing is saved.
 */
export async function swapTerminalRequest(
  userId: string,
  anchor: string,
  expected: StoredReturnedSandbox | null,
  next: StoredReturnedSandbox | null,
): Promise<boolean> {
  const key = terminalRequestKey(userId, anchor);
  const value =
    next === null
      ? UNDELIVERED_SEND_TOMBSTONE
      : JSON.stringify(returnedSandboxToJson(next));
  const holdsExpected = (raw: string | null): boolean =>
    sameStoredReturnedSandbox(parseReturnedSandbox(parse(raw)), expected);
  try {
    if (desktopUndeliveredSends()) {
      const saved = readUndeliveredSendAt(key);
      if (!holdsExpected(saved.value)) return false;
      const result = writeUndeliveredSends(
        [{ kind: "put", key, value, expected: saved.value }],
        saved.revision,
      );
      return (
        result.kind === "written" &&
        (result.outcomes[0] === "written" || result.outcomes[0] === "unchanged")
      );
    }
    const navigatorWithLocks: { readonly locks?: LockManager } = navigator;
    const locks = navigatorWithLocks.locks;
    if (locks === undefined) return false;
    return await locks.request(`traycer:${key}`, () => {
      if (!holdsExpected(localStorage.getItem(key))) return false;
      localStorage.setItem(key, value);
      return localStorage.getItem(key) === value;
    });
  } catch {
    return false;
  }
}
