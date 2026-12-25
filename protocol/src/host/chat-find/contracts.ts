import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  chatFindRequestSchema,
  chatFindRequestSchemaV10,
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
  requestSchema: chatFindRequestSchemaV10,
  responseSchema: chatFindResponseSchema,
});

/** `1.1`: a request names the text to match. A 1.0 host matches it all. */
export const chatFindV11 = defineRpcContract({
  method: "chat.find",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: chatFindRequestSchema,
  responseSchema: chatFindResponseSchema,
});

export const chatFindUpgradeV10ToV11 = defineUpgradePath<
  typeof chatFindV10,
  typeof chatFindV11
>({
  from: chatFindV10.schemaVersion,
  to: chatFindV11.schemaVersion,
  upgradeRequest: (request) => ({ ...request, corpus: "transcript" }),
  upgradeResponse: (response) => response,
});
