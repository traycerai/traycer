import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { appLogger } from "@/lib/logger";
import { captureMarkedPendingDriverProof } from "@/lib/sandboxes/marked-pending-driver-proof";
import { ownsPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import {
  pendingSendState,
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
  type PendingSendFacts,
  type PendingSendTransition,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import { readStagedSandbox, useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  markedPendingSendFacts,
  pendingSandboxSendFacts,
  pendingSandboxSendStorageRecord,
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
} from "@/stores/sandboxes/pending-sandbox-send-store";

// A marked send whose create may have left stays here for this renderer's
// lifetime unless main recorded its receipt: only the claimed record, replayed
// after a restart, can issue it again.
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
  /** `issueCurrent` is read at the transport's issue boundary and each resend. */
  readonly create: (issueCurrent: () => boolean) => Promise<CreateChatResponseV12>;
  readonly register: () => void;
  readonly finish: (response: CreateChatResponseV12) => void;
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
      result = proof.claim(JSON.stringify(pendingSandboxSendStorageRecord({
        ...send,
        dispatch: claimed,
        observationRequestedAt: Date.now(),
      })));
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
    let response: CreateChatResponseV12;
    try {
      // The observation reply is data: only a fresh claimed proof over those
      // exact bytes may issue.
      if (issue.state !== "claimed" || issue.raw !== observed.raw || !issue.current()) return;
      mayHaveLeft = true;
      try {
        response = await execution.create(issue.current);
      } catch (error: unknown) {
        if (error instanceof HostRequestAbortedError && !error.mayHaveDispatched)
          mayHaveLeft = false;
        appLogger.errorWithFields("[pending-send] marked create did not answer", {
          pendingId: send.id,
          mayHaveDispatched: mayHaveLeft,
        });
        return;
      }
    } finally {
      issue.release();
    }
    if (response.refusal !== undefined) {
      appLogger.errorWithFields("[pending-send] marked create was refused", { pendingId: send.id });
      return;
    }
    let handoffFailed = false;
    try { execution.register(); } catch { handoffFailed = true; }
    try {
      const receiptOwnership = ownsPendingSandboxSend(send.id);
      const accepted = usePendingSandboxSendStore.getState().sends[send.id];
      if (!sameDispatch(accepted, dispatch)) return;
      const receiptProof = captureMarkedPendingDriverProof(accepted, operationCurrent);
      if (receiptProof === null) return;
      let recorded: "recorded" | "held" | "uncertain";
      try { recorded = receiptProof.receipt(); } finally { receiptProof.release(); }
      if (recorded === "recorded") mayHaveLeft = false;
      await usePendingSandboxSendStore.persist.rehydrate();
      if (recorded !== "recorded") return;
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
