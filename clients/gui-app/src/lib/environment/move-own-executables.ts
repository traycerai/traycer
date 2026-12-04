import type { EnvironmentMoveRow } from "@traycer/protocol/host/environment/move-contracts";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { EnvironmentCloudSend } from "./environment-cloud-calls";

/**
 * A setup script or an agent definition the Move sheet lists as moving. The Move's own upload never carries
 * one; the app saves it into Personal at Accept, on the person's sign-in, before the Move starts.
 */
export interface OwnExecutableRow {
  readonly kind: "setup_script" | "agent_definition";
  readonly key: string;
  readonly os: EnvironmentMoveRow["os"];
}

/** The plan's moving setup scripts and agent definitions, by address only: their text is read at Accept. */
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
 * Reads each row's text from the computer and saves it into Personal as a new item. Where Personal already
 * holds the item, authn answers a conflict and Personal's stands; this computer's own is set aside once it
 * joins. Throws when a row cannot be read or a save does not land, so the Move is not started.
 */
export async function saveOwnExecutables(
  client: HostClient<HostRpcRegistry>,
  send: EnvironmentCloudSend,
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
  for (const row of rows) {
    const text =
      row.kind === "setup_script"
        ? setup?.scripts.find((script) => script.os === row.os)?.text
        : definitions?.definitions.find(
            (definition) => definition.name === row.key,
          )?.text;
    if (text === undefined)
      throw new Error("A moving setting is no longer on this computer");
    const answer = await send("environment.configuration.items.put", {
      environmentId,
      kind: row.kind,
      key: row.key,
      os: row.kind === "setup_script" ? row.os : null,
      value: { text },
      revision: null,
    });
    if (answer.outcome === "saved") continue;
    if (answer.outcome === "conflict" && answer.current !== null) continue;
    throw new Error("A moving setting was not saved");
  }
}
