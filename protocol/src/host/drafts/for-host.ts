import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/index";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  DRAFTS_LIST_NAMED_IDS_MAX,
  draftDocumentSchema,
  draftListTombstoneSchema,
  draftWriteSchema,
} from "./schemas";

/**
 * A person's drafts for a computer that keeps none itself: a team's. They are
 * rows of the person's own cloud scope, so only the pool serves these methods,
 * whether that computer runs or not. A draft's `revision` is the cloud's.
 */

const draftIdSchema = lazySchema(() => z.string().min(1));
const revisionSchema = lazySchema(() => z.number().int().nonnegative());

/** Where a change left the person's drafts: `seq` moves with each one in this scope. */
export const draftsChangeMarkSchema = lazySchema(() =>
  z.object({
    scopeId: z.string().min(1),
    seq: z.number().int().nonnegative(),
  }),
);
export type DraftsChangeMark = z.infer<typeof draftsChangeMarkSchema>;

/** Null when nothing was written, or when the server names no mark. */
const writtenMarkSchema = lazySchema(() => draftsChangeMarkSchema.nullable());

export const draftsListForHostRequestSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    /** The drafts for this computer that the caller holds, as it last saw them. */
    held: z
      .array(z.object({ draftId: draftIdSchema, revision: revisionSchema }))
      .max(DRAFTS_LIST_NAMED_IDS_MAX),
  }),
);
export type DraftsListForHostRequest = z.infer<
  typeof draftsListForHostRequestSchema
>;

/**
 * A held draft that appears nowhere in the answer is not deleted: the cloud
 * may never have had it, or it could not be read (`complete`).
 */
export const draftsListForHostResponseSchema = lazySchema(() =>
  z.object({
    /** The person's drafts scope, for a read of the cloud directory. */
    scopeId: z.string().min(1),
    drafts: z.array(draftDocumentSchema),
    /** Held drafts that are live at the held revision, without their content. */
    unchanged: z.array(draftIdSchema),
    /**
     * Held drafts that were deleted. A deleted id is never live again, so the
     * revision is above any that a caller can hold.
     */
    tombstones: z.array(draftListTombstoneSchema),
    /** False when a draft for this computer could not be read this time. */
    complete: z.boolean(),
  }),
);
export type DraftsListForHostResponse = z.infer<
  typeof draftsListForHostResponseSchema
>;

export const draftsListForHostV10 = defineRpcContract({
  method: "drafts.listForHost",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: draftsListForHostRequestSchema,
  responseSchema: draftsListForHostResponseSchema,
});

/** `draft` is a composer or a question draft; its `revision` is the one it was edited from. */
export const draftsSaveForHostRequestSchema = lazySchema(() =>
  z.object({
    hostId: z.string().min(1),
    draft: draftWriteSchema,
    /**
     * The cloud's revision of `draft.supersedes` that was copied, null without
     * one. That draft goes with this save, or stays if it was saved again since.
     */
    supersedesRevision: revisionSchema.nullable(),
  }),
);
export type DraftsSaveForHostRequest = z.infer<
  typeof draftsSaveForHostRequestSchema
>;

/**
 * `conflict`: the stored draft is at another revision and stays as it is.
 * Both outcomes carry the stored draft. An id that can take no save any more,
 * a deleted one above all, is refused with `DRAFT_ID_SPENT`.
 */
export const draftsSaveForHostResponseSchema = lazySchema(() =>
  z.object({
    outcome: z.enum(["saved", "conflict"]),
    draft: draftDocumentSchema,
    change: writtenMarkSchema,
  }),
);
export type DraftsSaveForHostResponse = z.infer<
  typeof draftsSaveForHostResponseSchema
>;

export const draftsSaveForHostV10 = defineRpcContract({
  method: "drafts.saveForHost",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: draftsSaveForHostRequestSchema,
  responseSchema: draftsSaveForHostResponseSchema,
});

/** A draft of any kind. `expectedRevision` null deletes it whatever its revision. */
export const draftsDeleteForHostRequestSchema = lazySchema(() =>
  z.object({
    draftId: draftIdSchema,
    expectedRevision: revisionSchema.nullable(),
  }),
);
export type DraftsDeleteForHostRequest = z.infer<
  typeof draftsDeleteForHostRequestSchema
>;

/** `deleted` also answers for a draft that was already gone. */
export const draftsDeleteForHostResponseSchema = lazySchema(() =>
  z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("deleted"), change: writtenMarkSchema }),
    z.object({ outcome: z.literal("conflict"), draft: draftDocumentSchema }),
  ]),
);
export type DraftsDeleteForHostResponse = z.infer<
  typeof draftsDeleteForHostResponseSchema
>;

export const draftsDeleteForHostV10 = defineRpcContract({
  method: "drafts.deleteForHost",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: draftsDeleteForHostRequestSchema,
  responseSchema: draftsDeleteForHostResponseSchema,
});

/**
 * Where the person's drafts are now: once at the start, then whenever they
 * change. It names no draft and carries no text, so a caller lists again.
 * `scopeId` is null while the person has no drafts scope. The stream ends when
 * it can no longer tell, so silence always means that nothing changed.
 */
export const draftsSubscribeChangesV10 = defineStreamRpcContract({
  method: "drafts.subscribeChanges",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: lazySchema(() => z.object({})),
  serverFrameSchema: lazySchema(() =>
    z.object({
      kind: z.literal("changed"),
      hasBinaryPayload: z.literal(false),
      scopeId: z.string().min(1).nullable(),
      seq: z.number().int().nonnegative(),
    }),
  ),
  // The stream carries no request after its open; the pool ignores a ping.
  clientFrameSchema: lazySchema(() =>
    z.object({ kind: z.literal("ping"), hasBinaryPayload: z.literal(false) }),
  ),
});
