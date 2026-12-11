import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * Kept files: files a host moved aside when a folder deletion reached a file
 * it could not delete safely. They stay on that computer until a person
 * restores or removes them; nothing removes them on its own. Every method is
 * served by the host that holds the copies.
 */

/** The most entries one page holds, the same as a Deleted list page. */
export const KEPT_FILES_PAGE_MAX = 100;

/**
 * The most bytes of a kept file one preview returns: the host's bound on a
 * file sync reads into memory (`MAX_INGESTED_BODY_CHARS` in the host's
 * `epic-file-sync.ts`).
 */
export const KEPT_FILE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;

/** What the host hands out to name one kept file; opaque to clients. */
const keptIdSchema = lazySchema(() => z.string().min(1).max(256));

/** Why a host can't answer for its kept files now. */
const keptFilesUnavailableReasonSchema = lazySchema(() =>
  z.enum([
    // This computer can't keep files (no anchored file operations).
    "platform",
    // This host isn't keeping this task's files now.
    "not-held",
  ]),
);

export const keptFilesListRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    cursor: z.string().min(1).nullable(),
    limit: z.number().int().min(1).max(KEPT_FILES_PAGE_MAX),
  }),
);
export type KeptFilesListRequest = z.infer<typeof keptFilesListRequestSchema>;

export const keptFileEntrySchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      status: z.enum(["kept", "kept-with-conflict"]),
      keptId: keptIdSchema,
      /** The file's path inside the task's artifacts folder, `/`-separated. */
      path: z.string().min(1),
      reason: z.enum(["parent-deleted", "replaced-during-move", "interrupted"]),
      /** When the host kept it, by that computer's clock. */
      keptAt: z.number().int().nonnegative(),
      /** Null when no bytes were kept: the file stayed where it was. */
      size: z.number().int().nonnegative().nullable(),
    }),
    // The host hasn't finished keeping it; nothing can be done with it yet.
    z.object({
      status: z.literal("unresolved"),
      keptId: keptIdSchema,
    }),
  ]),
);
export type KeptFileEntry = z.infer<typeof keptFileEntrySchema>;

export const keptFilesListResponseSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({
      state: z.literal("listed"),
      /** Newest first. */
      entries: z.array(keptFileEntrySchema),
      nextCursor: z.string().min(1).nullable(),
      /**
       * Null when the host saw every kept file; otherwise why it can't say
       * so, and the list may be missing some.
       */
      incomplete: z
        .enum(["changed", "unsettled", "unsupported", "unaddressable"])
        .nullable(),
    }),
    z.object({
      state: z.literal("unavailable"),
      reason: keptFilesUnavailableReasonSchema,
    }),
  ]),
);
export type KeptFilesListResponse = z.infer<typeof keptFilesListResponseSchema>;

export const keptFileRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    keptId: keptIdSchema,
  }),
);
export type KeptFileRequest = z.infer<typeof keptFileRequestSchema>;

/** Why an action on one kept file did nothing. */
const keptFileRefusalSchema = lazySchema(() =>
  z.enum([
    "platform",
    "not-held",
    // It changed since it was listed: list again.
    "stale",
    // It's no longer kept.
    "gone",
    // No bytes were kept for it.
    "no-content",
    // The host hasn't finished keeping it.
    "unresolved",
    // The kept copy and the task's folder are on different disks.
    "cross-device",
    // Every free name for it was taken, or its name can't be used.
    "name-unavailable",
    // The computer refused the change.
    "refused",
  ]),
);
export type KeptFileRefusal = z.infer<typeof keptFileRefusalSchema>;

export const keptFilesReadResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("text"),
      text: z.string(),
      /** The file is longer than the preview. */
      truncated: z.boolean(),
      size: z.number().int().nonnegative(),
    }),
    z.object({
      kind: z.literal("binary"),
      size: z.number().int().nonnegative(),
    }),
    z.object({
      kind: z.literal("unavailable"),
      reason: keptFileRefusalSchema,
    }),
  ]),
);
export type KeptFilesReadResponse = z.infer<typeof keptFilesReadResponseSchema>;

export const keptFilesRestoreResponseSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({
      status: z.literal("restored"),
      /** Where the file now is inside the task's artifacts folder, `/`-separated. */
      path: z.string().min(1),
    }),
    z.object({
      status: z.literal("not-restored"),
      reason: keptFileRefusalSchema,
    }),
  ]),
);
export type KeptFilesRestoreResponse = z.infer<
  typeof keptFilesRestoreResponseSchema
>;

export const keptFilesRemoveResponseSchema = lazySchema(() =>
  z.discriminatedUnion("status", [
    z.object({ status: z.literal("removed") }),
    z.object({
      status: z.literal("not-removed"),
      reason: keptFileRefusalSchema,
    }),
  ]),
);
export type KeptFilesRemoveResponse = z.infer<
  typeof keptFilesRemoveResponseSchema
>;
