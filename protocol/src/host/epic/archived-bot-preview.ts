import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";
import {
  chatAppearanceMarkSchema,
  chatAppearanceSchema,
} from "@traycer/protocol/host/epic/chat-appearance";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

export const ARCHIVED_BOT_PREVIEW_PAGE_ROWS = 3;
const MAX_ID_BYTES = 256;
const MAX_TITLE_BYTES = 4_096;
const MAX_TOKEN_CHARS = 2_048;
/** UTF-8 JSON body budget, below the bulk threshold even with an envelope. */
export const ARCHIVED_BOT_PREVIEW_REPLY_MAX_BYTES = 128 * 1024;

const idSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(MAX_ID_BYTES, { abort: true })
    .refine((id) => utf8ByteLength(id) <= MAX_ID_BYTES),
);
const tokenSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(MAX_TOKEN_CHARS, { abort: true })
    .regex(/^[A-Za-z0-9_-]+$/),
);
const millisSchema = lazySchema(() => z.number().int().nonnegative());
const taskShape = {
  epicId: idSchema,
  hasDocReplica: lazySchema(() => z.boolean()),
};

export const previewArchivedBotsRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      ...taskShape,
      kind: z.literal("first"),
      view: tokenSchema.nullable(),
    }),
    z.strictObject({
      ...taskShape,
      kind: z.literal("continue"),
      view: tokenSchema,
      cursor: tokenSchema,
    }),
  ]),
);
export type PreviewArchivedBotsRequest = z.infer<
  typeof previewArchivedBotsRequestSchema
>;

const rowSchema = lazySchema(() =>
  z
    .strictObject({
      chatId: idSchema,
      ownerUserId: idSchema,
      originHostId: idSchema,
      title: z
        .string()
        .max(MAX_TITLE_BYTES, { abort: true })
        .refine((title) => utf8ByteLength(title) <= MAX_TITLE_BYTES),
      archivedAt: millisSchema.nullable(),
      updatedAt: millisSchema,
      appearance: chatAppearanceSchema
        .pick({
          mark: true,
          color: true,
          eyewear: true,
          accessory: true,
          createdColor: true,
        })
        .strict()
        .extend({ mark: chatAppearanceMarkSchema.strict().nullable() })
        .nullable(),
      archivedThreadCount: z.number().int().nonnegative(),
    })
    .refine((row) => row.title.length > 0 || row.archivedThreadCount > 0, {
      message: "An untitled bot needs an eligible archived thread.",
    }),
);
export type ArchivedBotPreviewRow = z.infer<typeof rowSchema>;

const pageRowsSchema = lazySchema(() =>
  z.preprocess((value, context) => {
    // Zod applies an array's length checks after visiting its elements.
    if (Array.isArray(value) && value.length > ARCHIVED_BOT_PREVIEW_PAGE_ROWS) {
      context.addIssue({
        code: "custom",
        message: "Archived bot preview contains too many rows.",
      });
      return z.NEVER;
    }
    return value;
  }, z.array(rowSchema).max(ARCHIVED_BOT_PREVIEW_PAGE_ROWS)),
);

const replyScope = {
  ...taskShape,
  viewerUserId: idSchema,
  servingHostId: idSchema,
  previousView: lazySchema(() => tokenSchema.nullable()),
  after: lazySchema(() => tokenSchema.nullable()),
};

const replyArmsSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      ...replyScope,
      kind: z.literal("page"),
      view: tokenSchema,
      transition: z.enum(["bootstrap", "stable", "reset"]),
      rows: pageRowsSchema,
      next: tokenSchema.nullable(),
    }),
    z.strictObject({
      ...replyScope,
      kind: z.literal("expired"),
      previousView: tokenSchema,
      after: tokenSchema,
    }),
    z.strictObject({
      ...replyScope,
      kind: z.literal("unavailable"),
      reason: z.enum(["transient", "incomplete", "byte-limit"]),
    }),
  ]),
);

function ranksBefore(
  left: ArchivedBotPreviewRow,
  right: ArchivedBotPreviewRow,
): boolean {
  const leftAt = left.archivedAt ?? left.updatedAt;
  const rightAt = right.archivedAt ?? right.updatedAt;
  return leftAt > rightAt || (leftAt === rightAt && left.chatId < right.chatId);
}

type ReplyArm = z.infer<typeof replyArmsSchema>;
type Page = Extract<ReplyArm, { kind: "page" }>;

function validatePage(reply: Page, context: z.RefinementCtx): void {
  const { after, next, previousView, rows, transition, view } = reply;
  if (
    (transition === "bootstrap") !== (previousView === null) ||
    (transition === "stable") !== (view === previousView) ||
    (after !== null && (transition !== "stable" || rows.length === 0))
  ) {
    context.addIssue({
      code: "custom",
      path: ["transition"],
      message: "A continuation needs a nonempty page on the same view.",
    });
  }
  if (
    next !== null &&
    (next === after || rows.length !== ARCHIVED_BOT_PREVIEW_PAGE_ROWS)
  ) {
    context.addIssue({
      code: "custom",
      path: ["next"],
      message: "A next cursor needs a full page and a distinct token.",
    });
  }
  const seen = new Set<string>();
  let previous: ArchivedBotPreviewRow | undefined;
  for (const [index, row] of rows.entries()) {
    if (
      seen.has(row.chatId) ||
      (previous !== undefined && !ranksBefore(previous, row))
    ) {
      context.addIssue({
        code: "custom",
        path: ["rows", index],
        message: "Expected unique winning bots in archive order.",
      });
    }
    seen.add(row.chatId);
    previous = row;
  }
}

export const previewArchivedBotsResponseSchema = lazySchema(() =>
  replyArmsSchema
    .superRefine((reply, context) => {
      if (reply.after !== null && reply.previousView === null) {
        context.addIssue({
          code: "custom",
          path: ["previousView"],
          message: "A continuation needs its prior view.",
        });
      }
      if (reply.kind === "page") validatePage(reply, context);
    })
    .check(({ value, issues }) => {
      if (
        issues.length === 0 &&
        utf8ByteLength(JSON.stringify(value)) >
          ARCHIVED_BOT_PREVIEW_REPLY_MAX_BYTES
      ) {
        issues.push({
          code: "custom",
          input: value,
          message: "Archived bot preview exceeds the encoded body budget.",
        });
      }
    }),
);
export type PreviewArchivedBotsResponse = z.infer<
  typeof previewArchivedBotsResponseSchema
>;

export type ArchivedBotPreviewAuthority = {
  readonly epicId: string;
  readonly hasDocReplica: boolean;
  readonly viewerUserId: string;
  readonly servingHostId: string;
  readonly requestGeneration: number;
  readonly currentGeneration: number;
  readonly currentView: string | null;
  readonly currentCursor: string | null;
  /** First page previously accepted by this helper, if still held. */
  readonly firstPage: {
    readonly rows: readonly ArchivedBotPreviewRow[];
    readonly next: string | null;
  } | null;
  /** All accepted rows in display order, including the first page. */
  readonly heldRows: readonly ArchivedBotPreviewRow[];
};

function agreesWithPrefix(
  reply: Page,
  authority: ArchivedBotPreviewAuthority,
): boolean {
  if (reply.after === null) {
    const first = authority.firstPage;
    return (
      first !== null &&
      first.next === reply.next &&
      JSON.stringify(first.rows) === JSON.stringify(reply.rows)
    );
  }
  const before = authority.heldRows.at(-1);
  const first = reply.rows[0];
  if (
    before === undefined ||
    first === undefined ||
    !ranksBefore(before, first)
  ) {
    return false;
  }
  const held = new Set(authority.heldRows.map((row) => row.chatId));
  return reply.rows.every((row) => !held.has(row.chatId));
}

/**
 * Checks the reply at publication against the addressed request and held prefix.
 * Retire the root prefix and its dependent previews before applying a reset or
 * expiry in the same update.
 */
export function previewArchivedBotsAnswerForRequest(
  request: PreviewArchivedBotsRequest,
  value: unknown,
  authority: ArchivedBotPreviewAuthority,
): PreviewArchivedBotsResponse | null {
  const sent = previewArchivedBotsRequestSchema.safeParse(request);
  if (!sent.success) return null;
  const asked = sent.data;
  const after = asked.kind === "continue" ? asked.cursor : null;
  if (
    authority.requestGeneration !== authority.currentGeneration ||
    asked.view !== authority.currentView ||
    (after !== null && after !== authority.currentCursor) ||
    asked.epicId !== authority.epicId ||
    asked.hasDocReplica !== authority.hasDocReplica
  ) {
    return null;
  }
  const parsed = previewArchivedBotsResponseSchema.safeParse(value);
  if (!parsed.success) return null;
  const reply = parsed.data;
  if (
    reply.epicId !== asked.epicId ||
    reply.hasDocReplica !== asked.hasDocReplica ||
    reply.previousView !== asked.view ||
    reply.after !== after ||
    reply.viewerUserId !== authority.viewerUserId ||
    reply.servingHostId !== authority.servingHostId
  ) {
    return null;
  }
  if (
    reply.kind === "page" &&
    reply.transition === "stable" &&
    !agreesWithPrefix(reply, authority)
  ) {
    return null;
  }
  return reply;
}

export const epicPreviewArchivedBotsV10 = defineRpcContract({
  method: "epic.previewArchivedBots",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: previewArchivedBotsRequestSchema,
  responseSchema: previewArchivedBotsResponseSchema,
});
