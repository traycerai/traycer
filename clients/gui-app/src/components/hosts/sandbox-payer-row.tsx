import { useState, type ReactNode } from "react";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { SandboxChangePayerDialog } from "@/components/hosts/sandbox-change-payer-dialog";
import { Button } from "@/components/ui/button";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  creditsOfAccount,
  sandboxPayerAccount,
} from "@/lib/sandboxes/sandbox-payer";
import { sandboxPayerChangeable } from "@/lib/sandboxes/sandbox-row-lines";
import {
  CHANGE_WHO_PAYS,
  STOP_TO_CHANGE_WHO_PAYS,
  TEAM_NO_LONGER_PAYS,
  teamPaysValue,
} from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";

/** A sandbox that is not up yet, or is gone for good, has no payer to change. */
const NO_PAYER_CHANGE: ReadonlySet<HostSandboxState> = new Set([
  "creating",
  "failed",
  "destroying",
  "destroyed",
]);

/**
 * Who pays for one of the person's own sandboxes, on its Cost row, and the way
 * to change it. A team's sandbox has neither: its team pays.
 */
export function SandboxPayerRow(props: {
  readonly summary: SandboxSummary;
  /** The host's state, which can be ahead of the list's; `null` while unknown. */
  readonly state: HostSandboxState | null;
  readonly teamOwned: boolean;
}): ReactNode {
  const configurations = useSandboxConfigurations();
  const teams = useAuthStore((state) => state.shareableTeams);
  const { summary } = props;
  if (
    props.teamOwned ||
    summary.kind === "automation" ||
    sandboxConfigurationOf(summary, configurations)?.kind !== "personal"
  ) {
    return null;
  }
  const state = props.state ?? summary.state;
  const credits = creditsOfAccount(sandboxPayerAccount(summary), teams);
  // A server that does not say who pays cannot change it either.
  const changes =
    summary.payerTeamId !== undefined &&
    (summary.payerTeamId !== null || teams.length > 0) &&
    summary.setupBuild !== true &&
    !NO_PAYER_CHANGE.has(state);
  const asleep = sandboxPayerChangeable(state);
  return (
    <dl className="col-span-full grid grid-cols-subgrid gap-y-1">
      <dt className="text-muted-foreground">Paid by</dt>
      <dd className="flex min-w-0 flex-col items-start gap-1">
        <span className="wrap-anywhere" data-testid="sandbox-card-paid-by">
          {credits?.kind === "personal"
            ? "You"
            : teamPaysValue(credits === null ? null : credits.teamName)}
        </span>
        {changes ? (
          <ChangePayerButton
            summary={{ ...summary, state }}
            disabled={!asleep}
          />
        ) : null}
        {changes && !asleep ? (
          <span className="text-muted-foreground">
            {STOP_TO_CHANGE_WHO_PAYS}
          </span>
        ) : null}
      </dd>
    </dl>
  );
}

/** The team that paid for a sandbox no longer does; only its owner can start it again. */
export function SandboxPayerLostNotice(props: {
  readonly summary: SandboxSummary;
}): ReactNode {
  return (
    <div
      data-testid="sandbox-card-payer-lost"
      className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-ui-xs leading-snug wrap-anywhere text-warning-foreground"
    >
      <p className="min-w-0">{TEAM_NO_LONGER_PAYS}</p>
      <ChangePayerButton summary={props.summary} disabled={false} />
    </div>
  );
}

function ChangePayerButton(props: {
  readonly summary: SandboxSummary;
  readonly disabled: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={props.disabled}
        data-testid="sandbox-card-change-payer"
        onClick={() => setOpen(true)}
      >
        {CHANGE_WHO_PAYS}
      </Button>
      <SandboxChangePayerDialog
        sandbox={props.summary}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
