import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  switchOnFailedLine,
  useSwitchOnPagerDutyWebhook,
} from "@/hooks/environment/use-switch-on-pagerduty-webhook";
import { useWriteSlot } from "@/hooks/use-write-slot";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";

export interface WebhookSwitch {
  readonly switching: boolean;
  readonly switchOn: () => void;
}

/** PagerDuty's Switch on: one write at a time, from the press to the list that shows it. */
export function useWebhookSwitch(row: {
  readonly service: EnvironmentConnectorSummary | undefined;
  readonly environmentId: string | null;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): WebhookSwitch {
  const { service, environmentId, onIssue } = row;
  const { mutateAsync } = useSwitchOnPagerDutyWebhook();
  const slot = useWriteSlot<"webhook">();
  const switchOn = (): void => {
    const install = service?.actionSnapshot.install ?? null;
    if (environmentId === null || install === null) return;
    const release = slot.take("webhook");
    if (release === null) return;
    void mutateAsync({ environmentId, install })
      .then(() => onIssue(null))
      .catch((error: Error) =>
        onIssue({ kind: "refused", line: switchOnFailedLine(error) }),
      )
      .finally(release);
  };
  return { switching: slot.holder !== null, switchOn };
}
