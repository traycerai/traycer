import { useState, type ReactNode } from "react";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { connectorWebhookStopped } from "@/components/settings/environment/connector-approval";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import {
  switchOnRefusal,
  useSwitchOnWebhook,
} from "@/components/settings/environment/use-webhook-switch";
import { connectedAgainDetail, type EndedConnection } from "./connector-ended";
import { ConnectorEndedCard } from "./connector-ended-card";
import {
  ConnectorFailureAsk,
  ConnectorProposalTeammate,
} from "./connector-proposal-ask";
import { useConnectorPlace } from "./use-connector-place";

interface WebhookCardProps {
  readonly name: string;
  readonly catalogueId: string;
  readonly ended: EndedConnection;
  /** Null until it is read, and while nobody has the service connected. */
  readonly service: EnvironmentConnectorSummary | null;
  readonly account: string | null;
  readonly environmentId: string;
  /** Null while it isn't known. */
  readonly environmentLabel: string | null;
  readonly access: "full" | "viewer" | "read-only";
}

/**
 * The connection stands, but the service's webhook sends nothing: who may
 * change the connection switches it on again, and anyone else asks them to.
 */
export function ConnectorWebhookCard(props: WebhookCardProps): ReactNode {
  const { name, service, access, environmentId } = props;
  const [failedLine, setFailedLine] = useState<string | null>(null);
  const stopped = service !== null && connectorWebhookStopped(service) !== null;
  const { switching, refused, switchOn } = useSwitchOnWebhook({
    service: service ?? undefined,
    environmentId,
    stopped,
    onIssue: (issue) =>
      setFailedLine(issue?.kind === "refused" ? issue.line : null),
  });
  const switches = stopped && access === "full";
  return (
    <ConnectorEndedCard
      name={name}
      catalogueId={props.catalogueId}
      ended={props.ended}
      over={
        service === null || stopped
          ? null
          : {
              title: `${name}’s webhook is on again`,
              detail: connectedAgainDetail(props.account, null),
            }
      }
      standing={
        stopped ? (
          <WebhookStanding
            {...props}
            refused={refused}
            failedLine={failedLine}
            onAgain={switchOn}
          />
        ) : null
      }
      action={
        switches && refused === null
          ? { label: COPY.switchOn, disabled: switching, onPress: switchOn }
          : null
      }
    />
  );
}

/** Who can switch it on, or why it could not be. */
function WebhookStanding(
  props: WebhookCardProps & {
    readonly refused: string | null;
    readonly failedLine: string | null;
    readonly onAgain: () => void;
  },
): ReactNode {
  const { name, access, environmentId, environmentLabel, refused } = props;
  const place = useConnectorPlace(environmentId);
  if (access === "viewer" && environmentLabel !== null)
    return (
      <ConnectorProposalTeammate
        name={name}
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        forNotes={false}
        ended={props.ended}
      />
    );
  if (access !== "full") return null;
  if (refused !== null)
    return (
      <ConnectorFailureAsk
        failure={switchOnRefusal(refused, props.account, {
          catalogueId: props.catalogueId,
          name,
          ...place,
        })}
        onAgain={props.onAgain}
      />
    );
  return props.failedLine === null ? null : (
    <span role="alert">
      <ConnectorLine tone="failed">{props.failedLine}</ConnectorLine>
    </span>
  );
}
