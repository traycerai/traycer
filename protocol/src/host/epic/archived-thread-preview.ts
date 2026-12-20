import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";
import { BULK_QOS_BODY_THRESHOLD_BYTES } from "@traycer/protocol/host-transport/chunking";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

export const ARCHIVED_THREAD_PREVIEW_MAX_GROUPS = 8;
export const ARCHIVED_THREAD_PREVIEW_PAGE_ROWS = 3;
export const ARCHIVED_THREAD_PREVIEW_MAX_INVALIDATIONS = 32;
export const ARCHIVED_THREAD_PREVIEW_MAX_ID_BYTES = 256;
export const ARCHIVED_THREAD_PREVIEW_MAX_TITLE_BYTES = 4_096;
export const ARCHIVED_THREAD_PREVIEW_MAX_TOKEN_CHARS = 2_048;

/** UTF-8 JSON body budget with headroom for the RPC envelope. */
export const ARCHIVED_THREAD_PREVIEW_REPLY_MAX_BYTES =
  BULK_QOS_BODY_THRESHOLD_BYTES - 16 * 1024;

const idSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(ARCHIVED_THREAD_PREVIEW_MAX_ID_BYTES)
    .refine(
      (id) => utf8ByteLength(id) <= ARCHIVED_THREAD_PREVIEW_MAX_ID_BYTES,
      "Identity exceeds the UTF-8 byte bound.",
    ),
);
const tokenSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(ARCHIVED_THREAD_PREVIEW_MAX_TOKEN_CHARS)
    .regex(/^[A-Za-z0-9_-]+$/),
);
const millisSchema = lazySchema(() =>
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
);
const parentSchema = lazySchema(() =>
  z.strictObject({
    chatId: idSchema,
    ownerUserId: idSchema,
    originHostId: idSchema,
  }),
);
export type ArchivedThreadPreviewParent = z.infer<typeof parentSchema>;

const taskShape = {
  epicId: idSchema,
  hasDocReplica: lazySchema(() => z.boolean()),
};

export const previewArchivedThreadsRequestSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      ...taskShape,
      kind: z.literal("first"),
      view: tokenSchema.nullable(),
      parents: z
        .array(parentSchema)
        .min(1)
        .max(ARCHIVED_THREAD_PREVIEW_MAX_GROUPS)
        .refine(
          (parents) => new Set(parents.map(parentKey)).size === parents.length,
          "First pages name each exact parent once.",
        ),
    }),
    z.strictObject({
      ...taskShape,
      kind: z.literal("continue"),
      view: tokenSchema,
      parent: parentSchema,
      cursor: tokenSchema,
    }),
  ]),
);
export type PreviewArchivedThreadsRequest = z.infer<
  typeof previewArchivedThreadsRequestSchema
>;

const rowSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("archive-thread-preview"),
    chatId: idSchema,
    ownerUserId: idSchema,
    originHostId: idSchema,
    title: z
      .string()
      .max(ARCHIVED_THREAD_PREVIEW_MAX_TITLE_BYTES)
      .refine(
        (title) =>
          utf8ByteLength(title) <= ARCHIVED_THREAD_PREVIEW_MAX_TITLE_BYTES,
        "Title exceeds the UTF-8 byte bound.",
      ),
    createdAt: millisSchema,
    updatedAt: millisSchema,
    archived: z.literal(true),
    archivedAt: millisSchema.nullable(),
    threadOf: idSchema,
    chatKind: z.literal("thread"),
    pendingMove: z.literal(false),
  }),
);
export type ArchivedThreadPreviewRow = z.infer<typeof rowSchema>;

const groupRequestShape = {
  parent: parentSchema,
  after: lazySchema(() => tokenSchema.nullable()),
};

const groupSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      ...groupRequestShape,
      kind: z.literal("page"),
      rows: z.array(rowSchema).max(ARCHIVED_THREAD_PREVIEW_PAGE_ROWS),
      next: tokenSchema.nullable(),
    }),
    z.strictObject({ ...groupRequestShape, kind: z.literal("incomplete") }),
    z.strictObject({
      parent: parentSchema,
      after: tokenSchema,
      kind: z.literal("expired"),
    }),
  ]),
);
const transitionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("bootstrap") }),
    z.strictObject({
      kind: z.literal("delta"),
      invalidatedParents: z
        .array(parentSchema)
        .max(ARCHIVED_THREAD_PREVIEW_MAX_INVALIDATIONS)
        .refine(
          (parents) => new Set(parents.map(parentKey)).size === parents.length,
          "An exact parent may appear only once in an invalidation.",
        ),
    }),
    z.strictObject({ kind: z.literal("reset") }),
  ]),
);

const replyScope = {
  ...taskShape,
  viewerUserId: idSchema,
  servingHostId: idSchema,
  previousView: lazySchema(() => tokenSchema.nullable()),
};

const replyArmsSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({
      ...replyScope,
      kind: z.literal("pages"),
      view: tokenSchema,
      transition: transitionSchema,
      groups: z
        .array(groupSchema)
        .min(1)
        .max(ARCHIVED_THREAD_PREVIEW_MAX_GROUPS),
    }),
    z.strictObject({
      ...replyScope,
      kind: z.literal("unavailable"),
      reason: z.enum(["transient", "incomplete", "byte-limit"]),
      groups: z
        .array(z.strictObject(groupRequestShape))
        .min(1)
        .max(ARCHIVED_THREAD_PREVIEW_MAX_GROUPS),
    }),
  ]),
);

function parentKey({
  chatId,
  ownerUserId,
  originHostId,
}: ArchivedThreadPreviewParent): string {
  return JSON.stringify([chatId, ownerUserId, originHostId]);
}

function refinePages(
  reply: Extract<z.infer<typeof replyArmsSchema>, { kind: "pages" }>,
  context: z.RefinementCtx,
): void {
  const { previousView, view, transition, groups } = reply;
  const invalidated = new Set(
    transition.kind === "delta"
      ? transition.invalidatedParents.map(parentKey)
      : [],
  );
  if (
    (transition.kind === "bootstrap") !== (previousView === null) ||
    ((transition.kind === "reset" || invalidated.size > 0) &&
      view === previousView)
  ) {
    context.addIssue({
      code: "custom",
      path: ["transition"],
      message: "Invalid view transition.",
    });
  }
  const seen = new Set<string>();
  const certifiedParents = new Set<string>();
  for (const [index, group] of groups.entries()) {
    if (group.kind !== "page") continue;
    if (certifiedParents.has(group.parent.chatId)) {
      context.addIssue({
        code: "custom",
        path: ["groups", index, "parent"],
        message:
          "A reply can certify only one winning exact parent per chat ID.",
      });
    }
    certifiedParents.add(group.parent.chatId);
  }
  for (const [index, group] of groups.entries()) {
    if (
      group.after !== null &&
      group.kind !== "expired" &&
      (transition.kind === "reset" || invalidated.has(parentKey(group.parent)))
    ) {
      context.addIssue({
        code: "custom",
        path: ["groups", index],
        message: "A reset or invalidated prefix expires its continuation.",
      });
    }
    if (group.kind !== "page") continue;
    if (
      group.next !== null &&
      (group.rows.length !== ARCHIVED_THREAD_PREVIEW_PAGE_ROWS ||
        group.next === group.after)
    ) {
      context.addIssue({
        code: "custom",
        path: ["groups", index, "next"],
        message:
          "A next cursor requires a full page and advances past the requested cursor.",
      });
    }
    const { parent, rows } = group;
    let previous: ArchivedThreadPreviewRow | undefined;
    for (const [rowIndex, row] of rows.entries()) {
      if (
        row.threadOf !== parent.chatId ||
        row.ownerUserId !== parent.ownerUserId ||
        row.originHostId !== parent.originHostId ||
        certifiedParents.has(row.chatId) ||
        seen.has(row.chatId) ||
        (previous !== undefined &&
          (row.createdAt > previous.createdAt ||
            (row.createdAt === previous.createdAt &&
              row.chatId <= previous.chatId)))
      ) {
        context.addIssue({
          code: "custom",
          path: ["groups", index, "rows", rowIndex],
          message:
            "Expected a unique archived thread of this exact parent in creation order.",
        });
      }
      seen.add(row.chatId);
      previous = row;
    }
  }
}

export const previewArchivedThreadsResponseSchema = lazySchema(() =>
  replyArmsSchema.superRefine((reply, context) => {
    if (
      new Set(reply.groups.map(({ parent }) => parentKey(parent))).size !==
        reply.groups.length ||
      (reply.groups.some(({ after }) => after !== null) &&
        (reply.groups.length !== 1 || reply.previousView === null))
    ) {
      context.addIssue({
        code: "custom",
        path: ["groups"],
        message:
          "Expected distinct first pages or one continuation under its prior view.",
      });
    }
    if (reply.kind === "pages") refinePages(reply, context);
    if (
      utf8ByteLength(JSON.stringify(reply)) >
      ARCHIVED_THREAD_PREVIEW_REPLY_MAX_BYTES
    ) {
      context.addIssue({
        code: "custom",
        message: "Archived thread preview exceeds the encoded body budget.",
      });
    }
  }),
);
export type PreviewArchivedThreadsResponse = z.infer<
  typeof previewArchivedThreadsResponseSchema
>;

export type ArchivedThreadPreviewAuthority = {
  readonly viewerUserId: string;
  readonly servingHostId: string;
  readonly currentView: string | null;
  /** Captured when this request was issued. */
  readonly requestGeneration: number;
  /** Current local publication generation for the task, viewer and serving session. */
  readonly currentGeneration: number;
  readonly knownParents: readonly ArchivedThreadPreviewParent[];
  /** Exact parents of still-retained certified groups in the current view, keyed by chat ID. */
  readonly certifiedParents: ReadonlyMap<string, ArchivedThreadPreviewParent>;
};

/**
 * The client parses and validates a reply against the request and authority at
 * publication time. Apply the transition and install pages in one update.
 * A failed validation or an unavailable answer leaves the current view held.
 */
export function previewArchivedThreadsAnswerForRequest(
  request: PreviewArchivedThreadsRequest,
  value: unknown,
  authority: ArchivedThreadPreviewAuthority,
): PreviewArchivedThreadsResponse | null {
  if (
    authority.requestGeneration !== authority.currentGeneration ||
    request.view !== authority.currentView
  )
    return null;

  const sent = previewArchivedThreadsRequestSchema.safeParse(request);
  const parsed = previewArchivedThreadsResponseSchema.safeParse(value);
  if (!sent.success || !parsed.success) return null;
  const reply = parsed.data;
  const asked = sent.data;
  if (
    reply.epicId !== asked.epicId ||
    reply.hasDocReplica !== asked.hasDocReplica ||
    reply.previousView !== asked.view ||
    reply.viewerUserId !== authority.viewerUserId ||
    reply.servingHostId !== authority.servingHostId
  )
    return null;

  const expected =
    asked.kind === "first"
      ? asked.parents.map((parent) => ({ parent, after: null }))
      : [{ parent: asked.parent, after: asked.cursor }];
  if (
    reply.groups.length !== expected.length ||
    expected.some(({ parent, after }, index) => {
      const result = reply.groups.at(index);
      return (
        result === undefined ||
        parentKey(result.parent) !== parentKey(parent) ||
        result.after !== after
      );
    })
  )
    return null;

  if (reply.kind === "unavailable" || reply.transition.kind === "reset") {
    return reply;
  }
  const invalidated = new Set<string>();
  if (
    reply.transition.kind === "delta" &&
    reply.transition.invalidatedParents.length > 0
  ) {
    const scoped = new Set(authority.knownParents.map(parentKey));
    for (const { parent } of expected) scoped.add(parentKey(parent));
    for (const parent of reply.transition.invalidatedParents) {
      const key = parentKey(parent);
      const certified = authority.certifiedParents.get(parent.chatId);
      if (
        !scoped.has(key) &&
        (certified === undefined || parentKey(certified) !== key)
      ) {
        return null;
      }
      invalidated.add(key);
    }
  }
  for (const result of reply.groups) {
    if (result.kind !== "page") continue;
    const held = authority.certifiedParents.get(result.parent.chatId);
    if (held !== undefined) {
      const heldKey = parentKey(held);
      if (heldKey !== parentKey(result.parent) && !invalidated.has(heldKey)) {
        return null;
      }
    }
    for (const row of result.rows) {
      const formerParent = authority.certifiedParents.get(row.chatId);
      if (
        formerParent !== undefined &&
        !invalidated.has(parentKey(formerParent))
      ) {
        return null;
      }
    }
  }
  return reply;
}

export const epicPreviewArchivedThreadsV10 = defineRpcContract({
  method: "epic.previewArchivedThreads",
  schemaVersion: { major: 1, minor: 0 },
  requestSchema: previewArchivedThreadsRequestSchema,
  responseSchema: previewArchivedThreadsResponseSchema,
});
