/**
 * The questions the app asks about a task's artifact index instead of scanning
 * it: unary, task-scoped, each capped or paged.
 *
 * - `epic.index.resolvePaths`     - paths to artifacts and their content objects, in a batch.
 * - `epic.index.searchTitles`     - artifacts by title, optionally by kind, paged.
 * - `epic.index.summarizeSubtrees` - what deleting or exporting a selection reaches,
 *                                    with a token per subtree for the delete.
 * - `epic.index.canExportSelection` - whether the selection contains two Markdown artifacts.
 * - `epic.index.firstOpenable`    - the first artifact of some kinds in tree order.
 *
 * The checked delete (`index-delete.ts`) and the export plan
 * (`index-export.ts`) sit beside them.
 *
 * "Where is artifact X" is asked on `epic.index.subscribe` (`locate`), not
 * here: its offsets must be comparable with the level revisions that
 * connection reads.
 *
 * ## Answered from the whole index, or not at all
 *
 * The serving computer answers from the index it holds in memory, never from
 * the disk mirror, so the questions work for every role and from Traycer
 * cloud. Every response is a union with `unavailable` when the serving
 * computer cannot answer from the task's whole confirmed index. The questions
 * require an open index lane for the caller, except `canExportSelection`,
 * which can use an already-held publication as specified below. Absence in
 * a partial index proves nothing. The shared reasons describe which recovery
 * can let the caller ask again ({@link epicIndexUnavailableReasonSchema}).
 * A subtree summary can also refuse an entry that cannot fit in a page.
 *
 * ## Degrade story
 *
 * New methods, off the released floor. A host without them answers
 * `E_HOST_UNSUPPORTED`, and such a host still serves the whole index on
 * `epic.state.subscribe@1`.
 */
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { getRecordSchema } from "@traycer/protocol/framework/versioned-record";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import {
  artifactManifestPathSchema,
  artifactObjectRefSchema,
} from "@traycer/protocol/persistence/epic/artifacts";
import {
  EPIC_INDEX_PIN_FRAME_TARGET_BYTES,
  epicIndexAncestorSchema,
  epicIndexArtifactSchema,
  epicIndexLocalObjectRefSchema,
  epicIndexPositionSchema,
  type EpicIndexPosition,
  refineAncestorChainSpellsPaths,
  refineStrictlyAscending,
} from "@traycer/protocol/host/epic/index-subscribe";

/** Paths one `epic.index.resolvePaths` request may name. */
export const EPIC_INDEX_MAX_PATHS_PER_REQUEST = 200;
/** Hits one `epic.index.searchTitles` page may hold. */
export const EPIC_INDEX_MAX_SEARCH_HITS = 50;
/** The longest `epic.index.searchTitles` query, in UTF-16 code units. */
export const EPIC_INDEX_MAX_SEARCH_QUERY_LENGTH = 200;
/**
 * The longest opaque value a serving computer mints for the app to hand back
 * unchanged, in UTF-16 code units: a search cursor, a subtree token, an
 * body subscription's identity guard. Each is the server's own encoding;
 * this bounds what the app stores and echoes.
 */
export const EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH = 512;

const epicArtifactKindSchema = getRecordSchema(
  commonRecordRegistry,
  "epic-artifact-kind",
  "latest",
);

/**
 * Why a question has no answer now:
 *
 * - `notOpen` - this serving computer holds no open `epic.index.subscribe`
 *   for this caller on the task. The app opens the index lane, then asks
 *   again.
 * - `loading` - the caller's lane is open, and the serving computer does not
 *   hold the task's whole index as confirmed yet. The app asks again once the
 *   latest `standing` on its lane says the index is confirmed, which may
 *   already be so when this answer arrives.
 *
 * For `canExportSelection`, these reasons describe the held publication
 * instead of the caller's lane. See
 * {@link epicIndexCanExportSelectionResponseSchema}.
 */
export const epicIndexUnavailableReasonSchema = lazySchema(() =>
  z.enum(["notOpen", "loading"]),
);
export type EpicIndexUnavailableReason = z.infer<
  typeof epicIndexUnavailableReasonSchema
>;

const unavailableSchema = lazySchema(() =>
  z.object({
    kind: z.literal("unavailable"),
    reason: epicIndexUnavailableReasonSchema,
  }),
);

/** A set of artifact kinds, strictly ascending so one set has one spelling. */
const kindSetSchema = lazySchema(() =>
  z.array(epicArtifactKindSchema).superRefine(refineStrictlyAscending),
);

// ─── epic.index.resolvePaths ────────────────────────────────────────────────

/**
 * Paths relative to the task's artifact root, as the artifacts' own files sit
 * there. An artifact's TREE PATH is each ancestor's and its own `relativePath`,
 * or `folderName` where it has none, joined by `/`; a file-layout entry's
 * `relativePath` names its file. Each path once per request.
 *
 * A path names an artifact by the first of these that applies:
 *
 * 1. Exact: the artifact whose tree path it is, and the HTML or canvas
 *    artifact one of whose head files sits at it. A folder-layout artifact's
 *    head files sit under its tree path; a file-layout artifact's sit in the
 *    directory of its file: its parent's tree path joined with the folder
 *    part of its own `relativePath`.
 * 2. Bundle: the deepest folder-layout HTML or canvas artifact whose tree path
 *    it is under, with or without a head file there.
 * 3. Markdown file: `<tree path>/index.md` names the folder-layout markdown
 *    artifact at that tree path, and `<folderName>.md` beside it names a
 *    file-layout markdown artifact that has no `relativePath`.
 *
 * Two different artifacts named at the same step make the path `ambiguous`,
 * and no later step answers for it.
 */
export const epicIndexResolvePathsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    paths: z
      .array(artifactManifestPathSchema)
      .min(1)
      .max(EPIC_INDEX_MAX_PATHS_PER_REQUEST)
      .superRefine(refineStrictlyAscending),
  }),
);
export type EpicIndexResolvePathsRequest = z.infer<
  typeof epicIndexResolvePathsRequestSchema
>;

/**
 * The content object stored at exactly the path, with its coverage, as a
 * pin's content is stated (`index-subscribe.ts`, "Rows are index metadata"):
 *
 * - `confirmed` - from content coverage the serving computer holds as
 *   confirmed: a file artifact's object at its tree path, or the head file
 *   at the path; `null` where there is none (a markdown artifact, a
 *   folder-layout HTML or canvas root, a path in a bundle with no head file
 *   there). An HTML or canvas head as a whole is read by pinning the
 *   artifact at the `content` grade.
 * - `local` - from content this serving computer holds in its own current
 *   view, without a claim that Traycer cloud has it: the object a
 *   `confirmed` answer would carry there, or `null` where there is none,
 *   each object with its own `status`. It may be content acknowledged
 *   before and read while offline or during an unrelated write; it says
 *   neither that an upload is pending nor that the bytes are on the
 *   computer. Only a computer serving the task itself answers it; Traycer
 *   cloud never does.
 * - `unavailable` - the path's artifact is established but the coverage of
 *   its content is neither confirmed nor local. It is never "not found".
 *   Where a head held neither as confirmed nor as `local` could change which
 *   artifact the path names, the whole path is `unconfirmed` instead
 *   ({@link epicIndexResolvedPathSchema}).
 *
 * Descriptive only: `epic.readArtifactObject` still decides every read.
 */
export const epicIndexPathObjectSchema = lazySchema(() =>
  z.discriminatedUnion("coverage", [
    z.object({
      coverage: z.literal("confirmed"),
      object: artifactObjectRefSchema.nullable(),
    }),
    z.object({
      coverage: z.literal("local"),
      object: epicIndexLocalObjectRefSchema.nullable(),
    }),
    z.object({ coverage: z.literal("unavailable") }),
  ]),
);
export type EpicIndexPathObject = z.infer<typeof epicIndexPathObjectSchema>;

function isMarkdownKind(kind: string): boolean {
  return (
    kind === "spec" ||
    kind === "ticket" ||
    kind === "story" ||
    kind === "review"
  );
}

function refineMarkdownHasNoObject(
  resolved: {
    readonly artifactKind: string;
    readonly object:
      | { readonly coverage: "confirmed"; readonly object: unknown }
      | { readonly coverage: "local"; readonly object: unknown }
      | { readonly coverage: "unavailable" };
  },
  ctx: z.RefinementCtx,
): void {
  if (!isMarkdownKind(resolved.artifactKind)) return;
  if (
    resolved.object.coverage === "confirmed" &&
    resolved.object.object === null
  )
    return;
  ctx.addIssue({
    code: "custom",
    path: ["object"],
    message: "A markdown artifact has no object at a path.",
  });
}

/** An object read through a local naming is no more than local. */
function refineLocalNamingHasNoConfirmedObject(
  resolved: {
    readonly artifactKind: string;
    readonly naming: "confirmed" | "local";
    readonly object: {
      readonly coverage: "confirmed" | "local" | "unavailable";
    };
  },
  ctx: z.RefinementCtx,
): void {
  if (resolved.naming !== "local" || resolved.object.coverage !== "confirmed")
    return;
  if (isMarkdownKind(resolved.artifactKind)) return;
  ctx.addIssue({
    code: "custom",
    path: ["object"],
    message: "A path named from local heads has no confirmed object.",
  });
}

/**
 * What one path names, by the steps on the request. The artifact's identity
 * (`artifactId`, its kind and title) is answered from the index; `object`
 * follows its own coverage. A path two artifacts claim at one step is
 * `ambiguous` and resolves to neither, never to the first one found.
 *
 * Step 1 reads head files. A head the serving computer does not hold as
 * confirmed may place a file at the path when its artifact is HTML or canvas
 * and the path is under its tree path (folder layout) or under the directory
 * of its file (file layout). The answer stands with `naming: "confirmed"` only
 * when every such artifact is the one the path names whether or not its
 * head places a file there; then its `object` is not `confirmed`.
 *
 * Where it does not stand, a computer serving the task itself reads the
 * path again with each head it holds as `local` taken as it reads there,
 * and only `unavailable` heads open. When that names one artifact by the
 * same rule, the answer is that artifact with `naming: "local"`, and its
 * `object`, unless it is a markdown artifact's, is `local` or
 * `unavailable`.
 *
 * Where neither stands, the path is `unconfirmed`: a head not held may add a
 * claim that changes the answer, and the app asks again later. `notFound`
 * and `ambiguous` are stated only from confirmed coverage, never from
 * `local` heads, and `unconfirmed` is never read as `notFound`.
 *
 * A markdown artifact (`spec`, `ticket`, `story`, `review`) has no object at
 * any path: its `object` is always `confirmed` with `null`.
 */
export const epicIndexResolvedPathSchema = lazySchema(() =>
  z.discriminatedUnion("result", [
    z
      .object({
        result: z.literal("artifact"),
        artifactId: z.string().min(1),
        artifactKind: epicArtifactKindSchema,
        title: z.string(),
        /**
         * `confirmed`: named from confirmed coverage alone, as the steps say.
         * `local`: named only once the heads this serving computer holds as
         * `local` are read as they are there, with only `unavailable` heads
         * still able to place a file at the path. Traycer cloud names only
         * `confirmed`.
         */
        naming: z.enum(["confirmed", "local"]),
        object: epicIndexPathObjectSchema,
      })
      .superRefine(refineMarkdownHasNoObject)
      .superRefine(refineLocalNamingHasNoConfirmedObject),
    z.object({ result: z.literal("ambiguous") }),
    z.object({ result: z.literal("unconfirmed") }),
    z.object({ result: z.literal("notFound") }),
  ]),
);
export type EpicIndexResolvedPath = z.infer<typeof epicIndexResolvedPathSchema>;

/** One entry per requested path, in request order. */
export const epicIndexResolvePathsResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("answer"),
      paths: z
        .array(
          z.object({
            path: artifactManifestPathSchema,
            resolved: epicIndexResolvedPathSchema,
          }),
        )
        .min(1)
        .max(EPIC_INDEX_MAX_PATHS_PER_REQUEST),
    }),
    unavailableSchema,
  ]),
);
export type EpicIndexResolvePathsResponse = z.infer<
  typeof epicIndexResolvePathsResponseSchema
>;

// ─── epic.index.searchTitles ────────────────────────────────────────────────

/**
 * An artifact's activity: the record order of its last confirmed change,
 * never a wall clock, as a decimal string with no leading zeros (the record
 * order can exceed the integers a JSON number carries exactly in JavaScript).
 * Two compare by `compareEpicIndexActivity` (`index-order.ts`). The serving
 * computer ranks search hits by it; it does not travel on the wire.
 */
export type EpicIndexActivity = string;

/**
 * Artifacts of `kinds` (empty: every kind) whose title contains `query`.
 *
 * Matching and order are fixed so every serving computer gives the same page:
 * the query and each title are normalized to NFC and lower-cased with
 * `toLowerCase()`; a title matches when it contains the query (an empty query
 * matches every title). Titles that start with the query come first, then the
 * other matches; within each group, higher activity
 * ({@link EpicIndexActivity}) first, an artifact with no confirmed change yet
 * last, then artifact id ascending.
 *
 * `cursor` is `null` for the first page, else the previous page's
 * `nextCursor`, under the same query and kinds.
 */
export const epicIndexSearchTitlesRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    query: z.string().max(EPIC_INDEX_MAX_SEARCH_QUERY_LENGTH),
    kinds: kindSetSchema,
    limit: z.number().int().min(1).max(EPIC_INDEX_MAX_SEARCH_HITS),
    cursor: z
      .string()
      .min(1)
      .max(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH)
      .nullable(),
  }),
);
export type EpicIndexSearchTitlesRequest = z.infer<
  typeof epicIndexSearchTitlesRequestSchema
>;

/**
 * One page. Each hit's `ancestors` is the chain a pin of that artifact would
 * answer with at the same moment ({@link epicIndexAncestorSchema}).
 * `nextCursor` is `null` on the last page. A cursor the serving computer can
 * no longer continue (another computer, a reload) answers `cursorExpired`,
 * and the app starts again from the first page.
 */
export const epicIndexSearchTitlesResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("answer"),
      hits: z
        .array(
          z
            .object({
              artifact: epicIndexArtifactSchema,
              ancestors: z.array(epicIndexAncestorSchema),
            })
            .superRefine(refineAncestorChainSpellsPaths),
        )
        .max(EPIC_INDEX_MAX_SEARCH_HITS),
      nextCursor: z
        .string()
        .min(1)
        .max(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH)
        .nullable(),
    }),
    z.object({ kind: z.literal("cursorExpired") }),
    unavailableSchema,
  ]),
);
export type EpicIndexSearchTitlesResponse = z.infer<
  typeof epicIndexSearchTitlesResponseSchema
>;

// ─── A selection ────────────────────────────────────────────────────────────

/** Positions one selection may name: the request bound over the shortest position, `{"kind":"root"}` and a separator. */
export const EPIC_INDEX_MAX_SELECTION_POSITIONS =
  EPIC_INDEX_PIN_FRAME_TARGET_BYTES / 16;
/** Ids one of a selection's two pick lists may name: the request bound over the shortest id, `"x"` and a separator. */
export const EPIC_INDEX_MAX_SELECTION_PICKS =
  EPIC_INDEX_PIN_FRAME_TARGET_BYTES / 4;

/**
 * Where a position sorts in a selection, so one set of positions has one
 * spelling: its kind, then its artifact id or its parent and path, each its
 * own JSON value, compared by UTF-16 code unit.
 */
export function epicIndexSelectionPositionKey(
  position: EpicIndexPosition,
): string {
  switch (position.kind) {
    case "root":
      return JSON.stringify(["root"]);
    case "artifact":
      return JSON.stringify(["artifact", position.artifactId]);
    case "folder":
      return JSON.stringify([
        "folder",
        position.parent.kind === "root" ? null : position.parent.artifactId,
        position.path,
      ]);
  }
}

function refineDisjointPicks(
  selection: {
    readonly include: readonly string[];
    readonly exclude: readonly string[];
  },
  ctx: z.RefinementCtx,
): void {
  const excluded = new Set(selection.exclude);
  selection.include.forEach((artifactId, index) => {
    if (!excluded.has(artifactId)) return;
    ctx.addIssue({
      code: "custom",
      path: ["include", index],
      message: "An id is picked in or out, never both.",
    });
  });
}

// The selection is also used inside the export stream's object-shaped open
// request. Reject unknown keys throughout it so its JSON size check includes
// every supplied field without changing the lane's position parser.
const epicIndexSelectionPositionSchema = lazySchema(() => {
  const [root, artifact, folder] = epicIndexPositionSchema.options;
  const strictRoot = root.strict();
  const strictArtifact = artifact.strict();
  return z.discriminatedUnion("kind", [
    strictRoot,
    strictArtifact,
    folder.strict().extend({
      parent: z.discriminatedUnion("kind", [strictRoot, strictArtifact]),
    }),
  ]);
});

/**
 * What a person selected in the artifact tree, named without its rows, so a
 * selection of any size costs the request its own size.
 *
 * - `positions` are levels (`index-subscribe.ts`) the person selected whole:
 *   the task root, an artifact, or a folder under either. A selection names
 *   no sort, so no write and no re-sort invalidates it.
 * - The SELECTED ROWS are the artifact rows of the levels at `positions`,
 *   less `exclude`, plus `include`. A level's artifact rows are the live
 *   artifacts whose effective parent is the position's artifact (or the
 *   root) and that sit at that position, not in a folder below it: exactly
 *   the artifact rows the level lists. A folder row is never selected.
 * - A row that joins a selected level before it is resolved is selected, and
 *   one that leaves is omitted. The person confirms the returned subtrees.
 *   A delete checks the fields, lifetimes and subtree membership its token binds.
 * - An `include` id that is not live is answered `notLive`. An `exclude` id
 *   that is not live, or is in no selected level, changes nothing. A position
 *   that no longer exists resolves to nothing; it is not an error.
 * - Chats are not in a selection: the app holds a task's chats whole.
 *
 * `positions` are in one canonical order with no repeats; `include` and
 * `exclude` are each in ascending id order (`index-order.ts`'s id tie, by
 * UTF-16 code unit) with no repeats, and the two share no id. A whole request
 * that carries a selection encodes to at most
 * {@link EPIC_INDEX_PIN_FRAME_TARGET_BYTES} as UTF-8 JSON. Each list's cap is that bound over
 * its shortest item, so the byte bound binds first.
 */
export const epicIndexSelectionSchema = lazySchema(() =>
  z
    .strictObject({
      positions: z
        .array(epicIndexSelectionPositionSchema)
        .max(EPIC_INDEX_MAX_SELECTION_POSITIONS)
        .superRefine((positions, ctx) => {
          refineStrictlyAscending(
            positions.map(epicIndexSelectionPositionKey),
            ctx,
          );
        }),
      include: z
        .array(z.string().min(1))
        .max(EPIC_INDEX_MAX_SELECTION_PICKS)
        .superRefine(refineStrictlyAscending),
      exclude: z
        .array(z.string().min(1))
        .max(EPIC_INDEX_MAX_SELECTION_PICKS)
        .superRefine(refineStrictlyAscending),
    })
    .superRefine(refineDisjointPicks),
);
export type EpicIndexSelection = z.infer<typeof epicIndexSelectionSchema>;

const utf8 = new TextEncoder();

/** Bounds a selection message by its complete UTF-8 JSON encoding. */
export function refineEncodedWithinFrameTarget(
  value: unknown,
  ctx: z.RefinementCtx,
): void {
  let encoded: string | undefined;
  try {
    encoded = JSON.stringify(value);
  } catch {
    ctx.addIssue({
      code: "custom",
      message: "The message must encode as JSON.",
    });
    return;
  }
  if (
    encoded !== undefined &&
    encoded.length <= EPIC_INDEX_PIN_FRAME_TARGET_BYTES &&
    utf8.encode(encoded).length <= EPIC_INDEX_PIN_FRAME_TARGET_BYTES
  ) {
    return;
  }
  ctx.addIssue({
    code: "custom",
    message: "The encoded message exceeds the frame target.",
  });
}

function withEncodedFrameTarget<Schema extends z.ZodType>(schema: Schema) {
  return z.preprocess((value, ctx) => {
    refineEncodedWithinFrameTarget(value, ctx);
    return value;
  }, schema);
}

// ─── epic.index.summarizeSubtrees ───────────────────────────────────────────

/**
 * Entries one page may hold, `subtrees` and `notLive` together: the frame
 * target divided by 32. A subtree entry is at least 50 bytes, so pages
 * of subtrees reach the byte bound before they reach the entry cap.
 */
export const EPIC_INDEX_MAX_SUMMARY_PAGE_ENTRIES =
  EPIC_INDEX_PIN_FRAME_TARGET_BYTES / 32;

/**
 * `cursor` is `null` for the first page, then the previous page's
 * `nextCursor` under the same selection. The full request is measured before
 * parsing can drop unknown fields.
 *
 * To accept a gesture, the app sizes both its complete summary request and
 * its complete selection export open request with the actual task id. The
 * summary check reserves the largest JSON string the cursor permits: 512
 * UTF-16 units can use six bytes each when escaped, plus the two quotes.
 * The export check uses `includeNested: false`, the longer spelling.
 */
export const epicIndexSummarizeSubtreesRequestSchema = lazySchema(() =>
  withEncodedFrameTarget(
    z.object({
      epicId: z.string().min(1),
      selection: epicIndexSelectionSchema,
      cursor: z
        .string()
        .min(1)
        .max(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH)
        .nullable(),
    }),
  ),
);
export type EpicIndexSummarizeSubtreesRequest = z.infer<
  typeof epicIndexSummarizeSubtreesRequestSchema
>;

/**
 * What one outermost selected subtree was when it was summarized, for the
 * delete to check (`index-delete.ts`). Opaque: the app never reads, builds or
 * changes one, and hands it back as it came. It grants nothing; the delete
 * still checks the caller's right to delete.
 *
 * The contract fixes what a token means; its digest and encoding are the
 * serving computer's own. A peer serving checked delete issues a token
 * naming the task, the selected artifact, the serving backend (a computer,
 * or Traycer cloud) and the HISTORY the view was
 * read at: the canonical task, its source or conversion history, the
 * namespace it was received into and its restore epoch, as of the serving
 * computer's last confirmed read. For the selected artifact and each live
 * descendant it binds:
 *
 * - What the records store that places it: its id, kind, `createdAt` and
 *   `parentId`, the selected artifact's own `parentId` included. A field a
 *   record does not store is bound as absent, distinct from `null` and from
 *   every value, never as a default a reader supplies. A record the index
 *   reads as malformed is not a live row, so it is in no subtree and no token.
 * - Evidence of its current lifetime, which changes whenever its id is
 *   created anew and whenever it is restored after a delete, and stays the
 *   same through everything else, rebuilds of the serving computer's own
 *   index included. Stored fields alone do not prove which lifetime is there.
 *
 * A token stops matching exactly when an artifact joins or leaves the subtree,
 * a bound field or a member's lifetime changes, or the history changes; a
 * conversion of the task's records changes its history, and so does a
 * compaction of its source history: the writer holds a compacted history as a
 * new one, so every token minted before it stops matching. Nothing else ends
 * one: a write outside the subtree, a title, status or body edit inside it and
 * a rebuild of the serving computer's own index leave it matching. A token
 * minted by one serving computer is honoured by another only where both hold
 * an identical history and encoding.
 *
 * A peer without checked delete returns a marked fields-only token.
 * Counts still come from the complete confirmed index. The client sends
 * this token with no write, and every checked writer rejects it.
 *
 * A checked token is evidence for the delete's check, which the writer makes again in
 * the write, and never proof that the history it names is still current: a
 * confirmed view can trail a reset of its source, and a token read from it
 * then answers `changed`.
 */
export const epicIndexSubtreeTokenSchema = lazySchema(() =>
  z.string().min(1).max(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH),
);
export type EpicIndexSubtreeToken = z.infer<typeof epicIndexSubtreeTokenSchema>;

const epicIndexSummarizedSubtreeSchema = lazySchema(() =>
  z.object({
    artifactId: z.string().min(1),
    subtreeToken: epicIndexSubtreeTokenSchema,
    /**
     * The selected rows in this subtree, its root included: the weight a
     * delete of it stands for in "Deleted X of Y selected".
     */
    selected: z.number().int().positive(),
  }),
);

function refineSummaryPage(
  page: {
    readonly subtrees: readonly {
      readonly artifactId: string;
      readonly selected: number;
    }[];
    readonly notLive: readonly string[];
    readonly selectedByKind: Readonly<Record<string, number>>;
    readonly descendantsByKind: Readonly<Record<string, number>>;
  },
  ctx: z.RefinementCtx,
): void {
  if (
    page.subtrees.length + page.notLive.length >
    EPIC_INDEX_MAX_SUMMARY_PAGE_ENTRIES
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["subtrees"],
      message: "A page holds no more entries than its cap.",
    });
  }
  const subtreeTotal = page.subtrees.reduce(
    (sum, subtree) => sum + subtree.selected,
    0,
  );
  const selectedByKindTotal = Object.values(page.selectedByKind).reduce(
    (sum, count) => sum + count,
    0,
  );
  if (
    !Number.isSafeInteger(subtreeTotal) ||
    subtreeTotal !== selectedByKindTotal
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["selectedByKind"],
      message: "Selected counts must agree with the subtree weights.",
    });
  }
  if (
    page.subtrees.length === 0 &&
    Object.values(page.descendantsByKind).some((count) => count !== 0)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["descendantsByKind"],
      message: "A page without subtrees has no descendants.",
    });
  }
  const notLive = new Set(page.notLive);
  page.subtrees.forEach((subtree, index) => {
    if (!notLive.has(subtree.artifactId)) return;
    ctx.addIssue({
      code: "custom",
      path: ["subtrees", index, "artifactId"],
      message: "An id is live or not live, not both.",
    });
  });
}

/**
 * One page of what a selection reaches, walked in ascending id order
 * (`index-order.ts`'s id tie). The walk's candidates are the selected rows
 * and the `include` ids; each is one of:
 *
 * - outermost and live (no selected row on its effective-parent chain): a
 *   `subtrees` entry, with its token and its `selected` count;
 * - an `include` id that is not live: in `notLive`;
 * - selected, live and under another selected row: in no list; its
 *   outermost subtree counts it.
 *
 * Deleting an outermost subtree deletes every selected row within it, so the
 * app sends one delete per `subtrees` entry. It sends a token only when it
 * uses the checked delete (`index-delete.ts`).
 *
 * The counts cover this page's subtrees: `selectedByKind` their selected
 * rows, `descendantsByKind` every other live descendant, each kind present.
 * The app sums the pages; Σ `selected` is how many rows the selection names.
 * Chats are not counted: the app holds them whole.
 *
 * A page:
 *
 * - is read at one published revision, so its counts and tokens agree. A
 *   serving computer whose view moves while it reads a page reads the page
 *   again, or answers `unavailable` (`loading`), and the app asks again with
 *   the same cursor. Nothing holds a revision across pages, so a total over
 *   pages is not one moment's: a row that joins the selection after the
 *   first page may be on no page, whatever its id, and so may a row that
 *   becomes outermost because its selected ancestor left; a row that moves
 *   from one page's subtree into a later page's is counted on both, and the
 *   earlier subtree's checked delete answers `changed`. An unchecked
 *   delete applies to the subtree the writer finds under that id.
 * - encodes, whole, to at most {@link EPIC_INDEX_PIN_FRAME_TARGET_BYTES}, and
 *   may be underfilled (the serving computer bounds a page's work too) or
 *   empty with a non-null cursor (a run of nested rows): the cursor records
 *   the last id walked, not the last one returned.
 * - Ends before a required entry that would overflow the current page. The
 *   next page starts at that entry. If the entry alone cannot fit in a
 *   complete answer with its counts, token where applicable and actual
 *   `nextCursor` (null on the last page), the server answers
 *   `unavailable` (`entryTooLarge`). This applies to a subtree or a
 *   `notLive` id. The server never advances past an unreported entry.
 *   Work limits can shorten a page and cannot cause this refusal.
 *
 * An `entryTooLarge` answer ends this pass with no cursor or partial results.
 * The app discards the pass's counts and tokens, leaves Delete disabled,
 * and shows no counts line. It makes no automatic retry.
 *
 * `nextCursor` is `null` on the last page. It is opaque and signed: it binds
 * the canonical selection, this method, the caller, the task, the serving
 * backend and its history (as a token does) and the last id walked, holding
 * that id as `searchTitles`' cursor does (a prefix and a digest), since ids
 * have no length cap. It does not bind the index revision. The caller is
 * authorized again on every page. A cursor with the signed wire shape that
 * the serving process cannot verify or continue answers `cursorExpired`.
 * This includes a cursor from before a restart, one sent with another
 * selection, or an otherwise valid cursor whose history or last id can no
 * longer be resolved. The app starts again from the first page. Only a
 * cursor malformed on the wire is refused with `E_INVALID_ARGUMENT`.
 *
 * A token is minted only from a whole, confirmed view. While the index is
 * first loading, being restored or replaced, or without authority, a page is
 * `unavailable` (`loading`).
 */
export const epicIndexSummarizeSubtreesResponseSchema = lazySchema(() =>
  withEncodedFrameTarget(
    z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("answer"),
          subtrees: z
            .array(epicIndexSummarizedSubtreeSchema)
            .max(EPIC_INDEX_MAX_SUMMARY_PAGE_ENTRIES)
            .superRefine((subtrees, ctx) => {
              refineStrictlyAscending(
                subtrees.map((subtree) => subtree.artifactId),
                ctx,
              );
            }),
          notLive: z
            .array(z.string().min(1))
            .max(EPIC_INDEX_MAX_SUMMARY_PAGE_ENTRIES)
            .superRefine(refineStrictlyAscending),
          selectedByKind: z.record(
            epicArtifactKindSchema,
            z.number().int().nonnegative(),
          ),
          descendantsByKind: z.record(
            epicArtifactKindSchema,
            z.number().int().nonnegative(),
          ),
          nextCursor: z
            .string()
            .min(1)
            .max(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH)
            .nullable(),
        })
        .superRefine(refineSummaryPage),
      z.object({ kind: z.literal("cursorExpired") }),
      unavailableSchema.strict().extend({
        reason: z.union([
          epicIndexUnavailableReasonSchema,
          z.literal("entryTooLarge"),
        ]),
      }),
    ]),
  ),
);
export type EpicIndexSummarizeSubtreesResponse = z.infer<
  typeof epicIndexSummarizeSubtreesResponseSchema
>;

// ─── epic.index.canExportSelection ─────────────────────────────────────────

export const epicIndexCanExportSelectionRequestSchema = lazySchema(() =>
  withEncodedFrameTarget(
    z.object({
      epicId: z.string().min(1),
      selection: epicIndexSelectionSchema,
    }),
  ),
);
export type EpicIndexCanExportSelectionRequest = z.infer<
  typeof epicIndexCanExportSelectionRequestSchema
>;

/**
 * Whether at least two distinct live Markdown artifacts (spec, ticket, story,
 * review) are directly selected at one confirmed publication. Count artifact
 * rows at the selected positions, remove excluded ids, then add included ids,
 * counting each id once. A selected parent and a directly selected child both
 * count. The read can stop at two.
 *
 * Authorize each request independently for the addressed task. Access denial
 * stays an RPC error. This question can answer without a live index
 * subscription for the caller. Use only a complete publication the addressed
 * peer already holds for the matching principal, task home, canonical task,
 * history, and current authority. Keep private changes out of other callers'
 * answers. The request does not open, seed, load, or rebuild a task or borrow
 * authority from a subscription.
 *
 * Before delivering an answer, recheck the original request's access and
 * require the same authority and exact confirmed publication used for the
 * read. For an authorized caller, return `notOpen` when the peer holds no
 * matching source at lookup. Return `loading` when that source has no usable
 * confirmed publication, or if confirmation is lost or the authority or
 * publication changes before delivery. A confirmed negative is `answer` with
 * `eligible: false`.
 */
export const epicIndexCanExportSelectionResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("answer"),
      eligible: z.boolean(),
    }),
    unavailableSchema,
  ]),
);
export type EpicIndexCanExportSelectionResponse = z.infer<
  typeof epicIndexCanExportSelectionResponseSchema
>;

// ─── epic.index.firstOpenable ───────────────────────────────────────────────

/**
 * The first live artifact whose kind is in `kinds`, in tree order: depth
 * first from the roots, each artifact before its children, siblings by
 * `createdAt` ascending and then id ascending. Tree order follows effective
 * parents alone (`index-subscribe.ts`); folder rows are presentation and do
 * not take part. Chats are not in this walk; the app holds them whole and
 * places them itself.
 */
export const epicIndexFirstOpenableRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    kinds: kindSetSchema.min(1),
  }),
);
export type EpicIndexFirstOpenableRequest = z.infer<
  typeof epicIndexFirstOpenableRequestSchema
>;

/** `artifact` is `null` when the task holds none of those kinds. */
export const epicIndexFirstOpenableResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("answer"),
      artifact: epicIndexArtifactSchema.nullable(),
    }),
    unavailableSchema,
  ]),
);
export type EpicIndexFirstOpenableResponse = z.infer<
  typeof epicIndexFirstOpenableResponseSchema
>;
