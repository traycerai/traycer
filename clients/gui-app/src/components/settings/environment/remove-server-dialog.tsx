import type { ReactNode } from "react";
import type { EnvironmentSecret } from "@traycer/protocol/host/environment-schemas";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  useConnectorSecrets,
  type EnvironmentMcpServer,
} from "@/hooks/environment/team/use-mcp-servers";
import { useConfigurationIsPersonal } from "./configuration-source";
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

/** Remove's confirm: where the server goes from, and what its secret does. */
export function RemoveServerDialog(props: {
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  /** Whether the press that opened it was a catalogue service's Disconnect. */
  readonly disconnects: boolean;
  /** What stays at the service, said after what stops. */
  readonly stays: string | null;
  readonly pending: boolean;
  /** The button pressed, where its caller knows it. */
  readonly returnFocusTo: HTMLElement | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const { secretId } = props.server.credential;
  const preview = useConnectorSecrets(secretId !== null, secretId);
  const credential = connectorCredential(props.server, preview.data ?? []);
  const waiting = secretId !== null && !preview.isSuccess;
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={props.onOpenChange}
      title={
        props.disconnects
          ? disconnectTitle(props.displayName)
          : removeTitle(props.displayName)
      }
      description={[
        (props.disconnects ? disconnectReach : removeReach)(
          personal,
          name,
          props.displayName,
        ),
        ...(props.stays === null ? [] : [props.stays]),
      ].join(" ")}
      cascadeSummary={null}
      actionLabel={props.disconnects ? "Disconnect" : REMOVE_SERVER_LABEL}
      isPending={props.pending}
      blockedReason={waiting ? "" : null}
      returnFocusTo={props.returnFocusTo}
      onConfirm={props.onConfirm}
    >
      {waiting && preview.isError ? (
        <TeamReadFailed
          message="Couldn't check this connector's credential."
          onRetry={() => void preview.refetch()}
        />
      ) : null}
      {waiting && preview.isPending ? <MutedAgentSpinner /> : null}
      {credential.kind === "secret" && credential.secretName !== null ? (
        <p className="px-5 pb-5 text-ui-sm text-muted-foreground">
          {removeSecretLine(credential.secretName, credential.owned)}
        </p>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}
