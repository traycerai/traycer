import { v5 as uuidv5 } from "uuid";
import {
  desktopDraftDeliverySchema,
  HELD_LANDING_SEND_DEADLINE_MS,
  landingDraftContentFingerprint,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  HostRequester,
  VersionedHostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import type {
  LandingDelivery,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import type { HostRpcRegistry } from "@/lib/host";
import { probeEpicExistence } from "@/lib/epics/epic-existence-poll";
import {
  accountPreferencesServedByMainProcess,
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  installedAccountPreferences,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";
import {
  acknowledgeLandingDeliveries,
  confirmDeliveredLandingDraftDelete,
  hasSavedLandingRecovery,
  recordDesktopDraftDelivery,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  useHostLocalTasksStore,
  type TaskSyncTarget,
} from "@/stores/layout/host-local-tasks-store";
import {
  importedPendingStillSaved,
  sameImportedPending,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  dropRetiredLandingDrafts,
  landingConfirmationInProgress,
  emptyLandingDraftWorkspaceSnapshot,
  flushLandingDraftProjection,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  deleteDeliveredLandingDraft,
  drainDeliveredDraftWrites,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  draftMirrorWriteIsCurrent,
  draftMirrorWriteSignal,
} from "@/lib/drafts/draft-mirror-write-lifetime";
import { landingPlacementHostId } from "@/lib/drafts/draft-local-edits";
import { draftPlace, type DraftPlace } from "@/lib/drafts/draft-place";
import { servingPeerHostIdOf } from "@/lib/host/serving-decision";
import { landingDraftAdmission } from "@/lib/drafts/landing-draft-retirement";

/** The lookup must never inherit the host connection's retry budget. */
const DEADLINE_LOOKUP_MS = 1_000;
/** A running Send must finish by Send+92 s, including the lookup. */
const RUNNING_DEADLINE_READINESS_MS = 2_000 - DEADLINE_LOOKUP_MS;
/** Leave a full lookup inside the ten seconds available on an overdue launch. */
const OVERDUE_STARTUP_READINESS_MS = 10_000 - DEADLINE_LOOKUP_MS;
const LANDING_LOOKUP_RETRY_MS = 250;

/** Starting delay between tries when a read, save or delete needs retrying. */
const SETTLE_RETRY_MS = 5_000;
const SETTLE_RETRY_MAX_MS = 30_000;

function settlementRetryDelay(retries: number): number {
  return Math.min(SETTLE_RETRY_MS * 2 ** retries, SETTLE_RETRY_MAX_MS);
}

/** What settling a send needs of its host: a look at the epic. */
export interface HeldLandingSendClient {
  readonly request: HostRequester<HostRpcRegistry>["request"];
  readonly requestWithSignal: HostRequester<HostRpcRegistry>["requestWithSignal"];
}

export interface HeldLandingSendsDeps {
  /** The document's launch time, before the app mounts the driver. */
  readonly windowStartedAt?: number;
  /** The host's client, or `null` while this window has none for it. */
  readonly clientFor: (hostId: string) => HeldLandingSendClient | null;
  /** Future changes to which named hosts have a client. */
  readonly subscribeClientChanges?: (listener: () => void) => () => void;
  readonly deleteClientFor?: (
    hostId: string,
  ) => VersionedHostRequester<HostRpcRegistry> | null;
}

/** A Send's 90 s deadline, from the moment it is started. */
export interface LandingSendDeadline {
  readonly startedAt: number;
  readonly signal: AbortSignal;
  readonly pastDeadline: () => boolean;
  readonly expire: () => void;
  readonly stop: () => void;
}

export function startLandingSendDeadline(
  startedAt: number,
): LandingSendDeadline {
  const controller = new AbortController();
  const expire = (): void => controller.abort();
  const timer = setTimeout(
    expire,
    Math.max(0, startedAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now()),
  );
  return {
    startedAt,
    signal: controller.signal,
    pastDeadline: () => Date.now() >= startedAt + HELD_LANDING_SEND_DEADLINE_MS,
    expire,
    stop: () => clearTimeout(timer),
  };
}

/** Returns a request only when this window can run the account's owed delete. */
function attemptDeliveryDelete(
  { draftId, revision, deleteTarget }: LandingDelivery,
  deps: HeldLandingSendsDeps,
): Promise<void> | null {
  if (deleteTarget === null || sendingAccount(deleteTarget) !== "signed-in")
    return null;
  const lifetime = draftMirrorWriteSignal();
  const placeFor = (hostId: string): DraftPlace | null =>
    draftPlace(hostId, deps.deleteClientFor?.(hostId) ?? null);
  const place = placeFor(deleteTarget.hostId);
  if (deleteTarget.landing) {
    // No immutable remote address means no work for a retry timer. Keep the
    // receipt for incoming drafts without confirming an unproven deletion.
    if (
      deleteTarget.landing.storeId === null ||
      (deleteTarget.landing.expectedRevision === null &&
        deleteTarget.landing.route !== "foreign")
    )
      return null;
    return deleteDeliveredLandingDraft(deleteTarget, draftId, place).then(
      (outcome) => {
        if (
          (outcome === "deleted" ||
            outcome === "absent" ||
            outcome === "conflict") &&
          draftMirrorWriteIsCurrent(lifetime) &&
          sendingAccount(deleteTarget) === "signed-in"
        )
          confirmDeliveredLandingDraftDelete(draftId, revision, deleteTarget);
      },
    );
  }
  if (deps.deleteClientFor !== undefined && place === null) {
    const candidates = [
      deleteTarget.retract === true ? deleteTarget.hostId : null,
      landingPlacementHostId(),
      servingPeerHostIdOf(useSelectionAuthorityStore.getState().servingPeer),
    ];
    if (
      !candidates.some(
        (hostId) =>
          hostId !== null &&
          placeFor(hostId)?.client.getRequestContextUserId() ===
            deleteTarget.accountId,
      )
    )
      return null;
  }
  const retract = async () => {
    const servingHostId = servingPeerHostIdOf(
      useSelectionAuthorityStore.getState().servingPeer,
    );
    for (const hostId of new Set([
      deleteTarget.retract === true ? deleteTarget.hostId : null,
      landingPlacementHostId(),
      servingHostId,
    ])) {
      if (hostId === null) continue;
      if (
        !draftMirrorWriteIsCurrent(lifetime) ||
        sendingAccount(deleteTarget) !== "signed-in" ||
        !authorizesCloudCapability(useAuthStore.getState().status)
      )
        return "failed" as const;
      const servingPlace = placeFor(hostId);
      if (
        servingPlace?.client.getRequestContextUserId() !==
        deleteTarget.accountId
      )
        continue;
      const outcome = await deleteDeliveredLandingDraft(
        { ...deleteTarget, hostId, retract: true },
        draftId,
        servingPlace,
      );
      if (outcome === "deleted" || outcome === "absent") return outcome;
    }
    return "failed" as const;
  };
  const deletion =
    (deps.deleteClientFor !== undefined && place === null) ||
    deleteTarget.retract === true
      ? retract()
      : deleteDeliveredLandingDraft(deleteTarget, draftId, place).then(
          (outcome) => (outcome === "absent" ? retract() : outcome),
        );
  return deletion.then((outcome) => {
    if (
      (outcome === "deleted" || outcome === "absent") &&
      sendingAccount(deleteTarget) === "signed-in"
    )
      confirmDeliveredLandingDraftDelete(draftId, revision, deleteTarget);
  });
}

/** Follow durable delete receipts and imported first-message handoffs. */
export function startHeldLandingSends(deps: HeldLandingSendsDeps): () => void {
  const startedAt = deps.windowStartedAt ?? Date.now();
  const driver = new AbortController();
  let acknowledged = 0;
  let takenAcknowledged = 0;
  let deleting = false;
  let deleteRetries = 0;

  const retryDeletes = async (): Promise<void> => {
    if (deleting) return;
    const pending =
      useLandingSendStamps
        .getState()
        .view?.deliveries.filter(
          ({ final, deleteTarget }) => final && deleteTarget !== null,
        ) ?? [];
    if (pending.length === 0) {
      deleteRetries = 0;
      return;
    }
    deleting = true;
    let attempted = false;
    try {
      for (const delivery of pending) {
        if (driver.signal.aborted) return;
        const request = attemptDeliveryDelete(delivery, deps);
        if (request === null) continue;
        attempted = true;
        await request;
      }
    } finally {
      if (attempted && !driver.signal.aborted) {
        await waitFor(settlementRetryDelay(deleteRetries), driver.signal);
        deleteRetries += 1;
      }
      deleting = false;
      if (attempted && !driver.signal.aborted) queueMicrotask(scheduleDeletes);
    }
  };

  const scheduleDeletes = (): void => {
    void retryDeletes().catch(() => {
      // A failed IPC confirmation leaves the durable intent pending.
    });
  };

  let followAfterPlacement = false;
  const followDeliveries = (view: LandingSendsView): void => {
    if (landingConfirmationInProgress()) {
      // An acknowledgment covers the entire revision. Leave both watermarks
      // unchanged until the sender finishes placing its task or gives up.
      if (!followAfterPlacement) {
        followAfterPlacement = true;
        queueMicrotask(() => {
          followAfterPlacement = false;
          reconcile();
        });
      }
      if (view.coverage === "complete" && view.deliveryRevision > acknowledged)
        dropRetiredLandingDrafts(new Set(view.retiredDraftIds));
      scheduleDeletes();
      return;
    }
    const revision = view.deliveryRevision;
    const taken = view.deliveries.flatMap(({ taken, draftId }) =>
      taken ? [draftId] : [],
    );
    if (taken.length > 0 && revision > takenAcknowledged) {
      takenAcknowledged = revision;
      void drainDeliveredDraftWrites(taken).then(
        () => {
          if (!driver.signal.aborted)
            acknowledgeLandingDeliveries(revision, taken);
        },
        () => {
          takenAcknowledged = Math.min(takenAcknowledged, revision - 1);
          void waitFor(SETTLE_RETRY_MS, driver.signal).then(reconcile);
        },
      );
    }
    if (view.coverage === "complete" && revision > acknowledged) {
      acknowledged = revision;
      dropRetiredLandingDrafts(new Set(view.retiredDraftIds));
      Promise.all([
        flushLandingDraftProjection(),
        drainDeliveredDraftWrites(
          view.deliveries.map(({ draftId }) => draftId),
        ),
      ]).then(
        () => {
          if (!driver.signal.aborted)
            acknowledgeLandingDeliveries(revision, undefined);
        },
        () => {
          acknowledged = Math.min(acknowledged, revision - 1);
          void waitFor(SETTLE_RETRY_MS, driver.signal).then(reconcile);
        },
      );
    }
    scheduleDeletes();
  };

  const reconcile = (): void => {
    if (driver.signal.aborted) return;
    const view = useLandingSendStamps.getState().view;
    if (view !== null) followDeliveries(view);
  };

  const stop = useLandingSendStamps.subscribe(reconcile);
  const stopAuth = useAuthStore.subscribe(scheduleDeletes);
  const stopFleet = useSelectionAuthorityStore.subscribe(scheduleDeletes);
  const stopClient = deps.subscribeClientChanges?.(scheduleDeletes);
  const stopImported = followImportedHandoffDeadlines(
    deps,
    startedAt,
    driver.signal,
  );
  reconcile();
  return () => {
    driver.abort();
    stopAuth();
    stopFleet();
    stopClient?.();
    stopImported();
    stop();
  };
}

function followImportedHandoffDeadlines(
  deps: HeldLandingSendsDeps,
  startedAt: number,
  signal: AbortSignal,
): () => void {
  const waiting = new Set<string>();
  const reconcile = (): void => {
    if (signal.aborted) return;
    for (const handoff of Object.values(
      useInitialChatHandoffStore.getState().handoffs,
    )) {
      if (
        handoff.importedPending !== true ||
        handoff.status !== "pending" ||
        sendingAccount({ accountId: handoff.userId }) !== "signed-in" ||
        (accountPreferencesServedByMainProcess() &&
          installedAccountPreferences() !== handoff.userId) ||
        waiting.has(handoff.key)
      )
        continue;
      waiting.add(handoff.key);
      void settleImportedHandoff(handoff, deps, startedAt, signal).finally(
        () => {
          waiting.delete(handoff.key);
          reconcile();
        },
      );
    }
  };
  const stopHandoffs = useInitialChatHandoffStore.subscribe(reconcile);
  const stopAuth = useAuthStore.subscribe(reconcile);
  const stopAccount = subscribeAccountPreferences(reconcile);
  reconcile();
  return () => {
    stopHandoffs();
    stopAuth();
    stopAccount();
  };
}

async function settleImportedHandoff(
  handoff: InitialChatHandoff,
  deps: HeldLandingSendsDeps,
  startedAt: number,
  signal: AbortSignal,
): Promise<void> {
  const lifetime = captureAccountWriteLifetime();
  const deadline = handoff.createdAt + HELD_LANDING_SEND_DEADLINE_MS;
  const readyBy = lateReadinessUntil(
    deadlineReadinessUntil(deadline, startedAt),
  );
  const target =
    handoff.hostId === null ||
    handoff.userId === null ||
    handoff.chatId === null
      ? null
      : {
          accountId: handoff.userId,
          hostId: handoff.hostId,
          epicId: handoff.epicId,
          chatId: handoff.chatId,
        };
  const store = useInitialChatHandoffStore;
  const current = (): boolean =>
    !signal.aborted &&
    accountWriteLifetimeCurrent(lifetime) &&
    sendingAccount({ accountId: handoff.userId }) === "signed-in" &&
    sameImportedPending(
      selectInitialChatHandoff(store.getState(), handoff),
      handoff,
    );
  await waitForLandingSendDeadline(handoff.createdAt, signal);
  let landed: boolean | null = null;
  for (let retries = 0; current(); retries += 1) {
    try {
      const waitingFor = await withLock(
        `traycer:imported-handoff:${handoff.key}`,
        signal,
        async () => {
          // A sibling may have settled while this window waited for the lock.
          await store.persist.rehydrate();
          if (!current() || !importedPendingStillSaved(handoff)) return;
          if (landed === null) {
            const decision =
              target === null
                ? "deadline-given-up"
                : await decideAtDeadline(target, deps, readyBy);
            if (decision === "awaiting-readiness") return target;
            landed = decision === "landed";
          }
          if (!current() || !importedPendingStillSaved(handoff)) return;
          if (
            landed
              ? !retireImportedHandoffDrafts(handoff)
              : !(await restoreImportedHandoffDraft(handoff))
          )
            return;
          if (current())
            store.getState().finishImportedPending(handoff, landed);
        },
      );
      if (waitingFor !== undefined && waitingFor !== null) {
        await waitForDeadlineReadiness(waitingFor, deps, readyBy, signal);
        continue;
      }
    } catch {
      // Keep the durable handoff when the destination or its retirement is held.
    }
    if (!current()) return;
    await waitForLandingSendRetry(retries, signal);
  }
}

function retireImportedHandoffDrafts(handoff: InitialChatHandoff): boolean {
  if (!Array.isArray(handoff.draftDeliveries)) return true;
  for (const entry of handoff.draftDeliveries) {
    const proof = desktopDraftDeliverySchema.safeParse(entry);
    if (!proof.success) continue;
    const delivery = proof.data;
    if (
      delivery.target.accountId !== handoff.userId ||
      delivery.source === undefined
    )
      continue;
    if (!recordDesktopDraftDelivery(delivery)) return false;
  }
  return true;
}

async function restoreImportedHandoffDraft(
  handoff: InitialChatHandoff,
): Promise<boolean> {
  const id = uuidv5(
    `initial-chat-handoff:${handoff.key}:recovered`,
    uuidv5.URL,
  );
  const admission = landingDraftAdmission(id);
  if (admission === "unavailable") return false;
  if (admission === "retired") return true;
  const saved = hasSavedLandingRecovery(id, handoff.content);
  if (saved === null) return false;
  if (saved) return true;
  const drafts = useLandingDraftStore.getState();
  const fingerprint = landingDraftContentFingerprint(handoff.content);
  const existing = drafts.drafts.some(
    (draft) =>
      draft.id === id ||
      // Main compares only the ordinary content field across different IDs.
      (draft.intro === undefined &&
        landingDraftContentFingerprint(draft.content) === fingerprint &&
        landingDraftAdmission(draft.id) === "allowed"),
  );
  if (
    !existing &&
    !drafts.installLandingDraft({
      id,
      content: handoff.content,
      selection: null,
      lastTouchedAt: Date.now(),
      settings: handoff.settings,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: true,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    })
  )
    return false;
  await flushLandingDraftProjection();
  // A flush can durably accept other window state while refusing this row.
  // Keep the handoff until the sender's account has a durable copy.
  return (
    hasSavedLandingRecovery(id, handoff.content) === true ||
    landingDraftAdmission(id) === "retired"
  );
}

/** The same capped delay for retrying a landing or a first-message decision. */
export function waitForLandingSendRetry(
  attempt: number,
  signal: AbortSignal | null,
): Promise<void> {
  return waitFor(settlementRetryDelay(attempt), signal);
}

/** Wait for the shared first-message deadline from the saved dispatch time. */
export function waitForLandingSendDeadline(
  sentAt: number,
  signal: AbortSignal,
): Promise<void> {
  return waitFor(
    Math.max(0, sentAt + HELD_LANDING_SEND_DEADLINE_MS - Date.now()),
    signal,
  );
}

export function deadlineReadinessUntil(
  deadline: number,
  startedAt: number,
): number {
  return deadline <= startedAt
    ? startedAt + OVERDUE_STARTUP_READINESS_MS
    : deadline + RUNNING_DEADLINE_READINESS_MS;
}

/** A handoff arriving late or a cold read fault can hide an overdue send. */
function lateReadinessUntil(readyBy: number): number {
  const seenAt = Date.now();
  return seenAt <= readyBy ? readyBy : seenAt + RUNNING_DEADLINE_READINESS_MS;
}

type DeadlineTarget = {
  readonly accountId: string;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId?: string;
  readonly lookupBudget?: "transport" | "landing";
};

/** An imported handoff can be a new chat inside an already existing epic. */
async function readNamedChatExistence(
  client: HeldLandingSendClient,
  target: DeadlineTarget,
): Promise<"exists" | "absent" | "unknown"> {
  try {
    const answer = await client.request("epic.listChatRecords", {
      epicId: target.epicId,
      hasDocReplica: false,
      knownRevision: null,
    });
    if (answer.kind !== "snapshot") return "unknown";
    const exists = answer.chats.some(
      ({ chatId, ownerUserId, originHostId }) =>
        chatId === target.chatId &&
        ownerUserId === target.accountId &&
        originHostId === target.hostId,
    );
    return exists ? "exists" : "absent";
  } catch {
    return "unknown";
  }
}

export async function decideAtDeadline(
  target: DeadlineTarget,
  deps: HeldLandingSendsDeps,
  readyBy: number,
): Promise<
  "landed" | "deadline-absent" | "deadline-given-up" | "awaiting-readiness"
> {
  if (Date.now() > readyBy) return "deadline-given-up";
  const before = sendingAccount(target);
  if (before === "elsewhere") return "deadline-given-up";
  const client = before === "signed-in" ? deps.clientFor(target.hostId) : null;
  if (client === null)
    return Date.now() < readyBy ? "awaiting-readiness" : "deadline-given-up";
  const timer = new AbortController();
  try {
    const landing = target.lookupBudget === "landing";
    const lookupMs = landing
      ? Math.max(DEADLINE_LOOKUP_MS, readyBy - Date.now())
      : DEADLINE_LOOKUP_MS;
    const epicClient = landing
      ? {
          request: ((method, params) =>
            client.requestWithSignal(
              method,
              params,
              timer.signal,
            )) satisfies HeldLandingSendClient["request"],
        }
      : client;
    const probe =
      target.chatId === undefined
        ? probeEpicExistence(epicClient, target.epicId)
        : readNamedChatExistence(client, target);
    const reading =
      target.lookupBudget === "transport"
        ? await probe
        : await Promise.race([
            probe,
            waitFor(lookupMs, timer.signal).then(() => "unknown" as const),
          ]);
    const after = sendingAccount(target);
    if (after === "signed-in") {
      if (reading === "exists") return "landed";
      if (reading === "absent") return "deadline-absent";
    }
    return landing && after !== "elsewhere" && Date.now() < readyBy
      ? "awaiting-readiness"
      : "deadline-given-up";
  } finally {
    timer.abort();
  }
}

/** A sibling can use the lock while this window waits to ask again. */
export function waitForDeadlineReadiness(
  target: DeadlineTarget,
  deps: HeldLandingSendsDeps,
  readyBy: number,
  signal: AbortSignal,
): Promise<void> {
  // A dialable endpoint can still refuse a lookup. Pace the next ask
  // when waiting for a client or account change would return immediately.
  if (
    target.lookupBudget === "landing" &&
    sendingAccount(target) === "signed-in" &&
    deps.clientFor(target.hostId) !== null
  )
    return waitFor(
      Math.min(LANDING_LOOKUP_RETRY_MS, Math.max(0, readyBy - Date.now())),
      signal,
    );
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      stopAuth();
      stopClient?.();
      signal.removeEventListener("abort", done);
      resolve();
    };
    const check = (): void => {
      const account = sendingAccount(target);
      if (
        signal.aborted ||
        Date.now() >= readyBy ||
        account === "elsewhere" ||
        (account === "signed-in" && deps.clientFor(target.hostId) !== null)
      )
        done();
    };
    const timer = setTimeout(done, Math.max(0, readyBy - Date.now()));
    const stopAuth = useAuthStore.subscribe(check);
    const stopClient = deps.subscribeClientChanges?.(check);
    signal.addEventListener("abort", done, { once: true });
    check();
  });
}

/** An unresolved sign-in does not establish an account change. */
function sendingAccount({
  accountId,
}: {
  readonly accountId: string | null;
}): "signed-in" | "elsewhere" | "loading" {
  const { status, profile, signedOutCause } = useAuthStore.getState();
  if (status === "signing-in") return "loading";
  if (status === "signed-out") {
    return signedOutCause === "retired" || signedOutCause === "no-credentials"
      ? "elsewhere"
      : "loading";
  }
  if (profile === null) return "loading";
  return profile.userId === accountId ? "signed-in" : "elsewhere";
}

/** The account can change between dispatch and a normal or recovered landing. */
export function rememberTaskEnvironment(
  userId: string | null,
  epicId: string,
  hostId: string,
  target: TaskSyncTarget | undefined,
): void {
  const { contextMetadata, status } = useAuthStore.getState();
  if (
    target === undefined ||
    userId !== contextMetadata?.userId ||
    !authorizesCloudCapability(status)
  )
    return;
  useHostLocalTasksStore
    .getState()
    .beginTaskSync(userId, epicId, hostId, target);
}

function waitFor(ms: number, signal: AbortSignal | null): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    if (signal?.aborted === true) done();
    else signal?.addEventListener("abort", done, { once: true });
  });
}

function webLocks(): LockManager | null {
  const navigatorWithLocks: { readonly locks?: LockManager } = navigator;
  return navigatorWithLocks.locks ?? null;
}

/** Run `task` under `name`'s lock, or directly where there are no locks. */
async function withLock<T>(
  name: string,
  signal: AbortSignal | null,
  task: () => Promise<T>,
): Promise<T> {
  const locks = webLocks();
  if (locks === null) return task();
  return locks.request(name, signal === null ? {} : { signal }, task);
}
