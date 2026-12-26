import { useState, type ReactNode } from "react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { linearStandingLine } from "@/components/settings/environment/connector-list-model";
import { ConnectorLine } from "@/components/settings/environment/connector-list-row";
import {
  LinearAdminActions,
  OpenLinearButton,
} from "@/components/settings/environment/linear-row-actions";
import type { ConnectorServicesFencedRead } from "@/hooks/environment/use-connector-services";
import type { LinearCardNeed } from "./connector-proposal-policy";
import { ServiceCardActions } from "./service-card";

interface LinearNeedProps {
  readonly need: LinearCardNeed;
  readonly service: EnvironmentConnectorSummary;
  readonly environmentId: string;
  readonly personal: boolean;
  readonly mayChange: boolean;
  /** The read `service` is from. */
  readonly read: ConnectorServicesFencedRead | null;
}

/**
 * A Linear connection that waits for something in Linear itself: its admin, or
 * the app's first team. It says and offers what Linear's row in Settings does;
 * who may not change connectors sees only how it stands.
 */
export function ConnectorProposalLinear(props: LinearNeedProps): ReactNode {
  const [issue, setIssue] = useState<string | null>(null);
  const { tone, line } = linearStandingLine(props.need, props.personal);
  return (
    <div className="flex min-w-0 flex-col gap-3.5" data-find-skip="">
      {/* As tall as keeps its buttons below where the card's answers stood: a
          press meant for "Not now" must find none of them under it. */}
      <span role="status" className="flex items-center @max-md:min-h-8">
        <ConnectorLine tone={tone}>{line}</ConnectorLine>
      </span>
      {issue === null ? null : (
        <span role="alert">
          <ConnectorLine tone="failed">{issue}</ConnectorLine>
        </span>
      )}
      {props.mayChange ? (
        <LinearNeedActions {...props} onIssue={setIssue} />
      ) : null}
    </div>
  );
}

function LinearNeedActions(
  props: LinearNeedProps & {
    readonly onIssue: (line: string | null) => void;
  },
): ReactNode {
  const { need } = props;
  const mayEdit = useLiveFlag(props.mayChange);
  if (need.kind === "teams")
    return need.url === null ? null : (
      <ServiceCardActions>
        <OpenLinearButton look="card" url={need.url} />
      </ServiceCardActions>
    );
  return (
    <ServiceCardActions>
      <LinearAdminActions
        look="card"
        need={need}
        service={props.service}
        environmentId={props.environmentId}
        personal={props.personal}
        mayEdit={mayEdit}
        held={false}
        read={props.read}
        onIssue={props.onIssue}
      />
    </ServiceCardActions>
  );
}
