import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { chatKindSchema } from "@traycer/protocol/host/bot/schemas";

/**
 * The first `chat.subscribe` minor that states a per-subscriber `chatRole`,
 * `accessVerdict` and `publication` fact on the snapshot and on
 * `accessPublicationChanged`.
 */
export const CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR = 63;

/**
 * The `actionAck.code` (and unary refusal code) of a person's write refused
 * because the chat's committed local kind disagrees with the kind the cloud
 * already holds.
 */
export const CHAT_KIND_CONFLICT_CODE = "CHAT_KIND_CONFLICT";

export function chatSubscribeSupportsAccessPublication(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR
  );
}

export const chatAccessRefusalCodeSchema = lazySchema(() =>
  z.enum([
    "agent",
    "updating",
    "unchecked-no-evidence",
    "unchecked-unreachable",
    "unchecked-team",
    "set-aside",
    "conflict",
    "not-owner",
    "task-denied",
    "read-only-pool",
    "not-live-owner",
  ]),
);
export type ChatAccessRefusalCode = z.infer<typeof chatAccessRefusalCodeSchema>;

export const chatAccessUnavailableReasonSchema = lazySchema(() =>
  z.enum([
    "read-error",
    "missing-chat-facts",
    "task-role-unconfirmed",
    "host-plane-unknown",
    "older-host",
  ]),
);
export type ChatAccessUnavailableReason = z.infer<
  typeof chatAccessUnavailableReasonSchema
>;

export const chatAccessVerdictSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("allowed") }),
    z.object({
      kind: z.literal("refused"),
      code: chatAccessRefusalCodeSchema,
    }),
    z.object({
      kind: z.literal("unavailable"),
      reason: chatAccessUnavailableReasonSchema,
    }),
    z.object({ kind: z.literal("pending") }),
    z.object({ kind: z.literal("inapplicable") }),
  ]),
);
export type ChatAccessVerdict = z.infer<typeof chatAccessVerdictSchema>;

export const chatPublicationOwedReasonSchema = lazySchema(() =>
  z.enum([
    "unlabelled",
    "pending-upload",
    "server-no-kinds",
    "not-stored",
    "awaiting-host-token",
    "stale-revision",
    "unlabelled-in-cloud",
    "another-host",
    "no-lineage",
    "not-taken",
  ]),
);
export type ChatPublicationOwedReason = z.infer<
  typeof chatPublicationOwedReasonSchema
>;

export const chatPublicationUnavailableReasonSchema = lazySchema(() =>
  z.enum(["read-error", "missing-chat-facts"]),
);
export type ChatPublicationUnavailableReason = z.infer<
  typeof chatPublicationUnavailableReasonSchema
>;

export const chatPublicationFactSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("published") }),
    z.object({
      kind: z.literal("owed"),
      reason: chatPublicationOwedReasonSchema,
      disposition: z.enum(["retryable", "terminal"]),
    }),
    z.object({
      kind: z.literal("conflict"),
      cloudKind: chatKindSchema,
    }),
    z.object({
      kind: z.literal("unavailable"),
      reason: chatPublicationUnavailableReasonSchema,
    }),
  ]),
);
export type ChatPublicationFact = z.infer<typeof chatPublicationFactSchema>;

export const chatHistoricalRoleSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ state: z.literal("updating") }),
    z.object({ state: z.literal("set-aside") }),
    z.object({
      state: z.literal("unchecked"),
      reason: z.enum(["no-evidence", "unreachable", "team"]),
    }),
  ]),
);
export type ChatHistoricalRole = z.infer<typeof chatHistoricalRoleSchema>;

export const chatRoleUnavailableReasonSchema = lazySchema(() =>
  z.enum(["read-error", "missing-chat-facts", "host-plane-unknown"]),
);
export type ChatRoleUnavailableReason = z.infer<
  typeof chatRoleUnavailableReasonSchema
>;

export const chatRoleFactSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("bot") }),
    z.object({ kind: z.literal("thread") }),
    z.object({ kind: z.literal("agent") }),
    z.object({
      kind: z.literal("historical"),
      historical: chatHistoricalRoleSchema,
    }),
    z.object({ kind: z.literal("pending") }),
    z.object({
      kind: z.literal("unavailable"),
      reason: chatRoleUnavailableReasonSchema,
    }),
  ]),
);
export type ChatRoleFact = z.infer<typeof chatRoleFactSchema>;

export type ChatAccessPublicationState = {
  readonly chatRole: ChatRoleFact;
  readonly accessVerdict: ChatAccessVerdict;
  readonly publication: ChatPublicationFact;
};

export const chatSubscribeAccessPublicationChangedServerFrameSchema =
  lazySchema(() =>
    z.object({
      kind: z.literal("accessPublicationChanged"),
      hasBinaryPayload: z.literal(false),
      epicId: z.string(),
      chatId: z.string(),
      chatRole: chatRoleFactSchema,
      accessVerdict: chatAccessVerdictSchema,
      publication: chatPublicationFactSchema,
    }),
  );
export type ChatSubscribeAccessPublicationChangedServerFrame = z.infer<
  typeof chatSubscribeAccessPublicationChangedServerFrameSchema
>;

export function chatAccessVerdictsEqual(
  a: ChatAccessVerdict,
  b: ChatAccessVerdict,
): boolean {
  switch (a.kind) {
    case "allowed":
    case "pending":
    case "inapplicable":
      return b.kind === a.kind;
    case "refused":
      return b.kind === "refused" && a.code === b.code;
    case "unavailable":
      return b.kind === "unavailable" && a.reason === b.reason;
  }
}

export function chatPublicationFactsEqual(
  a: ChatPublicationFact,
  b: ChatPublicationFact,
): boolean {
  switch (a.kind) {
    case "published":
      return b.kind === "published";
    case "owed":
      return (
        b.kind === "owed" &&
        a.reason === b.reason &&
        a.disposition === b.disposition
      );
    case "conflict":
      return b.kind === "conflict" && a.cloudKind === b.cloudKind;
    case "unavailable":
      return b.kind === "unavailable" && a.reason === b.reason;
  }
}

export function chatRoleFactsEqual(a: ChatRoleFact, b: ChatRoleFact): boolean {
  switch (a.kind) {
    case "bot":
    case "thread":
    case "agent":
    case "pending":
      return b.kind === a.kind;
    case "unavailable":
      return b.kind === "unavailable" && a.reason === b.reason;
    case "historical":
      if (b.kind !== "historical" || a.historical.state !== b.historical.state)
        return false;
      return a.historical.state === "unchecked" &&
        b.historical.state === "unchecked"
        ? a.historical.reason === b.historical.reason
        : true;
  }
}

export function chatAccessPublicationStatesEqual(
  a: ChatAccessPublicationState,
  b: ChatAccessPublicationState,
): boolean {
  return (
    chatRoleFactsEqual(a.chatRole, b.chatRole) &&
    chatAccessVerdictsEqual(a.accessVerdict, b.accessVerdict) &&
    chatPublicationFactsEqual(a.publication, b.publication)
  );
}
