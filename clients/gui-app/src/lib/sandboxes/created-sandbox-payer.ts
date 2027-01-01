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
 * Says at once that the sandbox a create answered with is not paid by the
 * account the create named, and whose credits it uses instead.
 */
export function warnPayerUnconfirmed(
  request: SandboxCreateRequest,
  sandbox: SandboxSummary,
): void {
  const asked = request.accountContext;
  if (asked === undefined || isSandboxTerminalState(sandbox.state)) return;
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
