import type { EnvironmentMoveRow } from "@traycer/protocol/host/environment/move-contracts";
import type { MoveRow } from "@traycer/protocol/environment/move-plan";

const githubKey = /^gh_[0-9a-f]{12}$/u;

export function githubConnectorLabel(
  name: string,
  logins: ReadonlyMap<string, string> | undefined,
): string {
  if (!githubKey.test(name)) return name;
  const login = logins?.get(name);
  return login ? `GitHub (${login})` : "GitHub";
}

export function isGithubConnector(row: {
  readonly kind: string;
  readonly key: string;
}): boolean {
  return (
    (row.kind === "mcp_server" || row.kind === "mcp_server_held") &&
    githubKey.test(row.key)
  );
}

// A provider prefix and a switch suffix can surround the same connector name.
export function githubKeyInPlan(row: MoveRow): string | undefined {
  if (
    row.settingKind !== "connector" &&
    row.settingKind !== "machine_connector"
  )
    return undefined;
  return row.label.split(" · ").find((part) => githubKey.test(part));
}

// Older hosts send prewritten details. Only change the connector's display
// text, keeping the address used for selection and submission intact.
export function displayMoveRow(
  row: EnvironmentMoveRow,
  logins: ReadonlyMap<string, string>,
): EnvironmentMoveRow {
  if (!isGithubConnector(row)) return row;
  const name = githubConnectorLabel(row.key, logins);
  return {
    ...row,
    label: row.label.replaceAll(row.key, () => name),
    detail: row.detail?.replaceAll(row.key, () => name) ?? null,
  };
}
