import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

export const ARCHIVED_CHAT_MAX_WINDOW_ROWS = 100;
export const ARCHIVED_CHAT_MAX_GROUPS = 8;

const idSchema = lazySchema(() => z.string().min(1).max(256));
const cursorSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(2_048)
    .regex(/^[A-Za-z0-9_-]+$/),
);
const millisSchema = lazySchema(() => z.number().int().nonnegative());

export const archivedChatIdentitySchema = lazySchema(() =>
  z.strictObject({
    chatId: idSchema,
    ownerUserId: idSchema,
    originHostId: idSchema,
  }),
);
export type ArchivedChatIdentity = z.infer<typeof archivedChatIdentitySchema>;

export function archivedChatIdentityKey(chat: ArchivedChatIdentity): string {
  return JSON.stringify([chat.chatId, chat.ownerUserId, chat.originHostId]);
}

export const archivedChatGroupSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("bots") }),
    z.strictObject({
      kind: z.literal("threads"),
      parent: archivedChatIdentitySchema,
    }),
    z.strictObject({
      kind: z.literal("workers"),
      parent: archivedChatIdentitySchema,
    }),
  ]),
);
export type ArchivedChatGroup = z.infer<typeof archivedChatGroupSchema>;

export function archivedChatGroupKey(group: ArchivedChatGroup): string {
  return group.kind === "bots"
    ? group.kind
    : JSON.stringify([group.kind, archivedChatIdentityKey(group.parent)]);
}

const taskShape = {
  epicId: idSchema,
  hasDocReplica: lazySchema(() => z.boolean()),
};

export const archivedChatPagesRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      ...taskShape,
      kind: z.literal("window"),
      group: archivedChatGroupSchema,
      limit: z.number().int().min(1).max(ARCHIVED_CHAT_MAX_WINDOW_ROWS),
      position: z.discriminatedUnion("kind", [
        z.strictObject({
          kind: z.literal("offset"),
          offset: z.number().int().min(0).max(2_147_483_647),
        }),
        z.strictObject({ kind: z.literal("after"), cursor: cursorSchema }),
      ]),
    }),
    z.strictObject({
      ...taskShape,
      kind: z.literal("counts"),
      groups: z
        .array(archivedChatGroupSchema)
        .min(1)
        .max(ARCHIVED_CHAT_MAX_GROUPS)
        .refine(
          (groups) =>
            new Set(groups.map(archivedChatGroupKey)).size === groups.length,
          "Name each group once.",
        ),
    }),
  ]),
);
export type ArchivedChatPagesRequest = z.infer<
  typeof archivedChatPagesRequestSchema
>;

const rowSchema = lazySchema(() =>
  archivedChatIdentitySchema.extend({
    kind: z.enum(["bot", "thread", "worker"]),
    title: z
      .string()
      .max(4_096)
      .refine((value) => utf8ByteLength(value) <= 4_096),
    createdAt: millisSchema,
    updatedAt: millisSchema,
    archivedAt: millisSchema.nullable(),
  }),
);
export type ArchivedChatPageRow = z.infer<typeof rowSchema>;

const countSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("count"),
      group: archivedChatGroupSchema,
      count: z.number().int().nonnegative(),
    }),
    z.strictObject({
      kind: z.literal("incomplete"),
      group: archivedChatGroupSchema,
    }),
  ]),
);

export const archivedChatPagesResponseSchema = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("window"),
        group: archivedChatGroupSchema,
        rows: z.array(rowSchema).max(ARCHIVED_CHAT_MAX_WINDOW_ROWS),
        next: cursorSchema.nullable(),
      }),
      z.strictObject({
        kind: z.literal("incomplete"),
        group: archivedChatGroupSchema,
      }),
      z.strictObject({
        kind: z.literal("counts"),
        counts: z.array(countSchema).min(1).max(ARCHIVED_CHAT_MAX_GROUPS),
      }),
    ])
    .superRefine((answer, ctx) => {
      if (answer.kind !== "window") return;
      const expected =
        answer.group.kind === "bots"
          ? "bot"
          : answer.group.kind === "threads"
            ? "thread"
            : "worker";
      // Each task chat ID contributes only its winning admitted copy.
      if (
        answer.rows.some((row) => row.kind !== expected) ||
        new Set(answer.rows.map((row) => row.chatId)).size !==
          answer.rows.length ||
        (answer.next !== null && answer.rows.length === 0)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["rows"],
          message: "Invalid archive window rows.",
        });
      }
    }),
);
export type ArchivedChatPagesResponse = z.infer<
  typeof archivedChatPagesResponseSchema
>;

/** Match the window or each ordered count to the exact requested group. */
export function archivedChatPagesMatchRequest(
  request: ArchivedChatPagesRequest,
  response: ArchivedChatPagesResponse,
): boolean {
  if (request.kind === "window") {
    return (
      response.kind !== "counts" &&
      archivedChatGroupKey(request.group) ===
        archivedChatGroupKey(response.group) &&
      (response.kind === "incomplete" ||
        (response.rows.length <= request.limit &&
          (response.next === null || response.rows.length === request.limit)))
    );
  }
  return (
    response.kind === "counts" &&
    response.counts.length === request.groups.length &&
    request.groups.every((group, index) => {
      const count = response.counts[index];
      return (
        count !== undefined &&
        archivedChatGroupKey(group) === archivedChatGroupKey(count.group)
      );
    })
  );
}

/**
 * Archived winning copies by task, exact bot, or direct worker parent.
 * Select the admitted winner before applying role, archive, group and order.
 * Bots use archive time with an update-time fallback. Threads use creation
 * time. Workers use last active time. Ties use UTF-16 chat ID order.
 *
 * An offset is relative to this read. A seek cursor binds a position to its
 * viewer, task, source and group, and survives insertions and deletions.
 * One lookahead row decides whether more follow. Counts use a separate
 * request. A current window and an earlier count can differ. Confirm access
 * at delivery and answer incomplete when the group cannot be read.
 */
export const epicListArchivedChatRecordsV10 = defineRpcContract({
  method: "epic.listArchivedChatRecords",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: archivedChatPagesRequestSchema,
  responseSchema: archivedChatPagesResponseSchema,
});
