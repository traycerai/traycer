import type { ReactNode } from "react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { linearDisconnectQuestion } from "@traycer/protocol/environment/linear-standing";
import type { EnvironmentSecret } from "@traycer/protocol/host/environment-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  useConnectorSecrets,
  type EnvironmentMcpServer,
} from "@/hooks/environment/team/use-mcp-servers";
import { useConfigurationIsPersonal } from "./configuration-source";
import { StoppingBots } from "./connector-bots";
import { catalogueEntry } from "./connector-list-model";
import { useConfigurationName } from "./mcp-servers-model";
import {
  REMOVE_SERVER_LABEL,
  disconnectReach,
  disconnectTitle,
  removeReach,
  removeSecretLine,
  removeTitle,
} from "./mcp-skills-copy";
import { TeamReadFailed } from "./team-read-failed";

type ConnectorSecret = Pick<EnvironmentSecret, "secretId" | "name" | "kind">;

/** Credentials created with a server go with it. A picked one stays. */
function connectorCredential(
  server: EnvironmentMcpServer,
  secrets: readonly ConnectorSecret[],
) {
  const { credential } = server;
  const secret = secrets.find((row) => row.secretId === credential.secretId);
  if (secret === undefined) return credential;
  const prefix = `MCP_${server.serverId.replace(/-/g, "").toUpperCase()}_`;
  return {
    ...credential,
    secretName: secret.name,
    owned: secret.kind === "mcp_credential" && secret.name.startsWith(prefix),
  };
}

interface RemoveServerDialogProps {
  readonly githubServer?: { readonly stopsBots: boolean };
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  /** Whether the press that opened it was a catalogue service's Disconnect. */
  readonly disconnects: boolean;
  /** Whether it is the environment's own Linear, which asks in its own words. */
  readonly linear: boolean;
  /** The bots a Disconnect stops, as read at the press. Null: not known. */
  readonly bots: readonly ConnectorUsageBot[] | null;
  /** What it costs, in the service's own words. Null: the usual words. */
  readonly effect: string | null;
  readonly pending: boolean;
  /** The button pressed, where its caller knows it. */
  readonly returnFocusTo: HTMLElement | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}

/** What it asks. `reach` is null for a Disconnect that stops no bot. */
function useQuestion(props: RemoveServerDialogProps): {
  readonly title: string;
  readonly reach: string | null;
} {
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const { displayName, bots, effect } = props;
  if (props.githubServer)
    return {
      title: removeTitle(displayName),
      reach: props.githubServer.stopsBots
        ? disconnectReach({ personal, name }, "GitHub", "github", null)
        : null,
    };
  if (props.linear)
    return linearDisconnectQuestion(personal ? null : name, bots);
  return props.disconnects
    ? {
        title: disconnectTitle(displayName),
        reach:
          effect ??
          disconnectReach(
            { personal, name },
            displayName,
            catalogueEntry(props.server.url)?.id ?? null,
            bots?.length ?? null,
          ),
      }
    : {
        title: removeTitle(displayName),
        reach: removeReach(personal, name, displayName),
      };
}

/**
 * The server's secret, and what the press does to it once that is known.
 * Linear's question speaks of it only where it stays.
 */
function useSecretLine(server: EnvironmentMcpServer, linear: boolean) {
  const { secretId } = server.credential;
  const preview = useConnectorSecrets(secretId !== null, secretId);
  const credential = connectorCredential(server, preview.data ?? []);
  return {
    preview,
    waiting: secretId !== null && !preview.isSuccess,
    line:
      credential.kind === "secret" &&
      credential.secretName !== null &&
      !(linear && credential.owned)
        ? removeSecretLine(credential.secretName, credential.owned)
        : null,
  };
}

function actionLabel(props: RemoveServerDialogProps): string {
  if (props.githubServer) return CONNECTOR_LIST_COPY.remove;
  return props.disconnects ? "Disconnect" : REMOVE_SERVER_LABEL;
}

/** Remove's confirm: where the server goes from, and what its secret does. */
export function RemoveServerDialog(props: RemoveServerDialogProps): ReactNode {
  const { title, reach } = useQuestion(props);
  const secret = useSecretLine(props.server, props.linear);
  const { preview, waiting } = secret;
  // Linear's question says its bots' names in its own line.
  const stopping =
    !props.linear && props.bots?.length ? (
      <StoppingBots bots={props.bots} />
    ) : null;
  // With no bot to speak of, the secret's line is the question's own.
  const below =
    reach === null || secret.line === null ? null : (
      <p className="px-5 pb-5 text-ui-sm text-muted-foreground">
        {secret.line}
      </p>
    );
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onOpenChange}
      title={title}
      description={reach ?? secret.line}
      cascadeSummary={null}
      actionLabel={actionLabel(props)}
      isPending={props.pending}
      blockedReason={waiting ? "" : null}
      returnFocusTo={props.returnFocusTo}
      onConfirm={props.onConfirm}
    >
      {waiting || stopping !== null || below !== null ? (
        <>
          {stopping}
          {waiting && preview.isError ? (
            <TeamReadFailed
              message="Couldn't check this connector's credential."
              onRetry={() => void preview.refetch()}
            />
          ) : null}
          {waiting && preview.isPending ? <MutedAgentSpinner /> : null}
          {below}
        </>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}
