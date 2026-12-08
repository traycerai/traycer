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
import { useTeamBillingAdmin } from "@/hooks/sandboxes/use-team-billing-admin";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  sandboxOperationShown,
  useSandboxOperation,
  type SandboxRowOperation,
  type SandboxRowVerb,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { sandboxFrozenOffersAddCredits } from "@/lib/sandboxes/sandbox-row-lines";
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
 * and Open, Suspend (or Stop) or Resume (or Start), and Destroy where it
 * offers them. The chat card and the Sandboxes panel both mount this for a
 * sandbox the list holds.
 */
export function LiveSandboxStatusRow(
  props: LiveSandboxStatusRowProps,
): ReactNode {
  const { summary, density } = props;
  const configuration = sandboxConfigurationOf(
    summary,
    useSandboxConfigurations(),
  );
  // Settings' answer for the row; only an out-of-credits row reads it, so
  // only that row asks whether the person is the team's Admin.
  const teamBillingAdmin = useTeamBillingAdmin(
    summary.frozen && configuration?.kind === "team"
      ? configuration.teamId
      : null,
  );
  const frozenOffersAddCredits =
    configuration !== null &&
    sandboxFrozenOffersAddCredits(configuration, teamBillingAdmin);
  const listed = sandboxCardOffer(summary, frozenOffersAddCredits);
  const offer: SandboxCardOffer = props.readOnly
    ? { open: listed.open, rest: null, wake: null, destroy: false }
    : listed;
  const operation = useSandboxOperation(summary.id);
  const notice = props.readOnly ? null : cardNotice(operation, offer);
  const idleTag = sandboxIdleTag(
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
        notice === null ? null : (
          <SandboxCardNotice summary={summary} operation={notice} />
        )
      }
      quiet={sandboxStatusQuiet(summary.state)}
      className={props.className}
      testId={props.testId}
    />
  );
}

/** The card's verbs that ask first; a wake acts at once, as in Settings. */
type CardDialog = "suspend" | "stop" | "destroy";

function cardOffers(offer: SandboxCardOffer, verb: SandboxRowVerb): boolean {
  if (verb === "destroy") return offer.destroy;
  return verb === offer.rest || verb === offer.wake;
}

/**
 * What the card says of its last action: a Suspend, Stop, Resume, Start or
 * Destroy that failed, or a guarded Destroy the server skipped because the
 * sandbox woke.
 */
function cardNotice(
  operation: SandboxRowOperation | null,
  offer: SandboxCardOffer,
): SandboxRowOperation | null {
  if (operation?.kind === "skipped") return operation;
  if (operation?.kind !== "failed") return null;
  return sandboxOperationShown(operation, (verb) => cardOffers(offer, verb));
}

function SandboxStatusRowButtons(props: {
  readonly summary: SandboxSummary;
  readonly offer: SandboxCardOffer;
}): ReactNode {
  const { summary, offer } = props;
  const { openSettings } = useSystemTabModalActions();
  const operation = useSandboxOperation(summary.id);
  const verb = useSandboxVerb(summary.id);
  const [dialog, setDialog] = useState<CardDialog | null>(null);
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
        onWake={(pressed) =>
          verb.mutate(pressed, {
            onSuccess: (outcome) =>
              toastSandboxVerbOutcome(pressed, outcome, summary.displayName),
          })
        }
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

/** The card's notice, with the line and remedies every sandbox surface shows. */
function SandboxCardNotice(props: {
  readonly summary: SandboxSummary;
  readonly operation: SandboxRowOperation;
}): ReactNode {
  const { summary, operation } = props;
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
      operation={operation}
      busy={verb.isPending || destroy.isPending}
      onRetry={(pressed) => {
        if (pressed === "destroy") {
          destroy.mutate(
            operation.kind === "failed" ? operation.destroyRequest : undefined,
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
