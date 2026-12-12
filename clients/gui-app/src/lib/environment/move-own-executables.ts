import type {
  EnvironmentMoveExecutable,
  EnvironmentMoveRow,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentConfigurationItemPutRequest } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { putConfigurationMcpServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  EnvironmentCloudSend,
  EnvironmentHandOver,
} from "./environment-cloud-calls";

/**
 * A setup script the Move sheet lists as moving. The Move's own upload never carries one; the app saves it into Personal once the computer has staged
 * the plan the person accepted, before the acceptance is posted.
 */
export interface OwnExecutableRow {
  readonly kind: "setup_script";
  readonly key: string;
  readonly os: EnvironmentMoveRow["os"];
}

/** The plan's moving setup scripts, by address; their text is read later. */
export function ownExecutablesToSave(
  moves: readonly EnvironmentMoveRow[],
): readonly OwnExecutableRow[] {
  return moves.flatMap((row): OwnExecutableRow[] =>
    row.kind === "setup_script"
      ? [{ kind: row.kind, key: row.key, os: row.os }]
      : [],
  );
}

/** What the saves go through: the pressed sign-in, its sender, and the one hand-over. */
export interface OwnExecutablesCloud {
  readonly operation: EnvironmentCloud;
  readonly send: EnvironmentCloudSend;
  readonly handOver: EnvironmentHandOver;
}

/**
 * Reads every setup script's text from the computer, then saves each script, and each executable the stage
 * answered (`executables`, the staged plan's own values), into Personal as a new item, and hands the
 * environment over once. Where Personal already holds the item or an MCP server of that name, authn
 * answers so and Personal's stands. Throws when a script cannot be read, before anything is saved, or when a
 * save does not land, so no acceptance is posted.
 */
export async function saveOwnExecutables(
  client: HostClient<HostRpcRegistry>,
  cloud: OwnExecutablesCloud,
  environmentId: string,
  moving: {
    readonly rows: readonly OwnExecutableRow[];
    readonly executables: readonly EnvironmentMoveExecutable[];
  },
): Promise<void> {
  const { rows, executables } = moving;
  if (rows.length === 0 && executables.length === 0) return;
  const scripts =
    rows.length === 0
      ? []
      : (await client.request("environment.setup.get", {})).scripts;
  const resolved = rows.map((row) => {
    const text = scripts.find((script) => script.os === row.os)?.text;
    if (text === undefined)
      throw new Error("A moving setting is no longer on this computer");
    return { row, text };
  });
  for (const { row, text } of resolved) {
    await putItem(cloud, environmentId, {
      kind: row.kind,
      key: row.key,
      os: row.os,
      value: { text },
    });
  }
  for (const executable of executables) {
    if (executable.kind === "mcp_server") {
      await putMcpServer(cloud.operation, environmentId, executable);
      continue;
    }
    await putItem(cloud, environmentId, {
      kind: executable.kind,
      key: executable.key,
      os: "any",
      value: executable.value,
    });
  }
  await cloud.handOver(environmentId);
}

/** A row Personal already holds answers a conflict, and Personal's stands. */
async function putItem(
  cloud: OwnExecutablesCloud,
  environmentId: string,
  item: Omit<
    EnvironmentConfigurationItemPutRequest,
    "environmentId" | "revision" | "from"
  >,
): Promise<void> {
  const answer = await cloud.send("environment.configuration.items.put", {
    environmentId,
    ...item,
    revision: null,
    from: null,
  });
  if (answer.outcome === "saved") return;
  if (answer.outcome === "conflict" && answer.current !== null) return;
  throw new Error("A moving setting was not saved");
}

/**
 * A server whose name Personal holds is refused `name_taken`, and Personal's stands. It is saved with the tools
 * and harnesses this computer switched it off for; an older host names none.
 */
async function putMcpServer(
  operation: EnvironmentCloud,
  environmentId: string,
  executable: Extract<EnvironmentMoveExecutable, { kind: "mcp_server" }>,
): Promise<void> {
  const { server } = executable;
  const answer = await putConfigurationMcpServer(
    operation,
    {
      environmentId,
      serverId: null,
      name: executable.name,
      transport: server.transport,
      url: server.transport === "http" ? server.url : null,
      command: server.transport === "stdio" ? server.command : null,
      args: server.transport === "stdio" ? [...server.args] : [],
      env: [],
      toolToggles: executable.toolToggles ?? {},
      offFor: executable.offFor ?? [],
      credential: { kind: "none" },
    },
    null,
    null,
  );
  if (answer.outcome === "saved") return;
  if (answer.outcome === "refused" && answer.reason === "name_taken") return;
  throw new Error("A moving setting was not saved");
}
