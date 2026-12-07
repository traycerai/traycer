import { useState, type ReactNode } from "react";
import { STAGE_DEFAULT_IDLE_MINUTES } from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  SandboxDestroyDialog,
  SandboxStopDialog,
  SandboxSuspendDialog,
} from "@/components/hosts/sandbox-confirm-dialogs";
import { toastSandboxVerbOutcome } from "@/components/hosts/sandbox-confirm-model";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import {
  SandboxStatusRow,
  SandboxStatusRowButtonsView,
  type SandboxStatusRowDensity,
} from "@/components/sandboxes/sandbox-status-row";
import {
  sandboxConfigurationOf,
  useSandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  sandboxOperationShown,
  useSandboxOperation,
  type SandboxRowOperation,
  type SandboxRowVerb,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import {
  sandboxCardOffer,
  sandboxIdleTag,
  sandboxShapeTags,
  sandboxStatusPills,
  sandboxStatusQuiet,
  sandboxStatusTimer,
  type SandboxCardOffer,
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
  /** A read-only surface can open sandbox information and change nothing. */
  readonly readOnly: boolean;
  readonly className: string | undefined;
  readonly testId: string | undefined;
}

/**
 * A listed sandbox as the status row: its live state, how long, its details,
 * and Open, Suspend (or Stop) and Destroy where it offers them. The chat card
 * and the Sandboxes panel both mount this for a sandbox the list holds.
 */
export function LiveSandboxStatusRow(
  props: LiveSandboxStatusRowProps,
): ReactNode {
  const { summary, density } = props;
  const listed = sandboxCardOffer(summary);
  const offer: SandboxCardOffer = props.readOnly
    ? { open: listed.open, rest: null, destroy: false }
    : listed;
  const operation = useSandboxOperation(summary.id);
  const failure =
    !props.readOnly &&
    operation?.kind === "failed" &&
    isCardVerb(operation.verb)
      ? sandboxOperationShown(operation, (verb) => cardOffers(offer, verb))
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
          <SandboxStatusRowButtons summary={summary} offer={offer} />
        ) : null
      }
      notice={
        failure === null ? null : (
          <SandboxCardFailure summary={summary} failure={failure} />
        )
      }
      quiet={quiet}
      className={props.className}
      testId={props.testId}
    />
  );
}

/** The verbs the card's buttons ask for, each through its confirmation. */
type CardVerb = "suspend" | "stop" | "destroy";

function isCardVerb(verb: SandboxRowVerb): verb is CardVerb {
  return verb === "suspend" || verb === "stop" || verb === "destroy";
}

function cardOffers(offer: SandboxCardOffer, verb: SandboxRowVerb): boolean {
  return verb === "destroy" ? offer.destroy : verb === offer.rest;
}

function SandboxStatusRowButtons(props: {
  readonly summary: SandboxSummary;
  readonly offer: SandboxCardOffer;
}): ReactNode {
  const { summary, offer } = props;
  const { openSettings } = useSystemTabModalActions();
  const operation = useSandboxOperation(summary.id);
  const [dialog, setDialog] = useState<CardVerb | null>(null);
  // A confirmation closes once its action is no longer offered, as the
  // Settings row's does. Cleared during render, not masked, so a sandbox that
  // comes back never reopens it.
  if (dialog !== null && !cardOffers(offer, dialog)) setDialog(null);
  return (
    <>
      <SandboxStatusRowButtonsView
        name={summary.displayName}
        offer={offer}
        pendingVerb={operation?.kind === "pending" ? operation.verb : null}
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
        onRest={() => setDialog(offer.rest)}
        onDestroy={() => setDialog("destroy")}
      />
      <SandboxSuspendDialog
        sandbox={summary}
        open={dialog === "suspend"}
        onOpenChange={(open) => setDialog(open ? "suspend" : null)}
      />
      <SandboxStopDialog
        sandbox={summary}
        open={dialog === "stop"}
        onOpenChange={(open) => setDialog(open ? "stop" : null)}
      />
      <SandboxDestroyDialog
        sandbox={summary}
        open={dialog === "destroy"}
        onOpenChange={(open) => setDialog(open ? "destroy" : null)}
        onDestroyed={null}
      />
    </>
  );
}

/**
 * A Suspend, Stop or Destroy that failed, with the line and remedies every
 * sandbox surface shows.
 */
function SandboxCardFailure(props: {
  readonly summary: SandboxSummary;
  readonly failure: SandboxRowOperation;
}): ReactNode {
  const { summary, failure } = props;
  const configuration = sandboxConfigurationOf(
    summary,
    useSandboxConfigurations(),
  );
  const verb = useSandboxVerb(summary.id);
  const destroy = useSandboxDestroy(summary);
  return (
    <SandboxOperationFailure
      sandboxId={summary.id}
      name={summary.displayName}
      configuration={configuration ?? undefined}
      operation={failure}
      busy={verb.isPending || destroy.isPending}
      onRetry={(pressed) => {
        if (pressed === "destroy") {
          destroy.mutate(
            failure.kind === "failed" ? failure.destroyRequest : undefined,
          );
          return;
        }
        verb.mutate(pressed, {
          onSuccess: (outcome) =>
            toastSandboxVerbOutcome(pressed, outcome, summary.displayName),
        });
      }}
    />
  );
}
