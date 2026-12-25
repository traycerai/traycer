import { callEnvironmentCloud } from "@/lib/environment/environment-cloud-calls";
import type { OwnExecutableRow } from "@/lib/environment/move-own-executables";
import {
  moveAttemptUnderWay,
  moveHasStopped,
} from "@/lib/environment/move-in-progress";
import { putConfigurationMcpServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentConfigurationItemPutRequest } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentMoveExecutable } from "@traycer/protocol/host/environment/move-contracts";
import { rpc, type Remote } from "../../../controls";
import type { MoveStatus } from "./progress";

export const MOVE_START_FAILED = "Couldn't start the move.";
export const STOP_SHARING_FAILED =
  "Couldn't stop using Personal on this computer.";
export const PERSONAL_UNREAD_LINE =
  "Couldn't read which computers run Personal.";

/** What a computer with no move waiting to start is doing instead. */
export function movedOnReading(
  status: MoveStatus,
): "this_move" | "nothing" | "not_this_move" {
  if (status.principal?.kind === "team") return "not_this_move";
  const underWay = moveAttemptUnderWay(status);
  if (
    status.move?.target?.kind === "personal" &&
    (moveHasStopped(status) || underWay || status.move.state === "done")
  )
    return "this_move";
  return underWay ? "not_this_move" : "nothing";
}

/**
 * Saves what the move's own upload never carries, the setup scripts and each
 * executable the computer staged, into Personal. A save that does not land
 * throws, so the move is never accepted without them.
 */
export async function saveOwnExecutables(
  remote: Remote,
  cloud: EnvironmentCloud,
  environmentId: string,
  moving: {
    readonly rows: readonly OwnExecutableRow[];
    readonly executables: readonly EnvironmentMoveExecutable[];
    /** Runs once after the last save. */
    readonly handOver: () => void;
  },
): Promise<void> {
  const { rows, executables } = moving;
  if (rows.length === 0 && executables.length === 0) return;
  const scripts =
    rows.length === 0
      ? []
      : (await rpc(remote, "environment.setup.get", {})).scripts;
  const resolved = rows.map((row) => {
    const text = scripts.find((script) => script.os === row.os)?.text;
    if (text === undefined)
      throw new Error("A moving setting is no longer on this computer");
    return { row, text };
  });
  for (const { row, text } of resolved)
    await putItem(cloud, environmentId, {
      kind: row.kind,
      key: row.key,
      os: row.os,
      value: { text },
    });
  for (const executable of executables) {
    if (executable.kind === "mcp_server")
      await putMcpServer(cloud, environmentId, executable);
    else
      await putItem(cloud, environmentId, {
        kind: executable.kind,
        key: executable.key,
        os: "any",
        value: executable.value,
      });
  }
  moving.handOver();
}

async function putItem(
  cloud: EnvironmentCloud,
  environmentId: string,
  item: Omit<
    EnvironmentConfigurationItemPutRequest,
    "environmentId" | "revision" | "from"
  >,
): Promise<void> {
  const answer = await callEnvironmentCloud(
    cloud,
    "environment.configuration.items.put",
    { environmentId, ...item, revision: null, from: null },
    { onAnswer: () => undefined, handOver: () => undefined },
  );
  if (answer.outcome === "saved") return;
  // Personal already holds this item, and its value stands.
  if (answer.outcome === "conflict" && answer.current !== null) return;
  throw new Error("A moving setting was not saved");
}

async function putMcpServer(
  cloud: EnvironmentCloud,
  environmentId: string,
  executable: Extract<EnvironmentMoveExecutable, { kind: "mcp_server" }>,
): Promise<void> {
  const { server } = executable;
  const answer = await putConfigurationMcpServer(
    cloud,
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
