import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useSandboxSetupHeld } from "@/hooks/sandboxes/use-sandbox-setup-held";

export function useSandboxSetupSummary(
  row: SandboxSummary,
  list: Parameters<typeof useSandboxSetupHeld>[1],
) {
  const held = useSandboxSetupHeld(row, list, null);
  const summary = held ? { ...row, guestConfigured: null } : row;
  return { summary, setup: held ? null : row };
}
