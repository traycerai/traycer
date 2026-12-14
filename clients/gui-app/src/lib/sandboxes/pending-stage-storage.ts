import { PENDING_SEND_SURFACE_PREFIX } from "@traycer-clients/shared/sandboxes/pending-sandbox-recovery-id";
import type { PersistOptions, StateStorage } from "zustand/middleware";
import { toast } from "sonner";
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
import {
  SANDBOX_DRAFT_COPY_HINT,
  SANDBOX_DRAFT_SAVE_FAILED,
} from "./sandbox-strings";

/** A later press can finish a scan that lacked space for migration, or
 * reach main after a temporary outage. Both stores hydrate synchronously. */
export function sandboxStorageReady(persist: {
  hasHydrated(): boolean;
  rehydrate(): void | Promise<void>;
}): boolean {
  if (!persist.hasHydrated()) void persist.rehydrate();
  return persist.hasHydrated();
}

export function notifySandboxDraftSaveFailed(): void {
  toast.error(SANDBOX_DRAFT_SAVE_FAILED, {
    description: SANDBOX_DRAFT_COPY_HINT,
  });
}

/** Use the draft store's real persistence boundary, including device-only
 * drafts and the removal of image nodes that are still being prepared. */
export function saveSandboxDraft<T, S>(
  state: T,
  persist: { getOptions(): Partial<PersistOptions<T, S>> } | undefined,
  draft:
    | { readonly landingDraftId: string }
    | { readonly epicId: string }
    | { readonly chatKey: string },
  action: "press" | "return",
): boolean {
  if (desktopUndeliveredSends()) return true;
  try {
    // Zustand omits persist when access to the storage getter itself fails.
    const { name, storage, version, partialize } = persist?.getOptions() ?? {};
    if (name && storage && partialize) {
      const projected = partialize(state);
      storage.setItem(name, { state: projected, version });
      const stored = storage.getItem(name);
      if (stored && !(stored instanceof Promise)) {
        const row = (snapshot: unknown): unknown => {
          if (!record(snapshot)) return null;
          if ("chatKey" in draft)
            return record(snapshot.drafts)
              ? snapshot.drafts[draft.chatKey]
              : null;
          if ("epicId" in draft)
            return record(snapshot.draftPatchesByEpicId)
              ? snapshot.draftPatchesByEpicId[draft.epicId]
              : null;
          return Array.isArray(snapshot.drafts)
            ? snapshot.drafts.find(
                (item: unknown) =>
                  record(item) && item.id === draft.landingDraftId,
              )
            : null;
        };
        const expected = row(projected);
        if (
          expected !== null &&
          expected !== undefined &&
          JSON.stringify(row(stored.state)) === JSON.stringify(expected)
        )
          return true;
      }
    }
  } catch {
    // The draft is still in the editor.
  }
  if (action === "press") notifySandboxDraftSaveFailed();
  return false;
}

export interface PendingStageRetryRequest {
  readonly action?: PendingStageRetryAction;
  readonly id: string;
  readonly userId: string | null;
  readonly clientRequestId: string | null;
}

export interface PendingDispatchRetryRequest {
  /** A check belongs to a specific lost wake and can never retry delivery. */
  readonly checkWakeAt?: number;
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
  return (
    record(value) &&
    value.clientRequestId === stage.clientRequestId &&
    value.action !== "keep-waiting"
  );
}

function normalizeSavedStage(
  saved: Record<string, unknown>,
): Record<string, unknown> {
  // Only a live host report says Applying. A saved step may predate that
  // rule, when a ready row alone wrote it.
  const stage = saved.step === "applying" ? { ...saved, step: "woken" } : saved;
  const { failure } = stage;
  if (record(failure) && failure.kind === "timed-out")
    return { ...stage, failure: null };
  return record(failure) && failure.kind === "agent-not-offered"
    ? { ...stage, failure: { kind: "no-provider" } }
    : stage;
}

/** Main checks both a marked send and its stage against the stored bytes.
 * Only legacy records can be upgraded as part of a read. */
function hydratedRecord(
  field: "bySurface" | "sends",
  key: string,
  stored: Record<string, unknown>,
  read: (key: string) => string | null,
): Record<string, unknown> {
  if (field === "sends") {
    if (Object.hasOwn(stored, "landingSource") || !record(stored.stopStage))
      return stored;
    return { ...stored, stopStage: normalizeSavedStage(stored.stopStage) };
  }
  const normalized = normalizeSavedStage(stored);
  if (normalized === stored || !key.startsWith(PENDING_SEND_SURFACE_PREFIX))
    return normalized;
  const sendKey = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    key.slice(PENDING_SEND_SURFACE_PREFIX.length),
  );
  const send = parse(read(sendKey));
  return record(send) && Object.hasOwn(send, "landingSource")
    ? stored
    : normalized;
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
        const stage = hydratedRecord(field, key, stored, read);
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
        if (field === "bySurface" && stage.composerSurfaceKey !== undefined)
          continue;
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

function deliveredToOwner(value: unknown, userId: string | null): boolean {
  return record(value) && value.userId === userId && record(value.delivery);
}

/** No writer of a Retry request can replace an immutable claim or resurrect a receipt. */
export function requestPendingDispatchRetry(
  input: PendingDispatchRetryRequest,
): string | null {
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
    if (record(after) && after.retryHandledId === request.id) return request.id;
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
    const sendKey = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      sendId,
    );
    const send: unknown = parse(localStorage.getItem(sendKey));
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
    if (localStorage.getItem(key) === JSON.stringify(request))
      return request.id;
    // The owner can retire this mailbox as soon as it records the retry.
    const after = parse(
      localStorage.getItem(recordMapStorageKey(name, surfaceKey)),
    );
    if (record(after))
      return after.retryHandledId === request.id ? request.id : null;
    // Delivery can retire the stage as well as the mailbox before this read.
    const delivered = parse(localStorage.getItem(sendKey));
    return deliveredToOwner(delivered, userId) ? request.id : null;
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
