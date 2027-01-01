import {
  CONNECTOR_ACCESS_ENDED,
  SENTRY_APPROVAL_ENDED,
  sentryWaitingReason,
  type ConnectorApproval,
  type EnvironmentConnectorSummary,
  type SentryWaitingReason,
} from "@traycer/protocol/environment/connector-installs";
import { sentryAdminMessage } from "@traycer/protocol/environment/connector-list";
import {
  cancelSentryAdminRequest,
  renewSentryAdminRequest,
} from "@traycer-clients/shared/environment/configuration-connectors";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";

export type ConnectorApprovalPhase = "requested" | "link-ended" | "approved";

/** A service that waits for its own admin, in that service's words. */
export interface ConnectorApprovalWait {
  readonly phase: ConnectorApprovalPhase;
  /** The organization that has to approve. */
  readonly place: string | null;
  /** Absent for a person who may not change connectors. */
  readonly approval: ConnectorApproval | undefined;
  /** What to send to the admin. `url` is the link they open. */
  readonly message: (url: string | null) => string;
  /** Asks for a new link. The one before it stops working. */
  readonly renew: (
    cloud: EnvironmentCloud,
    environmentId: string,
  ) => Promise<ConnectorApproval>;
  /** Ends the request alone, whatever else of the service is connected. */
  readonly cancel: (
    cloud: EnvironmentCloud,
    environmentId: string,
  ) => Promise<void>;
}

const SENTRY_PHASES: Readonly<
  Record<SentryWaitingReason, ConnectorApprovalPhase>
> = {
  sentry_admin_requested: "requested",
  sentry_admin_link_ended: "link-ended",
  sentry_admin_approved: "approved",
};

/** Null for a service that waits for no admin. */
export function connectorApprovalWait(
  service: EnvironmentConnectorSummary | undefined,
): ConnectorApprovalWait | null {
  const install = service?.events?.installs[0];
  if (install === undefined) return null;
  const reason = sentryWaitingReason(install);
  if (reason === undefined) return null;
  const place = install.vendorAccountLabel;
  return {
    phase: SENTRY_PHASES[reason],
    place,
    approval: install.approval,
    message: (url) => sentryAdminMessage(place, url),
    renew: renewSentryAdminRequest,
    cancel: cancelSentryAdminRequest,
  };
}

/** The service ended this connection. Its bots wait for a Reconnect. */
export function connectorLost(
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  const install = service?.events?.installs[0];
  return (
    install?.status === "disconnected" &&
    install.statusReason === CONNECTOR_ACCESS_ENDED
  );
}

/** What became of PagerDuty's webhook, where that keeps its events from the bots. */
export function connectorWebhookStopped(
  service: EnvironmentConnectorSummary | undefined,
): "webhook_off" | "webhook_deleted" | null {
  const install = service?.events?.installs[0];
  if (install?.provider !== "pagerduty" || install.status !== "connected")
    return null;
  const { statusReason } = install;
  return statusReason === "webhook_off" || statusReason === "webhook_deleted"
    ? statusReason
    : null;
}

/** It still works. Only the approval that names its bots there has ended. */
export function connectorApprovalEnded(
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  const install = service?.events?.installs[0];
  return (
    install?.provider === "sentry" &&
    install.status === "connected" &&
    install.statusReason === SENTRY_APPROVAL_ENDED
  );
}

export function needsSentryFileApproval(
  service: EnvironmentConnectorSummary | undefined,
): boolean {
  return (
    service?.catalogueId === "sentry" &&
    service.events?.status === "connected" &&
    service.events.installs[0]?.statusReason === "sentry_attachment_approval"
  );
}

const copyListeners = new Set<(environmentId: string, id: string) => void>();

export function noteApprovalMessageCopied(
  environmentId: string,
  catalogueId: string,
): void {
  for (const listener of copyListeners) listener(environmentId, catalogueId);
}

export function subscribeApprovalMessageCopied(
  listener: (environmentId: string, catalogueId: string) => void,
): () => void {
  copyListeners.add(listener);
  return () => {
    copyListeners.delete(listener);
  };
}
