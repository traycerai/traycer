import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import type { ReactNode } from "react";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import { BotEditorOverlay } from "@/components/task-bots/bot-editor-overlay";
import { Button } from "@/components/ui/button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { ConnectorSettingsIntent } from "@/stores/tabs/settings-open-intent-store";
import { SettingsDensityContext } from "@/providers/settings-density-context";
import { ConfigurationSourceBoundary } from "./configuration-source-boundary";
import { EnvironmentMcpServersPage } from "./environment-mcp-servers";
import {
  useConnectorReconnect,
  type ConnectorReconnect,
} from "./use-connector-reconnect";

interface VisitProps {
  readonly intent: ConnectorSettingsIntent;
  readonly onReturn: (connected: boolean) => void;
  readonly onConnected?: (
    eventsInstallKey: string | null,
    github: GithubChoice | null,
  ) => void;
}

interface TargetProps extends VisitProps {
  readonly reconnect: ConnectorReconnect | undefined;
}

export default function ConnectorSettingsVisit(
  props: VisitProps & { readonly reconnect?: boolean },
): ReactNode {
  const { intent, onReturn } = props;
  const reconnect = useConnectorReconnect(props.reconnect === true);
  const { returnTo } = intent;
  const name = connectorCatalogueName(intent.catalogueId);
  return (
    <BotEditorOverlay
      wide
      title="Settings › Connectors"
      onClose={() => onReturn(false)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => onReturn(false)}
        >
          Back
        </Button>
        <span className="min-w-0 truncate text-ui-sm font-medium">
          Connect {name}
        </span>
      </div>
      <div className="min-h-0 min-w-0 overflow-y-auto">
        {returnTo.kind === "bot" ? (
          <BotConnectorTarget
            {...props}
            reconnect={reconnect}
            hostId={returnTo.hostId}
          />
        ) : (
          <VisitEnvironment
            {...props}
            reconnect={reconnect}
            environmentId={returnTo.environmentId}
          />
        )}
      </div>
    </BotEditorOverlay>
  );
}

function BotConnectorTarget(
  props: TargetProps & { readonly hostId: string },
): ReactNode {
  const client = useHostClientForHostId(props.hostId);
  const placement = useHostOwnEnvironment(client, props.hostId, true);
  if (
    placement.failed ||
    placement.local ||
    client === null ||
    (placement.resolved && placement.environmentId === null)
  )
    return (
      <div role="alert">
        Connectors unavailable{" "}
        <Button variant="outline" size="sm" onClick={placement.retry}>
          Retry
        </Button>
      </div>
    );
  if (!placement.resolved || placement.environmentId === null)
    return <MutedAgentSpinner />;
  return (
    <VisitEnvironment {...props} environmentId={placement.environmentId} />
  );
}

function VisitEnvironment(
  props: TargetProps & { readonly environmentId: string },
): ReactNode {
  const list = useEnvironmentListQuery(true);
  const entry = list.data?.environments.find(
    (item) => item.environmentId === props.environmentId,
  );
  if (list.isPending) return <MutedAgentSpinner />;
  if (list.isError || entry === undefined)
    return (
      <div role="alert">
        Connectors unavailable{" "}
        <Button size="sm" variant="outline" onClick={() => void list.refetch()}>
          Retry
        </Button>
      </div>
    );
  return (
    <SettingsDensityContext value="compact">
      <ConfigurationSourceBoundary
        section="mcp-servers"
        target={
          entry.ownerKind === "user"
            ? { kind: "personal" }
            : { kind: "team", environmentId: entry.environmentId }
        }
      >
        <EnvironmentMcpServersPage
          key={JSON.stringify(props.intent)}
          visit={{
            catalogueId: props.intent.catalogueId,
            environmentId: entry.environmentId,
            ...(props.reconnect === undefined
              ? {}
              : { reconnect: props.reconnect }),
            onReturn: props.onReturn,
            ...(props.onConnected === undefined
              ? {}
              : { onConnected: props.onConnected }),
          }}
        />
      </ConfigurationSourceBoundary>
    </SettingsDensityContext>
  );
}
