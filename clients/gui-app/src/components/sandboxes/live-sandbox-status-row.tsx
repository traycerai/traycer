import { useState, type ReactNode } from "react";
import { STAGE_DEFAULT_IDLE_MINUTES } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { SandboxStopDialog } from "@/components/hosts/sandbox-confirm-dialogs";
import { toastSandboxVerbOutcome } from "@/components/hosts/sandbox-confirm-model";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import {
  SandboxOpenStopButtonsView,
  SandboxStatusRow,
  type SandboxStatusRowDensity,
} from "@/components/sandboxes/sandbox-status-row";
import { useOpenSandboxOnLanding } from "@/components/settings/panels/use-open-sandbox-on-landing";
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
  SANDBOX_OFFERS_NOTHING,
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
  /** A surface that only shows: the row keeps its live state and offers no action. */
  readonly readOnly: boolean;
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
  const offer = props.readOnly
    ? SANDBOX_OFFERS_NOTHING
    : sandboxOpenStopOffer(summary);
  const openWith = offer.open ? configuration : null;
  // Only Stop's failure: this row runs no other verb, and another surface's
  // failed action is that surface's to report. Its line carries Retry and
  // Details, so a read-only row shows none of it.
  const operation = useSandboxOperation(summary.id);
  const stopFailure =
    !props.readOnly && operation?.kind === "failed" && operation.verb === "stop"
      ? sandboxOperationShown(operation, () => offer.stop)
      : null;
  const quiet = sandboxStatusQuiet(summary.state);
  const idleTag = useSandboxIdleTag(summary, configuration, !quiet);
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
 * The idle tag for the period in effect: the row's own, else its
 * configuration's saved default, else `STAGE_DEFAULT_IDLE_MINUTES`. The
 * saved default is read only for a row that sets none and shows the tag
 * (`shown`).
 */
function useSandboxIdleTag(
  summary: SandboxSummary,
  configuration: SandboxPageConfiguration | null,
  shown: boolean,
): string | null {
  const configuredDefaults = useSandboxDefaultsLookup(
    shown && summary.idleMinutes === null,
  );
  if (!shown) return null;
  const configuredIdleMinutes =
    configuration === null
      ? null
      : (configuredDefaults(stageConfigurationKey(configuration))
          ?.idleMinutes ?? null);
  return sandboxIdleTag(
    summary,
    summary.idleMinutes ?? configuredIdleMinutes ?? STAGE_DEFAULT_IDLE_MINUTES,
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
  const stopPending = pending && operation.verb === "stop";
  const [confirmingStop, setConfirmingStop] = useState(false);
  // The confirmation closes once Stop is no longer offered, as the Settings
  // row's does. Cleared during render, not masked, so a sandbox that wakes
  // again never reopens it.
  if (confirmingStop && !stopOffered) setConfirmingStop(false);
  return (
    <>
      <SandboxOpenStopButtonsView
        name={summary.displayName}
        openOffered={openWith !== null}
        stopOffered={stopOffered}
        pending={pending}
        stopPending={stopPending}
        onOpen={() => {
          if (openWith !== null) {
            openOnLanding(summary, openWith, { terminal: false });
          }
        }}
        onStop={() => setConfirmingStop(true)}
      />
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
