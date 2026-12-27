import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_PINS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  epicIndexDeletedArtifactSchema,
  epicIndexLevelKeySchema,
  epicIndexLevelRowSchema,
  epicIndexLocalContentRefsSchema,
  epicIndexPinnedRowSchema,
  epicIndexPositionSchema,
  epicIndexSortSchema,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  epicLaneAuthorityEpochSchema,
  epicLaneEpochFrameFields,
  epicLanePositionSchema,
  epicLaneTextFrameFields,
} from "@traycer/protocol/host/epic/lane-cursor";
import { artifactManifestPathSchema } from "@traycer/protocol/persistence/epic/artifacts";

const artifactIdSchema = lazySchema(() => z.string().min(1));

/** A row's identity within the window's level. */
const pointIdentitySchema = lazySchema(() =>
  z.discriminatedUnion("row", [
    z.object({ row: z.literal("artifact"), artifactId: artifactIdSchema }),
    z.object({ row: z.literal("folder"), path: artifactManifestPathSchema }),
  ]),
);

const windowSchema = lazySchema(() =>
  epicIndexLevelKeySchema.extend({
    offset: epicLanePositionSchema,
    limit: epicLanePositionSchema.max(EPIC_INDEX_MAX_ROWS_PER_RANGE),
    points: z.array(pointIdentitySchema).max(EPIC_INDEX_MAX_LEVELS).optional(),
  }),
);

const revealRequestSchema = lazySchema(() =>
  z.object({ artifactId: artifactIdSchema, sort: epicIndexSortSchema }),
);

/**
 * An ordinary read on the task's selected source. Offsets start at zero, and
 * limit zero asks for the counts and any point offsets without reading rows.
 * The aggregate level budget includes the root alongside the expanded levels.
 */
export const epicIndexReadRequestSchema = lazySchema(() =>
  z
    .object({
      epicId: z.string().min(1),
      authorityEpoch: epicLaneAuthorityEpochSchema,
      windows: z.array(windowSchema).max(EPIC_INDEX_MAX_RANGES),
      ids: z.array(artifactIdSchema).max(EPIC_INDEX_MAX_PINS),
      reveal: revealRequestSchema.optional(),
    })
    .superRefine((request, ctx) => {
      const windowsByLevel = new Map<string, number>();
      let pointCount = 0;
      for (const [index, window] of request.windows.entries()) {
        const key = JSON.stringify([window.position, window.sort]);
        const count = (windowsByLevel.get(key) ?? 0) + 1;
        windowsByLevel.set(key, count);
        pointCount += window.points?.length ?? 0;
        if (count > EPIC_INDEX_MAX_RANGES_PER_LEVEL) {
          ctx.addIssue({
            code: "custom",
            path: ["windows", index],
            message: "Too many windows in this level.",
          });
        }
        if (!Number.isSafeInteger(window.offset + window.limit)) {
          ctx.addIssue({
            code: "custom",
            path: ["windows", index, "offset"],
            message: "The end of the window must be a safe integer.",
          });
        }
      }
      if (windowsByLevel.size > EPIC_INDEX_MAX_LEVELS + 1) {
        ctx.addIssue({
          code: "custom",
          path: ["windows"],
          message: "Too many levels in the read.",
        });
      }
      if (pointCount > EPIC_INDEX_MAX_LEVELS) {
        ctx.addIssue({
          code: "custom",
          path: ["windows"],
          message: "Too many point offsets in the read.",
        });
      }
      if (new Set(request.ids).size !== request.ids.length) {
        ctx.addIssue({
          code: "custom",
          path: ["ids"],
          message: "Artifact ids must be distinct.",
        });
      }
    }),
);
export type EpicIndexReadRequest = z.infer<typeof epicIndexReadRequestSchema>;

const idAnswerSchema = lazySchema(() =>
  z.discriminatedUnion("result", [
    z.object({
      artifactId: artifactIdSchema,
      result: z.literal("live"),
      row: epicIndexPinnedRowSchema.safeExtend({
        refs: epicIndexLocalContentRefsSchema.nullable(),
      }),
    }),
    z.object({
      artifactId: artifactIdSchema,
      result: z.literal("deleted"),
      marker: epicIndexDeletedArtifactSchema,
    }),
    z.object({ artifactId: artifactIdSchema, result: z.literal("unknown") }),
  ]),
);

const revealAnswerSchema = lazySchema(() =>
  z.discriminatedUnion("result", [
    z.object({
      artifactId: artifactIdSchema,
      result: z.literal("found"),
      steps: z
        .array(
          z.object({
            position: epicIndexPositionSchema,
            offset: epicLanePositionSchema,
            total: epicLanePositionSchema,
          }),
        )
        .min(1),
    }),
    z.object({ artifactId: artifactIdSchema, result: z.literal("deleted") }),
    z.object({ artifactId: artifactIdSchema, result: z.literal("unknown") }),
  ]),
);

/**
 * Counts, rows, point offsets, ids and reveal come from the same view.
 * Windows, point offsets and ids follow request order. An unknown id or
 * null point offset proves no deletion.
 */
export const epicIndexReadResponseSchema = lazySchema(() =>
  z.object({
    authorityEpoch: epicLaneAuthorityEpochSchema,
    revision: epicLanePositionSchema,
    windows: z
      .array(
        z.object({
          total: epicLanePositionSchema,
          folderCount: epicLanePositionSchema,
          rows: z
            .array(epicIndexLevelRowSchema)
            .max(EPIC_INDEX_MAX_ROWS_PER_RANGE),
          points: z
            .array(
              z.object({
                identity: pointIdentitySchema,
                offset: epicLanePositionSchema.nullable(),
              }),
            )
            .max(EPIC_INDEX_MAX_LEVELS),
        }),
      )
      .max(EPIC_INDEX_MAX_RANGES),
    ids: z.array(idAnswerSchema).max(EPIC_INDEX_MAX_PINS),
    reveal: revealAnswerSchema.nullable(),
  }),
);
export type EpicIndexReadResponse = z.infer<typeof epicIndexReadResponseSchema>;

/**
 * Invalidation for the current attachment. Its revision orders artifact
 * reads separately from the state cursor. An overflow calls for a reread
 * of visible data and current ids.
 */
export const epicArtifactsChangedSchema = lazySchema(() =>
  z.object({
    kind: z.literal("artifactsChanged"),
    ...epicLaneEpochFrameFields,
    ...epicLaneTextFrameFields,
    revision: epicLanePositionSchema,
    deletedIds: z.array(artifactIdSchema),
    deletionsOverflowed: z.boolean(),
  }),
);
export type EpicArtifactsChanged = z.infer<typeof epicArtifactsChangedSchema>;
