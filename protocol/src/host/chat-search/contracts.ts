import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  chatSearchRequestSchema,
  chatSearchRequestSchemaV10,
  chatSearchResponseSchema,
  chatSearchResponseSchemaV10,
} from "@traycer/protocol/host/chat-search/schemas";

/**
 * Registered `degrade: { kind: "unsupported" }` and off the released floor: a
 * host without a search index does not advertise it, and the client hides
 * search rather than failing the connection.
 */
export const chatSearchV10 = defineRpcContract({
  method: "chat.search",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatSearchRequestSchemaV10,
  responseSchema: chatSearchResponseSchemaV10,
});

/**
 * `1.1`: the `reply` tier (what a bot or a thread sent the person) and the
 * `person` role filter (the person's own prompts and those replies). Opt-in
 * on both sides: the default corpus does not hold `reply`, so a 1.0 caller is
 * answered exactly as before, and the new tier value reaches only a caller
 * that named it (`responseGrowthProjectionGated` in the registry).
 */
export const chatSearchV11 = defineRpcContract({
  method: "chat.search",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: chatSearchRequestSchema,
  responseSchema: chatSearchResponseSchema,
});

export const chatSearchUpgradeV10ToV11 = defineUpgradePath<
  typeof chatSearchV10,
  typeof chatSearchV11
>({
  from: chatSearchV10.schemaVersion,
  to: chatSearchV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
