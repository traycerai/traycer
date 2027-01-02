import { useState } from "react";
import type {
  SandboxLifecycleVerb,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { toastSandboxVerbOutcome } from "@/components/hosts/sandbox-confirm-model";
import type { SandboxRowVerb } from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  macStartEligible,
  type MacRowEvidence,
} from "@/lib/sandboxes/sandbox-row-lines";

export interface SandboxLifecyclePress {
  readonly now: number;
  readonly canRetry: (verb: SandboxRowVerb) => boolean;
  readonly dispatch: (verb: SandboxLifecycleVerb) => void;
}

/** Row and card controls, including retries, check the same evidence on every press. */
export function useSandboxLifecyclePress(
  summary: SandboxSummary,
  name: string,
  sampledNow: number,
  evidence: MacRowEvidence,
): SandboxLifecyclePress {
  const mutation = useSandboxVerb(summary);
  // A press can discover the cutoff before the next shared minute tick.
  // Keep the error visible but withdraw the expired action immediately.
  const [refusedAt, setRefusedAt] = useState(0);
  const now = Math.max(sampledNow, refusedAt);
  const allowed = (verb: SandboxRowVerb, at: number): boolean =>
    verb !== "start" ||
    summary.os !== "macos" ||
    macStartEligible(summary, at, evidence);
  const dispatch = (verb: SandboxLifecycleVerb): void => {
    const pressedAt = Date.now();
    if (!allowed(verb, pressedAt)) {
      setRefusedAt(pressedAt);
      return;
    }
    mutation.mutate(verb, {
      onSuccess: (outcome) => toastSandboxVerbOutcome(verb, outcome, name),
    });
  };
  return { now, canRetry: (verb) => allowed(verb, now), dispatch };
}
