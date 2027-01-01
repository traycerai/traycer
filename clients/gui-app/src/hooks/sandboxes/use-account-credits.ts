import { useCallback } from "react";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useDefaultTraycerAccount } from "@/hooks/traycer-accounts/use-traycer-accounts";
import {
  creditsOfAccount,
  sandboxPayerAccount,
  sandboxPayerLost,
} from "@/lib/sandboxes/sandbox-payer";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  stagePayer,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";

/**
 * Whose credits a sandbox in a configuration runs on; `null` for a team the
 * app cannot name. A team's sandbox is its team's to pay. One of the person's
 * own is the given account's: the one its create names, or its row does.
 * `null` there is who pays for a create not pressed yet.
 */
export type AccountCredits = (
  configuration: StageConfiguration,
  account: AccountContext | null,
) => StageConfiguration | null;

/** `chatAccount` is the one a Traycer chat names, for a sandbox started from it. */
export function useAccountCredits(
  chatAccount: AccountContext | null,
): AccountCredits {
  const fallback = useDefaultTraycerAccount();
  const next = chatAccount ?? fallback;
  const teams = useAuthStore((state) => state.shareableTeams);
  return useCallback(
    (configuration, account) =>
      configuration.kind === "team"
        ? configuration
        : creditsOfAccount(account ?? next, teams),
    [next, teams],
  );
}

/** The account a staged sandbox runs on; `null` with none staged. */
export function useStagedPayer(
  stage: StagedSandbox | null,
  rows: readonly SandboxSummary[],
): AccountContext | null {
  const fallback = useDefaultTraycerAccount();
  if (stage === null) return null;
  const { target } = stage;
  if (target.configuration.kind === "team")
    return { type: "TEAM", teamId: target.configuration.teamId };
  const sandboxId =
    stage.createdSandboxId ??
    (target.kind === "existing" ? target.sandboxId : null);
  const row = rows.find((sandbox) => sandbox.id === sandboxId);
  return (
    stagePayer(stage, row === undefined ? null : sandboxPayerAccount(row)) ??
    fallback
  );
}

/** {@link sandboxPayerLost} for the signed-in person. */
export function useSandboxPayerLost(): (
  summary: Pick<SandboxSummary, "payerTeamId">,
) => boolean {
  const status = useAuthStore((state) => state.status);
  const teams = useAuthStore((state) => state.shareableTeams);
  return useCallback(
    (summary) => sandboxPayerLost(summary, status, teams),
    [status, teams],
  );
}
