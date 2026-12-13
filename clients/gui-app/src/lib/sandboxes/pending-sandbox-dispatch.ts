import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import { mayHaveReachedHost } from "@traycer-clients/shared/host-transport/host-messenger";
import { appLogger } from "@/lib/logger";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { readUndeliveredSendAt } from "@/lib/persist/undelivered-sends-port";
import { captureMarkedIssueProof, captureMarkedRecordProof } from "@/lib/sandboxes/marked-pending-driver-proof";
import {
  capturePendingSandboxSendReservation,
  ownsPendingSandboxSend,
} from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  type PendingSendEvent,
  type PendingSendFacts,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import { readStagedSandbox, useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  markedPendingSendFacts,
  pendingSandboxSendFacts,
  pendingSandboxSendRecordText,
  pendingSendSurfaceKey,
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
  readonly create: () => Promise<CreateChatResponseV12>;
  readonly register: () => void;
  readonly refuse: () => void;
  readonly finish: (response: CreateChatResponseV12) => void;
  readonly fail: (error: unknown) => void;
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
  dispatchesInFlight.add(send.id);
  try {
    if (usePendingSandboxSendStore.getState().holdObservation(send.id, plan) === null) return;
    let response: CreateChatResponseV12;
    try {
      response = await execution.create();
    } catch (error: unknown) {
      execution.fail(error);
      return;
    }
    if (response.refusal !== undefined) {
      execution.refuse();
      return;
    }
    let handoffFailed = false;
    try { execution.register(); } catch { handoffFailed = true; }
    try {
      const receiptOwnership = ownsPendingSandboxSend(send.id);
      const recorded = usePendingSandboxSendStore.getState().markDelivered(send.id, dispatch.delivery);
      if (!recorded) return;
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
        appLogger.errorWithFields("[pending-send] chat handoff publication failed", { pendingId: send.id });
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
  readonly create: (issueCurrent: () => boolean) => Promise<CreateChatResponseV12>;
  readonly register: () => void;
  readonly finish: (response: CreateChatResponseV12) => void;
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

type MarkedDispatchEvent = "known-refusal" | "transport-fail" | "receipt-write-failed";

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
  const proof = sameDispatch(send, dispatch) ? captureMarkedRecordProof(send, recordCurrent) : null;
  if (proof !== null) {
    try {
      const stored = pendingSendState(send, "none");
      const decision = transitionPendingSend(
        event === "receipt-write-failed" ? { ...stored, phase: "accepted" } : stored,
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
      if (proof.state === "claimed" && event === "known-refusal" && decision.effects.includes("report-not-sent")) {
        result = proof.refuse();
        reportNotSent = true;
      } else if (proof.state === "claimed" && event !== "known-refusal" && decision.effects.includes("uncertain")) {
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
): { readonly state: "sending" | "uncertain" | "refused" | "delivered" | "settled"; readonly raw: string | null } {
  const read = readUndeliveredSendAt(recordMapStorageKey(persistKey(STORE_KEYS.pendingSandboxSend), id));
  if (read.value === null || read.value === UNDELIVERED_SEND_TOMBSTONE) return { state: "settled", raw: null };
  const served: unknown = JSON.parse(read.value);
  if (!isFieldRecord(served) || served.observationRequestedAt !== boundary) return { state: "settled", raw: read.value };
  if (served.dispatch === null || served.dispatch === undefined) {
    if (served.returnRequested !== undefined) return { state: "settled", raw: read.value };
    return { state: served.delivery === null ? "refused" : "delivered", raw: read.value };
  }
  if (!isFieldRecord(served.dispatch) ||
      JSON.stringify(served.dispatch.input) !== JSON.stringify(dispatch.input) ||
      JSON.stringify(served.dispatch.delivery) !== JSON.stringify(dispatch.delivery)) return { state: "settled", raw: read.value };
  return { state: served.dispatch.status === "uncertain" ? "uncertain" : "sending", raw: read.value };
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
        dispatchesInFlight.delete(id);
        if (served.state !== "uncertain" && served.state !== "refused" && served.state !== "delivered") return;
        await reloadMarkedRecords(served.state === "refused");
        if (served.state === "refused") settle.onRefused?.(event === "known-refusal");
        if (served.state === "delivered") settle.onDelivered?.();
        return;
      }
      const reservation = capturePendingSandboxSendReservation(id);
      let result: MarkedDispatchOutcome["result"] = "held";
      let reportNotSent = false;
      if (reservation !== null) {
        const memory = usePendingSandboxSendStore.getState().sends[id];
        if (memory === undefined || pendingSandboxSendRecordText(memory) !== served.raw)
          await usePendingSandboxSendStore.persist.rehydrate();
        const latest = usePendingSandboxSendStore.getState().sends[id];
        if (latest?.observationRequestedAt === boundary) {
          const outcome = recordMarkedDispatchOutcome(id, dispatch, event, reservation);
          result = outcome.result;
          reportNotSent = outcome.reportNotSent;
        }
      }
      if (result === "recorded") {
        dispatchesInFlight.delete(id);
        await reloadMarkedRecords(event === "known-refusal");
        if (event === "known-refusal") settle.onRefused?.(reportNotSent);
        return;
      }
      if (result === "uncertain") await reloadMarkedRecords(event === "known-refusal");
      settleMarkedLatch(settle, Math.min(SETTLE_MAX_MS, delayMs * 2));
    })().catch(() => {
      settleMarkedLatch(settle, Math.min(SETTLE_MAX_MS, delayMs * 2));
    });
  }, delayMs);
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
  input: PendingSandboxSendDispatch["input"],
  delivery: PendingSandboxSendDispatch["delivery"],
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
            stage.createdHostId === input.hostId &&
            stage.failure === null,
        },
        proof,
      ),
    );
    if (proof.state === "unclaimed" && decision.effects.includes("persist-claim")) {
      const claimed: PendingSandboxSendDispatch = structuredClone({ input, status: "sending", delivery });
      result = proof.claim(pendingSandboxSendRecordText({
        ...send,
        dispatch: claimed,
        observationRequestedAt: Date.now(),
      }));
    }
  } finally {
    proof.release();
  }
  if (result !== "held" && result !== "unproved") await usePendingSandboxSendStore.persist.rehydrate();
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
  const { environment, operationCurrent } = execution;
  if (dispatchesInFlight.has(send.id)) return;
  dispatchesInFlight.add(send.id);
  let mayHaveLeft = false;
  // A kept latch settles from what main serves; see settleMarkedLatch.
  let settle: Omit<MarkedLatchSettle, "id" | "dispatch" | "boundary"> | null = null;
  let boundary: number | null = null;
  try {
    const proof = captureMarkedIssueProof(send, operationCurrent);
    if (proof === null) return;
    let plan: PendingSendTransition;
    try {
      plan = transitionPendingSend(
        pendingSendState(send, "none"),
        "observe",
        markedPendingSendFacts(send.id, { ...environment, inFlight: false }, proof),
      );
    } catch (error: unknown) {
      proof.release();
      throw error;
    }
    if (proof.state !== "claimed" || !sameDispatch(send, dispatch) || !plan.effects.includes("dispatch")) {
      proof.release();
      return;
    }
    const observed = proof.observe();
    // A held observation wrote nothing; reloading for it could only ask again.
    if (observed === "held") return;
    await usePendingSandboxSendStore.persist.rehydrate();
    if (typeof observed === "string") return;
    const observedSend = usePendingSandboxSendStore.getState().sends[send.id];
    if (!sameDispatch(observedSend, dispatch)) return;
    boundary = observedSend.observationRequestedAt ?? null;
    const issue = captureMarkedIssueProof(observedSend, operationCurrent);
    if (issue === null) return;
    let answer:
      | { readonly answered: true; readonly response: CreateChatResponseV12 }
      | { readonly answered: false; readonly error: unknown };
    try {
      // The observation reply is data: only a fresh claimed proof over those
      // exact bytes may issue.
      if (issue.state !== "claimed" || issue.raw !== observed.raw || !issue.current()) return;
      mayHaveLeft = true;
      try {
        answer = { answered: true, response: await execution.create(issue.current) };
      } catch (error: unknown) {
        if (!mayHaveReachedHost(error)) mayHaveLeft = false;
        appLogger.errorWithFields("[pending-send] marked create did not answer", {
          pendingId: send.id,
          mayHaveDispatched: mayHaveLeft,
        });
        answer = { answered: false, error };
      }
    } finally {
      issue.release();
    }
    if (!answer.answered || answer.response.refusal !== undefined) {
      // A definite refusal is not sent; every other failure, the fence's
      // not-sent included, is uncertain until the person's Retry.
      const error = answer.answered ? null : answer.error;
      const refused = answer.answered || execution.refusal(error);
      if (answer.answered)
        appLogger.errorWithFields("[pending-send] marked create was refused", { pendingId: send.id });
      const event = refused ? "known-refusal" : "transport-fail";
      const onRefused = refused
        ? (reportNotSent: boolean): void => execution.reportRefusal(error, reportNotSent)
        : null;
      const outcome = recordMarkedDispatchOutcome(send.id, dispatch, event, execution.recordCurrent);
      if (outcome.result === "recorded") {
        // Released before the reload, so the reloaded row offers its Retry.
        mayHaveLeft = false;
        dispatchesInFlight.delete(send.id);
      } else if (mayHaveLeft) {
        settle = { event, onRefused, onDelivered: null };
      }
      if (outcome.result !== "held") await reloadMarkedRecords(refused);
      if (outcome.result === "recorded") onRefused?.(outcome.reportNotSent);
      return;
    }
    const { response } = answer;
    let handoffFailed = false;
    try { execution.register(); } catch { handoffFailed = true; }
    try {
      const receiptOwnership = ownsPendingSandboxSend(send.id);
      const accepted = usePendingSandboxSendStore.getState().sends[send.id];
      const receiptProof = sameDispatch(accepted, dispatch)
        ? captureMarkedRecordProof(accepted, execution.recordCurrent)
        : null;
      let recorded: "recorded" | "held" | "uncertain" = "held";
      if (receiptProof !== null) {
        try { recorded = receiptProof.receipt(); } finally { receiptProof.release(); }
      }
      if (recorded !== "recorded") {
        // Accepted, but its receipt is not recorded: uncertain with Retry, as
        // legacy falls back. The Retry repeats the same IDs, which the host
        // answers for the chat it already holds. A latch kept here settles
        // from what main serves.
        if (recorded === "uncertain") await usePendingSandboxSendStore.persist.rehydrate();
        const outcome = recordMarkedDispatchOutcome(send.id, dispatch, "receipt-write-failed", execution.recordCurrent);
        if (outcome.result === "recorded") {
          mayHaveLeft = false;
          dispatchesInFlight.delete(send.id);
        } else {
          settle = {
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
        return;
      }
      mayHaveLeft = false;
      await usePendingSandboxSendStore.persist.rehydrate();
      const receipt = transitionPendingSend(
        { ...plan.state, phase: "accepted" },
        "receipt-saved",
        {
          ...markedPendingSendFacts(
            send.id,
            {
              ...environment,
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
        appLogger.errorWithFields("[pending-send] chat handoff publication failed", { pendingId: send.id });
    }
  } finally {
    if (!mayHaveLeft) dispatchesInFlight.delete(send.id);
    else if (dispatchesInFlight.has(send.id) && boundary !== null)
      // A throw before the outcome was chosen still settles: as uncertain.
      settleMarkedLatch({
        id: send.id,
        dispatch,
        boundary,
        ...(settle ?? { event: "transport-fail", onRefused: null, onDelivered: null }),
      }, SETTLE_FIRST_MS);
  }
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
): Promise<{ readonly result: "recorded" | "held" | "uncertain"; readonly wake: boolean }> {
  const requestId = send.retryRequest?.id;
  if (requestId === undefined || requestId === send.retryHandledId || !markedDispatchRetryable(dispatch) ||
      (send.dispatch ?? null) !== dispatch || dispatchesInFlight.has(send.id)) return { result: "held", wake: false };
  dispatchesInFlight.add(send.id);
  let result: "recorded" | "held" | "uncertain" = "held";
  let wake = false;
  try {
    const proof = captureMarkedRecordProof(send, recordCurrent);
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
      if (proof.state === "claimed" && decision.effects.includes("acknowledge-retry") && decision.effects.includes("retry")) {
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
export function markedDispatchRetryable(dispatch: PendingSandboxSendDispatch): boolean {
  return dispatch.status === "uncertain" || (dispatch.status === "sending" && dispatch.blocker === "wake");
}

/**
 * The wake a marked Retry asked for was refused: main records the claim held
 * by the wake, with the server's code for its line, as the legacy lifecycle
 * does on `wake-failed`, under a fresh record proof.
 */
export async function recordMarkedWakeFailure(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  environment: PendingSendFacts,
  requestedAt: number,
  failureCode: string | undefined,
  recordCurrent: () => boolean,
): Promise<"recorded" | "held" | "uncertain"> {
  if (!sameDispatch(send, dispatch) || dispatch.blocker !== undefined || dispatchesInFlight.has(send.id)) return "held";
  dispatchesInFlight.add(send.id);
  let result: "recorded" | "held" | "uncertain" = "held";
  try {
    const proof = captureMarkedRecordProof(send, recordCurrent);
    if (proof === null) return "held";
    try {
      const decision = transitionPendingSend(
        pendingSendState(send, "none"),
        "wake-failed",
        markedPendingSendFacts(
          send.id,
          { ...environment, inFlight: false, wakeInFlight: true,
            observation: { kind: "wake-result", requestedAt, failureCode } },
          { state: proof.state, current: proof.proved },
        ),
      );
      if (proof.state === "claimed" && decision.state.blocker === "wake" && decision.effects.includes("report-not-sent"))
        result = proof.wakeFailed(failureCode ?? null);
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
 * The legacy owner records an observed claim as uncertain when its sandbox
 * rests or its client is gone, so the row offers Retry. A marked claim's
 * record is written by main, under a fresh record proof, and never mid-run.
 */
export async function recordObservedMarkedUncertainty(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  environment: PendingSendFacts,
  event: PendingSendEvent,
  recordCurrent: () => boolean,
): Promise<"recorded" | "held" | "uncertain"> {
  if (!sameDispatch(send, dispatch) || dispatchesInFlight.has(send.id)) return "held";
  dispatchesInFlight.add(send.id);
  let result: "recorded" | "held" | "uncertain" = "held";
  try {
    const proof = captureMarkedRecordProof(send, recordCurrent);
    if (proof === null) return "held";
    try {
      const decision = transitionPendingSend(
        pendingSendState(send, "none"),
        event,
        markedPendingSendFacts(
          send.id,
          { ...environment, inFlight: false },
          { state: proof.state, current: proof.proved },
        ),
      );
      if (proof.state === "claimed" && decision.state.phase === "uncertain" && decision.effects.includes("uncertain"))
        result = proof.uncertain();
    } finally {
      proof.release();
    }
  } finally {
    dispatchesInFlight.delete(send.id);
  }
  if (result !== "held") await usePendingSandboxSendStore.persist.rehydrate();
  return result;
}
