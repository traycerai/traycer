import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import { appLogger } from "@/lib/logger";
import { ownsPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { pendingSendState, transitionPendingSend, type PendingSendFacts } from "@/lib/sandboxes/pending-sandbox-send-transition";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  pendingSandboxSendFacts,
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
  type PendingSandboxSendDispatch,
} from "@/stores/sandboxes/pending-sandbox-send-store";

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
