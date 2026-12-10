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
 * out only as the account the app was shown to, as a queued write does
 * (`sendsAsQueueOwner`): while another account is signed in it is refused,
 * and once that account signs back in the app works again.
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

export function useMcpAppRpc(): McpAppRpc {
  const override = use(McpAppRpcContext);
  const hostId = use(TabHostContext);
  const binding = useHostBinding();
  // Taken once, at the row's first render: another account signing in later
  // never takes the app over.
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
    // Asked with no await before the request takes its context.
    const asShownTo = <T>(
      method: string,
      send: () => Promise<T>,
    ): Promise<T> =>
      sendsAsQueueOwner(client, shownTo)
        ? send()
        : Promise.reject(hostClientUnavailableError(method));
    return {
      callTool: (params) =>
        asShownTo("chat.mcpApp.callTool", () =>
          client.request("chat.mcpApp.callTool", params),
        ),
      readResource: (params) =>
        asShownTo("chat.mcpApp.readResource", () =>
          client.request("chat.mcpApp.readResource", params),
        ),
      updateModelContext: (params) =>
        asShownTo("chat.mcpApp.updateModelContext", () =>
          client.request("chat.mcpApp.updateModelContext", params),
        ),
    };
  }, [override, hostId, binding, shownTo]);
}
