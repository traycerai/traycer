import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_IDS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  contentRefsOfKind,
  epicIndexArtifactIdSchema,
  epicIndexDeletedArtifactSchema,
  epicIndexLevelKeySchema,
  epicIndexLevelRowSchema,
  epicIndexLocalContentRefsSchema,
  epicIndexRowWithAncestorsSchema,
  epicIndexPositionSchema,
  epicIndexSortSchema,
} from "@traycer/protocol/host/epic/index-shapes";
import {
  epicLaneAuthorityEpochSchema,
  epicLaneEpochFrameFields,
  epicLanePositionSchema,
  epicLaneTextFrameFields,
} from "@traycer/protocol/host/epic/lane-cursor";
import { artifactManifestPathSchema } from "@traycer/protocol/persistence/epic/artifacts";

/** A row's identity within the window's level. */
const pointIdentitySchema = lazySchema(() =>
  z.discriminatedUnion("row", [
    z.object({
      row: z.literal("artifact"),
      artifactId: epicIndexArtifactIdSchema,
    }),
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
  z.object({
    artifactId: epicIndexArtifactIdSchema,
    sort: epicIndexSortSchema,
  }),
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
      ids: z.array(epicIndexArtifactIdSchema).max(EPIC_INDEX_MAX_IDS),
      reveal: revealRequestSchema.optional(),
    })
    .superRefine((request, ctx) => {
      const windowsByLevel = new Map<string, number>();
      const nonRootLevels = new Set<string>();
      const points = new Set<string>();
      for (const [index, window] of request.windows.entries()) {
        const key = JSON.stringify([window.position, window.sort]);
        const count = (windowsByLevel.get(key) ?? 0) + 1;
        windowsByLevel.set(key, count);
        if (window.position.kind !== "root") nonRootLevels.add(key);
        const owner =
          window.position.kind === "folder"
            ? window.position.parent
            : window.position;
        for (const point of window.points ?? []) {
          const identity =
            point.row === "artifact"
              ? JSON.stringify([point.row, point.artifactId])
              : JSON.stringify([point.row, owner, point.path]);
          if (points.has(identity)) {
            ctx.addIssue({
              code: "custom",
              path: ["windows", index, "points"],
              message: "Expansion points must be distinct.",
            });
          }
          points.add(identity);
        }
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
      if (
        nonRootLevels.size > EPIC_INDEX_MAX_LEVELS ||
        windowsByLevel.size > EPIC_INDEX_MAX_LEVELS + 1
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["windows"],
          message: "Too many levels in the read.",
        });
      }
      if (points.size > EPIC_INDEX_MAX_LEVELS) {
        ctx.addIssue({
          code: "custom",
          path: ["windows"],
          message: "Too many point offsets in the read.",
        });
      }
      const ids = new Set(request.ids);
      if (request.reveal !== undefined && !ids.has(request.reveal.artifactId)) {
        ctx.addIssue({
          code: "custom",
          path: ["reveal", "artifactId"],
          message: "The reveal target must be in the requested artifact ids.",
        });
      }
      if (ids.size !== request.ids.length) {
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
      artifactId: epicIndexArtifactIdSchema,
      result: z.literal("live"),
      row: epicIndexRowWithAncestorsSchema
        .safeExtend({ refs: epicIndexLocalContentRefsSchema.nullable() })
        .refine(
          ({ artifact, refs }) =>
            refs === null || refs.refs === contentRefsOfKind(artifact.kind),
          {
            path: ["refs"],
            message: "References must match the artifact kind.",
          },
        ),
    }),
    z.object({
      artifactId: epicIndexArtifactIdSchema,
      result: z.literal("deleted"),
      marker: epicIndexDeletedArtifactSchema,
    }),
    z.object({
      artifactId: epicIndexArtifactIdSchema,
      result: z.literal("unknown"),
    }),
  ]),
);

const revealAnswerSchema = lazySchema(() =>
  z.discriminatedUnion("result", [
    z.object({
      artifactId: epicIndexArtifactIdSchema,
      result: z.literal("found"),
      steps: z
        .array(
          z
            .object({
              position: epicIndexPositionSchema,
              offset: epicLanePositionSchema,
              total: epicLanePositionSchema,
            })
            .refine(({ offset, total }) => offset < total, {
              path: ["offset"],
              message: "A reveal offset must be inside its level.",
            }),
        )
        .min(1)
        .refine((steps) => steps[0]?.position.kind === "root", {
          message: "A reveal must start at the root.",
        }),
    }),
    z.object({
      artifactId: epicIndexArtifactIdSchema,
      result: z.literal("deleted"),
    }),
    z.object({
      artifactId: epicIndexArtifactIdSchema,
      result: z.literal("unknown"),
    }),
  ]),
);

/**
 * Counts, rows, point offsets, ids and reveal come from the same view.
 * Windows, point offsets and ids follow request order. An unknown id or
 * null point offset proves no deletion.
 */
export const epicIndexReadResponseSchema = lazySchema(() =>
  z
    .object({
      authorityEpoch: epicLaneAuthorityEpochSchema,
      revision: epicLanePositionSchema,
      windows: z
        .array(
          z
            .object({
              total: epicLanePositionSchema,
              folderCount: epicLanePositionSchema,
              rows: z
                .array(epicIndexLevelRowSchema)
                .max(EPIC_INDEX_MAX_ROWS_PER_RANGE),
              points: z
                .array(epicLanePositionSchema.nullable())
                .max(EPIC_INDEX_MAX_LEVELS),
            })
            .superRefine(({ total, folderCount, rows, points }, ctx) => {
              if (folderCount > total) {
                ctx.addIssue({
                  code: "custom",
                  path: ["folderCount"],
                  message: "The folder count exceeds the level total.",
                });
              }
              if (rows.length > total) {
                ctx.addIssue({
                  code: "custom",
                  path: ["rows"],
                  message: "The number of rows exceeds the level total.",
                });
              }
              for (const [index, offset] of points.entries()) {
                if (offset !== null && offset >= total) {
                  ctx.addIssue({
                    code: "custom",
                    path: ["points", index],
                    message: "A point offset must be inside its level.",
                  });
                }
              }
            }),
        )
        .max(EPIC_INDEX_MAX_RANGES),
      ids: z.array(idAnswerSchema).max(EPIC_INDEX_MAX_IDS),
      reveal: revealAnswerSchema.nullable(),
    })
    .superRefine((response, ctx) => {
      let pointCount = 0;
      for (const window of response.windows) pointCount += window.points.length;
      if (pointCount > EPIC_INDEX_MAX_LEVELS) {
        ctx.addIssue({
          code: "custom",
          path: ["windows"],
          message: "Too many point offsets in the answer.",
        });
      }
      const results = new Map<string, "live" | "deleted" | "unknown">();
      for (const [index, answer] of response.ids.entries()) {
        if (results.has(answer.artifactId)) {
          ctx.addIssue({
            code: "custom",
            path: ["ids", index, "artifactId"],
            message: "Each artifact id must be answered once.",
          });
        }
        results.set(answer.artifactId, answer.result);
        if (
          (answer.result === "live" &&
            answer.row.artifact.id !== answer.artifactId) ||
          (answer.result === "deleted" &&
            answer.marker.id !== answer.artifactId)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["ids", index, "artifactId"],
            message: "The artifact id must match the row or deletion marker.",
          });
        }
      }
      const { reveal } = response;
      if (
        reveal !== null &&
        results.get(reveal.artifactId) !==
          (reveal.result === "found" ? "live" : reveal.result)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["reveal"],
          message: "The reveal result must agree with the id answer.",
        });
      }
    }),
);
export type EpicIndexReadResponse = z.infer<typeof epicIndexReadResponseSchema>;

/** The parsed answer covers exactly the windows, IDs and reveal the read asked for. */
export function epicIndexReadAnswersRequest(
  request: EpicIndexReadRequest,
  answer: EpicIndexReadResponse,
): boolean {
  if (request.windows.length !== answer.windows.length) return false;
  for (const [index, window] of request.windows.entries()) {
    if ((window.points?.length ?? 0) !== answer.windows[index].points.length) {
      return false;
    }
  }
  const remainingIds = new Set(request.ids);
  for (const item of answer.ids) {
    if (!remainingIds.delete(item.artifactId)) return false;
  }
  return (
    remainingIds.size === 0 &&
    request.reveal?.artifactId === answer.reveal?.artifactId
  );
}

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
    deletedIds: z.array(epicIndexArtifactIdSchema),
    deletionsOverflowed: z.boolean(),
  }),
);
export type EpicArtifactsChanged = z.infer<typeof epicArtifactsChangedSchema>;
