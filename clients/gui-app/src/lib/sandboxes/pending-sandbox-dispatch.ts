import type { CreateChatResponseV17 } from "@traycer/protocol/host/epic/unary-schemas";
import { mayHaveReachedHost } from "@traycer-clients/shared/host-transport/host-messenger";
import { appLogger } from "@/lib/logger";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { readUndeliveredSendAt } from "@/lib/persist/undelivered-sends-port";
import {
  captureMarkedIssueProof,
  captureMarkedRecordProof,
  type MarkedRecordProof,
} from "@/lib/sandboxes/marked-pending-driver-proof";
import {
  capturePendingSandboxSendReservation,
  ownsPendingSandboxSend,
} from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  deliveryPoint,
  bindArrival,
  finishSandboxDelivery,
  markSandboxDelivery,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  type PendingSendEvent,
  type PendingSendFacts,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  markedPendingSendFacts,
  pendingSandboxIssueCurrent,
  pendingSandboxSendFacts,
  pendingSandboxSendRecordMatches,
  pendingSandboxSendRecordText,
  pendingSendSurfaceKey,
  readPendingSandboxSend,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
} from "@/stores/sandboxes/pending-sandbox-send-store";

// A marked send whose create may have left stays here for this renderer's
// lifetime unless main recorded what became of it (receipt, refusal or
// uncertainty): only the claimed record, replayed after a restart, can issue
// it again.
const dispatchesInFlight = new Set<string>();

/** Whether this renderer already owns the network operation for this send. */
export function pendingDispatchInFlight(id: string): boolean {
  return dispatchesInFlight.has(id);
}

interface PendingDispatchExecution {
  readonly environment: PendingSendFacts;
  readonly create: (current: () => boolean) => Promise<CreateChatResponseV17>;
  readonly register: () => void;
  readonly refuse: () => void;
  readonly finish: (response: CreateChatResponseV17) => void;
  /** Whether a thrown create definitely refused the message. */
  readonly refusal: (error: unknown) => boolean;
  readonly fail: (error: unknown, boundary: number) => void;
}

/** Resolve only after receipt processing and the in-flight guard are finished. */
export async function runPendingDispatch(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  execution: PendingDispatchExecution,
): Promise<void> {
  const { environment } = execution;
  const plan = transitionPendingSend(
    pendingSendState(send, "none"),
    "observe",
    pendingSandboxSendFacts(send.id, {
      ...environment,
      inFlight: dispatchesInFlight.has(send.id),
    }),
  );
  if (!plan.effects.includes("dispatch")) return;
  // Do not write our boundary over progress another window already made.
  if (!pendingSandboxIssueCurrent(send, dispatch, send.observationRequestedAt))
    return;
  dispatchesInFlight.add(send.id);
  try {
    const boundary = usePendingSandboxSendStore
      .getState()
      .holdObservation(send.id, plan);
    if (boundary === null) return;
    let response: CreateChatResponseV17;
    bindArrival(send.id, dispatch.delivery.sandboxId, dispatch.delivery.hostId);
    markSandboxDelivery(send.id, "issue");
    try {
      response = await execution.create(() => {
        const live = readPendingSandboxSend(send.id);
        if (
          live === null ||
          live.observationRequestedAt !== boundary ||
          !sameDispatch(live, dispatch) ||
          live.stopRequested ||
          live.ended ||
          live.returnRequested !== undefined
        )
          return false;
        const facts = pendingSandboxSendFacts(
          send.id,
          UNKNOWN_PENDING_SEND_FACTS,
        );
        return (
          facts.current &&
          facts.owns &&
          facts.accountActive &&
          pendingSandboxIssueCurrent(send, dispatch, boundary)
        );
      });
    } catch (error: unknown) {
      finishSandboxDelivery(
        send.id,
        execution.refusal(error) ? "refused" : "failed",
      );
      execution.fail(error, boundary);
      return;
    }
    markSandboxDelivery(send.id, "answer");
    if (response.refusal !== undefined) {
      finishSandboxDelivery(send.id, "refused");
      execution.refuse();
      return;
    }
    let handoffFailed = false;
    try {
      deliveryPoint(send.id, "callback", {});
      execution.register();
    } catch {
      handoffFailed = true;
    }
    try {
      const receiptOwnership = ownsPendingSandboxSend(send.id);
      deliveryPoint(send.id, "receiptStore", {});
      const recorded = usePendingSandboxSendStore
        .getState()
        .markDelivered(send.id, dispatch.delivery);
      deliveryPoint(send.id, "receiptAck", {
        result: recorded ? "recorded" : "failed",
      });
      if (!recorded) {
        finishSandboxDelivery(send.id, "unrecorded");
        return;
      }
      markSandboxDelivery(send.id, "receipt");
      finishSandboxDelivery(send.id, "delivered");
      const receipt = transitionPendingSend(
        { ...plan.state, phase: "accepted" },
        "receipt-saved",
        {
          ...pendingSandboxSendFacts(send.id, {
            ...environment,
            host: "awake",
            observation: {
              kind: "dispatch-result",
              chatId: dispatch.input.chatId,
              hostId: dispatch.input.hostId,
            },
          }),
          owns: receiptOwnership,
        },
      );
      if (!receipt.effects.includes("finish-ui")) return;
      useStagedSandboxStore.getState().clear(pendingSendSurfaceKey(send.id));
      execution.finish(response);
    } finally {
      if (handoffFailed)
        appLogger.errorWithFields(
          "[pending-send] chat handoff publication failed",
          { pendingId: send.id },
        );
    }
  } finally {
    dispatchesInFlight.delete(send.id);
  }
}

interface MarkedPendingDispatchExecution {
  readonly environment: PendingSendFacts;
  /**
   * The caller's reservation and client. Not its render: each main write
   * reloads the store and re-renders the caller, which must not end the run.
   */
  readonly operationCurrent: () => boolean;
  /**
   * The caller's reservation alone. Recording what the host answered needs
   * no live client: a client replaced after the answer cannot strand it.
   * Nothing issues under it.
   */
  readonly recordCurrent: () => boolean;
  /** `issueCurrent` is read at the transport's issue boundary and each resend. */
  readonly create: (
    issueCurrent: () => boolean,
  ) => Promise<CreateChatResponseV17>;
  readonly register: () => void;
  readonly finish: (response: CreateChatResponseV17) => void;
  /** The legacy classification: whether a failed create was definitely refused. */
  readonly refusal: (error: unknown) => boolean;
  /** The legacy known refusal's report and what it says, once main recorded it. */
  readonly reportRefusal: (error: unknown, reportNotSent: boolean) => void;
}

function sameDispatch(
  send: PendingSandboxSend | undefined,
  dispatch: PendingSandboxSendDispatch,
): send is PendingSandboxSend {
  const current = send?.dispatch ?? null;
  return (
    current !== null &&
    current.status === "sending" &&
    JSON.stringify(current.input) === JSON.stringify(dispatch.input) &&
    JSON.stringify(current.delivery) === JSON.stringify(dispatch.delivery)
  );
}

/** Main told no window of this window's own write, so this window reloads it. */
async function reloadMarkedRecords(stage: boolean): Promise<void> {
  await Promise.all([
    usePendingSandboxSendStore.persist.rehydrate(),
    stage ? useStagedSandboxStore.persist.rehydrate() : Promise.resolve(),
  ]);
}

type MarkedDispatchEvent =
  | "known-refusal"
  | "transport-fail"
  | "receipt-write-failed";

interface MarkedDispatchOutcome {
  /** Main's answer; `held` wrote nothing, so nothing is reloaded for it. */
  readonly result: "recorded" | "held" | "uncertain";
  /** The kernel's report-not-sent, for a recorded refusal. */
  readonly reportNotSent: boolean;
}

/**
 * Record what became of a claimed create under a fresh record proof, by the
 * same kernel decision the legacy adapter takes: a definite refusal ends the
 * claim and fails the stage as not sent; any other failure, or an acceptance
 * whose receipt was not recorded, leaves the claim uncertain for Retry. A
 * refusal is recorded only where legacy reports it not sent (this account,
 * this owner); otherwise the claim stays, to be sent again later, as legacy's
 * clean, unclaimed record is.
 */
function recordMarkedDispatchOutcome(
  id: string,
  dispatch: PendingSandboxSendDispatch,
  event: MarkedDispatchEvent,
  recordCurrent: () => boolean,
): MarkedDispatchOutcome {
  let result: "recorded" | "held" | "uncertain" = "held";
  let reportNotSent = false;
  const send = usePendingSandboxSendStore.getState().sends[id];
  const proof = sameDispatch(send, dispatch)
    ? captureMarkedRecordProof(send, recordCurrent, false)
    : null;
  if (proof !== null) {
    try {
      const stored = pendingSendState(send, "none");
      const decision = transitionPendingSend(
        event === "receipt-write-failed"
          ? { ...stored, phase: "accepted" }
          : stored,
        event,
        markedPendingSendFacts(
          id,
          {
            ...UNKNOWN_PENDING_SEND_FACTS,
            observation: {
              kind: "dispatch-result",
              chatId: dispatch.input.chatId,
              hostId: dispatch.input.hostId,
            },
          },
          { state: proof.state, current: proof.proved },
        ),
      );
      if (
        proof.state === "claimed" &&
        event === "known-refusal" &&
        decision.effects.includes("report-not-sent")
      ) {
        result = proof.refuse();
        reportNotSent = true;
      } else if (
        proof.state === "claimed" &&
        event !== "known-refusal" &&
        decision.effects.includes("uncertain")
      ) {
        result = proof.uncertain();
      }
    } finally {
      proof.release();
    }
  }
  return { result, reportNotSent: result === "recorded" && reportNotSent };
}

/**
 * What main serves now for the claim this window may have sent: that exact
 * claim, bound by the boundary its run observed, so a later claim of the
 * same send is never mistaken for it.
 */
function servedMarkedDispatch(
  id: string,
  dispatch: PendingSandboxSendDispatch,
  boundary: number,
): {
  readonly state: "sending" | "uncertain" | "refused" | "delivered" | "settled";
  readonly raw: string | null;
} {
  const read = readUndeliveredSendAt(
    recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), id),
  );
  if (read.value === null || read.value === UNDELIVERED_SEND_TOMBSTONE)
    return { state: "settled", raw: null };
  const served: unknown = JSON.parse(read.value);
  if (!isFieldRecord(served) || served.observationRequestedAt !== boundary)
    return { state: "settled", raw: read.value };
  if (!Object.hasOwn(served, "dispatch") || served.dispatch === null) {
    if (Object.hasOwn(served, "returnRequested"))
      return { state: "settled", raw: read.value };
    return {
      state: served.delivery === null ? "refused" : "delivered",
      raw: read.value,
    };
  }
  if (
    !isFieldRecord(served.dispatch) ||
    JSON.stringify(served.dispatch.input) !== JSON.stringify(dispatch.input) ||
    JSON.stringify(served.dispatch.delivery) !==
      JSON.stringify(dispatch.delivery)
  )
    return { state: "settled", raw: read.value };
  return {
    state: served.dispatch.status === "uncertain" ? "uncertain" : "sending",
    raw: read.value,
  };
}

const SETTLE_FIRST_MS = 1_000;
const SETTLE_MAX_MS = 30_000;

interface MarkedLatchSettle {
  readonly id: string;
  readonly dispatch: PendingSandboxSendDispatch;
  /** The boundary the run observed; it names this claim. */
  readonly boundary: number;
  readonly event: MarkedDispatchEvent;
  /** A refusal main recorded: legacy's report and what it says. */
  readonly onRefused: ((reportNotSent: boolean) => void) | null;
  /** A receipt that landed though its answer was uncertain: legacy finishes on readback. */
  readonly onDelivered: (() => void) | null;
}

/**
 * A kept latch settles once main serves what became of this claim: whatever
 * it serves other than this exact claim still sending schedules no run, so
 * the latch goes, with legacy's refusal report or receipt finish where main
 * recorded those. While it still serves it sending, the outcome is recorded
 * again, with backoff, under a fresh record proof whenever this window owns
 * the send. Only that attempt reloads the store, and only when this window's
 * copy differs from main's. Nothing here issues.
 */
function settleMarkedLatch(settle: MarkedLatchSettle, delayMs: number): void {
  const { id, dispatch, boundary, event } = settle;
  setTimeout(() => {
    void (async () => {
      if (!dispatchesInFlight.has(id)) return;
      const served = servedMarkedDispatch(id, dispatch, boundary);
      if (served.state !== "sending") {
        await settleServedMarkedLatch(settle, served.state);
        return;
      }
      const outcome = await recordLatchedMarkedOutcome(settle, served.raw);
      if (outcome.result === "recorded") {
        dispatchesInFlight.delete(id);
        await reloadMarkedRecords(event === "known-refusal");
        if (event === "known-refusal")
          settle.onRefused?.(outcome.reportNotSent);
        return;
      }
      if (outcome.result === "uncertain")
        await reloadMarkedRecords(event === "known-refusal");
      settleMarkedLatch(settle, Math.min(SETTLE_MAX_MS, delayMs * 2));
    })().catch(() => {
      settleMarkedLatch(settle, Math.min(SETTLE_MAX_MS, delayMs * 2));
    });
  }, delayMs);
}

/** Main serves this claim other than sending: the latch goes, with legacy's report or finish. */
async function settleServedMarkedLatch(
  settle: MarkedLatchSettle,
  state: "uncertain" | "refused" | "delivered" | "settled",
): Promise<void> {
  dispatchesInFlight.delete(settle.id);
  if (state === "settled") return;
  await reloadMarkedRecords(state === "refused");
  if (state === "refused") settle.onRefused?.(settle.event === "known-refusal");
  if (state === "delivered") settle.onDelivered?.();
}

/** Record the latched outcome again, when this window owns the send and holds main's claim. */
async function recordLatchedMarkedOutcome(
  settle: MarkedLatchSettle,
  servedRaw: string | null,
): Promise<MarkedDispatchOutcome> {
  const { id, dispatch, boundary, event } = settle;
  const reservation = capturePendingSandboxSendReservation(id);
  if (reservation === null) return { result: "held", reportNotSent: false };
  const memory = readPendingSandboxSend(id);
  if (memory === null || !pendingSandboxSendRecordMatches(servedRaw, memory))
    await usePendingSandboxSendStore.persist.rehydrate();
  if (readPendingSandboxSend(id)?.observationRequestedAt !== boundary)
    return { result: "held", reportNotSent: false };
  return recordMarkedDispatchOutcome(id, dispatch, event, reservation);
}

/**
 * Main writes a marked send's claim. Whatever it answered, this window then
 * reloads the record: main tells no window about that window's own write.
 * `operationCurrent` has the same contract as the dispatch's. `unproved`:
 * nothing was asked of main (no proof, or the kernel did not claim), so no
 * claim failed.
 */
export async function claimMarkedPendingDispatch(
  send: PendingSandboxSend,
  claim: PendingSandboxSendDispatch,
  operationCurrent: () => boolean,
): Promise<"claimed" | "held" | "uncertain" | "unproved"> {
  if (dispatchesInFlight.has(send.id)) return "unproved";
  const proof = captureMarkedIssueProof(send, operationCurrent);
  if (proof === null) return "unproved";
  let result: "claimed" | "held" | "uncertain" | "unproved" = "unproved";
  try {
    const stage = readStagedSandbox(pendingSendSurfaceKey(send.id));
    const decision = transitionPendingSend(
      pendingSendState(send, "none"),
      "prepared",
      markedPendingSendFacts(
        send.id,
        {
          ...UNKNOWN_PENDING_SEND_FACTS,
          modelReady: true,
          stageCurrent:
            stage?.phase === "handoff" &&
            stage.createdHostId === claim.input.hostId &&
            stage.failure === null,
        },
        proof,
      ),
    );
    if (
      proof.state === "unclaimed" &&
      decision.effects.includes("persist-claim")
    ) {
      const claimed: PendingSandboxSendDispatch = structuredClone(claim);
      deliveryPoint(send.id, "claim", {
        chatId: claim.delivery.chatId,
        path: "ipc",
      });
      result = proof.claim(
        pendingSandboxSendRecordText({
          ...send,
          dispatch: claimed,
          observationRequestedAt: Date.now(),
        }),
      );
    }
  } finally {
    proof.release();
  }
  deliveryPoint(send.id, "claimBoundary", { result });
  if (result !== "held" && result !== "unproved") {
    await usePendingSandboxSendStore.persist.rehydrate();
    deliveryPoint(send.id, "reload", { result });
  }
  if (result === "claimed") markSandboxDelivery(send.id, "claimed");
  return result;
}

/**
 * Resolve only after the claimed request, its receipt, the UI callbacks and
 * the in-flight guard are finished. After each main write this window reloads
 * the record, and a fresh proof over it must hold before anything else leaves.
 */
export async function runMarkedPendingDispatch(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  execution: MarkedPendingDispatchExecution,
): Promise<void> {
  if (dispatchesInFlight.has(send.id)) return;
  dispatchesInFlight.add(send.id);
  const latch: MarkedRunLatch = {
    mayHaveLeft: false,
    settle: null,
    boundary: null,
  };
  try {
    const observed = await observeMarkedRun(send, dispatch, execution);
    if (observed === null) return;
    latch.boundary = observed.send.observationRequestedAt ?? null;
    const answer = await issueMarkedCreate(observed, execution, latch);
    if (answer === null) return;
    if (!answer.answered || answer.response.refusal !== undefined) {
      await recordMarkedCreateFailure(
        { send, dispatch, execution, latch },
        answer,
      );
      return;
    }
    await recordMarkedCreateReceipt(
      { send, dispatch, execution, latch },
      answer.response,
      observed.plan,
    );
  } finally {
    releaseMarkedRun(send.id, dispatch, latch);
  }
}

/** What a run may have left behind it, for the latch it keeps. */
interface MarkedRunLatch {
  mayHaveLeft: boolean;
  /** A kept latch settles from what main serves; see settleMarkedLatch. */
  settle: Omit<MarkedLatchSettle, "id" | "dispatch" | "boundary"> | null;
  boundary: number | null;
}

interface MarkedRun {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly execution: MarkedPendingDispatchExecution;
  readonly latch: MarkedRunLatch;
}

type MarkedCreateAnswer =
  | { readonly answered: true; readonly response: CreateChatResponseV17 }
  | { readonly answered: false; readonly error: unknown };

/** The run's boundary, written by main for a claim the kernel dispatches, and the record it reloaded. */
async function observeMarkedRun(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  execution: MarkedPendingDispatchExecution,
): Promise<{
  readonly plan: PendingSendTransition;
  readonly send: PendingSandboxSend;
  readonly raw: string;
} | null> {
  const proof = captureMarkedIssueProof(send, execution.operationCurrent);
  if (proof === null) return null;
  let plan: PendingSendTransition;
  try {
    plan = transitionPendingSend(
      pendingSendState(send, "none"),
      "observe",
      markedPendingSendFacts(
        send.id,
        { ...execution.environment, inFlight: false },
        proof,
      ),
    );
  } catch (error: unknown) {
    proof.release();
    throw error;
  }
  if (
    proof.state !== "claimed" ||
    !sameDispatch(send, dispatch) ||
    !plan.effects.includes("dispatch")
  ) {
    proof.release();
    return null;
  }
  deliveryPoint(send.id, "observe", { chatId: dispatch.delivery.chatId });
  const observed = proof.observe();
  deliveryPoint(send.id, "observed", {
    result: typeof observed === "string" ? observed : "accepted",
  });
  // A held observation wrote nothing; reloading for it could only ask again.
  if (observed === "held") return null;
  await usePendingSandboxSendStore.persist.rehydrate();
  if (typeof observed === "string") return null;
  const observedSend = usePendingSandboxSendStore.getState().sends[send.id];
  return sameDispatch(observedSend, dispatch)
    ? { plan, send: observedSend, raw: observed.raw }
    : null;
}

/**
 * The observation reply is data: only a fresh claimed proof over those exact
 * bytes may issue. `null` when nothing was issued.
 */
async function issueMarkedCreate(
  observed: { readonly send: PendingSandboxSend; readonly raw: string },
  execution: MarkedPendingDispatchExecution,
  latch: MarkedRunLatch,
): Promise<MarkedCreateAnswer | null> {
  const issue = captureMarkedIssueProof(
    observed.send,
    execution.operationCurrent,
  );
  if (issue === null) return null;
  try {
    if (
      issue.state !== "claimed" ||
      issue.raw !== observed.raw ||
      !issue.current()
    )
      return null;
    latch.mayHaveLeft = true;
    const target = observed.send.dispatch?.delivery;
    if (target) bindArrival(observed.send.id, target.sandboxId, target.hostId);
    markSandboxDelivery(observed.send.id, "issue");
    try {
      const response = await execution.create(issue.current);
      markSandboxDelivery(observed.send.id, "answer");
      return { answered: true, response };
    } catch (error: unknown) {
      deliveryPoint(observed.send.id, "issueFailed", {});
      if (!mayHaveReachedHost(error)) latch.mayHaveLeft = false;
      appLogger.errorWithFields("[pending-send] marked create did not answer", {
        pendingId: observed.send.id,
        mayHaveDispatched: latch.mayHaveLeft,
      });
      return { answered: false, error };
    }
  } finally {
    issue.release();
  }
}

/**
 * A definite refusal is not sent; every other failure, the fence's not-sent
 * included, is uncertain until the person's Retry.
 */
async function recordMarkedCreateFailure(
  run: MarkedRun,
  answer: MarkedCreateAnswer,
): Promise<void> {
  const { send, dispatch, execution, latch } = run;
  const error = answer.answered ? null : answer.error;
  const refused = answer.answered || execution.refusal(error);
  finishSandboxDelivery(send.id, refused ? "refused" : "failed");
  if (answer.answered)
    appLogger.errorWithFields("[pending-send] marked create was refused", {
      pendingId: send.id,
    });
  const event = refused ? "known-refusal" : "transport-fail";
  const onRefused = refused
    ? (reportNotSent: boolean): void =>
        execution.reportRefusal(error, reportNotSent)
    : null;
  const outcome = recordMarkedDispatchOutcome(
    send.id,
    dispatch,
    event,
    execution.recordCurrent,
  );
  if (outcome.result === "recorded") {
    // Released before the reload, so the reloaded row offers its Retry.
    latch.mayHaveLeft = false;
    dispatchesInFlight.delete(send.id);
  } else if (latch.mayHaveLeft) {
    latch.settle = { event, onRefused, onDelivered: null };
  }
  if (outcome.result !== "held") await reloadMarkedRecords(refused);
  if (outcome.result === "recorded") onRefused?.(outcome.reportNotSent);
}

/** The host accepted the claim: main records its receipt, and the UI finishes as legacy's does. */
async function recordMarkedCreateReceipt(
  run: MarkedRun,
  response: CreateChatResponseV17,
  plan: PendingSendTransition,
): Promise<void> {
  const { send, dispatch, execution, latch } = run;
  let handoffFailed = false;
  try {
    deliveryPoint(send.id, "callback", {});
    execution.register();
  } catch {
    handoffFailed = true;
  }
  try {
    const receiptOwnership = ownsPendingSandboxSend(send.id);
    const recorded = await recordMarkedReceiptWhenServed(
      send,
      dispatch,
      execution.recordCurrent,
    );
    if (recorded !== "recorded") {
      finishSandboxDelivery(send.id, "unrecorded");
      await recordUnsavedMarkedReceipt(run, response, recorded);
      return;
    }
    latch.mayHaveLeft = false;
    // Before the reload, which takes the delivered send's driver away.
    markSandboxDelivery(send.id, "receipt");
    finishSandboxDelivery(send.id, "delivered");
    await usePendingSandboxSendStore.persist.rehydrate();
    const receipt = transitionPendingSend(
      { ...plan.state, phase: "accepted" },
      "receipt-saved",
      {
        ...markedPendingSendFacts(
          send.id,
          {
            ...execution.environment,
            host: "awake",
            observation: {
              kind: "dispatch-result",
              chatId: dispatch.input.chatId,
              hostId: dispatch.input.hostId,
            },
          },
          "recorded",
        ),
        owns: receiptOwnership,
      },
    );
    if (!receipt.effects.includes("finish-ui")) return;
    useStagedSandboxStore.getState().clear(pendingSendSurfaceKey(send.id));
    execution.finish(response);
  } finally {
    if (handoffFailed)
      appLogger.errorWithFields(
        "[pending-send] chat handoff publication failed",
        { pendingId: send.id },
      );
  }
}

/** How long a receipt main holds is asked for again. */
const RECEIPT_RETRY_DELAYS_MS: readonly number[] = [100, 400, 1_500, 5_000];

/** A held receipt wrote nothing, so it is asked again while it is still wanted. */
async function askWhileReceiptHeld(
  ask: () => Promise<"recorded" | "held" | "uncertain">,
  wanted: () => boolean,
): Promise<"recorded" | "held" | "uncertain"> {
  let result = await ask();
  for (const delayMs of RECEIPT_RETRY_DELAYS_MS) {
    if (result !== "held" || !wanted()) return result;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (!wanted()) return result;
    await usePendingSandboxSendStore.persist.rehydrate();
    if (!wanted()) return result;
    result = await ask();
  }
  return result;
}

/**
 * The accepted claim's receipt, before it is called uncertain. A window closed
 * meanwhile leaves the claim sending, and its next run sends the same IDs again.
 */
function recordMarkedReceiptWhenServed(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  recordCurrent: () => boolean,
): Promise<"recorded" | "held" | "uncertain"> {
  return askWhileReceiptHeld(
    () => Promise.resolve(recordMarkedReceipt(send, dispatch, recordCurrent)),
    () => true,
  );
}

function recordMarkedReceipt(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  recordCurrent: () => boolean,
): "recorded" | "held" | "uncertain" {
  const accepted = usePendingSandboxSendStore.getState().sends[send.id];
  const proof = sameDispatch(accepted, dispatch)
    ? captureMarkedRecordProof(accepted, recordCurrent, false)
    : null;
  if (proof === null) {
    deliveryPoint(send.id, "receiptHeld", {});
    return "held";
  }
  try {
    deliveryPoint(send.id, "receiptIPC", {});
    const result = proof.receipt();
    deliveryPoint(send.id, "receiptAck", { result });
    return result;
  } finally {
    proof.release();
  }
}

/**
 * Accepted, but its receipt is not recorded: uncertain with Retry, as legacy
 * falls back. The Retry repeats the same IDs, which the host answers for the
 * chat it already holds. A latch kept here settles from what main serves.
 */
async function recordUnsavedMarkedReceipt(
  run: MarkedRun,
  response: CreateChatResponseV17,
  recorded: "held" | "uncertain",
): Promise<void> {
  const { send, dispatch, execution, latch } = run;
  if (recorded === "uncertain")
    await usePendingSandboxSendStore.persist.rehydrate();
  const outcome = recordMarkedDispatchOutcome(
    send.id,
    dispatch,
    "receipt-write-failed",
    execution.recordCurrent,
  );
  if (outcome.result === "recorded") {
    latch.mayHaveLeft = false;
    dispatchesInFlight.delete(send.id);
  } else {
    latch.settle = {
      event: "receipt-write-failed",
      onRefused: null,
      // A receipt main kept though it answered uncertain finishes as legacy's readback does.
      onDelivered: () => {
        if (!ownsPendingSandboxSend(send.id)) return;
        useStagedSandboxStore.getState().clear(pendingSendSurfaceKey(send.id));
        execution.finish(response);
      },
    };
  }
  if (outcome.result !== "held") await reloadMarkedRecords(false);
}

/** The run's guard goes, unless a create may have left: that latch settles from what main serves. */
function releaseMarkedRun(
  id: string,
  dispatch: PendingSandboxSendDispatch,
  latch: MarkedRunLatch,
): void {
  if (!latch.mayHaveLeft) {
    dispatchesInFlight.delete(id);
    return;
  }
  if (!dispatchesInFlight.has(id) || latch.boundary === null) return;
  // A throw before the outcome was chosen still settles: as uncertain.
  settleMarkedLatch(
    {
      id,
      dispatch,
      boundary: latch.boundary,
      ...(latch.settle ?? {
        event: "transport-fail",
        onRefused: null,
        onDelivered: null,
      }),
    },
    SETTLE_FIRST_MS,
  );
}

/**
 * Take the person's Retry of an uncertain marked claim, as the legacy owner's
 * `consume-retry` does: main checks the request it holds now and returns the
 * claim to sending with a strictly later boundary. The run then proves it
 * afresh. Single-flight with the run; the guard is released before the reload,
 * so the reload can schedule that run. A held answer wrote nothing and is not
 * reloaded.
 */
export async function retryMarkedPendingDispatch(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  environment: PendingSendFacts,
  recordCurrent: () => boolean,
): Promise<{
  readonly result: "recorded" | "held" | "uncertain";
  readonly wake: boolean;
}> {
  const requestId = send.retryRequest?.id;
  if (
    requestId === undefined ||
    requestId === send.retryHandledId ||
    !markedDispatchRetryable(dispatch) ||
    (send.dispatch ?? null) !== dispatch ||
    dispatchesInFlight.has(send.id)
  )
    return { result: "held", wake: false };
  dispatchesInFlight.add(send.id);
  let result: "recorded" | "held" | "uncertain" = "held";
  let wake = false;
  try {
    const proof = captureMarkedRecordProof(send, recordCurrent, false);
    if (proof === null) return { result: "held", wake: false };
    try {
      const decision = transitionPendingSend(
        pendingSendState(send, "none"),
        "consume-retry",
        markedPendingSendFacts(
          send.id,
          { ...environment, inFlight: false, retryAction: "send-again" },
          { state: proof.state, current: proof.proved },
        ),
      );
      if (
        proof.state === "claimed" &&
        decision.effects.includes("acknowledge-retry") &&
        decision.effects.includes("retry")
      ) {
        result = proof.retry(requestId);
        wake = decision.effects.includes("wake");
      }
    } finally {
      proof.release();
    }
  } finally {
    dispatchesInFlight.delete(send.id);
  }
  if (result !== "held") await usePendingSandboxSendStore.persist.rehydrate();
  return { result, wake: result === "recorded" && wake };
}

/** A claim the person may Retry: uncertain, or held by its refused wake (a latched blocker). */
export function markedDispatchRetryable(
  dispatch: PendingSandboxSendDispatch,
): boolean {
  return dispatch.status === "uncertain" || dispatch.blocker === "wake";
}

/** An observed claim main records under a fresh record proof, never mid-run. */
export interface MarkedClaimRecord {
  readonly send: PendingSandboxSend;
  readonly dispatch: PendingSandboxSendDispatch;
  readonly environment: PendingSendFacts;
  readonly recordCurrent: () => boolean;
}

async function writeObservedMarkedClaim(
  claim: MarkedClaimRecord,
  write: (proof: MarkedRecordProof) => "recorded" | "held" | "uncertain",
): Promise<"recorded" | "held" | "uncertain"> {
  const { send, dispatch, recordCurrent } = claim;
  if (!sameDispatch(send, dispatch) || dispatchesInFlight.has(send.id))
    return "held";
  dispatchesInFlight.add(send.id);
  let result: "recorded" | "held" | "uncertain" = "held";
  try {
    const proof = captureMarkedRecordProof(send, recordCurrent, false);
    if (proof === null) return "held";
    try {
      result = write(proof);
    } finally {
      proof.release();
    }
  } finally {
    dispatchesInFlight.delete(send.id);
  }
  if (result !== "held") await usePendingSandboxSendStore.persist.rehydrate();
  return result;
}

/**
 * The chat holds an uncertain claim's message: the host took it, so main
 * records its receipt. Each ask reads the claim afresh, and asking ends once
 * the reservation is lost, `mounted` is false or the claim is another one.
 */
export function recordObservedMarkedReceipt(
  id: string,
  claim: PendingSandboxSendDispatch,
  recordCurrent: () => boolean,
  mounted: () => boolean,
): Promise<"recorded" | "held" | "uncertain"> {
  const held = (): PendingSandboxSend | null => {
    const send = readPendingSandboxSend(id);
    const current = send?.dispatch ?? null;
    return current !== null &&
      current.status === "uncertain" &&
      JSON.stringify(current.input) === JSON.stringify(claim.input) &&
      JSON.stringify(current.delivery) === JSON.stringify(claim.delivery)
      ? send
      : null;
  };
  return askWhileReceiptHeld(
    async () => {
      const send = held();
      if (send === null || dispatchesInFlight.has(id)) return "held";
      dispatchesInFlight.add(id);
      let result: "recorded" | "held" | "uncertain" = "held";
      try {
        const proof = captureMarkedRecordProof(send, recordCurrent, false);
        if (proof === null) return "held";
        try {
          if (proof.state === "claimed") {
            deliveryPoint(id, "receiptIPC", { retry: true });
            result = proof.receipt();
            deliveryPoint(id, "receiptAck", { result });
          }
        } finally {
          proof.release();
        }
      } finally {
        dispatchesInFlight.delete(id);
      }
      if (result !== "held")
        await usePendingSandboxSendStore.persist.rehydrate();
      return result;
    },
    () => mounted() && recordCurrent() && held() !== null,
  );
}

/**
 * The wake a marked Retry asked for was refused: main records the claim held
 * by the wake, with the server's code for its line, as the legacy lifecycle
 * does on `wake-failed`.
 */
export function recordMarkedWakeFailure(
  claim: MarkedClaimRecord,
  wake: {
    readonly requestedAt: number;
    readonly failureCode: string | undefined;
  },
): Promise<"recorded" | "held" | "uncertain"> {
  const { send, dispatch, environment } = claim;
  if (dispatch.blocker !== undefined) return Promise.resolve("held");
  return writeObservedMarkedClaim(claim, (proof) => {
    const decision = transitionPendingSend(
      pendingSendState(send, "none"),
      "wake-failed",
      markedPendingSendFacts(
        send.id,
        {
          ...environment,
          inFlight: false,
          wakeInFlight: true,
          observation: {
            kind: "wake-result",
            requestedAt: wake.requestedAt,
            failureCode: wake.failureCode,
          },
        },
        { state: proof.state, current: proof.proved },
      ),
    );
    return proof.state === "claimed" &&
      decision.state.blocker === "wake" &&
      decision.effects.includes("report-not-sent")
      ? proof.wakeFailed(wake.failureCode ?? null)
      : "held";
  });
}

/**
 * The legacy owner records an observed claim as uncertain when its sandbox
 * rests or its client is gone, so the row offers Retry; main records a marked one.
 */
export function recordObservedMarkedUncertainty(
  claim: MarkedClaimRecord,
  event: PendingSendEvent,
): Promise<"recorded" | "held" | "uncertain"> {
  const { send, environment } = claim;
  return writeObservedMarkedClaim(claim, (proof) => {
    const decision = transitionPendingSend(
      pendingSendState(send, "none"),
      event,
      markedPendingSendFacts(
        send.id,
        { ...environment, inFlight: false },
        { state: proof.state, current: proof.proved },
      ),
    );
    return proof.state === "claimed" &&
      decision.state.phase === "uncertain" &&
      decision.effects.includes("uncertain")
      ? proof.uncertain()
      : "held";
  });
}
