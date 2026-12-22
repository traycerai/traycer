import type { UnifiedConnectorConnectInput } from "@/components/chat/segments/connector-proposal-connect";
import {
  beginConnector,
  type ConnectorPress,
  type ConnectorRuntime,
} from "./connector-return-broker";
import { connectorCatalogueName } from "@traycer/protocol/environment/connector-catalogue";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import { CONNECT_FAILED } from "./connector-refusal";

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
  if (!runtime || !name || !input.current() || !input.lifetime())
    throw new EnvironmentCloudError("no_response", CONNECT_FAILED);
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
              purpose: "install",
              connected: input.githubConnected ?? null,
            }
          : { kind: "service", row: input.row },
      name,
      current: input.current,
      lifetime: input.lifetime,
      refused: () => {},
    },
    runtime,
  );
}
