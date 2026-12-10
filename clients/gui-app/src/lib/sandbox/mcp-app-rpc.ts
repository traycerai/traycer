import { createContext, use, useMemo, useState } from "react";
import type {
  ChatMcpAppCallToolRequest,
  ChatMcpAppCallToolResponse,
  ChatMcpAppReadResourceRequest,
  ChatMcpAppReadResourceResponse,
  ChatMcpAppUpdateModelContextRequest,
  ChatMcpAppUpdateModelContextResponse,
} from "@traycer/protocol/host/chat/mcp-app";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * The `chat.mcpApp.*` calls an MCP App row makes, typed by the protocol
 * contracts (`@traycer/protocol/host/chat/mcp-app`).
 *
 * A seam rather than `useHostQuery` so tests can hand in a fake through
 * {@link McpAppRpcContext}. Production calls go to the host the tab is bound
 * to. A host
 * without the methods answers `E_HOST_UNSUPPORTED` itself, and the row shows
 * the app read-only from its stored result. Every call, reads included, goes
 * out only as the account the app was shown to (`sendsAsQueueOwner`). The row
 * is shown again when the signed-in account changes (`McpAppRow` keys on it),
 * so this refuses only a call already in flight from the old frame, with the
 * host's own `not-owner` answer.
 */
export interface McpAppRpc {
  readonly callTool: (
    params: ChatMcpAppCallToolRequest,
  ) => Promise<ChatMcpAppCallToolResponse>;
  readonly readResource: (
    params: ChatMcpAppReadResourceRequest,
  ) => Promise<ChatMcpAppReadResourceResponse>;
  readonly updateModelContext: (
    params: ChatMcpAppUpdateModelContextRequest,
  ) => Promise<ChatMcpAppUpdateModelContextResponse>;
}

export const McpAppRpcContext = createContext<McpAppRpc | null>(null);

/** The answer the host gives a caller that does not own the chat. */
const NOT_OWNER: Extract<ChatMcpAppCallToolResponse, { kind: "error" }> = {
  kind: "error",
  code: "not-owner",
  message: null,
};

export function useMcpAppRpc(): McpAppRpc {
  const override = use(McpAppRpcContext);
  const hostId = use(TabHostContext);
  const binding = useHostBinding();
  // Taken once per row: an account change shows the row again.
  const [shownTo] = useState(
    () => useAuthStore.getState().contextMetadata?.userId ?? null,
  );
  return useMemo<McpAppRpc>(() => {
    if (override !== null) return override;
    const client =
      hostId === null ? null : resolveNamedHostClient(binding, hostId);
    if (client === null) {
      const unavailable = (method: string) =>
        Promise.reject(hostClientUnavailableError(method));
      return {
        callTool: () => unavailable("chat.mcpApp.callTool"),
        readResource: () => unavailable("chat.mcpApp.readResource"),
        updateModelContext: () => unavailable("chat.mcpApp.updateModelContext"),
      };
    }
    // The row's account and the request's, with no await before the send.
    const shownToNow = (): boolean =>
      useAuthStore.getState().contextMetadata?.userId === shownTo &&
      sendsAsQueueOwner(client, shownTo);
    return {
      callTool: (params) =>
        shownToNow()
          ? client.request("chat.mcpApp.callTool", params)
          : Promise.resolve(NOT_OWNER),
      readResource: (params) =>
        shownToNow()
          ? client.request("chat.mcpApp.readResource", params)
          : Promise.resolve(NOT_OWNER),
      updateModelContext: (params) =>
        shownToNow()
          ? client.request("chat.mcpApp.updateModelContext", params)
          : Promise.resolve(NOT_OWNER),
    };
  }, [override, hostId, binding, shownTo]);
}
