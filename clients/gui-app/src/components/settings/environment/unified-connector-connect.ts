import type { UnifiedConnectorConnectInput } from "@/components/chat/segments/connector-proposal-connect";
import { connectorApprovalEnded } from "./connector-approval";
import {
  beginConnector,
  type ConnectorPress,
  type ConnectorRuntime,
} from "./connector-return-broker";
import { githubConnectTrip } from "./connector-selection";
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

/** Shows the accounts to connect. False while this window can't connect any. */
export function openGithubAccounts(
  ...list: Parameters<ConnectorRuntime["openGithubAccounts"]>
): boolean {
  const runtime = readRuntime?.();
  if (!runtime) return false;
  runtime.openGithubAccounts(...list);
  return true;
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
  const target = connectTarget(input);
  if (target === null) {
    runtime.openGithubAccounts(
      input.environmentId,
      input.captured.cloud,
      githubAskers(input),
    );
    return;
  }
  await beginConnector(
    {
      environmentId: input.environmentId,
      cloud: input.captured.cloud,
      read: input.captured,
      target,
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

/** Null for GitHub once only an account is left to choose. */
function connectTarget(
  input: UnifiedConnectorConnectInput,
): ConnectorPress["target"] | null {
  const { row } = input;
  if (!("github" in row))
    return {
      kind: "service",
      row,
      // It is still connected, so only a Reconnect starts anything.
      reconnect: input.again === true || connectorApprovalEnded(row),
    };
  const trip = githubConnectTrip(row);
  return trip === null
    ? null
    : {
        kind: "github",
        row,
        trip,
        askers: githubAskers(input),
        fromList: false,
      };
}

function githubAskers({ githubConnected }: UnifiedConnectorConnectInput) {
  return githubConnected ? [githubConnected] : [];
}
