import { createContext, use, useMemo } from "react";
import type {
  ChatMcpAppCallToolRequest,
  ChatMcpAppCallToolResponse,
  ChatMcpAppReadResourceRequest,
  ChatMcpAppReadResourceResponse,
  ChatMcpAppUpdateModelContextRequest,
  ChatMcpAppUpdateModelContextResponse,
} from "@traycer/protocol/host/chat/mcp-app";
import { useChatComputerOutOfReach } from "@/hooks/chats/use-chat-computer-out-of-reach";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";

/**
 * The `chat.mcpApp.*` calls an MCP App row makes, typed by the protocol
 * contracts (`@traycer/protocol/host/chat/mcp-app`).
 *
 * A seam rather than `useHostQuery` so tests can hand in a fake through
 * {@link McpAppRpcContext}. Production calls go to the host the tab is bound
 * to. A host
 * without the methods answers `E_HOST_UNSUPPORTED` itself, and the row shows
 * the app read-only from its stored result.
 *
 * The app's session is on the chat's computer. While that computer cannot be
 * asked (`useChatComputerOutOfReach`: it is unreachable, or the tile is bound
 * to Traycer cloud, where no app session ever is) nothing is sent: every call
 * is answered at once with the bridge's own `session-unavailable` refusal, and
 * the row's offline notice is drawn over the app's last result.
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

const SESSION_UNAVAILABLE = {
  kind: "error",
  code: "session-unavailable",
  message: null,
} as const;

const SESSION_OUT_OF_REACH_RPC: McpAppRpc = {
  callTool: () => Promise.resolve(SESSION_UNAVAILABLE),
  readResource: () => Promise.resolve(SESSION_UNAVAILABLE),
  updateModelContext: () => Promise.resolve(SESSION_UNAVAILABLE),
};

export function useMcpAppRpc(): McpAppRpc {
  const override = use(McpAppRpcContext);
  const hostId = use(TabHostContext);
  const binding = useHostBinding();
  const sessionOutOfReach = useChatComputerOutOfReach();
  return useMemo<McpAppRpc>(() => {
    if (override !== null) return override;
    if (sessionOutOfReach) return SESSION_OUT_OF_REACH_RPC;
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
    return {
      callTool: (params) => client.request("chat.mcpApp.callTool", params),
      readResource: (params) =>
        client.request("chat.mcpApp.readResource", params),
      updateModelContext: (params) =>
        client.request("chat.mcpApp.updateModelContext", params),
    };
  }, [override, sessionOutOfReach, hostId, binding]);
}
