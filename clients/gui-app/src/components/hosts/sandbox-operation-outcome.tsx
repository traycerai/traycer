import type { ReactNode } from "react";
import type {
  SandboxLifecycleVerb,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { Button } from "@/components/ui/button";
import {
  useSandboxOperation,
  type SandboxEvidenceOutcome,
  type SandboxRowOperation,
} from "@/hooks/sandboxes/use-sandbox-operation";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";
import { useSandboxRecheck } from "@/hooks/sandboxes/use-sandbox-list-query";
import {
  CANNOT_CONFIRM_YET,
  CHECK_AGAIN,
  DETAILS,
  RETRY,
  sandboxOperationMessage,
} from "@/lib/sandboxes/sandbox-strings";
import { openSandboxDetails } from "@/stores/sandboxes/sandbox-details-store";

interface OutcomeProps {
  readonly sandboxId: string;
  readonly name: string;
  readonly outcome: SandboxEvidenceOutcome;
  readonly placement?: "details" | "slot";
  readonly readOnly?: boolean;
}

/** The outcome includes Details, so each row has a single way into the drawer. */
export function SandboxRowDetails(props: {
  readonly summary: SandboxSummary;
  readonly operation: SandboxRowOperation | null;
  readonly placement: "slot" | undefined;
}): ReactNode {
  const { summary, operation } = props;
  if (operation?.kind === "evidence") {
    return (
      <SandboxOperationOutcome
        sandboxId={summary.id}
        name={summary.displayName}
        outcome={operation}
        placement={props.placement}
      />
    );
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => openSandboxDetails(summary.id)}
    >
      {DETAILS}
    </Button>
  );
}

export function SandboxRowOutcome({
  summary,
  placement,
}: {
  readonly summary: SandboxSummary;
  readonly placement?: "slot";
}): ReactNode {
  const operation = useSandboxOperation(summary);
  return operation?.kind === "evidence" ? (
    <SandboxOperationOutcome
      sandboxId={summary.id}
      name={summary.displayName}
      outcome={operation}
      placement={placement}
    />
  ) : null;
}

/** A row retry uses the same lifecycle request, including the account of the press. */
export function SandboxOperationOutcome(props: OutcomeProps): ReactNode {
  const verb = useSandboxVerb(props.sandboxId);
  const { checkAgain } = useSandboxRecheck(props.sandboxId);
  return (
    <SandboxOutcomeLine
      {...props}
      onCheck={() => void checkAgain()}
      onRetry={(action) => verb.mutate(action)}
    />
  );
}

/** A receipt keeps its own retry flow and can render outside the host provider. */
export function SandboxOutcomeLine(
  props: OutcomeProps & {
    readonly onCheck: () => void;
    readonly onRetry: ((verb: SandboxLifecycleVerb) => void) | null;
  },
): ReactNode {
  const { outcome, onRetry } = props;
  const { retry } = outcome;
  const unproved = outcome.result === "unproved";
  const check =
    unproved || outcome.cause !== null || outcome.verb === "destroy";
  return (
    <div
      role="alert"
      className="flex w-full flex-wrap items-baseline gap-2 text-ui-xs"
    >
      {unproved && props.placement !== "slot" ? (
        <strong>{CANNOT_CONFIRM_YET}</strong>
      ) : null}
      {props.placement === "slot" && !unproved ? null : (
        <span className="wrap-anywhere">
          {sandboxOperationMessage(props.name, outcome)}
        </span>
      )}
      {check ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={props.onCheck}
        >
          {CHECK_AGAIN}
        </Button>
      ) : null}
      {props.placement === "details" ? null : (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={() => openSandboxDetails(props.sandboxId)}
        >
          {DETAILS}
        </Button>
      )}
      {!props.readOnly && retry !== null && onRetry !== null ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={() => onRetry(retry)}
        >
          {RETRY}
        </Button>
      ) : null}
    </div>
  );
}
