import type { EnvironmentMoveRow } from "@traycer/protocol/host/environment/move-contracts";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  EnvironmentCloudSend,
  EnvironmentHandOver,
} from "./environment-cloud-calls";

/**
 * A setup script or an agent definition the Move sheet lists as moving. The Move's own
 * upload never carries one; the app saves it into Personal once the computer has staged
 * the plan the person accepted, before the acceptance is posted.
 */
export interface OwnExecutableRow {
  readonly kind: "setup_script" | "agent_definition";
  readonly key: string;
  readonly os: EnvironmentMoveRow["os"];
}

/** The plan's moving setup scripts and agent definitions, by address; their text is read later. */
export function ownExecutablesToSave(
  moves: readonly EnvironmentMoveRow[],
): readonly OwnExecutableRow[] {
  return moves.flatMap((row): OwnExecutableRow[] =>
    row.kind === "setup_script" || row.kind === "agent_definition"
      ? [{ kind: row.kind, key: row.key, os: row.os }]
      : [],
  );
}

/**
 * Reads every row's text from the computer, then saves each into Personal as a new item and
 * hands the environment over once. Where Personal already holds the item, authn answers a
 * conflict and Personal's stands; this computer's own is set aside once it joins. Throws
 * when a row cannot be read, before anything is saved, or when a save does not land, so no
 * acceptance is posted.
 */
export async function saveOwnExecutables(
  client: HostClient<HostRpcRegistry>,
  cloud: {
    readonly send: EnvironmentCloudSend;
    readonly handOver: EnvironmentHandOver;
  },
  environmentId: string,
  rows: readonly OwnExecutableRow[],
): Promise<void> {
  if (rows.length === 0) return;
  const [setup, definitions] = await Promise.all([
    rows.some((row) => row.kind === "setup_script")
      ? client.request("environment.setup.get", {})
      : null,
    rows.some((row) => row.kind === "agent_definition")
      ? client.request("environment.agentDefinitions.list", {})
      : null,
  ]);
  const resolved = rows.map((row) => {
    const text =
      row.kind === "setup_script"
        ? setup?.scripts.find((script) => script.os === row.os)?.text
        : definitions?.definitions.find(
            (definition) => definition.name === row.key,
          )?.text;
    if (text === undefined)
      throw new Error("A moving setting is no longer on this computer");
    return { row, text };
  });
  for (const { row, text } of resolved) {
    const answer = await cloud.send("environment.configuration.items.put", {
      environmentId,
      kind: row.kind,
      key: row.key,
      os: row.kind === "setup_script" ? row.os : null,
      value: { text },
      revision: null,
      from: null,
    });
    if (answer.outcome === "saved") continue;
    if (answer.outcome === "conflict" && answer.current !== null) continue;
    throw new Error("A moving setting was not saved");
  }
  await cloud.handOver(environmentId);
}
