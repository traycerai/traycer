import type { UnifiedConnectorConnectInput } from "@/components/chat/segments/connector-proposal-connect";
import { connectorApprovalEnded } from "./connector-approval";
import {
  beginConnector,
  type ConnectorPress,
  type ConnectorRuntime,
} from "./connector-return-broker";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";

let readRuntime: (() => ConnectorRuntime | null) | null = null;
export function bindUnifiedConnectorConnectRuntime(
  read: () => ConnectorRuntime | null,
): () => void {
  readRuntime = read;
  return () => {
    if (readRuntime === read) readRuntime = null;
  };
}

export async function connectFromSettings(
  press: ConnectorPress,
): Promise<void> {
  const runtime = readRuntime?.();
  if (!runtime) {
    press.refused("connector_return_unavailable", null, null);
    return;
  }
  await beginConnector(press, runtime);
}

export async function connectUnifiedConnectorService(
  input: UnifiedConnectorConnectInput,
): Promise<void> {
  const runtime = readRuntime?.();
  const name = connectorCatalogueName(input.catalogueId);
  if (!input.lifetime()) return;
  if (!runtime || !name || !runtime.stillCurrent(input.captured.cloud)) {
    input.refused("connector_return_unavailable", null);
    return;
  }
  if (!input.current()) {
    input.refused("revision_conflict", null);
    return;
  }
  await beginConnector(
    {
      environmentId: input.environmentId,
      cloud: input.captured.cloud,
      read: input.captured,
      target:
        "github" in input.row
          ? {
              kind: "github",
              row: input.row,
              account: null,
              connected: input.githubConnected ?? null,
            }
          : {
              kind: "service",
              row: input.row,
              // It is still connected, so only a Reconnect starts anything.
              reconnect:
                input.again === true || connectorApprovalEnded(input.row),
            },
      ...input.forBot,
      name,
      current: input.current,
      lifetime: input.lifetime,
      refused: (code, _serverId, failed) => input.refused(code, failed),
      needsBots: true,
    },
    runtime,
  );
}
