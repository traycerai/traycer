import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import type { McpListData } from "@/hooks/providers/native-response-map";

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

/** How the agents of this computer reach a server, as far as they can tell. */
export type ServerReach =
  | { readonly kind: "connected" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "unknown" };

const UNKNOWN: ServerReach = { kind: "unknown" };

/** One agent that is connected is enough, and one still checking may yet be. */
export function serverReach(
  name: string,
  lists: readonly ToolListQuery[],
): ServerReach {
  const servers = lists.flatMap(
    ({ data }) =>
      data?.servers.filter((row) => row.name === name && row.enabled) ?? [],
  );
  if (
    servers.some(
      ({ status, configOnly, stdioDegraded }) =>
        status === "connected" && !configOnly && !stdioDegraded,
    )
  )
    return { kind: "connected" };
  if (
    lists.some((list) => list.isLoading) ||
    servers.some(
      ({ status, discoveryPending }) =>
        discoveryPending || status === "connecting",
    )
  )
    return UNKNOWN;
  const failed = servers.find(({ status }) =>
    ["error", "disconnected", "needs_auth"].includes(status),
  );
  if (failed === undefined) return UNKNOWN;
  const reason = connectionReason(failed);
  return {
    kind: "failed",
    reason: reason === SIGN_IN ? COPY.notConnected : reason,
  };
}
