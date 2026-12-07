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
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  sandboxOperationShown,
  useSandboxOperation,
  type SandboxRowOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  sandboxOpenStopOffer,
  sandboxIdleTag,
  sandboxShapeTags,
  sandboxStatusPills,
  sandboxStatusQuiet,
  sandboxStatusTimer,
} from "@/lib/sandboxes/sandbox-status-row";
import { requestSandboxesPageConfiguration } from "@/stores/sandboxes/sandboxes-page-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

interface LiveSandboxStatusRowProps {
  readonly summary: SandboxSummary;
  readonly density: SandboxStatusRowDensity;
  /**
   * When the sandbox's creation began, for the elapsed shown while it comes
   * up; `null` on a surface that has no start to count from.
   */
  readonly creatingSince: number | null;
  /** A read-only surface can open sandbox information but cannot stop it. */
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
  const offer = sandboxOpenStopOffer(summary);
  const stopOffered = !props.readOnly && offer.stop;
  const operation = useSandboxOperation(summary.id);
  const stopFailure =
    !props.readOnly && operation?.kind === "failed" && operation.verb === "stop"
      ? sandboxOperationShown(operation, () => stopOffered)
      : null;
  const quiet = sandboxStatusQuiet(summary.state);
  const idleTag = quiet
    ? null
    : sandboxIdleTag(
        summary,
        summary.idleMinutes ?? STAGE_DEFAULT_IDLE_MINUTES,
      );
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
        offer.open ? (
          <SandboxOpenStopButtons summary={summary} stopOffered={stopOffered} />
        ) : null
      }
      notice={
        stopFailure === null ? null : (
          <SandboxStopFailure summary={summary} failure={stopFailure} />
        )
      }
      quiet={quiet}
      className={props.className}
      testId={props.testId}
    />
  );
}

function SandboxOpenStopButtons(props: {
  readonly summary: SandboxSummary;
  readonly stopOffered: boolean;
}): ReactNode {
  const { summary, stopOffered } = props;
  const { openSettings } = useSystemTabModalActions();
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
        openOffered
        stopOffered={stopOffered}
        pending={pending}
        stopPending={stopPending}
        onOpen={() => {
          requestSandboxesPageConfiguration({ kind: "sandbox", summary });
          openSettings({
            section: "sandboxes",
            resetToGeneral: false,
            tab: null,
            draft: null,
            hostId: null,
          });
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
  readonly failure: SandboxRowOperation;
}): ReactNode {
  const { summary } = props;
  const configuration = sandboxConfigurationOf(
    summary,
    useSandboxConfigurations(),
  );
  const verb = useSandboxVerb(summary.id);
  return (
    <SandboxOperationFailure
      sandboxId={summary.id}
      name={summary.displayName}
      configuration={configuration ?? undefined}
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
