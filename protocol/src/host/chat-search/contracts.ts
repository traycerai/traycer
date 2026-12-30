import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import {
  chatSearchRequestSchema,
  chatSearchRequestSchemaV10,
  chatSearchRequestSchemaV11,
  chatSearchRequestSchemaV14,
  chatSearchResponseSchema,
  chatSearchResponseSchemaV10,
  chatSearchResponseSchemaV12,
  chatSearchResponseSchemaV13,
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
  requestSchema: chatSearchRequestSchemaV11,
  responseSchema: chatSearchResponseSchemaV12,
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

/**
 * `1.2`: a request can leave out either list. The messages asked for alone
 * include the chats whose title matches, which a request for both lists
 * leaves to the title list.
 */
export const chatSearchV12 = defineRpcContract({
  method: "chat.search",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: chatSearchRequestSchemaV14,
  responseSchema: chatSearchResponseSchemaV12,
});

export const chatSearchUpgradeV11ToV12 = defineUpgradePath<
  typeof chatSearchV11,
  typeof chatSearchV12
>({
  from: chatSearchV11.schemaVersion,
  to: chatSearchV12.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/** `1.3`: each match says what kind of chat it is in, and of which bot. */
export const chatSearchV13 = defineRpcContract({
  method: "chat.search",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: chatSearchRequestSchemaV14,
  responseSchema: chatSearchResponseSchemaV13,
});

export const chatSearchUpgradeV12ToV13 = defineUpgradePath<
  typeof chatSearchV12,
  typeof chatSearchV13
>({
  from: chatSearchV12.schemaVersion,
  to: chatSearchV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => ({
    ...response,
    chatMatches: response.chatMatches.map((match) => ({
      ...match,
      mark: null,
    })),
    messageMatches: response.messageMatches.map((match) => ({
      ...match,
      mark: null,
    })),
  }),
});

/** 1.4 adds display attribution to individual message hits. */
export const chatSearchV14 = defineRpcContract({
  method: "chat.search",
  schemaVersion: { major: 1, minor: 4 } as const,
  requestSchema: chatSearchRequestSchemaV14,
  responseSchema: chatSearchResponseSchema,
});

export const chatSearchUpgradeV13ToV14 = defineUpgradePath<
  typeof chatSearchV13,
  typeof chatSearchV14
>({
  from: chatSearchV13.schemaVersion,
  to: chatSearchV14.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * `1.5`: the `event` role filter, and `human` without the events a connected
 * service reported.
 */
export const chatSearchV15 = defineRpcContract({
  method: "chat.search",
  schemaVersion: { major: 1, minor: 5 } as const,
  requestSchema: chatSearchRequestSchema,
  responseSchema: chatSearchResponseSchema,
});

export const chatSearchUpgradeV14ToV15 = defineUpgradePath<
  typeof chatSearchV14,
  typeof chatSearchV15
>({
  from: chatSearchV14.schemaVersion,
  to: chatSearchV15.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});
