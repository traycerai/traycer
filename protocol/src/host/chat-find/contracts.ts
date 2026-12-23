import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  CHAT_FIND_KINDS,
  CHAT_FIND_KINDS_V10,
  chatFindRequestSchema,
  chatFindRequestSchemaV10,
  chatFindResponseSchema,
  chatFindResponseSchemaV10,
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
  responseSchema: chatFindResponseSchemaV10,
});

/**
 * `1.1`: the request names the kinds of text to look in, and the answer the
 * ones the host did look in. A `1.0` client asks for them all.
 */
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
  upgradeRequest: (request) => ({ ...request, kinds: [...CHAT_FIND_KINDS] }),
  upgradeResponse: (response) => ({
    ...response,
    searchedKinds: [...CHAT_FIND_KINDS_V10],
  }),
});
