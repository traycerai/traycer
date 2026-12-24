import { appLogger } from "@/lib/logger";
import type { PendingSendFacts } from "@/lib/sandboxes/pending-sandbox-send-transition";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { readPendingSandboxSend } from "@/stores/sandboxes/pending-sandbox-send-store";

/**
 * What a held message reaches on its way from the sandbox's hand-off to the
 * host's recorded answer. `settings`, `agent` and `model` can be reached in
 * any order; the rest follow one another.
 */
type SandboxDeliveryStep =
  | "handoff"
  | "settings"
  | "agent"
  | "model"
  | "prepare"
  | "content"
  | "claimed"
  | "issue"
  | "answer"
  | "receipt";

type SandboxDeliveryOutcome = "delivered" | "refused" | "failed" | "unrecorded";

interface SandboxDelivery {
  readonly startedAt: number;
  /** When each step was first reached, in ms since the start. */
  readonly reached: Map<SandboxDeliveryStep, number>;
}

const deliveries = new Map<string, SandboxDelivery>();

/** The first step a send reaches starts its clock; a step reached again keeps its first time. */
export function markSandboxDelivery(
  pendingId: string,
  step: SandboxDeliveryStep,
): void {
  const now = performance.now();
  let delivery = deliveries.get(pendingId);
  if (delivery === undefined) {
    // A send given back or stopped never finishes; its clock goes with it.
    for (const id of deliveries.keys())
      if (readPendingSandboxSend(id) === null) deliveries.delete(id);
    delivery = { startedAt: now, reached: new Map() };
    deliveries.set(pendingId, delivery);
  }
  if (!delivery.reached.has(step))
    delivery.reached.set(step, Math.round(now - delivery.startedAt));
}

export function markSandboxDeliveryReadiness(
  pendingId: string,
  facts: Pick<PendingSendFacts, "settingsReady" | "agentReady" | "modelReady">,
): void {
  markSandboxDelivery(pendingId, "handoff");
  if (facts.settingsReady) markSandboxDelivery(pendingId, "settings");
  if (facts.agentReady) markSandboxDelivery(pendingId, "agent");
  if (facts.modelReady) markSandboxDelivery(pendingId, "model");
}

/**
 * One line per attempt: the ms from its first step to each step it reached.
 * The pending id is its only identifier, as in `landing-send-log.ts`.
 */
export function finishSandboxDelivery(
  pendingId: string,
  outcome: SandboxDeliveryOutcome,
): void {
  const delivery = deliveries.get(pendingId);
  if (delivery === undefined) return;
  deliveries.delete(pendingId);
  appLogger.info("[sandbox-delivery]", {
    pendingId,
    outcome,
    totalMs: Math.round(performance.now() - delivery.startedAt),
    ...Object.fromEntries(
      [...delivery.reached].map(([step, ms]) => [`${step}Ms`, ms]),
    ),
  });
}

/**
 * The delivery with no held message: a draft its own composer sends again on
 * the ready sandbox. `submitMs` is the wait from the hand-off to that send,
 * and the rest of `totalMs` its uploads and its create.
 */
export function stagedResubmitTiming(
  stage: Pick<StagedSandbox, "clientRequestId" | "stepAt">,
  retry: boolean,
): (outcome: boolean | "not-sent" | "stale") => void {
  const issuedAt = Date.now();
  const handedOffAt = stage.stepAt ?? issuedAt;
  return (outcome) => {
    appLogger.info("[sandbox-delivery] resubmit", {
      clientRequestId: stage.clientRequestId,
      retry,
      sent: outcome === true,
      totalMs: Date.now() - handedOffAt,
      submitMs: issuedAt - handedOffAt,
    });
  };
}
