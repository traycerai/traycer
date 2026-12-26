import type { ReactNode } from "react";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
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
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  /** Whether the press that opened it was a catalogue service's Disconnect. */
  readonly disconnects: boolean;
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

/** What the press does, or null for a Disconnect that stops no bot. */
function useReach(props: RemoveServerDialogProps): string | null {
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const { displayName, bots, effect } = props;
  if (effect !== null) return effect;
  return props.disconnects
    ? disconnectReach(
        { personal, name },
        displayName,
        catalogueEntry(props.server.url)?.id ?? null,
        bots?.length ?? null,
      )
    : removeReach(personal, name, displayName);
}

/** The server's secret, and what the press does to it once that is known. */
function useSecretLine(server: EnvironmentMcpServer) {
  const { secretId } = server.credential;
  const preview = useConnectorSecrets(secretId !== null, secretId);
  const credential = connectorCredential(server, preview.data ?? []);
  return {
    preview,
    waiting: secretId !== null && !preview.isSuccess,
    line:
      credential.kind === "secret" && credential.secretName !== null
        ? removeSecretLine(credential.secretName, credential.owned)
        : null,
  };
}

/** Remove's confirm: where the server goes from, and what its secret does. */
export function RemoveServerDialog(props: RemoveServerDialogProps): ReactNode {
  const reach = useReach(props);
  const secret = useSecretLine(props.server);
  const { preview, waiting } = secret;
  const stopping = props.bots?.length ? (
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
      title={(props.disconnects ? disconnectTitle : removeTitle)(
        props.displayName,
      )}
      description={reach ?? secret.line}
      cascadeSummary={null}
      actionLabel={props.disconnects ? "Disconnect" : REMOVE_SERVER_LABEL}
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
