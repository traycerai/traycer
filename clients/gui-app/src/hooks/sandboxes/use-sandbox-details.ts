import { useSandboxPayerLost } from "@/hooks/sandboxes/use-account-credits";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  SandboxOperationError,
  sandboxFailureMessageFor,
  type SandboxFailureReader,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import { sandboxCreditsOf } from "@/hooks/sandboxes/sandbox-credits";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
  useSandboxWakeString,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import { useSandboxCost } from "@/hooks/sandboxes/use-sandbox-cost-query";
import { useSandboxCosts } from "@/hooks/sandboxes/use-sandbox-costs-query";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { shownShortfallMc } from "@/lib/buying/buying-offer";
import { useSampledNow } from "@/lib/relative-time";
import {
  sandboxDetailsEntry,
  type SandboxDetailsEntry,
  type SandboxDetailsExport,
} from "@/lib/sandboxes/sandbox-details-provider";
import {
  sandboxCreditShortLine,
  sandboxVerbFailureLine,
} from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";

export interface SandboxDetails {
  readonly entry: SandboxDetailsEntry;
  /** The last operation, when it failed: what failed, why, and its support reference. */
  readonly failure: readonly string[] | null;
  /** The first ledger read is out, so History and the export lack its events. */
  readonly ledgerLoading: boolean;
  /** The export as text, with the failed operation's raw code. */
  readonly diagnostics: () => string;
}

/**
 * One sandbox's facts, history and diagnostics, from the sandbox list and the
 * cost ledger. It never reads the sandbox's own host, so it works for a host
 * that is offline and never wakes one.
 */
export function useSandboxDetails(summary: SandboxSummary): SandboxDetails {
  const operation = useSandboxOperation(summary.id);
  const listCost =
    useSandboxCosts().data?.sandboxes.find(
      (cost) => cost.sandboxId === summary.id,
    ) ?? null;
  const detailCost = useSandboxCost(
    summary,
    (listCost?.currentRateMillicreditsPerHour ?? 0) > 0,
  );
  const wakeString = useSandboxWakeString(summary);
  const viewerUserId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const configurations = useSandboxConfigurations();
  const configuration = sandboxConfigurationOf(summary, configurations);
  const credits = sandboxCreditsOf(summary, configurations);
  const buysTeamCredits = useOffersAddCredits(credits);
  const offer = useBuyingOffer();
  const payerLost = useSandboxPayerLost();
  const now = useSampledNow();
  const entry = sandboxDetailsEntry({
    summary,
    cost: detailCost.data ?? listCost,
    wakeString,
    viewerUserId,
    // Personal only once every team answered: a team row from a server
    // that names no creator is never the viewer's.
    personal: configurations.complete && configuration?.kind === "personal",
    payerLost: payerLost(summary),
    now,
  });
  const failed = operation?.kind === "failed" ? operation : null;
  const team = credits?.kind === "team" ? credits : null;
  const teamName = team?.teamName ?? null;
  const paysForOwn = team?.paysForOwn === true;
  return {
    entry,
    failure:
      failed === null
        ? null
        : [
            sandboxVerbFailureLine(failed.verb, summary.displayName),
            operationFailureMessage(
              failed.error,
              { buysTeamCredits, teamName, paysForOwn, offer },
              credits !== null,
            ),
            `Support reference: ${failed.reference}`,
          ],
    ledgerLoading: detailCost.isLoading,
    diagnostics: () =>
      JSON.stringify(
        withOperationFailure(entry.export(), failed?.code ?? null),
        null,
        2,
      ),
  };
}

/**
 * The export with this view's last failed operation's raw code: a reader is
 * shown only its support reference, and the raw code goes here.
 */
function withOperationFailure(
  exported: SandboxDetailsExport,
  code: string | null,
): SandboxDetailsExport {
  if (code === null) return exported;
  return {
    ...exported,
    status: { ...exported.status, "Operation failure code": code },
  };
}

/**
 * While who pays is unknown, a credits refusal from any pot but the team's reads
 * as it does for that reader, with no amount told as the person's own.
 */
function operationFailureMessage(
  error: Error,
  reader: SandboxFailureReader,
  payerKnown: boolean,
): string {
  if (!(error instanceof SandboxOperationError)) return error.message;
  const { failure } = error;
  if (
    !payerKnown &&
    failure.kind === "refused" &&
    failure.code === SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT &&
    failure.reason !== "unverified" &&
    failure.reason !== "unsupported-subscription" &&
    failure.creditSource !== "team"
  ) {
    return sandboxCreditShortLine(
      null,
      failure.creditSource ?? null,
      shownShortfallMc(failure.shortfallMc, reader.offer),
      { waking: true, context: "sentence" },
    );
  }
  return sandboxFailureMessageFor(failure, error.message, reader);
}
