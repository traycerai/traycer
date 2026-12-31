import type { ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { SuspendAnywayAction } from "@/components/hosts/sandbox-confirm-dialogs";
import { SandboxFailureDetails } from "@/components/hosts/sandbox-failure-details";
import { Button } from "@/components/ui/button";
import type {
  SandboxRowOperation,
  SandboxRowVerb,
} from "@/hooks/sandboxes/use-sandbox-operation";
import {
  ADD_CREDITS_LINK,
  sandboxCreditShortLine,
  RETRY,
  sandboxVerbFailureLine,
} from "@/lib/sandboxes/sandbox-strings";
import {
  SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT,
  SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT,
} from "@traycer/protocol/host/sandbox-control";
import {
  SandboxOperationError,
  sandboxFailureMessageFor,
  sandboxFailureReason,
  type SandboxFailureReader,
} from "@/hooks/sandboxes/sandbox-failure-copy";
import type { SandboxControlFailure } from "@traycer-clients/shared/host-client/sandbox-control";
import { useBillingUrlOf } from "@/hooks/sandboxes/use-configuration-billing-url";
import { useOffersAddCredits } from "@/hooks/sandboxes/use-team-billing-admin";
import { useSandboxHostPayer } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useOpenLink } from "@/lib/links/open-link";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { cn } from "@/lib/utils";

/** The same lasting outcome and remedies on every sandbox action surface. */
export interface SandboxOperationFailureProps {
  readonly suspendTarget?: SandboxSummary | null;
  readonly sandboxId: string;
  readonly name: string;
  readonly hostId?: string;
  readonly configuration?: StageConfiguration;
  readonly operation: SandboxRowOperation | null;
  readonly busy: boolean;
  readonly onRetry: ((verb: SandboxRowVerb) => void) | null;
  /** `null` on the sandbox's own page, where Details would lead back to it. */
  readonly onDetails: (() => void) | null;
  /** The surface draws the failure's box, mark and Retry; this is its words. */
  readonly boxed?: boolean;
}

/** The refusal of an action over credits, whoever has to act on it. */
export function creditRefusalOf(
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

/**
 * `creditRefusalOf`, less one the server words itself. That one is about the
 * person, such as a seat waiting on payment, and adding credits lifts nothing.
 */
export function shortfallRefusalOf(
  error: unknown,
): Extract<SandboxControlFailure, { kind: "refused" }> | null {
  const refusal = creditRefusalOf(error);
  return (refusal?.message ?? "") === "" ? refusal : null;
}

/**
 * Why an action failed, for a sandbox at rest, or `null` where the app has no
 * words for it. A conflict's words are none: the change it met is over.
 */
export function sandboxOperationFailureReason(
  error: Error,
  configuration: StageConfiguration | null,
  offersAddCredits: boolean,
): string | null {
  if (!(error instanceof SandboxOperationError)) return null;
  const { failure } = error;
  if (
    failure.kind === "refused" &&
    failure.code === SANDBOX_REFUSAL_CODE_TRANSITION_CONFLICT
  ) {
    return null;
  }
  const creditFailure = shortfallRefusalOf(error);
  if (creditFailure !== null) {
    return creditFailureLine(configuration, creditFailure, "sentence");
  }
  const reason = sandboxFailureReason(failure);
  return reason === null
    ? null
    : sandboxFailureMessageFor(
        failure,
        reason,
        failureReaderOf(configuration, offersAddCredits),
      );
}

function creditFailureLine(
  configuration: StageConfiguration | null,
  failure: Extract<SandboxControlFailure, { kind: "refused" }>,
  context: "sentence" | "clause",
): string {
  return sandboxCreditShortLine(
    configuration,
    failure.creditSource ?? null,
    failure.shortfallMc,
    { waking: true, context },
  );
}

function failureReaderOf(
  configuration: StageConfiguration | null,
  offersAddCredits: boolean,
): SandboxFailureReader {
  const team = configuration?.kind === "team" ? configuration : null;
  return {
    buysTeamCredits: offersAddCredits,
    teamName: team?.teamName ?? null,
    paysForOwn: team?.paysForOwn === true,
  };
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
  const shortfall = shortfallRefusalOf(operation.error);
  const message =
    shortfall === null
      ? operationFailureLine(
          operation,
          props.name,
          configuration,
          offersAddCredits,
        )
      : `Couldn't ${operation.verb} ${props.name} · ${creditFailureLine(configuration, shortfall, "clause")}`;
  return (
    <div
      role="alert"
      className={cn(
        "flex w-full flex-wrap items-baseline gap-2",
        props.boxed !== true && "text-ui-xs",
      )}
    >
      <span className={props.boxed === true ? undefined : "text-destructive"}>
        {message}
      </span>
      <span className="text-muted-foreground">
        {`Support reference: ${operation.reference}`}
      </span>
      {creditRefusalOf(operation.error) === null ||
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
      <SandboxFailureDetails onDetails={props.onDetails} />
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
    failureReaderOf(configuration, offersAddCredits),
  );
  return `${failed}. ${sentence}`;
}
