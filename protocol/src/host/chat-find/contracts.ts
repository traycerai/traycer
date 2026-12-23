import { defineRpcContract } from "@traycer/protocol/framework/index";
import {
  chatFindRequestSchema,
  chatFindResponseSchema,
} from "@traycer/protocol/host/chat-find/schemas";

/**
 * Registered `degrade: { kind: "unsupported" }` and off the released floor:
 * with a host that does not serve it, find covers the messages the client
 * holds.
 */
export const chatFindV10 = defineRpcContract({
  method: "chat.find",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatFindRequestSchema,
  responseSchema: chatFindResponseSchema,
});
