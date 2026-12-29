import type { RelayedChatPermission } from "@traycer/protocol/host/agent/gui/subscribe";
import type { PermissionRequest } from "@/stores/chats/__tests__/request-test-support";
import { permissionRequest } from "@/stores/chats/__tests__/request-test-support";
import { chatApprovalStateSchema } from "@traycer/protocol/host/agent/gui/subscribe";

export type RelayedPermissionRequest = PermissionRequest & {
  payload: PermissionRequest["payload"] & { relayed: RelayedChatPermission };
};

export function relayedPermission(command: string): RelayedPermissionRequest {
  const outer = permissionRequest("confirm-1", {
    allowScopes: ["once"],
  });
  return {
    ...outer,
    payload: {
      ...outer.payload,
      relayed: {
        approval: {
          kind: "tool",
          card: chatApprovalStateSchema.parse({
            approvalId: "original",
            toolName: "bash",
            description: "Run the tests",
            input: { command },
            requestedAt: 1,
          }),
        },
        allowScopes: ["once", "chat", "always"],
        source: {
          epicId: "source-task",
          epicTitle: "Release",
          chatId: "source-chat",
          agentId: "source-agent",
          agentName: "Scout",
        },
        target: {
          hostId: "target-host",
          requestId: "target-request",
          fingerprint: "a".repeat(64),
        },
      },
    },
  };
}

export const SENTRY_URL = "https://sentry.io/issues/42";

export function relayedChange(): RelayedPermissionRequest {
  const request = relayedPermission("npm test");
  return {
    ...request,
    payload: {
      ...request.payload,
      relayed: {
        ...request.payload.relayed,
        approval: {
          kind: "tool",
          card: chatApprovalStateSchema.parse({
            approvalId: "original",
            toolName: "service",
            description: "Generic action",
            input: null,
            requestedAt: 1,
          }),
        },
        change: {
          provider: "sentry",
          question: "Resolve this issue in Sentry?",
          subject: "Checkout error",
          url: SENTRY_URL,
          always: { action: "resolve", label: "Always resolve" },
          acceptsAlways: true,
        },
      },
    },
  };
}

export function relayedListening(): RelayedPermissionRequest {
  const request = relayedPermission("npm test");
  return {
    ...request,
    payload: {
      ...request.payload,
      relayed: {
        ...request.payload.relayed,
        listening: {
          provider: "telegram",
          place: { id: "-1001", name: "Launch team", kind: "group" },
          thread: null,
          threadTitle: null,
          level: "everything",
          posts: { count: 42, more: false },
          receiver: null,
        },
      },
    },
  };
}
