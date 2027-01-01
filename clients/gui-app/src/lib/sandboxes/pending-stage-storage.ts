import type { StateStorage } from "zustand/middleware";
import { v4 as uuidv4 } from "uuid";
import type { StagedSandboxFailure } from "@/stores/composer/staged-sandbox-store";
import {
  accountContextSchema,
  type AccountContext,
} from "@traycer/protocol/common/schemas";
import {
  recordMapStorageKey,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist/keys";
import {
  createRecordMapStorage,
  keptInMemoryWhenFull,
} from "@/lib/persist/record-map-storage";
import { createDesktopRecordMapStorage } from "@/lib/persist/desktop-record-map-storage";
import {
  parseReturnedSandbox,
  returnedSandboxAccountLost,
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
  /** Who the press was shown would pay, should its Retry create again. */
  readonly pressedAccount?: AccountContext;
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

function readableAccount(value: unknown): boolean {
  return value === undefined || accountContextSchema.safeParse(value).success;
}

/**
 * The stage without an account that cannot be read. Nothing says whom its
 * create named, so a key it may still send goes with it: the stage waits as a
 * failed create, and only the person's Retry creates again, for the account
 * that Retry shows. A stage that has its sandbox sends no create.
 */
function withoutUnreadableAccount(
  stage: Record<string, unknown>,
): Record<string, unknown> {
  const {
    createAccount,
    pressedAccount,
    createdAccount,
    chatAccount,
    ...rest
  } = stage;
  const { account, ...destination } = record(stage.target) ? stage.target : {};
  if (
    [createAccount, pressedAccount, createdAccount, chatAccount, account].every(
      readableAccount,
    )
  )
    return stage;
  const target = readableAccount(account) ? stage.target : destination;
  const lost =
    typeof stage.clientRequestId === "string"
      ? !readableAccount(createAccount)
      : ![pressedAccount, chatAccount, account].every(readableAccount);
  if (
    !lost ||
    destination.kind !== "new" ||
    typeof stage.createdSandboxId === "string"
  )
    return {
      ...rest,
      target,
      ...(readableAccount(createAccount) ? { createAccount } : {}),
      ...(readableAccount(pressedAccount) ? { pressedAccount } : {}),
      ...(readableAccount(createdAccount) ? { createdAccount } : {}),
      ...(readableAccount(chatAccount) ? { chatAccount } : {}),
    };
  const { createTaskId: _task, keptCreateRequestId: _kept, ...waiting } = rest;
  const now = Date.now();
  return {
    ...waiting,
    target,
    phase: "creating",
    clientRequestId: uuidv4(),
    createAttempt: null,
    startedAt: now,
    step: "creating",
    stepAt: now,
    failure: {
      kind: "failed",
      code: "payer_unreadable",
      step: "creating",
      freshCreateKey: true,
    } satisfies StagedSandboxFailure,
  };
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
      const repaired: Record<string, unknown> = {};
      for (const [key, stored] of Object.entries(records)) {
        if (key.startsWith(RETRY_REGISTER_PREFIX) || !record(stored)) continue;
        let stage = stored;
        if (field === "bySurface") {
          const readable = withoutUnreadableAccount(stored);
          if (readable !== stored) repaired[key] = readable;
          stage = normalizeSavedStage(readable);
        } else if (record(stored.stopStage))
          stage = {
            ...stored,
            stopStage: normalizeSavedStage(
              withoutUnreadableAccount(stored.stopStage),
            ),
          };
        const retry = records[`${RETRY_REGISTER_PREFIX}${key}`];
        stages[key] = matches(stage, retry)
          ? { ...stage, retryRequest: retry }
          : stage;
      }
      // Saved now: every window must hold the same new key, and a Retry is
      // checked against the stored one. A full storage must not fail the read.
      if (Object.keys(repaired).length > 0)
        keptInMemoryWhenFull(storage).setItem(
          name,
          JSON.stringify({
            ...snapshot,
            state: { ...snapshot.state, [field]: { ...records, ...repaired } },
          }),
        );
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
  return keptInMemoryWhenFull(
    createPendingRetryStorage(
      "bySurface",
      retryFor,
      () => [],
      (id) => !id.startsWith(TERMINAL_REQUEST_PREFIX),
    ),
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
  readonly pressedAccount: AccountContext;
}): string | null {
  const { name, surfaceKey, userId, clientRequestId, sendId, pressedAccount } =
    input;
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
          pressedAccount,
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
      pressedAccount,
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
 * whether storage now holds `next`. Without Web Locks nothing is saved. A
 * request another window's run holds live (`holdTerminalRequestLive`) is
 * never removed.
 */
export async function swapTerminalRequest(
  userId: string,
  anchor: string,
  expected: StoredReturnedSandbox | null,
  next: StoredReturnedSandbox | null,
): Promise<boolean> {
  const key = terminalRequestKey(userId, anchor);
  if (next !== null)
    return writeTerminalRequest({
      key,
      expected,
      value: JSON.stringify(returnedSandboxToJson(next)),
      allow: null,
    });
  const release = await takeLiveLock(liveLockName(key));
  if (release === null) return false;
  try {
    return await writeTerminalRequest({
      key,
      expected,
      value: UNDELIVERED_SEND_TOMBSTONE,
      allow: null,
    });
  } finally {
    await release();
  }
}

/**
 * Like {@link swapTerminalRequest} for a write (`next !== null`), but re-checks
 * `allow()` inside the write lock (or just before main's write on the desktop)
 * so a cancelled or replaced press never writes a stale request.
 */
export async function swapTerminalRequestIf(input: {
  readonly userId: string;
  readonly anchor: string;
  readonly expected: StoredReturnedSandbox | null;
  readonly next: StoredReturnedSandbox;
  readonly allow: () => boolean;
}): Promise<boolean> {
  return writeTerminalRequest({
    key: terminalRequestKey(input.userId, input.anchor),
    expected: input.expected,
    value: JSON.stringify(returnedSandboxToJson(input.next)),
    allow: input.allow,
  });
}

async function writeTerminalRequest(input: {
  readonly key: string;
  readonly expected: StoredReturnedSandbox | null;
  readonly value: string;
  readonly allow: (() => boolean) | null;
}): Promise<boolean> {
  const { key, expected, value, allow } = input;
  // A record that cannot be read still stands for a create that may have been
  // sent, so it is never taken for an empty place. One that only lost its
  // account is: no press can send its key again.
  const holdsExpected = (raw: string | null): boolean => {
    if (raw === null || raw === UNDELIVERED_SEND_TOMBSTONE)
      return expected === null;
    const value = parse(raw);
    const saved = parseReturnedSandbox(value);
    if (saved === null)
      return expected === null && returnedSandboxAccountLost(value);
    return sameStoredReturnedSandbox(saved, expected);
  };
  try {
    if (desktopUndeliveredSends()) {
      if (allow !== null && !allow()) return false;
      const saved = readUndeliveredSendAt(key);
      if (!holdsExpected(saved.value)) return false;
      if (allow !== null && !allow()) return false;
      const result = writeUndeliveredSends(
        [{ kind: "put", key, value, expected: saved.value }],
        saved.revision,
      );
      return (
        result.kind === "written" &&
        (result.outcomes[0] === "written" || result.outcomes[0] === "unchanged")
      );
    }
    const locks = webLocks();
    if (locks === undefined) return false;
    return await locks.request(`traycer:${key}`, () => {
      if (allow !== null && !allow()) return false;
      if (!holdsExpected(localStorage.getItem(key))) return false;
      localStorage.setItem(key, value);
      return localStorage.getItem(key) === value;
    });
  } catch {
    return false;
  }
}

function webLocks(): LockManager | undefined {
  const navigatorWithLocks: { readonly locks?: LockManager } = navigator;
  return navigatorWithLocks.locks;
}

/**
 * A run that may send a saved request's create holds it live, in one window
 * at a time, from before it saves the request until the run ends: no other
 * window adopts or removes the request meanwhile. Taken before the record's
 * write lock, never while holding it.
 */
interface LiveHold {
  readonly name: string;
  owner: string;
  lease: object;
  readonly release: () => Promise<void>;
}

/** This window's live holds, by the surface whose run holds each. */
const liveHolds = new Map<string, LiveHold>();
/** A released hold's lock until the lock manager has let it go. */
const liveReleases = new Map<string, Promise<void>>();
/** A desktop window without Web Locks keeps its own runs apart; main's compare-and-set guards every write. */
const localLiveNames = new Set<string>();

function liveLockName(key: string): string {
  return `traycer:terminal-live:${key}`;
}

async function takeLiveLock(
  name: string,
): Promise<(() => Promise<void>) | null> {
  await liveReleases.get(name);
  const locks = webLocks();
  if (locks === undefined) {
    if (!desktopUndeliveredSends() || localLiveNames.has(name)) return null;
    localLiveNames.add(name);
    return () => {
      localLiveNames.delete(name);
      return Promise.resolve();
    };
  }
  const granted = Promise.withResolvers<boolean>();
  const held = Promise.withResolvers<void>();
  const done = locks
    .request(name, { mode: "exclusive", ifAvailable: true }, async (lock) => {
      granted.resolve(lock !== null);
      if (lock !== null) await held.promise;
    })
    .then(
      () => undefined,
      () => granted.resolve(false),
    );
  if (!(await granted.promise)) return null;
  return () => {
    held.resolve();
    liveReleases.set(name, done);
    void done.then(() => {
      if (liveReleases.get(name) === done) liveReleases.delete(name);
    });
    return done;
  };
}

function releaseIfLease(
  surfaceKey: string,
  entry: LiveHold,
  lease: object,
): () => Promise<void> {
  return () => {
    if (liveHolds.get(surfaceKey) !== entry || entry.lease !== lease)
      return Promise.resolve();
    liveHolds.delete(surfaceKey);
    return entry.release();
  };
}

/**
 * Takes, or adopts, the live hold on `userId`'s request on `anchor` for the
 * run keyed `owner` on `surfaceKey`. Returns a lease-gated release callback
 * for this call's hold (no-op if superseded or adopted by a newer call), or
 * `null` while another window holds it or `isCurrent()` turns false.
 */
export async function holdTerminalRequestLive(input: {
  readonly surfaceKey: string;
  readonly userId: string;
  readonly anchor: string;
  readonly owner: string;
  readonly isCurrent: () => boolean;
}): Promise<(() => Promise<void>) | null> {
  const { surfaceKey, userId, anchor, owner, isCurrent } = input;
  if (!isCurrent()) return null;
  const name = liveLockName(terminalRequestKey(userId, anchor));
  const held = liveHolds.get(surfaceKey);
  if (held?.name === name) {
    const lease = {};
    held.owner = owner;
    held.lease = lease;
    return releaseIfLease(surfaceKey, held, lease);
  }
  await releaseTerminalRequestLive(surfaceKey, null);
  if (!isCurrent()) return null;
  const release = await takeLiveLock(name);
  if (release === null) return null;
  if (!isCurrent()) {
    await release();
    return null;
  }
  const previous = liveHolds.get(surfaceKey);
  const lease = {};
  const entry: LiveHold = { name, owner, lease, release };
  liveHolds.set(surfaceKey, entry);
  if (previous !== undefined) void previous.release();
  return releaseIfLease(surfaceKey, entry, lease);
}

/**
 * Ends `surfaceKey`'s live hold: the run keyed `owner` as it ends, or
 * (`null`) whatever the surface holds, before it retires its own request.
 */
export function releaseTerminalRequestLive(
  surfaceKey: string,
  owner: string | null,
): Promise<void> {
  const held = liveHolds.get(surfaceKey);
  if (held === undefined || (owner !== null && held.owner !== owner))
    return Promise.resolve();
  liveHolds.delete(surfaceKey);
  return held.release();
}
