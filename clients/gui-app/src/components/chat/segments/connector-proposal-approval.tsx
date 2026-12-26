import { useState, type ReactNode } from "react";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorShortName,
} from "@traycer/protocol/environment/connector-list";
import type { ConnectorApprovalWait } from "@/components/settings/environment/connector-approval";
import { CopyApprovalMessage } from "@/components/settings/environment/connector-approval-row";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import {
  connectorApprovalLine,
  useConnectorApproval,
} from "@/components/settings/environment/use-connector-approval";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  CANCEL_APPROVAL_FAILED,
  useCancelConnectorApproval,
} from "@/hooks/environment/use-cancel-connector-approval";
import { RENEW_APPROVAL_FAILED } from "@/hooks/environment/use-renew-connector-approval";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { cn } from "@/lib/utils";
import { SERVICE_CARD_TARGET, ServiceCardActions } from "./service-card";

/**
 * A connection that waits for the service's own admin. Whoever asked gets the
 * message for the admin, and Connect once the admin approved; everyone who may
 * change connectors can cancel it, and everyone else sees how it stands.
 */
export function ConnectorProposalApproval(props: {
  readonly name: string;
  readonly environmentId: string;
  readonly catalogueId: string;
  readonly wait: ConnectorApprovalWait;
  /** False until the person's right was read. */
  readonly mayChange: boolean;
  readonly connectDisabled: boolean;
  readonly onConnect: () => void;
}): ReactNode {
  const { catalogueId, wait, mayChange, environmentId } = props;
  const { phase, approval, renewal } = useConnectorApproval(
    wait,
    environmentId,
  );
  const { tone, line } = connectorApprovalLine(
    phase,
    connectorShortName(catalogueId, props.name),
    wait.place,
  );
  const [issue, setIssue] = useState<string | null>(null);
  const { cancel, cancelling } = useApprovalCancel(props, setIssue);
  const asked = mayChange && approval?.yours === true;
  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-find-skip="">
      <span role="status">
        <ConnectorLine tone={tone}>{line}</ConnectorLine>
      </span>
      {issue === null ? null : (
        <span role="alert">
          <ConnectorLine tone="failed">{issue}</ConnectorLine>
        </span>
      )}
      {mayChange ? (
        <ServiceCardActions>
          {asked && phase !== "approved" ? (
            <CopyApprovalMessage
              onCopied={null}
              look="card"
              message={wait.message}
              url={approval.url}
              endsAt={approval.endsAt}
              ended={phase === "link-ended"}
              onRenew={async () => {
                setIssue(null);
                return (await renewal.mutateAsync()).url;
              }}
              onRenewFailed={() => setIssue(RENEW_APPROVAL_FAILED)}
            />
          ) : null}
          {asked && phase === "approved" ? (
            <Button
              type="button"
              size="sm"
              className={SERVICE_CARD_TARGET}
              disabled={props.connectDisabled || cancelling}
              onClick={props.onConnect}
            >
              {COPY.connect}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            // Held, it keeps the focus: a cancel that fails is tried again here.
            className={cn(
              SERVICE_CARD_TARGET,
              "aria-disabled:pointer-events-none aria-disabled:opacity-50",
            )}
            aria-disabled={cancelling}
            aria-busy={cancelling}
            onClick={cancel}
          >
            {COPY.cancel}
            {cancelling ? <MutedAgentSpinner /> : null}
          </Button>
        </ServiceCardActions>
      ) : null}
    </div>
  );
}

/** Withdraws the request, for everyone and with the admin's link. */
function useApprovalCancel(
  request: {
    readonly catalogueId: string;
    readonly environmentId: string;
    readonly wait: ConnectorApprovalWait;
  },
  onIssue: (line: string | null) => void,
): { readonly cancel: () => void; readonly cancelling: boolean } {
  const { catalogueId, environmentId, wait } = request;
  const withdraw = useCancelConnectorApproval();
  const { take, holder } = useWriteSlot<"cancel">();
  const cancel = (): void => {
    const release = take("cancel");
    if (release === null) return;
    onIssue(null);
    void withdraw
      .mutateAsync({ environmentId, catalogueId, cancel: wait.cancel })
      .catch(() => onIssue(CANCEL_APPROVAL_FAILED))
      .finally(release);
  };
  return { cancel, cancelling: holder !== null };
}
