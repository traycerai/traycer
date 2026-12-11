import type { LandingClaimHandoff } from "@traycer-clients/shared/landing-send-operations";
/**
 * A landing Send on the desktop, from Send until it is settled, as 1.5.x
 * does it ("Keep 1.5.x: give up after 90 s").
 *
 * The draft stays the only copy of the text. Send stamps it in the main
 * process (`landing-send-store.ts`) with the epic, the time and the sending
 * account; while stamped it shows as sending in every window, and only main
 * removes it, once the host confirmed the create landed: by the create's
 * own answer, or by a look at the epic (the create's idempotency key) made
 * as the sending account.
 *
 * At the stamp's `sentAt` + {@link HELD_LANDING_SEND_DEADLINE_MS}, or at
 * load for an older stamp, the create still in flight is cancelled and one
 * window settles the send under the draft's Web Lock. A bounded startup wait
 * lets the sending account and its named host become available. A landing
 * lookup keeps its place until it answers or reaches the window's cutoff.
 * Inconclusive replies can be retried within the window. A confirmed landing
 * deletes the draft. A confirmed absence or an exhausted window gives the send
 * up for good. The stamp goes and the text is an ordinary draft again. Nothing
 * sends the create a second time.
 */
import { toast } from "sonner";
import { v5 as uuidv5 } from "uuid";
import {
  desktopDraftDeliverySchema,
  HELD_LANDING_SEND_DEADLINE_MS,
  LANDING_SEND_CREATE_FAILED,
} from "@traycer-clients/shared/landing-send-operations";
import type {
  HostRequester,
  VersionedHostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import type {
  LandingDelivery,
  LandingSendSettlement,
  LandingSendStamp,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import type { HostRpcRegistry } from "@/lib/host";
import { probeEpicExistence } from "@/lib/epics/epic-existence-poll";
import { markEpicCreatedThisSession } from "@/lib/epics/session-created-epics";
import {
  acknowledgeLandingDeliveries,
  confirmDeliveredLandingDraftDelete,
  claimLandingSend,
  desktopLandingSends,
  hasSavedLandingRecovery,
  readLandingSendStamps,
  recordDesktopDraftDelivery,
  selectLandingSendStamp,
  settleLandingSend,
  stampLandingSend,
  useLandingSendStamps,
} from "@/lib/persist/landing-sends-port";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  importedPendingStillSaved,
  sameImportedPending,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  dropRetiredLandingDrafts,
  dropSentLandingDraft,
  emptyLandingDraftWorkspaceSnapshot,
  flushLandingDraftProjection,
  landingDraftFingerprint,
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
import { servingPeerHostIdOf } from "@/lib/host/serving-decision";
import { landingDraftAdmission } from "@/lib/drafts/landing-draft-retirement";
import { composerClipboardPlainText } from "@/lib/composer/composer-clipboard";
import { collectImageAtoms } from "@/lib/composer/image-atoms";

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

/** This window's landed settlements not yet answered. */
let landingsSettling = 0;
const landingsSettled = new Set<() => void>();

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

export type LandingSendOutcome = "landed" | "given-up";

/** This window's creates in flight, each cancelled at its send's deadline. */
const deadlines = new Map<string, AbortController>();

/** The signal that cancels this window's create of `epicId` at its deadline. */
export function landingSendDeadlineSignal(
  epicId: string,
): AbortSignal | undefined {
  return deadlines.get(epicId)?.signal;
}

/** This window's Send, from the composer's side. */
export interface LandingSend {
  /** `null`: not stamped (not the desktop, or no first message). */
  readonly stamp: LandingSendStamp | null;
  /** From here on the deadline settles the send, not the create's answer. */
  pastDeadline(): boolean;
  /**
   * The create's own answer settles it, retried with the same outcome while
   * main does not save it. `stale`: a Clear or the deadline took it first.
   * Main removes the other windows' copies as sent; this window's own copy
   * is its caller's to place, or to {@link LandingSend.dropAsSent}.
   */
  settle(outcome: LandingSendOutcome): Promise<"settled" | "stale">;
  /**
   * {@link LandingSend.settle} the landing, then `apply` its result: this
   * window acknowledges no delivery until `apply` has run, so main still
   * tells it what it delivered while it places the epic.
   */
  land(apply: (settled: "settled" | "stale") => void): Promise<void>;
  /** This window's copy goes if it still holds the content as sent. */
  dropAsSent(): void;
}

export type LandingSendStart =
  | { readonly kind: "send"; readonly send: LandingSend }
  /** Nothing goes: another Send of the draft, or main did not save it. */
  | {
      readonly kind: "refused";
      readonly reason: "sending" | "changed" | "stale" | "unavailable";
    };

/** A Send that goes as before, with nothing to settle. */
const UNSTAMPED: LandingSendStart = {
  kind: "send",
  send: {
    stamp: null,
    pastDeadline: () => false,
    settle: () => Promise.resolve("settled"),
    land: (apply) => {
      apply("settled");
      return Promise.resolve();
    },
    dropAsSent: () => undefined,
  },
};

/**
 * Stamp a landing Send in main, against main's copy of the draft as this
 * window has it now. A stamped Send's create is cancelled at its deadline.
 * A Send with no sending account (no first message) is not stamped.
 */
export type LandingSendStartInput = {
  readonly draftId: string;
  readonly epicId: string;
  readonly hostId: string;
  readonly accountId: string | null;
  readonly sentAt: number;
};

export function beginLandingSend(
  input: LandingSendStartInput,
): LandingSendStart {
  if (!desktopLandingSends() || input.accountId === null) return UNSTAMPED;
  const stamp = readStampForSend(input, input.accountId);
  if (stamp === null) return { kind: "refused", reason: "changed" };
  const result = stampLandingSend(input.draftId, stamp);
  if (result !== "stamped") return { kind: "refused", reason: result };
  return startedLandingSend(input, stamp);
}

/** A null answer uses the existing path for an older or temporarily held ledger. */
export function beginClaimedLandingSend(
  input: LandingSendStartInput,
  handoff: LandingClaimHandoff,
): Promise<{
  readonly start: LandingSendStart;
  readonly clearRevision?: number;
} | null> | null {
  if (!desktopLandingSends() || input.accountId === null) return null;
  const stamp = readStampForSend(input, input.accountId);
  if (stamp === null)
    return Promise.resolve({ start: { kind: "refused", reason: "changed" } });
  return (
    claimLandingSend(input.draftId, stamp, handoff)?.then((answer) => {
      if (answer.kind === "legacy") return null;
      if (answer.kind === "claimed")
        return {
          start: startedLandingSend(input, stamp),
          clearRevision: answer.clearRevision,
        };
      return { start: { kind: "refused", reason: answer.kind } };
    }) ?? null
  );
}

function readStampForSend(
  input: LandingSendStartInput,
  accountId: string,
): LandingSendStamp | null {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find(({ id }) => id === input.draftId);
  if (draft === undefined) return null;
  const draftHostId =
    draft.ownerHostId ??
    (draft.adoption.state === "adopted" ? draft.adoption.hostId : null);
  return {
    epicId: input.epicId,
    hostId: input.hostId,
    draftHostId,
    accountId,
    sentAt: input.sentAt,
    fingerprint: landingDraftFingerprint(draft),
  };
}

function startedLandingSend(
  input: LandingSendStartInput,
  stamp: LandingSendStamp,
): LandingSendStart {
  const disarm = armLandingSendDeadline(input.draftId, stamp);
  // Under the draft's lock, the one the deadline settles under: an outcome
  // this window has is saved, retries and all, before the deadline can look.
  const settle = async (
    outcome: LandingSendOutcome,
    apply: (settled: "settled" | "stale") => void,
  ): Promise<"settled" | "stale"> => {
    const release = outcome === "landed" ? holdLandingAcks() : null;
    try {
      const result = await withLock(landingSendLock(input.draftId), null, () =>
        settleLandingSendOnce(input.draftId, stamp, outcome, null),
      );
      disarm();
      const settled = result === "settled" ? "settled" : "stale";
      apply(settled);
      return settled;
    } finally {
      release?.();
    }
  };
  return {
    kind: "send",
    send: {
      stamp,
      pastDeadline: () => Date.now() >= deadlineOf(stamp),
      settle: (outcome) => settle(outcome, () => undefined),
      land: async (apply) => {
        await settle("landed", apply);
      },
      dropAsSent: () => {
        dropSentLandingDraft(input.draftId, stamp.fingerprint);
      },
    },
  };
}

/**
 * Cancel this window's create of a stamped Send at the stamp's deadline;
 * from then on the send is the deadline's to settle. The create's signal
 * stays readable until the stamp is settled. Answers the disarm.
 */
function armLandingSendDeadline(
  draftId: string,
  stamp: LandingSendStamp,
): () => void {
  const controller = new AbortController();
  deadlines.set(stamp.epicId, controller);
  const cancel = (): void => {
    controller.abort();
  };
  const timer = setTimeout(cancel, Math.max(0, deadlineOf(stamp) - Date.now()));
  const disarm = (): void => {
    clearTimeout(timer);
    stop();
    if (deadlines.get(stamp.epicId) === controller)
      deadlines.delete(stamp.epicId);
  };
  const stop = useLandingSendStamps.subscribe((state) => {
    if (state.view === null) return;
    const { clearedStamps } = state.view;
    const current =
      selectLandingSendStamp(state, draftId) ??
      (Object.hasOwn(clearedStamps, draftId) ? clearedStamps[draftId] : null);
    if (sameStamp(current, stamp)) return;
    if (Date.now() >= deadlineOf(stamp)) cancel();
    disarm();
  });
  return disarm;
}

function deadlineOf(stamp: LandingSendStamp): number {
  return stamp.sentAt + HELD_LANDING_SEND_DEADLINE_MS;
}

/**
 * Settle the Send `stamp` names with `outcome`, the same outcome however
 * often main does not save it. `stale`: the stamp is no longer the draft's.
 */
export async function settleLandingSendOnce(
  draftId: string,
  stamp: LandingSendStamp,
  outcome: LandingSendSettlement,
  signal: AbortSignal | null,
): Promise<"settled" | "stale" | "stopped"> {
  for (let retries = 0; ; retries += 1) {
    if (signal?.aborted === true) return "stopped";
    const result = settleLandingSend({ draftId, stamp, outcome });
    if (result !== "unavailable") return result;
    await waitForLandingSendRetry(retries, signal);
  }
}

/**
 * Hold this window's acknowledgements until the returned release. While a
 * landing is retried, its answer may have been lost after main saved it:
 * main keeps the delivery, to answer the retry and to tell this window what
 * it delivered, until this window acknowledges it.
 */
function holdLandingAcks(): () => void {
  landingsSettling += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    landingsSettling -= 1;
    if (landingsSettling === 0)
      for (const listener of [...landingsSettled]) listener();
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
  const client = deps.deleteClientFor?.(deleteTarget.hostId) ?? null;
  if (deps.deleteClientFor !== undefined && client === null) {
    const candidates = [
      deleteTarget.retract === true ? deleteTarget.hostId : null,
      landingPlacementHostId(),
      servingPeerHostIdOf(useSelectionAuthorityStore.getState().servingPeer),
    ];
    if (
      !candidates.some(
        (hostId) =>
          hostId !== null &&
          deps.deleteClientFor?.(hostId)?.getRequestContextUserId() ===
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
      const servingClient = deps.deleteClientFor?.(hostId) ?? null;
      if (servingClient?.getRequestContextUserId() !== deleteTarget.accountId)
        continue;
      const outcome = await deleteDeliveredLandingDraft(
        { ...deleteTarget, hostId, retract: true },
        draftId,
        servingClient,
      );
      if (outcome === "deleted" || outcome === "absent") return outcome;
    }
    return "failed" as const;
  };
  const deletion =
    (deps.deleteClientFor !== undefined && client === null) ||
    deleteTarget.retract === true
      ? retract()
      : deleteDeliveredLandingDraft(deleteTarget, draftId, client).then(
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

/**
 * Settle this window's share of the stamped Sends until the returned stop
 * is called: each one at its deadline, whichever account sent it.
 */
export function startHeldLandingSends(deps: HeldLandingSendsDeps): () => void {
  const startedAt = deps.windowStartedAt ?? Date.now();
  const recoveryDeadlines = new WeakMap<LandingSendStamp, number>();
  const waiting = new Map<
    string,
    { readonly stamp: LandingSendStamp; readonly controller: AbortController }
  >();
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

  const followDeliveries = (view: LandingSendsView): void => {
    const revision = view.deliveryRevision;
    const taken = view.deliveries.flatMap(({ taken, writePending, draftId }) =>
      taken || writePending ? [draftId] : [],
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
    if (
      view.coverage === "complete" &&
      revision > acknowledged &&
      landingsSettling === 0
    ) {
      acknowledged = revision;
      dropRetiredLandingDrafts();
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

  const readinessDeadline = (
    draftId: string,
    stamp: LandingSendStamp,
  ): number => {
    const deadline = deadlineOf(stamp);
    const readyBy = deadlineReadinessUntil(deadline, startedAt);
    const { ledgerRead } = useLandingSendStamps.getState();
    if (ledgerRead.kind !== "recovered") return readyBy;
    const recovered = ledgerRead.recoveredStamps.get(draftId);
    if (recovered === undefined || !sameStamp(recovered, stamp)) return readyBy;
    const previous = recoveryDeadlines.get(recovered);
    if (previous !== undefined) return previous;
    // A read hold can hide a stamp across its deadline, even in a window
    // that started with a readable ledger. Give that stamp one bounded look.
    const recoveredReadyBy = lateReadinessUntil(readyBy);
    recoveryDeadlines.set(recovered, recoveredReadyBy);
    return recoveredReadyBy;
  };

  const reconcile = (): void => {
    if (driver.signal.aborted) return;
    const state = useLandingSendStamps.getState();
    if (state.view !== null) followDeliveries(state.view);
    const stamps = { ...state.view?.clearedStamps, ...state.view?.stamps };
    for (const [draftId, entry] of waiting) {
      if (
        !sameStamp(
          Object.hasOwn(stamps, draftId) ? (stamps[draftId] ?? null) : null,
          entry.stamp,
        )
      ) {
        entry.controller.abort();
        waiting.delete(draftId);
      }
    }
    for (const [draftId, stamp] of Object.entries(stamps)) {
      if (waiting.has(draftId)) continue;
      const controller = new AbortController();
      waiting.set(draftId, { stamp, controller });
      void settleAtDeadline(draftId, stamp, deps, {
        readinessDeadline: () => readinessDeadline(draftId, stamp),
        resumedBeforeDeadline:
          stamp.sentAt < startedAt && deadlineOf(stamp) > startedAt,
        waiting: controller.signal,
        driver: driver.signal,
      })
        .catch(() => {
          // Stopped, or the lock service failed: the next change decides.
        })
        .finally(() => {
          if (waiting.get(draftId)?.controller === controller)
            waiting.delete(draftId);
        });
    }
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
  landingsSettled.add(reconcile);
  reconcile();
  return () => {
    driver.abort();
    stopAuth();
    stopFleet();
    stopClient?.();
    stopImported();
    landingsSettled.delete(reconcile);
    stop();
    for (const { controller } of waiting.values()) controller.abort();
    waiting.clear();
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
  reconcile();
  return () => {
    stopHandoffs();
    stopAuth();
  };
}

async function settleImportedHandoff(
  handoff: InitialChatHandoff,
  deps: HeldLandingSendsDeps,
  startedAt: number,
  signal: AbortSignal,
): Promise<void> {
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
  const text = composerClipboardPlainText(handoff.content);
  const document = JSON.stringify(handoff.content);
  const textOnly = collectImageAtoms(handoff.content).length === 0;
  const existing = drafts.drafts.some(
    (draft) =>
      draft.id === id ||
      ((JSON.stringify(draft.content) === document ||
        (textOnly &&
          collectImageAtoms(draft.content).length === 0 &&
          composerClipboardPlainText(draft.content) === text)) &&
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
  return true;
}

/**
 * The deadline's settlement, in one window at a time. The stamp is read
 * from main again under the lock: another window, a Clear or the create's
 * own answer may have settled it. Only the sending account may look; the
 * account is checked again once the host answers. A confirmed landing is
 * retried until main saves it. A refused give-up needs a fresh read and lookup.
 */
async function settleAtDeadline(
  draftId: string,
  stamp: LandingSendStamp,
  deps: HeldLandingSendsDeps,
  options: {
    readonly readinessDeadline: () => number;
    readonly resumedBeforeDeadline: boolean;
    readonly waiting: AbortSignal;
    readonly driver: AbortSignal;
  },
): Promise<void> {
  const { readinessDeadline, waiting: signal, driver } = options;
  const target: DeadlineTarget = { ...stamp, lookupBudget: "landing" };
  // Preserve the time a recovered stamp became actionable, including when
  // its first complete view reached this document before the driver mounted.
  let readyBy = readinessDeadline();
  await waitForLandingSendDeadline(stamp.sentAt, signal);
  let resumedReadyBy: number | null = null;
  let readRetries = 0;
  let rejectedNegative = false;
  let retryReadyBy: number | null = null;
  for (;;) {
    if (signal.aborted) return;
    const outcome = await withLock(
      landingSendLock(draftId),
      signal,
      async () => {
        const view = readLandingSendStamps();
        if (view === null || (rejectedNegative && view.coverage !== "complete"))
          return "retry";
        const stamps = { ...view.clearedStamps, ...view.stamps };
        const live = Object.hasOwn(stamps, draftId) ? stamps[draftId] : null;
        if (!sameStamp(live, stamp))
          return view.coverage === "complete" ? "done" : "retry";
        readyBy = readinessDeadline();
        if (options.resumedBeforeDeadline) {
          resumedReadyBy ??= lateReadinessUntil(readyBy);
          readyBy = Math.max(readyBy, resumedReadyBy);
        }
        if (rejectedNegative) {
          retryReadyBy ??= lateReadinessUntil(readyBy);
          readyBy = Math.max(readyBy, retryReadyBy);
        }
        const decided = await decideAtDeadline(target, deps, readyBy);
        if (decided === "awaiting-readiness") return decided;
        if (decided !== "landed") {
          if (signal.aborted) return "done";
          const settled = settleLandingSend({
            draftId,
            stamp,
            outcome: decided,
          });
          if (settled !== "settled") return "recheck";
          applySettled(draftId, stamp, "given-up");
          return "done";
        }
        const release = holdLandingAcks();
        try {
          if (
            (await settleLandingSendOnce(draftId, stamp, "landed", driver)) ===
            "settled"
          )
            applySettled(draftId, stamp, "landed");
        } finally {
          release();
        }
        return "done";
      },
    );
    if (outcome === "done") return;
    if (outcome === "recheck") {
      rejectedNegative = true;
      retryReadyBy = null;
    }
    if (outcome === "awaiting-readiness") {
      readRetries = 0;
      await waitForDeadlineReadiness(target, deps, readyBy, signal);
    } else {
      await waitFor(settlementRetryDelay(readRetries), signal);
      readRetries += 1;
    }
  }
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

type DeadlineTarget = Pick<
  LandingSendStamp,
  "accountId" | "hostId" | "epicId"
> & {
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
  stamp: DeadlineTarget,
  deps: HeldLandingSendsDeps,
  readyBy: number,
): Promise<Exclude<LandingSendSettlement, "given-up"> | "awaiting-readiness"> {
  if (Date.now() > readyBy) return "deadline-given-up";
  const before = sendingAccount(stamp);
  if (before === "elsewhere") return "deadline-given-up";
  const client = before === "signed-in" ? deps.clientFor(stamp.hostId) : null;
  if (client === null)
    return Date.now() < readyBy ? "awaiting-readiness" : "deadline-given-up";
  const timer = new AbortController();
  try {
    const landing = stamp.lookupBudget === "landing";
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
      stamp.chatId === undefined
        ? probeEpicExistence(epicClient, stamp.epicId)
        : readNamedChatExistence(client, stamp);
    const reading =
      stamp.lookupBudget === "transport"
        ? await probe
        : await Promise.race([
            probe,
            waitFor(lookupMs, timer.signal).then(() => "unknown" as const),
          ]);
    const after = sendingAccount(stamp);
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

/**
 * Whether the account that sent `stamp` is this window's: `loading` while
 * this window does not know who is signed in yet.
 */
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

/**
 * Main took the deadline's outcome. Landed: its drafts went in main, and
 * the epic opens here. Given up: the send is over, its handoff failed, and
 * the draft can be sent again.
 */
function applySettled(
  draftId: string,
  stamp: LandingSendStamp,
  outcome: LandingSendOutcome,
): void {
  if (outcome === "landed") {
    // Main told every other window; this one drops its own copy as sent.
    dropSentLandingDraft(draftId, stamp.fingerprint);
    // The epic is the sending account's: checked again now, after main's
    // write and any retry of it.
    if (sendingAccount(stamp) !== "signed-in") return;
    markEpicCreatedThisSession(stamp.epicId, stamp.hostId);
    useEpicCanvasStore.getState().openEpicTabInBackground(stamp.epicId, "");
    toast.info("Task created in the background.");
    return;
  }
  try {
    const state = useInitialChatHandoffStore.getState();
    const scope = {
      hostId: stamp.hostId,
      userId: stamp.accountId,
      epicId: stamp.epicId,
    };
    const handoff = selectInitialChatHandoff(state, scope);
    if (handoff?.status !== "failed")
      state.markFailed(scope, LANDING_SEND_CREATE_FAILED);
  } catch {
    // The handoff is the sending account's; another account has none here.
  }
  toast.error("Couldn't create task.");
}

function sameStamp(
  left: LandingSendStamp | null,
  right: LandingSendStamp,
): boolean {
  return (
    left !== null &&
    left.epicId === right.epicId &&
    left.sentAt === right.sentAt
  );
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

function landingSendLock(draftId: string): string {
  return `traycer:landing-send:${draftId}`;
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
