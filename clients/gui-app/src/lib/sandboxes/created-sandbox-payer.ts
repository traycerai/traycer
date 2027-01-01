import { toast } from "sonner";
import { isSandboxTerminalState } from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxCreateRequest,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  creditsOfAccount,
  sandboxPayerAccount,
} from "@/lib/sandboxes/sandbox-payer";
import { payerUnconfirmedLine } from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Report an unconfirmed program period or payer while keeping the sandbox
 * that the server has already created.
 */
export function warnUnconfirmedCreateSettings(
  request: SandboxCreateRequest,
  sandbox: SandboxSummary,
): void {
  if (isSandboxTerminalState(sandbox.state)) return;
  // Keep the accepted identity even when an older server ignored a field.
  // Treating this as a failed create could invite another purchase.
  if (
    request.keepProgramsMinutes !== undefined &&
    request.keepProgramsMinutes !== sandbox.keepProgramsMinutes
  ) {
    toast.warning(
      "The sandbox was created, but the server did not confirm how long it keeps paused programs. Check its idle settings.",
      {
        id: `sandbox-programs-unconfirmed:${sandbox.id}`,
      },
    );
  }
  const asked = request.accountContext;
  if (asked === undefined) return;
  const askedTeamId = asked.type === "TEAM" ? asked.teamId : null;
  if ((sandbox.payerTeamId ?? null) === askedTeamId) return;
  const teams = useAuthStore.getState().shareableTeams;
  toast.warning(
    payerUnconfirmedLine(
      creditsOfAccount(asked, teams),
      creditsOfAccount(sandboxPayerAccount(sandbox), teams),
    ),
    // A repeat of the create can answer with the same sandbox again.
    { id: `sandbox-payer-unconfirmed:${sandbox.id}` },
  );
}
