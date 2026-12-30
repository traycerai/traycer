import type { SandboxDeliveryOutcome } from "./sandbox-delivery-timing";

interface PendingTrace {
  hint(step: "hint1" | "hint2"): void;
  finish(outcome: SandboxDeliveryOutcome | "superseded"): void;
}

const pending = new Map<string, PendingTrace>();

// Keep the transport observer through handoff. A hint may follow settings.
export function followOpening(id: string, trace: PendingTrace): () => void {
  pending.get(id)?.finish("superseded");
  pending.set(id, trace);
  return () => {
    if (pending.get(id) === trace) pending.delete(id);
  };
}

export function openingHint(id: string, step: "hint1" | "hint2"): void {
  pending.get(id)?.hint(step);
}

export function finishOpening(id: string, outcome: SandboxDeliveryOutcome): void {
  pending.get(id)?.finish(outcome);
}
