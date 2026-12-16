/**
 * The questions the app asks about a task's artifact index instead of scanning
 * it: unary, task-scoped, each capped or paged.
 *
 * - `epic.index.resolvePaths`     - paths to artifacts and their content objects, in a batch.
 * - `epic.index.searchTitles`     - artifacts by title, optionally by kind, paged.
 * - `epic.index.summarizeSubtrees` - what deleting or exporting a selection reaches,
 *                                    with a token per subtree for the delete.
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
 * cloud. Every response is a union with `unavailable`: the serving computer
 * cannot answer from the task's whole index held as confirmed (it holds no
 * open lane for the caller, or the index is in a first load, a reload, or
 * waiting on a source). Absence in a partial index proves nothing, so it
 * answers nothing rather than a partial answer, and says which of two cases
 * it is ({@link epicIndexUnavailableReasonSchema}).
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
  epicIndexAncestorSchema,
  epicIndexArtifactSchema,
  epicIndexLocalObjectRefSchema,
  refineStrictlyAscending,
} from "@traycer/protocol/host/epic/index-subscribe";

/** Paths one `epic.index.resolvePaths` request may name. */
export const EPIC_INDEX_MAX_PATHS_PER_REQUEST = 200;
/** Hits one `epic.index.searchTitles` page may hold. */
export const EPIC_INDEX_MAX_SEARCH_HITS = 50;
/** The longest `epic.index.searchTitles` query, in UTF-16 code units. */
export const EPIC_INDEX_MAX_SEARCH_QUERY_LENGTH = 200;
/** Artifacts one `epic.index.summarizeSubtrees` request may select. */
export const EPIC_INDEX_MAX_SUMMARY_ARTIFACTS = 500;
/**
 * The longest opaque value a serving computer mints for the app to hand back
 * unchanged, in UTF-16 code units: a search cursor, a subtree token, an
 * export's identity guard. Each is the server's own encoding; this bounds
 * what the app stores and echoes.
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
 * One page. `nextCursor` is `null` on the last page. A cursor the serving
 * computer can no longer continue (another computer, a reload) answers
 * `cursorExpired`, and the app starts again from the first page.
 */
export const epicIndexSearchTitlesResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("answer"),
      hits: z
        .array(
          z.object({
            artifact: epicIndexArtifactSchema,
            ancestors: z.array(epicIndexAncestorSchema),
          }),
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

// ─── epic.index.summarizeSubtrees ───────────────────────────────────────────

/**
 * A selection of artifacts: one row for a row's own menu, several for a bulk
 * action. Each id once.
 */
export const epicIndexSummarizeSubtreesRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactIds: z
      .array(z.string().min(1))
      .min(1)
      .max(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS)
      .superRefine(refineStrictlyAscending),
  }),
);
export type EpicIndexSummarizeSubtreesRequest = z.infer<
  typeof epicIndexSummarizeSubtreesRequestSchema
>;

/**
 * What one selected artifact's subtree was when it was summarized, for the
 * delete to check (`index-delete.ts`). Opaque: the app never reads, builds or
 * changes one, and hands it back as it came. It grants nothing; the delete
 * still checks the caller's right to delete.
 *
 * The contract fixes what a token means; its digest and encoding are the
 * serving computer's own. A token names the task, the selected artifact, the
 * serving backend (a computer, or Traycer cloud) and the HISTORY the view was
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
 * A token is evidence for the delete's check, which the writer makes again in
 * the write, and never proof that the history it names is still current: a
 * confirmed view can trail a reset of its source, and a token read from it
 * then answers `changed`.
 */
export const epicIndexSubtreeTokenSchema = lazySchema(() =>
  z.string().min(1).max(EPIC_INDEX_MAX_OPAQUE_VALUE_LENGTH),
);
export type EpicIndexSubtreeToken = z.infer<typeof epicIndexSubtreeTokenSchema>;

const epicIndexSelectedSubtreeSchema = lazySchema(() =>
  z.object({
    artifactId: z.string().min(1),
    within: z.string().min(1).nullable(),
    subtreeToken: epicIndexSubtreeTokenSchema,
  }),
);

function refineSelectionSplit(
  answer: {
    readonly notLive: readonly string[];
    readonly subtrees: readonly {
      readonly artifactId: string;
      readonly within: string | null;
    }[];
  },
  ctx: z.RefinementCtx,
): void {
  const selected = answer.notLive.length + answer.subtrees.length;
  if (selected < 1 || selected > EPIC_INDEX_MAX_SUMMARY_ARTIFACTS) {
    ctx.addIssue({
      code: "custom",
      path: ["subtrees"],
      message: "The two lists hold the 1 to 500 ids a request selects.",
    });
  }
  const notLive = new Set(answer.notLive);
  const outermost = new Set<string>();
  for (const subtree of answer.subtrees) {
    if (subtree.within === null) outermost.add(subtree.artifactId);
  }
  answer.subtrees.forEach((subtree, index) => {
    if (notLive.has(subtree.artifactId)) {
      ctx.addIssue({
        code: "custom",
        path: ["subtrees", index, "artifactId"],
        message: "A selected id is either live or not live.",
      });
    }
    if (subtree.within !== null && !outermost.has(subtree.within)) {
      ctx.addIssue({
        code: "custom",
        path: ["subtrees", index, "within"],
        message: "`within` names a listed subtree that is within none.",
      });
    }
  });
}

/**
 * What the selection reaches BEYOND itself, and a token for each selected
 * subtree, all read at one confirmed view.
 *
 * `descendantsByKind` counts every live descendant of every selected artifact
 * once by kind, the selected artifacts not counted (a selected child is a row
 * the person already named). Every kind is present. A delete answers its own
 * count, which leaves out only its own root, so an artifact selected under
 * another selected one is counted by that delete and not here.
 *
 * `subtrees` and `notLive` split the selection between them: each selected id
 * is in exactly one, and each list is in ascending id order. The schema holds
 * the split to the request's size; the app, which holds both, checks that
 * together they are exactly the ids it asked about. `notLive` lists
 * the selected ids that are not live artifacts, which add nothing to the
 * counts. `subtrees` holds each live one with its token and `within`: the
 * outermost selected artifact above it, or `null` where no selected artifact
 * is above it. Deleting a subtree whose `within` is `null` deletes every
 * subtree within it, so the app sends a delete for those alone.
 *
 * A token is minted only from a whole, confirmed view, never from a default
 * standing in for a field. A confirmed view already holds what a token binds
 * (`indexConfirmed`, `index-subscribe.ts`). While the index is first loading,
 * being restored or replaced, or without authority, the whole answer is
 * `unavailable` (`loading`), which the app waits out. A view
 * that holds both root-owned and records entries binds both sources and is
 * summarized like any other; the delete is where such a subtree can be
 * `withheld`.
 *
 * Chats are not counted: a chat is never a descendant of an artifact for a
 * delete (deleting an artifact removes artifacts alone), and the app holds a
 * task's chats whole, so it counts them itself.
 */
export const epicIndexSummarizeSubtreesResponseSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("answer"),
        descendantsByKind: z.record(
          epicArtifactKindSchema,
          z.number().int().nonnegative(),
        ),
        notLive: z
          .array(z.string().min(1))
          .max(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS)
          .superRefine(refineStrictlyAscending),
        subtrees: z
          .array(epicIndexSelectedSubtreeSchema)
          .max(EPIC_INDEX_MAX_SUMMARY_ARTIFACTS)
          .superRefine((subtrees, ctx) => {
            refineStrictlyAscending(
              subtrees.map((subtree) => subtree.artifactId),
              ctx,
            );
          }),
      })
      .superRefine(refineSelectionSplit),
    unavailableSchema,
  ]),
);
export type EpicIndexSummarizeSubtreesResponse = z.infer<
  typeof epicIndexSummarizeSubtreesResponseSchema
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
