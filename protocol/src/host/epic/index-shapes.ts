import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { getRecordSchema } from "@traycer/protocol/framework/versioned-record";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import {
  artifactHeadSchema,
  artifactManifestPathSchema,
  artifactObjectRefSchema,
  artifactObjectStatusSchema,
  MARKDOWN_BODY_FIELD,
  MARKDOWN_BODY_OBJECT,
  markdownArtifactHeadSchema,
  refuseOwnProtoFilesKey,
} from "@traycer/protocol/persistence/epic/artifacts";

/** Levels of artifact children in one indexed view. */
export const EPIC_INDEX_MAX_LEVELS = 64;
/** Ranges across all levels in one plan. */
export const EPIC_INDEX_MAX_RANGES = 128;
/** Ranges per level. */
export const EPIC_INDEX_MAX_RANGES_PER_LEVEL = 4;
/** Rows one range may ask for. */
export const EPIC_INDEX_MAX_ROWS_PER_RANGE = 200;
/** Artifact ids in one index lookup batch. */
export const EPIC_INDEX_MAX_IDS = 1024;

/** Encoded size target for selection and summary answers. */
export const EPIC_INDEX_QUESTION_TARGET_BYTES = 256 * 1024;

const ticketStatusSchema = getRecordSchema(
  commonRecordRegistry,
  "ticket-status",
  "latest",
);
const epicArtifactKindSchema = getRecordSchema(
  commonRecordRegistry,
  "epic-artifact-kind",
  "latest",
);

export const epicIndexArtifactIdSchema = lazySchema(() => z.string().min(1));
export const epicIndexCountSchema = lazySchema(() =>
  z.number().int().nonnegative(),
);

// ─── Level keys ─────────────────────────────────────────────────────────────

/** What a folder sits under: the task root or an artifact. */
export const epicIndexFolderParentSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("root") }),
    z.object({
      kind: z.literal("artifact"),
      artifactId: epicIndexArtifactIdSchema,
    }),
  ]),
);
export type EpicIndexFolderParent = z.infer<typeof epicIndexFolderParentSchema>;

/**
 * Where a level is. A folder's `path` is relative to its parent position and
 * is exactly the `path` its folder row carries, so a client hands back the
 * token it was given.
 */
export const epicIndexPositionSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("root") }),
    z.object({
      kind: z.literal("artifact"),
      artifactId: epicIndexArtifactIdSchema,
    }),
    z.object({
      kind: z.literal("folder"),
      parent: epicIndexFolderParentSchema,
      path: artifactManifestPathSchema,
    }),
  ]),
);
export type EpicIndexPosition = z.infer<typeof epicIndexPositionSchema>;

export const epicIndexSortSchema = lazySchema(() =>
  z.object({
    field: z.enum(["updated", "created", "name"]),
    direction: z.enum(["asc", "desc"]),
  }),
);
export type EpicIndexSort = z.infer<typeof epicIndexSortSchema>;

/**
 * A set on the wire is strictly ascending, so two equal sets are one spelling
 * and a level key names one level.
 */
export function refineStrictlyAscending(
  values: readonly (string | number)[],
  ctx: z.RefinementCtx,
): void {
  for (let index = 1; index < values.length; index += 1) {
    const previous = values[index - 1];
    const current = values[index];
    const ascending =
      typeof previous === "number" && typeof current === "number"
        ? previous < current
        : String(previous) < String(current);
    if (ascending) continue;
    ctx.addIssue({
      code: "custom",
      path: [index],
      message: "A set is sent strictly ascending, with no repeats.",
    });
    return;
  }
}

/**
 * A level is placed by each row's EFFECTIVE parent: its `parentId` when that
 * names a live artifact the index holds, else the task root. A row whose
 * `parentId` is anything else (a chat, a deleted artifact, an id the index
 * does not hold) is listed exactly as a root row is, grouped under the root's
 * folders by its `relativePath`, and still carries its true `parentId` on the
 * wire.
 *
 * A parent chain cannot loop in a task whose index is held in records: the
 * writer refuses a `parentId` that would close one. Where an older task's
 * shared document holds a loop, the effective parent of its member with the
 * smallest id (ascending id order, as everywhere here) is the task root, and
 * every other member's effective parent is its `parentId`, so the loop is one
 * chain under that member and every live artifact is reached from the root.
 *
 * Whenever a row's effective parent changes, its parent becoming live or no
 * longer live included, the row moves to the level of its new effective
 * parent. Whatever walks the tree follows effective parents: `childCount`, a
 * `locate` chain, and the tree order and subtrees the questions read
 * (`index-questions.ts`).
 */
export const epicIndexLevelKeySchema = lazySchema(() =>
  z.object({
    position: epicIndexPositionSchema,
    sort: epicIndexSortSchema,
  }),
);
export type EpicIndexLevelKey = z.infer<typeof epicIndexLevelKeySchema>;

// ─── Rows ───────────────────────────────────────────────────────────────────

/**
 * The fields the task's index publishes for every artifact. `relativePath` is
 * `null` for an artifact directly under its parent (or the root) as its
 * `folderName`.
 */
const epicIndexArtifactFields = {
  id: epicIndexArtifactIdSchema,
  title: lazySchema(() => z.string()),
  parentId: lazySchema(() => z.string().min(1).nullable()),
  folderName: lazySchema(() => z.string()),
  layout: lazySchema(() => z.enum(["folder", "file"])),
  relativePath: lazySchema(() => artifactManifestPathSchema.nullable()),
  createdAt: lazySchema(() => z.number()),
  updatedAt: lazySchema(() => z.number()),
  createdManually: lazySchema(() => z.boolean()),
} as const;

/** A live artifact as the index publishes it: metadata only. */
export const epicIndexArtifactSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.enum(["ticket", "story"]),
      ...epicIndexArtifactFields,
      status: ticketStatusSchema,
    }),
    z.object({
      kind: z.enum(["spec", "review", "html", "canvas", "file"]),
      ...epicIndexArtifactFields,
    }),
  ]),
);
export type EpicIndexArtifact = z.infer<typeof epicIndexArtifactSchema>;

/**
 * A deleted artifact's marker, from the published deletion. A tombstone can
 * prove a deletion without the placement it had, so those fields are `null`
 * where the deletion does not carry them; the server never invents them.
 */
const epicIndexDeletedArtifactFields = {
  id: epicIndexArtifactIdSchema,
  title: lazySchema(() => z.string()),
  parentId: lazySchema(() => z.string().min(1).nullable()),
  folderName: lazySchema(() => z.string().nullable()),
  createdAt: lazySchema(() => z.number().nullable()),
  createdManually: lazySchema(() => z.boolean()),
  /** Server time of the delete, in epoch milliseconds. */
  deletedAt: lazySchema(() => z.number()),
} as const;

export const epicIndexDeletedArtifactSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.enum(["ticket", "story"]),
      ...epicIndexDeletedArtifactFields,
      status: ticketStatusSchema,
    }),
    z.object({
      kind: z.enum(["spec", "review", "html", "canvas", "file"]),
      ...epicIndexDeletedArtifactFields,
    }),
  ]),
);
export type EpicIndexDeletedArtifact = z.infer<
  typeof epicIndexDeletedArtifactSchema
>;

function refineFolderNameIsLastSegment(
  folder: { readonly path: string; readonly name: string },
  ctx: z.RefinementCtx,
): void {
  const segments = folder.path.split("/");
  if (segments[segments.length - 1] === folder.name) return;
  ctx.addIssue({
    code: "custom",
    path: ["name"],
    message: "A folder's name is the last segment of its path.",
  });
}

/**
 * One row of a level. An artifact row carries its record and `childCount`.
 * A folder row carries its path (relative to the
 * level's root or artifact, the token a folder position hands back), its name
 * and `childCount`.
 */
export const epicIndexLevelRowSchema = lazySchema(() =>
  z.discriminatedUnion("row", [
    z.object({
      row: z.literal("artifact"),
      artifact: epicIndexArtifactSchema,
      childCount: epicIndexCountSchema,
    }),
    z
      .object({
        row: z.literal("folder"),
        path: artifactManifestPathSchema,
        name: z.string().min(1),
        childCount: epicIndexCountSchema,
      })
      .superRefine(refineFolderNameIsLastSegment),
  ]),
);
export type EpicIndexLevelRow = z.infer<typeof epicIndexLevelRowSchema>;

/**
 * One step of an ancestor chain, outermost first, ending at the direct parent.
 * A folder step's `path` is relative to the nearest artifact step before it,
 * or to the task root when there is none, so the chain spells every level
 * position on the way down.
 *
 * An artifact step carries that artifact's `relativePath` exactly as its row
 * publishes it, `null` included, beside its `folderName`. The folder steps
 * before it already spell the plain folders its `relativePath` sits under, so
 * the step's own segment of a path is the last segment of `relativePath`, or
 * `folderName` when `relativePath` is `null`. The two can differ: an artifact
 * whose `folderName` was made unique as `plan-2` can still sit at
 * `docs/plan`, and a path built from `folderName` would then name another
 * artifact's folder.
 *
 * A whole chain is checked against those paths
 * ({@link refineAncestorChainSpellsPaths}): each run of folder steps is
 * exactly the plain folders of the artifact step after it, one step per
 * folder and outermost first, and the run at the end is exactly the plain
 * folders of the row the chain belongs to.
 */
export const epicIndexAncestorSchema = lazySchema(() =>
  z.discriminatedUnion("step", [
    z.object({
      step: z.literal("artifact"),
      id: epicIndexArtifactIdSchema,
      kind: epicArtifactKindSchema,
      title: z.string(),
      folderName: z.string(),
      relativePath: artifactManifestPathSchema.nullable(),
    }),
    z
      .object({
        step: z.literal("folder"),
        path: artifactManifestPathSchema,
        name: z.string().min(1),
      })
      .superRefine(refineFolderNameIsLastSegment),
  ]),
);
export type EpicIndexAncestor = z.infer<typeof epicIndexAncestorSchema>;

/**
 * Whether `run`, folder-step paths outermost first, is exactly the plain
 * folders `relativePath` sits in: each step the prefix of `relativePath` up to
 * its next `/`, with none left over. Each step is read once against the next
 * boundary and the first mismatch stops it, so the cost follows what was
 * received, never the number of folders `relativePath` could imply.
 */
function runSpellsFoldersOf(
  run: readonly string[],
  relativePath: string | null,
): boolean {
  if (relativePath === null) return run.length === 0;
  let boundary = -1;
  for (const path of run) {
    boundary = relativePath.indexOf("/", boundary + 1);
    if (
      boundary === -1 ||
      path.length !== boundary ||
      !relativePath.startsWith(path)
    ) {
      return false;
    }
  }
  return relativePath.indexOf("/", boundary + 1) === -1;
}

/**
 * A row's ancestor chain spells the paths of the artifacts on it and of the
 * row itself (see {@link epicIndexAncestorSchema}). Shared by a pin's row and
 * a search hit.
 */
export function refineAncestorChainSpellsPaths(
  row: {
    readonly artifact: { readonly relativePath: string | null };
    readonly ancestors: readonly EpicIndexAncestor[];
  },
  ctx: z.RefinementCtx,
): void {
  let run: string[] = [];
  for (let index = 0; index < row.ancestors.length; index += 1) {
    const step = row.ancestors[index];
    if (step.step === "folder") {
      run.push(step.path);
      continue;
    }
    if (!runSpellsFoldersOf(run, step.relativePath)) {
      ctx.addIssue({
        code: "custom",
        path: ["ancestors", index],
        message:
          "The folder steps before an artifact step are the plain folders of its relativePath.",
      });
      return;
    }
    run = [];
  }
  if (runSpellsFoldersOf(run, row.artifact.relativePath)) return;
  ctx.addIssue({
    code: "custom",
    path: ["ancestors"],
    message:
      "The folder steps at the end of a chain are the plain folders of the row's relativePath.",
  });
}

/**
 * Where an artifact's content is, by kind: a file's object; an HTML or canvas
 * artifact's head (its files); a markdown artifact's revision head, `null`
 * while its body still lives in its artifact room, and whether it was born an
 * object. Descriptive only: see "Rows are index metadata" above.
 */
export const epicIndexContentRefsSchema = lazySchema(() =>
  z.discriminatedUnion("refs", [
    z.object({ refs: z.literal("object"), object: artifactObjectRefSchema }),
    z.object({ refs: z.literal("head"), head: artifactHeadSchema }),
    z.object({
      refs: z.literal("markdown"),
      head: markdownArtifactHeadSchema.nullable(),
      [MARKDOWN_BODY_FIELD]: z.literal(MARKDOWN_BODY_OBJECT).nullable(),
    }),
  ]),
);
export type EpicIndexContentRefs = z.infer<typeof epicIndexContentRefsSchema>;

/**
 * An object reference in `local` content: an artifact object reference
 * whose `status` may also be `unknown`, for an object this serving
 * computer holds a reference to before Traycer cloud accepted it and whose
 * upload state it cannot know. Never a guess: a reference whose status the
 * computer does know (an object in its own root, a reference Traycer cloud
 * accepted) carries that status.
 */
export const epicIndexLocalObjectRefSchema = lazySchema(() =>
  artifactObjectRefSchema.extend({
    status: z.union([artifactObjectStatusSchema, z.literal("unknown")]),
  }),
);
export type EpicIndexLocalObjectRef = z.infer<
  typeof epicIndexLocalObjectRefSchema
>;

/**
 * An HTML or canvas head in `local` content: its objects may have an
 * `unknown` status, and `capturedAt` is `null` where no capture time is
 * known, as for a head assembled from references Traycer cloud has not
 * accepted yet. Never an enqueue time or an earlier capture's time.
 */
export const epicIndexLocalHeadSchema = lazySchema(() =>
  z.object({
    files: z
      .preprocess(
        refuseOwnProtoFilesKey,
        z.record(artifactManifestPathSchema, epicIndexLocalObjectRefSchema),
      )
      // A preprocess accepts unknown; keep files required in the input surface.
      .nonoptional(),
    capturedAt: z.number().nullable(),
  }),
);
export type EpicIndexLocalHead = z.infer<typeof epicIndexLocalHeadSchema>;

/**
 * `local` content's references: {@link epicIndexContentRefsSchema} but for
 * its objects and heads. A markdown artifact's are as `confirmed` has them:
 * only a computer's own root serves markdown, with real statuses.
 */
export const epicIndexLocalContentRefsSchema = lazySchema(() =>
  z.discriminatedUnion("refs", [
    z.object({
      refs: z.literal("object"),
      object: epicIndexLocalObjectRefSchema,
    }),
    z.object({ refs: z.literal("head"), head: epicIndexLocalHeadSchema }),
    z.object({
      refs: z.literal("markdown"),
      head: markdownArtifactHeadSchema.nullable(),
      [MARKDOWN_BODY_FIELD]: z.literal(MARKDOWN_BODY_OBJECT).nullable(),
    }),
  ]),
);
export type EpicIndexLocalContentRefs = z.infer<
  typeof epicIndexLocalContentRefsSchema
>;

/**
 * An artifact row returned by id: the level row's fields (`childCount` counts the
 * same children a level row's does), plus its ancestor chain, which serves
 * breadcrumbs, relative links, reveal and tab context without reading levels.
 */
export const epicIndexRowWithAncestorsSchema = lazySchema(() =>
  z
    .object({
      artifact: epicIndexArtifactSchema,
      childCount: epicIndexCountSchema,
      ancestors: z.array(epicIndexAncestorSchema),
    })
    .superRefine(refineAncestorChainSpellsPaths),
);
export type EpicIndexRowWithAncestors = z.infer<
  typeof epicIndexRowWithAncestorsSchema
>;

/** Which content references each artifact kind has. */
export function contentRefsOfKind(
  kind: EpicIndexArtifact["kind"],
): EpicIndexContentRefs["refs"] {
  switch (kind) {
    case "file":
      return "object";
    case "html":
    case "canvas":
      return "head";
    case "spec":
    case "ticket":
    case "story":
    case "review":
      return "markdown";
  }
}
