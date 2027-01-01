import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import {
  EPIC_INDEX_MAX_LEVELS,
  EPIC_INDEX_MAX_IDS,
  EPIC_INDEX_MAX_RANGES,
  EPIC_INDEX_MAX_RANGES_PER_LEVEL,
  EPIC_INDEX_MAX_ROWS_PER_RANGE,
  contentRefsOfKind,
  epicIndexAncestorSchema,
  epicIndexArtifactIdSchema,
  epicIndexArtifactSchema,
  epicIndexCountSchema,
  epicIndexDeletedArtifactSchema,
  epicIndexLevelKeySchema,
  epicIndexLevelRowSchema,
  epicIndexLocalContentRefsSchema,
  epicIndexPositionSchema,
  epicIndexSortSchema,
} from "@traycer/protocol/host/epic/index-shapes";
import {
  epicLaneAuthorityEpochSchema,
  epicLaneEpochFrameFields,
  epicLanePositionSchema,
  epicLaneTextFrameFields,
} from "@traycer/protocol/host/epic/lane-cursor";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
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

const ancestorEntrySchema = lazySchema(() =>
  z.tuple([epicIndexAncestorSchema, epicLanePositionSchema.nullable()]),
);

/**
 * An ancestor and the index of its effective parent in this answer's table.
 * Null means the task root. Parents precede children, independent of the
 * order in which IDs were requested.
 */
export type EpicIndexReadAncestor = z.infer<typeof ancestorEntrySchema>;

const indexReadRowSchema = lazySchema(() =>
  z
    .object({
      artifact: epicIndexArtifactSchema,
      childCount: epicIndexCountSchema,
      parent: epicLanePositionSchema.nullable(),
      // The row can be served even when its references cannot be given.
      // A supplied reference set can itself be empty.
      refs: epicIndexLocalContentRefsSchema.nullable(),
    })
    .refine(
      ({ artifact, refs }) =>
        refs === null || refs.refs === contentRefsOfKind(artifact.kind),
      {
        path: ["refs"],
        message: "References must match the artifact kind.",
      },
    ),
);
export type EpicIndexReadRow = z.infer<typeof indexReadRowSchema>;

const idAnswerSchema = lazySchema(() =>
  z.discriminatedUnion("result", [
    z.object({
      artifactId: epicIndexArtifactIdSchema,
      result: z.literal("live"),
      row: indexReadRowSchema,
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

const epicIndexRevisionSchema = lazySchema(() =>
  z.object({
    published: epicLanePositionSchema,
    edits: epicLanePositionSchema,
  }),
);

/**
 * Counts, rows, points, ancestors and reveal share one published head and
 * pending row edit generation. By-id file references come from the current
 * authorized view and may be newer than the rows.
 *
 * Within one requester, state attachment and authority epoch, apply a reply
 * only if both revision components cover the last applied reply, the latest
 * notice before the read, and any overflow notice received during the read.
 * For a named deletion received during the read, omit the named artifact
 * from an older reply before applying it, then read again. A deletion is
 * newer when its published revision exceeds the reply's. Equal revisions
 * can carry new file references. Discard replies from earlier attachments
 * and clear the revision checks on reconnect.
 *
 * A read started after a notice is at least as new as that notice in both
 * revision components. Windows, point offsets and ids follow request order.
 * An unknown id or null point offset proves no deletion.
 */
export const epicIndexReadResponseSchema = lazySchema(() =>
  z
    .object({
      authorityEpoch: epicLaneAuthorityEpochSchema,
      revision: epicIndexRevisionSchema,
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
      ancestors: z.array(ancestorEntrySchema),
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

// Leave a third of the unary budget for authorization, the SQLite read and the reply.
export const EPIC_INDEX_READ_PREPARATION_WAIT_MS = Math.floor(
  (UNARY_RESPONSE_TIMEOUT_MS * 2) / 3,
);

export const epicIndexReadResultSchema = lazySchema(() =>
  z.union([
    z
      .object({
        ...epicIndexReadResponseSchema.shape,
        kind: z.never().optional(),
      })
      .refine((value) => !("kind" in value), {
        path: ["kind"],
        message: "A completed page cannot carry a reply kind.",
      })
      // Content references normalize their inputs before the response checks.
      .transform((page): z.input<typeof epicIndexReadResponseSchema> => page)
      .pipe(epicIndexReadResponseSchema),
    z.strictObject({ kind: z.literal("preparing") }),
  ]),
);
export type EpicIndexReadResult = z.infer<typeof epicIndexReadResultSchema>;

/** A folder link must spell the immediate folder segment of the row's path. */
function matchesFolderParent(
  path: string | null,
  parent: EpicIndexReadAncestor[0] | undefined,
): boolean {
  const slash = path?.lastIndexOf("/") ?? -1;
  if (slash < 0) return parent?.step !== "folder";
  return (
    parent?.step === "folder" &&
    parent.path.length === slash &&
    path !== null &&
    path.startsWith(parent.path)
  );
}

function ancestorTableMatches(answer: EpicIndexReadResponse): boolean {
  const table = answer.ancestors;
  const artifacts = new Map<string, number | null>();
  const folders = new Map<number | null, Set<string>>();
  const insideArtifact: boolean[] = [];
  for (let index = 0; index < table.length; index += 1) {
    const [ancestor, parent] = table[index];
    // Checking order also rejects every cycle in one pass.
    if (parent !== null && parent >= index) return false;
    insideArtifact.push(
      ancestor.step === "artifact" ||
        (parent !== null && insideArtifact[parent]),
    );
    const path =
      ancestor.step === "artifact" ? ancestor.relativePath : ancestor.path;
    if (
      !matchesFolderParent(path, parent === null ? undefined : table[parent][0])
    )
      return false;
    if (ancestor.step === "artifact") {
      if (artifacts.has(ancestor.id)) return false;
      artifacts.set(ancestor.id, parent);
    } else {
      const seen = folders.get(parent);
      if (seen?.has(ancestor.path)) return false;
      if (seen === undefined) folders.set(parent, new Set([ancestor.path]));
      else seen.add(ancestor.path);
    }
  }
  for (const item of answer.ids) {
    if (item.result !== "live") continue;
    const { parent, artifact } = item.row;
    if (parent !== null && parent >= table.length) return false;
    if (artifact.parentId === null && parent !== null && insideArtifact[parent])
      return false;
    if (
      !matchesFolderParent(
        artifact.relativePath,
        parent === null ? undefined : table[parent][0],
      )
    )
      return false;
    const inTable = artifacts.get(artifact.id);
    if (inTable !== undefined && inTable !== parent) return false;
  }
  return true;
}

/** The parsed answer covers exactly the windows, IDs and reveal the read asked for. */
export function epicIndexReadAnswersRequest(
  request: EpicIndexReadRequest,
  answer: EpicIndexReadResponse,
): boolean {
  if (
    request.windows.length !== answer.windows.length ||
    request.ids.length !== answer.ids.length
  )
    return false;
  for (const [index, window] of request.windows.entries()) {
    const returned = answer.windows[index];
    const remaining = Math.max(0, returned.total - window.offset);
    if (
      returned.rows.length > Math.min(window.limit, remaining) ||
      returned.points.length !== (window.points?.length ?? 0)
    )
      return false;
  }
  return (
    answer.ids.every(
      ({ artifactId }, index) => artifactId === request.ids[index],
    ) &&
    request.reveal?.artifactId === answer.reveal?.artifactId &&
    ancestorTableMatches(answer)
  );
}

/**
 * Invalidation for the current attachment. The revision samples the committed
 * head and live edit generation at send time. Every notice queues a read,
 * including one for a revision the client already has. Remove each named ID
 * immediately from held pages and rows whose source reply's published revision
 * is lower than the notice's. Keep copies at the same or a later publication.
 * An overflow calls for a reread of visible data and current IDs.
 */
export const epicArtifactsChangedSchema = lazySchema(() =>
  z.object({
    kind: z.literal("artifactsChanged"),
    ...epicLaneEpochFrameFields,
    ...epicLaneTextFrameFields,
    revision: epicIndexRevisionSchema,
    deletedIds: z.array(epicIndexArtifactIdSchema),
    deletionsOverflowed: z.boolean(),
  }),
);
export type EpicArtifactsChanged = z.infer<typeof epicArtifactsChangedSchema>;

export const EPIC_INDEX_NOTICE_MAX_IDS = 256;
export const EPIC_INDEX_NOTICE_MAX_BYTES = 128 * 1024;

/** Both ID lists share a budget. Overflow keeps both lists empty. */
export const epicArtifactsChangedWithRestoresSchema = lazySchema(() =>
  epicArtifactsChangedSchema.extend({
    restoredIds: z.array(epicIndexArtifactIdSchema),
  }),
);

export type EpicArtifactsChangedWithRestores = z.infer<
  typeof epicArtifactsChangedWithRestoresSchema
>;
export type EpicArtifactIndexNotice = EpicArtifactsChanged &
  Partial<Pick<EpicArtifactsChangedWithRestores, "restoredIds">>;
