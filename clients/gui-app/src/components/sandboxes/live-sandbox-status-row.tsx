import { useState, type ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { SandboxStopDialog } from "@/components/hosts/sandbox-confirm-dialogs";
import { toastSandboxVerbOutcome } from "@/components/hosts/sandbox-confirm-model";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import {
  SandboxStatusRow,
  type SandboxStatusRowDensity,
} from "@/components/sandboxes/sandbox-status-row";
import { useOpenSandboxOnLanding } from "@/components/settings/panels/use-open-sandbox-on-landing";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  sandboxOperationShown,
  useSandboxOperation,
  type SandboxRowOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxDefaultsLookup } from "@/hooks/sandboxes/use-sandbox-defaults";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { stageConfigurationKey } from "@/lib/sandboxes/sandbox-stage-model";
import {
  sandboxOpenStopOffer,
  sandboxIdleTag,
  sandboxShapeTags,
  sandboxStatusPills,
  sandboxStatusQuiet,
  sandboxStatusTimer,
} from "@/lib/sandboxes/sandbox-status-row";

interface LiveSandboxStatusRowProps {
  readonly summary: SandboxSummary;
  readonly density: SandboxStatusRowDensity;
  /**
   * When the sandbox's creation began, for the elapsed shown while it comes
   * up; `null` on a surface that has no start to count from.
   */
  readonly creatingSince: number | null;
  readonly className: string | undefined;
  readonly testId: string | undefined;
}

/**
 * A listed sandbox as the status row: its live state, how long, its details,
 * and Open and Stop where it offers them. The chat card and the Sandboxes
 * panel both mount this for a sandbox the list holds.
 */
export function LiveSandboxStatusRow(
  props: LiveSandboxStatusRowProps,
): ReactNode {
  const { summary, density } = props;
  // Whose sandbox it is; `null` until that is known, and Open waits for it:
  // opening a resting sandbox says whose credits its wake draws on.
  const configuration = sandboxConfigurationOf(
    summary,
    useSandboxConfigurations(),
  );
  const offer = sandboxOpenStopOffer(summary);
  const openWith = offer.open ? configuration : null;
  // Only Stop's failure: this row runs no other verb, and another surface's
  // failed action is that surface's to report.
  const operation = useSandboxOperation(summary.id);
  const stopFailure =
    operation?.kind === "failed" && operation.verb === "stop"
      ? sandboxOperationShown(operation, () => offer.stop)
      : null;
  const quiet = sandboxStatusQuiet(summary.state);
  // The idle period in effect: the row's own, else its configuration's
  // default, read only for a row that sets none and shows the tag.
  const idleTagShown = density === "card" && !quiet;
  const configuredDefaults = useSandboxDefaultsLookup(
    idleTagShown && summary.idleMinutes === null,
  );
  const configuredIdleMinutes =
    configuration === null
      ? null
      : (configuredDefaults(stageConfigurationKey(configuration))
          ?.idleMinutes ?? null);
  const idleTag = idleTagShown
    ? sandboxIdleTag(summary, summary.idleMinutes ?? configuredIdleMinutes)
    : null;
  const shape = sandboxShapeTags(summary);
  return (
    <SandboxStatusRow
      density={density}
      os={summary.os}
      name={summary.displayName}
      pills={sandboxStatusPills(summary)}
      timer={sandboxStatusTimer(summary, props.creatingSince)}
      details={idleTag === null ? shape : [...shape, idleTag]}
      actions={
        openWith !== null || offer.stop ? (
          <SandboxOpenStopButtons
            summary={summary}
            openWith={openWith}
            stopOffered={offer.stop}
          />
        ) : null
      }
      notice={
        stopFailure === null ? null : (
          <SandboxStopFailure
            summary={summary}
            configuration={configuration}
            failure={stopFailure}
          />
        )
      }
      quiet={quiet}
      className={props.className}
      testId={props.testId}
    />
  );
}

/**
 * Open goes where Settings › Sandboxes' `Open a tab` goes: a new task with
 * this sandbox as its host. Stop asks in the same confirmation.
 */
function SandboxOpenStopButtons(props: {
  readonly summary: SandboxSummary;
  /** Whose sandbox Open opens it as; `null` offers no Open. */
  readonly openWith: SandboxPageConfiguration | null;
  readonly stopOffered: boolean;
}): ReactNode {
  const { summary, openWith, stopOffered } = props;
  const openOnLanding = useOpenSandboxOnLanding();
  const operation = useSandboxOperation(summary.id);
  const pending = operation?.kind === "pending";
  const [confirmingStop, setConfirmingStop] = useState(false);
  return (
    <>
      {openWith === null ? null : (
        <Button
          type="button"
          // The one filled button on the row while there is a second action
          // beside it; alone, Open is the quiet outline every resting row has.
          variant={stopOffered ? "default" : "outline"}
          size="sm"
          disabled={pending}
          aria-label={`Open ${summary.displayName}`}
          data-testid="sandbox-status-row-open"
          onClick={() => openOnLanding(summary, openWith, { terminal: false })}
        >
          Open
        </Button>
      )}
      {stopOffered ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          aria-label={`Stop ${summary.displayName}`}
          data-testid="sandbox-status-row-stop"
          onClick={() => setConfirmingStop(true)}
        >
          {pending && operation.verb === "stop" ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Stop
        </Button>
      ) : null}
      <SandboxStopDialog
        sandbox={summary}
        open={confirmingStop}
        onOpenChange={setConfirmingStop}
      />
    </>
  );
}

/** A Stop that failed, with the line and remedies every sandbox surface shows. */
function SandboxStopFailure(props: {
  readonly summary: SandboxSummary;
  readonly configuration: SandboxPageConfiguration | null;
  readonly failure: SandboxRowOperation;
}): ReactNode {
  const { summary } = props;
  const verb = useSandboxVerb(summary.id);
  return (
    <SandboxOperationFailure
      sandboxId={summary.id}
      name={summary.displayName}
      configuration={props.configuration ?? undefined}
      operation={props.failure}
      busy={verb.isPending}
      onRetry={() =>
        verb.mutate("stop", {
          onSuccess: (outcome) =>
            toastSandboxVerbOutcome("stop", outcome, summary.displayName),
        })
      }
    />
  );
}
