/**
 * `epic.index.exportSelection` - what an export of a task, or of a
 * selection, writes, planned by the serving computer.
 *
 * The app sends one request. The serving computer walks its own index once and
 * streams one `entry` per artifact the export writes, in tree order. The app
 * reads each body itself and builds the archive. Metadata only: no body and no
 * markdown text ride this stream.
 *
 * ## What is exported
 *
 * - `task` - every live markdown artifact in the task.
 * - `selection` - each selected row and, with `includeNested`, every Markdown
 *   artifact below it. A selected row appears under its selected ancestor
 *   when it has one. The walk includes non-Markdown ancestors and writes
 *   Markdown entries only. Chats are excluded.
 *
 * Entries come in tree order: depth first from the roots, each artifact before
 * its children, siblings by `createdAt` ascending and then id ascending,
 * following effective parents (`index-subscribe.ts`). Selected artifacts with
 * no selected artifact above them stand in that order too, not in request
 * order. `skipped` frames may come anywhere before `end`.
 *
 * ## One frozen plan
 *
 * The server resolves the selection once, at the plan's published view.
 * Membership, tree order, titles, artifact ids and each entry's `parentId`
 * are fixed at one published view of the index, which every frame
 * after the open names by its one `authorityEpoch`. The serving computer keeps
 * a compact, bounded plan: never a body, and never a live iterator over a
 * changing index. It ends the stream without `end` when it loses authority
 * over the task, and releases the plan when the stream closes.
 *
 * ## Frames
 *
 * - `unavailable` - the serving computer cannot plan from the task's whole
 *   index held as confirmed (`index-questions.ts`, "Answered from the whole
 *   index, or not at all"). The first and only frame: a refusal, not an
 *   interruption. It carries no epoch, as no plan was made.
 * - `entry` - one artifact the export writes.
 * - `skipped` - a selected artifact the export cannot write.
 * - `end` - the plan is spent.
 *
 * A stream that ends with neither `unavailable` nor `end` is incomplete; the
 * app says so and never presents what it read as the whole export.
 *
 * What the frames and counts mean:
 *
 * 1. A non-markdown artifact the walk passes through is neither an entry nor
 *    `skipped`, and is counted nowhere. A selected non-markdown artifact is
 *    `skipped` (`notMarkdown`) and counted.
 * 2. `skipped` carries the index's title, except for an id that is missing
 *    (`notLive`): it has none, and `title` is `null`.
 * 3. `parentId` names the nearest ancestor whose `entry` came earlier in this
 *    stream, or is `null` where there is none. It never names a skipped
 *    artifact or one the walk passed through: below a selected artifact that is
 *    skipped, entries link to the next exported ancestor above it. A body the
 *    app later fails to read changes no `parentId`.
 * 4. `end.entries` and `end.skipped` count the frames this stream sent. The
 *    bodies the app wrote are its own count, kept apart from them.
 *
 * ## Each body at its own read
 *
 * The app reads the latest authorized body by the planned artifact id, on
 * the same task and authority epoch, including when it reopens a body after
 * `bodyMoved`. It uses an ordinary `artifact.subscribe` open from `@1.2`
 * onward, with an explicit `identityGuard: null` at `@1.7`. This can read a
 * replacement at the same id while keeping the plan's metadata and order.
 * Since @1.1 an entry may say `hasSavedText`. The serving peer may send
 * false only if, when it computes this entry, it has never saved a version
 * and holds no text for this artifact. It must account for every save accepted
 * by then, including an empty version. If unsure, omit the field. The app
 * may skip that body if the exporting window had no edit awaiting delivery
 * between the plan request and body read. A save by another writer after the
 * entry can appear on the next export.
 * When the field is absent, the app still reads the body.
 * A missing body is skipped.
 * Losing authority over the task aborts the export.
 *
 * ## Flow control: client credits
 *
 * The stream layer has no per-stream backpressure that follows the app's pace
 * (transport credits are granted as frames arrive, not as the app finishes with
 * them), so the app grants credits itself, as `host.tunnel.open` does.
 *
 * - The serving peer starts with the `creditWindow` of the negotiated minor.
 *   Each `entry` and each `skipped` spends one; `unavailable` and `end` spend
 *   none.
 * - The app grants one credit when it accepts a row into its local plan.
 *   Body reads begin after `end`. Credit granted and not yet spent never
 *   exceeds the negotiated window. A grant past it ends the stream, and a
 *   grant arriving after `end` is ignored.
 * - A stream waiting for credit holds its compact plan and nothing else: no
 *   open transaction, room or body lease. So it waits as long as the app
 *   takes; closing the stream or losing authority releases the plan.
 *
 * ## Degrade story
 *
 * This method is optional and off the released floor. An indexed task can
 * be read on a peer that does not serve export plans. A client can start a
 * plan only when the task's serving peer negotiated this method.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  epicLaneEpochFrameFields,
  epicLaneTextFrameFields,
} from "@traycer/protocol/host/epic/lane-cursor";
import {
  EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH,
  epicIndexSelectionSchema,
  epicIndexUnavailableReasonSchema,
  refineEncodedWithinFrameTarget,
} from "@traycer/protocol/host/epic/index-questions";

// The initial grant and outstanding credit cap belong to the negotiated minor.
/** Initial plan credits for 1.0 and 1.1, also used by older serving code. */
export const EPIC_INDEX_EXPORT_WINDOW = 2;
const exportPlanCreditWindowV12 = 256;

/**
 * The opaque guard for a specific artifact incarnation on a guarded
 * `artifact.subscribe` open.
 */
export const epicIndexIdentityGuardSchema = lazySchema(() =>
  z.string().min(1).max(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH),
);

const countSchema = lazySchema(() => z.number().int().nonnegative());

export const epicIndexExportSelectionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("task") }),
    z.strictObject({
      kind: z.literal("selection"),
      selection: epicIndexSelectionSchema,
      includeNested: z.boolean(),
    }),
  ]),
);
export type EpicIndexExportSelection = z.infer<
  typeof epicIndexExportSelectionSchema
>;

// The stream registry requires an object schema for the open. Reject
// unknown fields in the envelope and selected payload before measuring it.
export const epicIndexExportSelectionOpenRequestSchemaV10 = lazySchema(() =>
  z
    .strictObject({
      epicId: z.string().min(1),
      selection: epicIndexExportSelectionSchema,
    })
    .superRefine((request, ctx) => {
      if (request.selection.kind === "selection") {
        refineEncodedWithinFrameTarget(request, ctx);
      }
    }),
);
export type EpicIndexExportSelectionOpenRequestV10 = z.infer<
  typeof epicIndexExportSelectionOpenRequestSchemaV10
>;

/**
 * Why the export cannot write an artifact:
 *
 * - `notLive` - a selected id that is not a live artifact.
 * - `notMarkdown` - a selected artifact with no document body.
 */
export const epicIndexExportSkipReasonSchema = lazySchema(() =>
  z.enum(["notLive", "notMarkdown"]),
);
export type EpicIndexExportSkipReason = z.infer<
  typeof epicIndexExportSkipReasonSchema
>;

function refineMissingHasNoTitle(
  skipped: {
    readonly reason: EpicIndexExportSkipReason;
    readonly title: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  if ((skipped.reason === "notLive") === (skipped.title === null)) return;
  ctx.addIssue({
    code: "custom",
    path: ["title"],
    message: "A skipped artifact has a title exactly when it is not missing.",
  });
}

const epicIndexExportFrameFields = {
  ...epicLaneEpochFrameFields,
  ...epicLaneTextFrameFields,
} as const;

export const epicIndexExportSelectionServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("unavailable"),
      ...epicLaneTextFrameFields,
      reason: epicIndexUnavailableReasonSchema,
    }),
    z.object({
      kind: z.literal("entry"),
      ...epicIndexExportFrameFields,
      artifactId: z.string().min(1),
      artifactKind: z.enum(["spec", "review", "story", "ticket"]),
      /** The index's title as stored; the app gives an empty one its own display text. */
      title: z.string(),
      parentId: z.string().min(1).nullable(),
    }),
    z
      .object({
        kind: z.literal("skipped"),
        ...epicIndexExportFrameFields,
        artifactId: z.string().min(1),
        reason: epicIndexExportSkipReasonSchema,
        title: z.string().nullable(),
      })
      .superRefine(refineMissingHasNoTitle),
    z.object({
      kind: z.literal("end"),
      ...epicIndexExportFrameFields,
      entries: countSchema,
      skipped: countSchema,
    }),
  ]),
);
export type EpicIndexExportSelectionServerFrameV10 = z.infer<
  typeof epicIndexExportSelectionServerFrameSchemaV10
>;

export const epicIndexExportSelectionServerFrameSchemaV11 = lazySchema(() => {
  const [unavailable, entry, skipped, end] =
    epicIndexExportSelectionServerFrameSchemaV10.options;
  return z.discriminatedUnion("kind", [
    unavailable,
    entry.extend({ hasSavedText: z.boolean().optional() }),
    skipped,
    end,
  ]);
});
export type EpicIndexExportSelectionServerFrameV11 = z.infer<
  typeof epicIndexExportSelectionServerFrameSchemaV11
>;

function exportPlanClientFrameSchema(creditWindow: number) {
  return lazySchema(() =>
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("credit"),
        ...epicLaneTextFrameFields,
        entries: z.number().int().positive().max(creditWindow),
      }),
    ]),
  );
}

export const epicIndexExportSelectionClientFrameSchemaV10 =
  exportPlanClientFrameSchema(EPIC_INDEX_EXPORT_WINDOW);
export type EpicIndexExportSelectionClientFrameV10 = z.infer<
  typeof epicIndexExportSelectionClientFrameSchemaV10
>;

export const epicIndexExportSelectionClientFrameSchemaV12 =
  exportPlanClientFrameSchema(exportPlanCreditWindowV12);

export const epicIndexExportSelectionV10 = {
  ...defineStreamRpcContract({
    method: "epic.index.exportSelection",
    schemaVersion: { major: 1, minor: 0 } as const,
    openRequestSchema: epicIndexExportSelectionOpenRequestSchemaV10,
    serverFrameSchema: epicIndexExportSelectionServerFrameSchemaV10,
    clientFrameSchema: epicIndexExportSelectionClientFrameSchemaV10,
  }),
  creditWindow: EPIC_INDEX_EXPORT_WINDOW,
} as const;

export const epicIndexExportSelectionV11 = {
  ...defineStreamRpcContract({
    method: "epic.index.exportSelection",
    schemaVersion: { major: 1, minor: 1 } as const,
    openRequestSchema: epicIndexExportSelectionOpenRequestSchemaV10,
    serverFrameSchema: epicIndexExportSelectionServerFrameSchemaV11,
    clientFrameSchema: epicIndexExportSelectionClientFrameSchemaV10,
  }),
  creditWindow: EPIC_INDEX_EXPORT_WINDOW,
} as const;

export const epicIndexExportSelectionV12 = {
  ...defineStreamRpcContract({
    method: "epic.index.exportSelection",
    schemaVersion: { major: 1, minor: 2 } as const,
    openRequestSchema: epicIndexExportSelectionOpenRequestSchemaV10,
    serverFrameSchema: epicIndexExportSelectionServerFrameSchemaV11,
    clientFrameSchema: epicIndexExportSelectionClientFrameSchemaV12,
  }),
  creditWindow: exportPlanCreditWindowV12,
} as const;
