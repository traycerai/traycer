import type { QueryClient } from "@tanstack/react-query";
import type { SandboxVerbGesture } from "@traycer/protocol/host/sandbox-control";
import { matchesWakeQuote } from "@/components/settings/host-scope/host-option-model";
import { readCurrentHosts } from "@/lib/host/read-current-hosts";
import {
  startSandboxWake,
  type SandboxWakeBinding,
} from "@/lib/sandboxes/sandbox-wake";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";

/** The pending driver may mount long after approval. Never reconstruct consent from its list. */
export function wakeStagedSandbox(
  binding: SandboxWakeBinding & { readonly queryClient: QueryClient },
  target: StagedSandboxTarget | undefined,
  hostId: string,
  gesture: SandboxVerbGesture,
) {
  if (!target) return Promise.resolve(null);
  if (target.kind === "new")
    return startSandboxWake(binding.queryClient, binding, hostId, gesture);
  const quote = target.wakeQuote;
  const teamId =
    target.configuration.kind === "team" ? target.configuration.teamId : null;
  const hosts = readCurrentHosts();
  const row = hosts.find((host) => host.hostId === hostId);
  // Only a subsequent successful list read can prove that a sandbox is gone.
  if (!row?.sandbox?.summary || row.sandbox.state === "destroyed")
    return Promise.resolve({ kind: "not-wakeable", state: null } as const);
  if (
    !quote ||
    quote.hostId !== hostId ||
    hostId !== target.hostId ||
    quote.id !== target.sandboxId ||
    quote.teamId !== teamId ||
    !matchesWakeQuote(hosts, quote)
  )
    return Promise.resolve(null);
  return startSandboxWake(
    binding.queryClient,
    binding,
    { hostId, quote },
    gesture,
  );
}
