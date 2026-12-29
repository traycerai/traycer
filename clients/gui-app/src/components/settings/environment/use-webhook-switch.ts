import { useState } from "react";
import { PagerDutyWebhookRefusal } from "@traycer-clients/shared/environment/configuration-connectors";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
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

interface SwitchOn {
  readonly switching: boolean;
  readonly switchOn: () => void;
}

/** PagerDuty's Switch on: one write at a time, from the press to the list that shows it. */
export function useSwitchOnWebhook(row: {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly environmentId: string | null;
  /** Its webhook sends nothing now. */
  readonly stopped: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): SwitchOn & {
  /** PagerDuty's own reason for its last no. */
  readonly refused: string | null;
} {
  const { service, environmentId, stopped, onIssue } = row;
  const { mutateAsync } = useSwitchOnPagerDutyWebhook();
  const slot = useWriteSlot<"webhook">();
  const [refused, setRefused] = useState<string | null>(null);
  // A webhook that is on again took the refusal with it.
  if (refused !== null && !stopped) setRefused(null);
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
  return { switching: slot.holder !== null, refused, switchOn };
}

/** What PagerDuty said no to, as the list says it after a refused Connect. */
export function switchOnRefusal(
  reason: string,
  account: string | null,
  connector: Parameters<typeof connectorFailureLine>[1],
): ConnectorFailureLine {
  return connectorFailureLine(
    {
      code: "connector_provider_refused",
      reason,
      approvalUrl: null,
      accounts: account === null ? undefined : { signedIn: account },
    },
    connector,
  );
}

export interface WebhookSwitch extends SwitchOn {
  readonly refusal: ConnectorFailureLine | null;
}

/** Switch on, on a connector's row. */
export function useWebhookSwitch(row: {
  readonly listing: ConnectorListing;
  readonly environmentId: string | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): WebhookSwitch {
  const { listing, environmentId, onIssue } = row;
  const { service, catalogueId, name, standing } = listing;
  const { switching, refused, switchOn } = useSwitchOnWebhook({
    service,
    environmentId,
    stopped: standing === "stopped",
    onIssue,
  });
  const environment = useKnownConfigurationName();
  const connectorsUrl = useTeamConnectorsUrl();
  return {
    switching,
    refusal:
      refused === null
        ? null
        : switchOnRefusal(refused, connectorShownAccount(service), {
            catalogueId,
            name,
            environment,
            connectorsUrl,
          }),
    switchOn,
  };
}
