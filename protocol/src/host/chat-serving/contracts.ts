import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  chatContinueHereRequestSchema,
  chatContinueHereRequestSchemaV12,
  chatContinueHereResponseSchema,
  chatGiveRequestSchema,
  chatGiveResponseSchema,
  chatServingSubscribeClientFrameSchema,
  chatServingSubscribeOpenRequestSchema,
  chatServingSubscribeServerFrameSchema,
} from "@traycer/protocol/host/chat-serving/schemas";

/**
 * The per-chat readiness and authority witness: whether a chat is served live
 * by its owner host or at rest by the pool. Served by the pool only, from the
 * server's published fact; never inferred from a host's reachability, so a
 * computer's chat can read `live` while the computer is switched off.
 */
export const chatServingSubscribeV10 = defineStreamRpcContract({
  method: "chat.serving.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: chatServingSubscribeOpenRequestSchema,
  serverFrameSchema: chatServingSubscribeServerFrameSchema,
  clientFrameSchema: chatServingSubscribeClientFrameSchema,
});

/**
 * Off the released floor, registered `degrade: { kind: "unsupported" }`: a
 * host without it is a host that cannot continue a chat, and the app does not
 * offer it as a destination.
 */
export const chatContinueHereV12 = defineRpcContract({
  method: "chat.continueHere",
  schemaVersion: { major: 1, minor: 2 } as const,
  requestSchema: chatContinueHereRequestSchemaV12,
  responseSchema: chatContinueHereResponseSchema,
});

export const chatContinueHereV13 = defineRpcContract({
  method: "chat.continueHere",
  schemaVersion: { major: 1, minor: 3 } as const,
  requestSchema: chatContinueHereRequestSchema,
  responseSchema: chatContinueHereResponseSchema,
});

export const chatContinueHereUpgradeV12ToV13 = defineUpgradePath<
  typeof chatContinueHereV12,
  typeof chatContinueHereV13
>({
  from: chatContinueHereV12.schemaVersion,
  to: chatContinueHereV13.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

export const chatGiveV10 = defineRpcContract({
  method: "chat.give",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatGiveRequestSchema,
  responseSchema: chatGiveResponseSchema,
});
