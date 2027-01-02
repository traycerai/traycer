import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";
import {
  archivedChatGroupSchema,
  archivedChatIdentitySchema,
} from "./archived-chat-pages";

export const CHAT_TITLE_SEARCH_MAX_TEXT = 128;
export const CHAT_TITLE_SEARCH_MAX_ROWS = 200;

const roleSchema = lazySchema(() =>
  z.enum(["bot", "thread", "agent", "artifact-chat"]),
);
const idSchema = lazySchema(() => z.string().min(1).max(256));
const timeSchema = lazySchema(() => z.number().int().nonnegative());
const scanSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(2_048)
    .regex(/^[A-Za-z0-9_-]+$/),
);
const rankShape = {
  match: lazySchema(() => z.enum(["prefix", "contains"])),
  createdAt: timeSchema,
  chatId: idSchema,
};
const rankSchema = lazySchema(() => z.strictObject(rankShape));
export type ChatTitleSearchRank = z.infer<typeof rankSchema>;

/** The last consumed row supplies the cursor even when the UI hides it. */
export function chatTitleSearchRankOf({
  match,
  createdAt,
  chatId,
}: ChatTitleSearchRank): ChatTitleSearchRank {
  return { match, createdAt, chatId };
}

export const chatTitleSearchRequestSchema = lazySchema(() =>
  z.strictObject({
    epicId: idSchema,
    hasDocReplica: z.boolean(),
    text: z.string().trim().min(1).max(CHAT_TITLE_SEARCH_MAX_TEXT),
    group: archivedChatGroupSchema.nullable(),
    roles: z
      .array(roleSchema)
      .min(1)
      .max(4)
      .refine(
        (roles) => new Set(roles).size === roles.length,
        "Name each role once.",
      )
      .nullable(),
    archived: z.enum(["include", "exclude", "only"]),
    limit: z.number().int().min(1).max(CHAT_TITLE_SEARCH_MAX_ROWS),
    after: rankSchema.nullable(),
    scan: scanSchema.nullable(),
  }),
);
export type ChatTitleSearchRequest = z.infer<
  typeof chatTitleSearchRequestSchema
>;

const hitSchema = lazySchema(() =>
  archivedChatIdentitySchema.extend({
    ...rankShape,
    role: roleSchema.nullable(),
    title: z
      .string()
      .max(4_096)
      .refine((value) => utf8ByteLength(value) <= 4_096),
    archived: z.boolean(),
    updatedAt: timeSchema,
  }),
);
export type ChatTitleSearchHit = z.infer<typeof hitSchema>;

export function compareChatTitleSearchRanks(
  left: ChatTitleSearchRank,
  right: ChatTitleSearchRank,
): number {
  if (left.match !== right.match) return left.match === "prefix" ? -1 : 1;
  if (left.createdAt !== right.createdAt)
    return right.createdAt - left.createdAt;
  if (left.chatId === right.chatId) return 0;
  return left.chatId < right.chatId ? -1 : 1;
}

const chunkSchema = lazySchema(() =>
  z
    .strictObject({
      kind: z.literal("chunk"),
      hits: z.array(hitSchema).max(CHAT_TITLE_SEARCH_MAX_ROWS + 1),
      nextScan: scanSchema.nullable(),
    })
    .refine(
      ({ hits }) =>
        new Set(hits.map(({ chatId }) => chatId)).size === hits.length &&
        hits.every((hit, index) => {
          const previous = hits[index - 1];
          return (
            previous === undefined ||
            compareChatTitleSearchRanks(previous, hit) < 0
          );
        }),
      "Search hits must be unique and ranked.",
    ),
);

export const chatTitleSearchResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chunkSchema,
    z.strictObject({ kind: z.literal("incomplete") }),
    z.strictObject({ kind: z.literal("invalid-continuation") }),
  ]),
);
export type ChatTitleSearchResponse = z.infer<
  typeof chatTitleSearchResponseSchema
>;

export function chatTitleSearchMatchesRequest(
  request: ChatTitleSearchRequest,
  response: ChatTitleSearchResponse,
): boolean {
  if (response.kind === "invalid-continuation") return request.scan !== null;
  if (response.kind === "incomplete") return true;
  if (response.nextScan !== null && response.nextScan === request.scan)
    return false;
  const groupRole =
    request.group === null
      ? null
      : { bots: "bot", threads: "thread", workers: "agent" }[
          request.group.kind
        ];
  return (
    response.hits.length <= request.limit + 1 &&
    response.hits.every(
      (hit) =>
        (request.after === null ||
          compareChatTitleSearchRanks(hit, request.after) > 0) &&
        (groupRole === null || hit.role === groupRole) &&
        (request.roles === null ||
          (hit.role !== null && request.roles.includes(hit.role))) &&
        (request.archived === "include" ||
          (request.archived === "only") === hit.archived),
    )
  );
}

/**
 * Search stored chat names in the serving peer's admitted inventory. Choose
 * the winning copy before applying the requested placement and literal title
 * match. Prefix and contains use escaped literal utf8mb4_unicode_ci LIKE.
 * A group names its exact parent and intersects the requested roles. A null
 * group searches the task. Archive state includes inheritance.
 *
 * Each scan chunk returns its best `limit + 1` candidates. Merge the chunks
 * by rank and exact chat ID and keep the best `limit + 1` rows while the
 * page is loading. Only `nextScan: null` settles the page, including an
 * empty one. If a lookahead remains, start the next page with the rank
 * of the last raw hit consumed before UI filtering and a fresh scan.
 * The lookahead is not consumed. A computer answers the whole ranked
 * page within one request and returns a null continuation.
 *
 * Continue a stateless scan on the same serving peer with the same viewer,
 * task and request fields apart from `scan`. A peer serializes bounded
 * chunks per viewer and task in each process. Separate searches can
 * continue independently. A continuation advances past the last physical
 * candidate examined, even when the chunk has no hits.
 *
 * Incomplete evidence discards provisional hits and leaves the page
 * unsettled. Retry automatically at most once. An invalid continuation
 * requires a fresh authorized scan. Recheck access before delivering
 * each answer. Concurrent edits can change or move a match during a
 * scan. A fresh search or a change notice reread picks up such changes.
 */
export const epicSearchChatTitlesV10 = defineRpcContract({
  method: "epic.searchChatTitles",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: chatTitleSearchRequestSchema,
  responseSchema: chatTitleSearchResponseSchema,
});
