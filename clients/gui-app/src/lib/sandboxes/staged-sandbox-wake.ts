import type { QueryClient } from "@tanstack/react-query";
import type { SandboxVerbGesture } from "@traycer/protocol/host/sandbox-control";
import { matchesWakeQuote } from "@/components/settings/host-scope/host-option-model";
import { readCurrentHosts } from "@/lib/host/read-current-hosts";
import {
  startSandboxWake,
  type SandboxWakeBinding,
} from "@/lib/sandboxes/sandbox-wake";
import { existingStagePrice } from "@/lib/sandboxes/sandbox-stage-model";
import {
  sameStageRate,
  type SandboxWakeQuote,
} from "@/lib/sandboxes/sandbox-wake-quote";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";

/** A create chooses a shape first. Its response then supplies the sandbox, host and environment. */
export function approvedWakeQuote(
  stage: StagedSandbox,
): SandboxWakeQuote | null {
  const { target } = stage;
  const teamId =
    target.configuration.kind === "team" ? target.configuration.teamId : null;
  if (target.kind === "existing") {
    const quote = target.wakeQuote;
    return quote &&
      quote.id === target.sandboxId &&
      quote.hostId === target.hostId &&
      quote.teamId === teamId
      ? quote
      : null;
  }
  const quote = stage.createdWakeQuote;
  if (
    !quote ||
    quote.id !== stage.createdSandboxId ||
    quote.hostId !== stage.createdHostId ||
    quote.teamId !== teamId
  )
    return null;
  return target.approvedPrice &&
    sameStageRate(target.approvedPrice, existingStagePrice(quote))
    ? quote
    : null;
}

/** The pending driver may mount long after approval. Never reconstruct consent from its list. */
export function wakeStagedSandbox(
  binding: SandboxWakeBinding & { readonly queryClient: QueryClient },
  stage: StagedSandbox | null,
  hostId: string,
  gesture: SandboxVerbGesture,
) {
  if (stage === null) return Promise.resolve(null);
  const quote = approvedWakeQuote(stage);
  const hosts = readCurrentHosts();
  const row = hosts.find((host) => host.hostId === hostId);
  // Only a subsequent successful list read can prove that a sandbox is gone.
  if (!row?.sandbox?.summary || row.sandbox.state === "destroyed")
    return Promise.resolve({ kind: "not-wakeable", state: null } as const);
  if (!quote || quote.hostId !== hostId || !matchesWakeQuote(hosts, quote))
    return Promise.resolve(null);
  return startSandboxWake(
    binding.queryClient,
    binding,
    { hostId, quote },
    gesture,
  );
}
