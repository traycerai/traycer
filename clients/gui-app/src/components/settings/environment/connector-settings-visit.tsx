import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import { useRef, type ReactNode } from "react";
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

interface VisitProps {
  readonly intent: ConnectorSettingsIntent;
  readonly onReturn: (connected: boolean) => void;
  readonly onConnected?: (
    eventsInstallKey: string | null,
    github: GithubChoice | null,
  ) => void;
}

/** What the window hands its page, which can come down and back in one visit. */
interface VisitPageProps extends VisitProps {
  readonly claimStart: () => boolean;
}

export default function ConnectorSettingsVisit(props: VisitProps): ReactNode {
  const { intent, onReturn } = props;
  const { returnTo } = intent;
  const name = connectorCatalogueName(intent.catalogueId);
  const started = useRef(false);
  const claimStart = () => {
    if (started.current) return false;
    started.current = true;
    return true;
  };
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
            claimStart={claimStart}
            hostId={returnTo.hostId}
          />
        ) : (
          <VisitEnvironment
            {...props}
            claimStart={claimStart}
            environmentId={returnTo.environmentId}
          />
        )}
      </div>
    </BotEditorOverlay>
  );
}

function BotConnectorTarget(
  props: VisitPageProps & { readonly hostId: string },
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
  props: VisitPageProps & { readonly environmentId: string },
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
            claimStart: props.claimStart,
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
