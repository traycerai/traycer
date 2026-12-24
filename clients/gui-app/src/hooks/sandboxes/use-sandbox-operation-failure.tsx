import type { ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  SuspendAnywayAction,
  SuspendAnywayButton,
} from "@/components/hosts/sandbox-confirm-dialogs";
import { Button } from "@/components/ui/button";
import type {
  SandboxRowOperation,
  SandboxRowVerb,
} from "@/hooks/sandboxes/use-sandbox-operation";
import {
  ADD_CREDITS_LINK,
  sandboxCreditShortLine,
  DETAILS,
  RETRY,
  sandboxVerbFailureLine,
} from "@/lib/sandboxes/sandbox-strings";
import { SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT } from "@traycer/protocol/host/sandbox-control";
import {
  SandboxOperationError,
  sandboxFailureMessageFor,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import type { SandboxControlFailure } from "@traycer-clients/shared/host-client/sandbox-control";
import { useBillingUrlOf } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { useSandboxHostPayer } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useOpenLink } from "@/lib/links/open-link";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { openSandboxDetails } from "@/stores/sandboxes/sandbox-details-store";

/** The same lasting outcome and remedies on every sandbox action surface. */
export interface SandboxOperationFailureProps {
  readonly suspendTarget?: SandboxSummary | null;
  /** From a surface that holds this confirmation itself, instead of a target. */
  readonly onSuspendAnyway?: (() => void) | null;
  readonly sandboxId: string;
  readonly name: string;
  readonly hostId?: string;
  readonly configuration?: StageConfiguration;
  readonly operation: SandboxRowOperation | null;
  readonly busy: boolean;
  readonly onRetry: ((verb: SandboxRowVerb) => void) | null;
}

function creditRefusalOf(
  error: unknown,
): Extract<SandboxControlFailure, { kind: "refused" }> | null {
  const failure = error instanceof SandboxOperationError ? error.failure : null;
  return failure?.kind === "refused" &&
    failure.code === SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT &&
    failure.reason !== "unverified" &&
    failure.reason !== "unsupported-subscription"
    ? failure
    : null;
}

/** Capture runtime-dependent remedies before a receipt renders outside its provider. */
export function useSandboxOperationFailure(
  props: SandboxOperationFailureProps,
): ReactNode {
  const { operation, onRetry } = props;
  const hostConfiguration = useSandboxHostPayer(props.hostId ?? null);
  // Nothing is offered or said as the person's own until the surface or directory says whose it is.
  const configuration = props.configuration ?? hostConfiguration;
  const billingUrlOf = useBillingUrlOf();
  const openLink = useOpenLink();
  const offersAddCredits = useOffersAddCredits(configuration);
  if (operation?.kind !== "failed") return null;
  const creditFailure = creditRefusalOf(operation.error);
  const message =
    creditFailure === null
      ? operationFailureLine(
          operation,
          props.name,
          configuration,
          offersAddCredits,
        )
      : `Couldn't ${operation.verb} ${props.name} · ${sandboxCreditShortLine(configuration, creditFailure.creditSource ?? null, creditFailure.shortfallMc, { waking: true, context: "clause" })}`;
  return (
    <div
      role="alert"
      className="flex w-full flex-wrap items-baseline gap-2 text-ui-xs"
    >
      <span className="text-destructive">{message}</span>
      <span className="text-muted-foreground">
        {`Support reference: ${operation.reference}`}
      </span>
      {creditFailure === null ||
      !offersAddCredits ||
      configuration === null ? null : (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={() =>
            void openLink(billingUrlOf(configuration), "account", null)
          }
        >
          {ADD_CREDITS_LINK}
        </Button>
      )}
      {operation.busySuspend !== undefined &&
      !props.busy &&
      props.suspendTarget?.id === props.sandboxId ? (
        <SuspendAnywayAction
          key={operation.busySuspend}
          sandbox={props.suspendTarget}
        />
      ) : null}
      {props.onSuspendAnyway ? (
        <SuspendAnywayButton onClick={props.onSuspendAnyway} />
      ) : null}
      {onRetry === null ? null : (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          disabled={props.busy}
          onClick={() => onRetry(operation.verb)}
        >
          {RETRY}
        </Button>
      )}
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        onClick={() => openSandboxDetails(props.sandboxId)}
      >
        {DETAILS}
      </Button>
    </div>
  );
}

function operationFailureLine(
  operation: Extract<SandboxRowOperation, { kind: "failed" }>,
  name: string,
  configuration: StageConfiguration | null,
  offersAddCredits: boolean,
): string {
  const failed = sandboxVerbFailureLine(operation.verb, name);
  if (!(operation.error instanceof SandboxOperationError)) return failed;
  const sentence = sandboxFailureMessageFor(
    operation.error.failure,
    operation.error.message,
    {
      buysTeamCredits: offersAddCredits,
      teamName: configuration?.kind === "team" ? configuration.teamName : null,
    },
  );
  return `${failed}. ${sentence}`;
}
