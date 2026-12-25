import { useState } from "react";
import { PagerDutyWebhookRefusal } from "@traycer-clients/shared/environment/configuration-connectors";
import {
  connectorFailureLine,
  type ConnectorFailureLine,
} from "@traycer/protocol/environment/connector-list";
import {
  switchOnFailedLine,
  useSwitchOnPagerDutyWebhook,
} from "@/hooks/environment/use-switch-on-pagerduty-webhook";
import { useWriteSlot } from "@/hooks/use-write-slot";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import type { ConnectorListing } from "./connector-list-model";
import { connectorShownAccount } from "./connector-selection";
import {
  useKnownConfigurationName,
  useTeamConnectorsUrl,
} from "./mcp-servers-model";

export interface WebhookSwitch {
  readonly switching: boolean;
  /** What PagerDuty said no to, as the row says it after a refused Connect. */
  readonly refusal: ConnectorFailureLine | null;
  readonly switchOn: () => void;
}

/** PagerDuty's Switch on: one write at a time, from the press to the list that shows it. */
export function useWebhookSwitch(row: {
  readonly listing: ConnectorListing;
  readonly environmentId: string | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): WebhookSwitch {
  const { listing, environmentId, onIssue } = row;
  const { service, catalogueId, name, standing } = listing;
  const { mutateAsync } = useSwitchOnPagerDutyWebhook();
  const slot = useWriteSlot<"webhook">();
  const environment = useKnownConfigurationName();
  const connectorsUrl = useTeamConnectorsUrl();
  const [refused, setRefused] = useState<string | null>(null);
  // A webhook that is on again took the refusal with it.
  if (refused !== null && standing !== "stopped") setRefused(null);
  const switchOn = (): void => {
    const install = service?.actionSnapshot.install ?? null;
    if (environmentId === null || install === null) return;
    const release = slot.take("webhook");
    if (release === null) return;
    setRefused(null);
    void mutateAsync({ environmentId, install })
      .then(() => onIssue(null))
      .catch((error: Error) => {
        const ownRefusal = error instanceof PagerDutyWebhookRefusal;
        if (ownRefusal) setRefused(error.reason);
        onIssue(
          ownRefusal
            ? null
            : { kind: "refused", line: switchOnFailedLine(error) },
        );
      })
      .finally(release);
  };
  const account = connectorShownAccount(service);
  return {
    switching: slot.holder !== null,
    refusal:
      refused === null
        ? null
        : connectorFailureLine(
            {
              code: "connector_provider_refused",
              reason: refused,
              approvalUrl: null,
              accounts: account === null ? undefined : { signedIn: account },
            },
            { catalogueId, name, environment, connectorsUrl },
          ),
    switchOn,
  };
}
