import { z } from "zod";
import {
  draftEntriesSchema,
  draftEntryFits,
  DRAFT_RECORD_KEYS,
} from "./draft-entry-operations";
import { undeliveredSendStoreOf } from "./undelivered-sends-operations";

/**
 * What an earlier desktop build kept in Chromium, by the source it is read
 * from: the drafts' and the undelivered sends' Local Storage keys, the draft
 * image IndexedDB partitions, and the prompt stash database. Each is taken in
 * at most once: the main process's ledger holds one mark per family, written
 * before anything of the family is applied, and a clear retires every family
 * not yet marked.
 */
export const LEGACY_FAMILIES = ["drafts", "sends", "images", "stash"] as const;

export type LegacyFamily = (typeof LEGACY_FAMILIES)[number];

const HASH = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * Each draft record as the source held it, and the drafts it carries, each of
 * a shape that record's drafts have.
 */
const draftsBatchSchema = z.strictObject({
  records: z
    .array(
      z
        .strictObject({
          key: z.enum(DRAFT_RECORD_KEYS),
          record: z.record(z.string(), z.json()),
          entries: draftEntriesSchema,
        })
        .superRefine(({ key, entries }, context) => {
          entries.forEach((entry, index) => {
            if (!draftEntryFits(key, entry)) {
              context.addIssue({
                code: "custom",
                path: ["entries", index],
                message: `not a draft entry of ${key}`,
              });
            }
          });
        }),
    )
    .max(DRAFT_RECORD_KEYS.length),
});

const sendsBatchSchema = z.strictObject({
  entries: z.record(
    z.string().refine((key) => undeliveredSendStoreOf(key) !== null),
    z.string(),
  ),
});

/** The hashes whose bytes the pass put, under the revision it was answered. */
const imagesBatchSchema = z.strictObject({ hashes: z.array(HASH) });

/** The converted rows, for the window whose pass converted them. */
const stashBatchSchema = z.strictObject({
  windowId: z.string().min(1),
  rows: z.array(z.json()),
});

const scanSchema = <T extends z.ZodType>(batch: T) =>
  z.discriminatedUnion("kind", [
    /** Whether the family is decided, without reading its source. */
    z.strictObject({ kind: z.literal("status") }),
    /** The source could not be read whole: nothing is decided from it. */
    z.strictObject({ kind: z.literal("unavailable") }),
    z.strictObject({ kind: z.literal("complete"), batch }),
  ]);

export const legacyImportRequestSchema = z.discriminatedUnion("family", [
  z.strictObject({
    family: z.literal("drafts"),
    scan: scanSchema(draftsBatchSchema),
  }),
  z.strictObject({
    family: z.literal("sends"),
    scan: scanSchema(sendsBatchSchema),
  }),
  z.strictObject({
    family: z.literal("images"),
    scan: scanSchema(imagesBatchSchema),
  }),
  z.strictObject({
    family: z.literal("stash"),
    scan: scanSchema(stashBatchSchema),
  }),
]);

export type LegacyImportRequest = z.infer<typeof legacyImportRequestSchema>;

export type LegacyBatch<F extends LegacyFamily> = Extract<
  Extract<LegacyImportRequest, { family: F }>["scan"],
  { kind: "complete" }
>["batch"];

export const legacyBatchSchemas = {
  drafts: draftsBatchSchema,
  sends: sendsBatchSchema,
  images: imagesBatchSchema,
  stash: stashBatchSchema,
} as const satisfies Record<LegacyFamily, z.ZodType>;

/**
 * `done`: the family is decided (taken in, or retired by a clear), and its
 * source is deleted unread. `kept`: nothing is decided, and the source stays
 * for a later launch; `revision` is the clear revision an image put of this
 * pass is made under. `unsettled`: main's ledger is not proven on disk or
 * cannot be read; the source stays and nothing of it is copied.
 */
export type LegacyImportAnswer =
  | { readonly kind: "done" }
  | { readonly kind: "kept"; readonly revision: number }
  | { readonly kind: "unsettled" };
