import type { ConnectorApproval } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { useRenewConnectorApproval } from "@/hooks/environment/use-renew-connector-approval";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import type {
  ConnectorApprovalPhase,
  ConnectorApprovalWait,
} from "./connector-approval";
import type { ConnectorTone } from "./connector-list-row";

function endOf(approval: ConnectorApproval | undefined): number | null {
  const endsAt = approval?.endsAt ?? null;
  return endsAt === null ? null : Date.parse(endsAt);
}

/** The request as it stands now: its link ends by itself while it is drawn. */
export function useConnectorApproval(
  wait: ConnectorApprovalWait,
  environmentId: string | null,
) {
  const renewal = useRenewConnectorApproval(wait, environmentId);
  // A new link counts from its answer on, before the list is read again.
  const newer =
    wait.phase !== "approved" &&
    (endOf(renewal.data) ?? 0) > (endOf(wait.approval) ?? 0);
  const phase = newer ? "requested" : wait.phase;
  const approval = newer ? renewal.data : wait.approval;
  const ended = useDeadlineReached(
    phase === "requested" ? endOf(approval) : null,
  );
  const now: ConnectorApprovalPhase = ended ? "link-ended" : phase;
  return { phase: now, approval, renewal };
}

/** How the request stands, in one line. `name` is the service's short name. */
export function connectorApprovalLine(
  phase: ConnectorApprovalPhase,
  name: string,
  place: string | null,
): { readonly tone: ConnectorTone; readonly line: string } {
  switch (phase) {
    case "requested":
      return { tone: "busy", line: COPY.waitingForAdmin(name, place) };
    case "link-ended":
      return { tone: "failed", line: COPY.linkEnded(place) };
    case "approved":
      return { tone: "done", line: COPY.adminApproved(name, place) };
  }
}
