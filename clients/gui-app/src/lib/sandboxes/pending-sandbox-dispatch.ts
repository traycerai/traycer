import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import { mayHaveReachedHost } from "@traycer-clients/shared/host-transport/host-messenger";
import { appLogger } from "@/lib/logger";
import { captureMarkedPendingDriverProof } from "@/lib/sandboxes/marked-pending-driver-proof";
import { ownsPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send-ownership";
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
   */
  readonly recordCurrent: () => boolean;
  /** `issueCurrent` is read at the transport's issue boundary and each resend. */
  readonly create: (issueCurrent: () => boolean) => Promise<CreateChatResponseV12>;
  readonly register: () => void;
  readonly finish: (response: CreateChatResponseV12) => void;
  /** The legacy classification: whether a failed create was definitely refused. */
  readonly refusal: (error: unknown) => boolean;
  /** The legacy known refusal's own report, once main recorded the refusal. */
  readonly reportNotSent: () => void;
  /** What legacy says of each refusal it is told, recorded or not. */
  readonly sayRefusal: (error: unknown) => void;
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

/**
 * Record what became of a claimed create under a fresh proof, by the same
 * kernel decision the legacy adapter takes: a definite refusal ends the claim
 * and fails the stage as not sent; any other failure, or an acceptance whose
 * receipt was not recorded, leaves the claim uncertain for the person's Retry.
 */
function recordMarkedDispatchOutcome(
  id: string,
  dispatch: PendingSandboxSendDispatch,
  event: "known-refusal" | "transport-fail" | "receipt-write-failed",
  recordCurrent: () => boolean,
): { readonly recorded: boolean; readonly reportNotSent: boolean } {
  let result: "recorded" | "held" | "uncertain" = "held";
  let reportNotSent = false;
  const send = usePendingSandboxSendStore.getState().sends[id];
  const proof = sameDispatch(send, dispatch) ? captureMarkedPendingDriverProof(send, recordCurrent) : null;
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
          proof,
        ),
      );
      if (proof.state === "claimed" && event === "known-refusal" && decision.effects.includes("known-refusal")) {
        result = proof.refuse();
        reportNotSent = decision.effects.includes("report-not-sent");
      } else if (proof.state === "claimed" && event !== "known-refusal" && decision.effects.includes("uncertain")) {
        result = proof.uncertain();
      }
    } finally {
      proof.release();
    }
  }
  return { recorded: result === "recorded", reportNotSent: result === "recorded" && reportNotSent };
}

/**
 * Main writes a marked send's claim. Whatever it answered, this window then
 * reloads the record: main tells no window about that window's own write.
 * `operationCurrent` has the same contract as the dispatch's.
 */
export async function claimMarkedPendingDispatch(
  send: PendingSandboxSend,
  input: PendingSandboxSendDispatch["input"],
  delivery: PendingSandboxSendDispatch["delivery"],
  operationCurrent: () => boolean,
): Promise<"claimed" | "held" | "uncertain"> {
  if (dispatchesInFlight.has(send.id)) return "held";
  const proof = captureMarkedPendingDriverProof(send, operationCurrent);
  if (proof === null) return "held";
  let result: "claimed" | "held" | "uncertain" = "held";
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
  await usePendingSandboxSendStore.persist.rehydrate();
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
  try {
    const proof = captureMarkedPendingDriverProof(send, operationCurrent);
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
    await usePendingSandboxSendStore.persist.rehydrate();
    if (typeof observed === "string") return;
    const observedSend = usePendingSandboxSendStore.getState().sends[send.id];
    if (!sameDispatch(observedSend, dispatch)) return;
    const issue = captureMarkedPendingDriverProof(observedSend, operationCurrent);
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
    if (!answer.answered) {
      // A definite refusal is not sent; every other failure, the fence's
      // not-sent included, is uncertain until the person's Retry.
      const refused = execution.refusal(answer.error);
      const outcome = recordMarkedDispatchOutcome(
        send.id, dispatch, refused ? "known-refusal" : "transport-fail", execution.recordCurrent,
      );
      // Released before the reload, so the reloaded row offers its Retry.
      if (outcome.recorded) {
        mayHaveLeft = false;
        dispatchesInFlight.delete(send.id);
      }
      await reloadMarkedRecords(refused);
      if (outcome.reportNotSent) execution.reportNotSent();
      if (refused) execution.sayRefusal(answer.error);
      return;
    }
    const { response } = answer;
    if (response.refusal !== undefined) {
      appLogger.errorWithFields("[pending-send] marked create was refused", { pendingId: send.id });
      const outcome = recordMarkedDispatchOutcome(send.id, dispatch, "known-refusal", execution.recordCurrent);
      if (outcome.recorded) {
        mayHaveLeft = false;
        dispatchesInFlight.delete(send.id);
      }
      await reloadMarkedRecords(true);
      if (outcome.reportNotSent) execution.reportNotSent();
      return;
    }
    let handoffFailed = false;
    try { execution.register(); } catch { handoffFailed = true; }
    try {
      const receiptOwnership = ownsPendingSandboxSend(send.id);
      const accepted = usePendingSandboxSendStore.getState().sends[send.id];
      const receiptProof = sameDispatch(accepted, dispatch)
        ? captureMarkedPendingDriverProof(accepted, execution.recordCurrent)
        : null;
      let recorded: "recorded" | "held" | "uncertain" = "held";
      if (receiptProof !== null) {
        try { recorded = receiptProof.receipt(); } finally { receiptProof.release(); }
      }
      if (recorded !== "recorded") {
        // Accepted, but its receipt is not recorded: uncertain with Retry, as
        // legacy falls back. The Retry repeats the same IDs, which the host
        // answers for the chat it already holds. Only an uncertainty main
        // cannot record keeps this send here until a restart.
        const outcome = recordMarkedDispatchOutcome(send.id, dispatch, "receipt-write-failed", execution.recordCurrent);
        if (outcome.recorded) {
          mayHaveLeft = false;
          dispatchesInFlight.delete(send.id);
        }
        await reloadMarkedRecords(false);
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
  }
}

/**
 * Take the person's Retry of an uncertain marked claim, as the legacy owner's
 * `consume-retry` does: main checks the request it holds now and returns the
 * claim to sending with a strictly later boundary. The run then proves it
 * afresh. Single-flight with the run; the guard is released before the reload,
 * so the reload can schedule that run.
 */
export async function retryMarkedPendingDispatch(
  send: PendingSandboxSend,
  dispatch: PendingSandboxSendDispatch,
  environment: PendingSendFacts,
  recordCurrent: () => boolean,
): Promise<"recorded" | "held" | "uncertain"> {
  const requestId = send.retryRequest?.id;
  if (requestId === undefined || requestId === send.retryHandledId || dispatch.status !== "uncertain" ||
      (send.dispatch ?? null) !== dispatch || dispatchesInFlight.has(send.id)) return "held";
  dispatchesInFlight.add(send.id);
  let result: "recorded" | "held" | "uncertain" = "held";
  try {
    const proof = captureMarkedPendingDriverProof(send, recordCurrent);
    if (proof === null) return "held";
    try {
      const decision = transitionPendingSend(
        pendingSendState(send, "none"),
        "consume-retry",
        markedPendingSendFacts(send.id, { ...environment, inFlight: false, retryAction: "send-again" }, proof),
      );
      if (proof.state === "claimed" && decision.effects.includes("acknowledge-retry") && decision.effects.includes("retry"))
        result = proof.retry(requestId);
    } finally {
      proof.release();
    }
  } finally {
    dispatchesInFlight.delete(send.id);
  }
  await usePendingSandboxSendStore.persist.rehydrate();
  return result;
}

/**
 * The legacy owner records an observed claim as uncertain when its sandbox
 * rests or its client is gone, so the row offers Retry. A marked claim's
 * record is written by main, under a fresh proof, and never mid-run.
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
    const proof = captureMarkedPendingDriverProof(send, recordCurrent);
    if (proof === null) return "held";
    try {
      const decision = transitionPendingSend(
        pendingSendState(send, "none"),
        event,
        markedPendingSendFacts(send.id, { ...environment, inFlight: false }, proof),
      );
      if (proof.state === "claimed" && decision.state.phase === "uncertain" && decision.effects.includes("uncertain"))
        result = proof.uncertain();
    } finally {
      proof.release();
    }
  } finally {
    dispatchesInFlight.delete(send.id);
  }
  await usePendingSandboxSendStore.persist.rehydrate();
  return result;
}
