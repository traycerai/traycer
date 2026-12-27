import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { CommandStart } from "@traycer/protocol/environment/custom-connector-form-body";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type { EnvironmentMcpServer } from "@/hooks/environment/team/use-mcp-servers";
import type { McpListData } from "@/hooks/providers/native-response-map";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { ConnectorListing } from "./connector-list-model";

export type ToolListQuery = UseQueryResult<McpListData, HostRpcError>;

const SIGN_IN = "Sign in to discover tools for this server.";

// A server can echo a private header in its diagnostic. Only a numeric HTTP
// status and fixed labels may cross from that text into the connector panel.
export function connectionReason(server: ProviderMcpServer): string {
  const detail = server.statusDetail ?? "";
  if (server.status === "needs_auth") return SIGN_IN;
  if (server.status === "config_only") return "Not checked yet";
  if (server.status === "unknown")
    return /needs approval/i.test(detail)
      ? "Needs approval"
      : COPY.notConnected;
  const http =
    /\b(?:HTTP(?: status)?|The server returned)\s+([45]\d{2})\b/i.exec(detail);
  if (http) return `HTTP ${Number(http[1])}`;
  if (/\b(?:unauthorized|forbidden|authentication failed)\b/i.test(detail))
    return SIGN_IN;
  if (/\b(?:ETIMEDOUT|timed out|timeout)\b/i.test(detail)) return "Timed out";
  if (/\b(?:stopped|not running)\b/i.test(detail)) return "Stopped";
  // A command has no address to reach.
  if (
    server.transport.type !== "stdio" &&
    ((server.statusSource === "probe" && server.status === "disconnected") ||
      /\b(?:ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|unreachable|fetch failed)\b/i.test(
        detail,
      ))
  )
    return "Couldn’t reach this address";
  return COPY.notConnected;
}

const ASKS_FOR_KEY =
  /(?:api|access|secret|auth|bearer)[\s_-]?(?:key|token)|[A-Z]_(?:KEY|TOKEN|SECRET)\b/i;
const ASKS_FOR_SIGN_IN =
  /\b(?:unauthori[sz]ed|unauthenticated|not (?:logged|signed) in|(?:log|sign)[\s-]?in)\b/i;

/**
 * What a computer's answer about a command it was asked to start means. Null:
 * it couldn't start it. The program's own text is only read here, never shown.
 */
export function commandStart(server: ProviderMcpServer): CommandStart | null {
  const { status, statusDetail, tools } = server;
  if (status === "connected") return { kind: "started", tools: tools.length };
  if (status === "needs_auth") return { kind: "needs-sign-in" };
  // Without a reason it is still starting, or nothing could ask it.
  if (statusDetail === null)
    return status === "error" ? null : { kind: "not-checked" };
  // The system's own refusal names the program, whatever that is called.
  if (/\b(?:ENOENT|EACCES|ENOEXEC)\b/.test(statusDetail)) return null;
  if (
    (status !== "disconnected" && status !== "error") ||
    /\b(?:timed out|timeout|ETIMEDOUT)\b/i.test(statusDetail)
  )
    return { kind: "not-checked" };
  if (ASKS_FOR_KEY.test(statusDetail)) return { kind: "needs-key" };
  return ASKS_FOR_SIGN_IN.test(statusDetail) ? { kind: "needs-sign-in" } : null;
}

/** How the agents of this computer reach a server, as far as they can tell. */
export type ServerReach =
  | { readonly kind: "connected" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "unknown" };

const UNKNOWN: ServerReach = { kind: "unknown" };

/** The server a row asks this computer's agents about. Null where nobody is asked. */
export function reachedServer({
  standing,
  server,
}: Pick<
  ConnectorListing,
  "standing" | "server"
>): ConfigurationConnectorServer | null {
  return standing === "plain" && server !== undefined && server.item !== null
    ? server
    : null;
}

/** An address without its login, query and hash, which a computer never reports. */
function reportedAddress(url: string | null): string | null {
  if (url === null) return null;
  try {
    const { protocol, host, pathname } = new URL(url);
    return `${protocol}//${host}${pathname}`;
  } catch {
    return null;
  }
}

/** After an edit an agent can still hold the server at its earlier address. */
export function isServer(
  { name, transport }: ProviderMcpServer,
  server: EnvironmentMcpServer,
): boolean {
  if (name !== server.item?.key) return false;
  if (transport.type === "stdio")
    return server.transport === "stdio" && transport.command === server.command;
  const address = reportedAddress(server.url);
  return address !== null && address === reportedAddress(transport.url);
}

/** An agent's list, and whether a Retry asks it about the server again. */
export interface ServerRead {
  readonly list: ToolListQuery;
  readonly retried: boolean;
}

/** What an agent still says: a read that failed keeps its earlier answers. */
function currentRows({
  isError,
  data,
}: ToolListQuery): readonly ProviderMcpServer[] {
  if (isError || data === undefined) return [];
  const { servers, refreshError, answeredSince = [] } = data;
  return refreshError === null
    ? servers
    : servers.filter(({ name }) => answeredSince.includes(name));
}

function isSettled({ status, discoveryPending }: ProviderMcpServer): boolean {
  return !discoveryPending && status !== "connecting";
}

/** One agent that is connected is enough, and one still checking may yet be. */
export function serverReach(
  server: EnvironmentMcpServer,
  reads: readonly ServerRead[],
): ServerReach {
  const answers = reads.flatMap(({ list, retried }) =>
    currentRows(list)
      .filter((row) => row.enabled && isServer(row, server))
      .map((row) => ({ row, settled: !retried && isSettled(row) })),
  );
  const settled = answers.flatMap((answer) =>
    answer.settled ? [answer.row] : [],
  );
  if (
    settled.some(
      ({ status, configOnly, stdioDegraded }) =>
        status === "connected" && !configOnly && !stdioDegraded,
    )
  )
    return { kind: "connected" };
  if (
    settled.length < answers.length ||
    reads.some(({ list }) => list.isLoading)
  )
    return UNKNOWN;
  const failed = settled.find(({ status }) =>
    ["error", "disconnected", "needs_auth"].includes(status),
  );
  if (failed === undefined) return UNKNOWN;
  const reason = connectionReason(failed);
  return {
    kind: "failed",
    reason: reason === SIGN_IN ? COPY.notConnected : reason,
  };
}
