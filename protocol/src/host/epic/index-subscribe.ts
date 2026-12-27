/**
 * `epic.index.subscribe@1.0` - a task's artifact index, served by COVERAGE.
 *
 * The app never holds a task's whole index. It tells the serving computer what
 * it is showing - levels of the tree, each read by row range, and single
 * artifacts it shows outside any level - and the serving computer keeps
 * exactly that live. The host and Traycer cloud hold the whole index and answer
 * from it; nothing here makes either of them read the task a second time.
 *
 * Coverage-shaped like `workspace.subscribeFileList`, not log-shaped like
 * `epic.state.subscribe`: what the server sends depends on what the client says
 * it is looking at, and there is no delta replay. A reconnect re-declares
 * coverage and is answered with fresh content or `rangeUnchanged`.
 *
 * ## Pairing with `epic.state.subscribe@2`
 *
 * A client negotiates `epic.state.subscribe@2` only with a peer that serves
 * this lane, `epic.status.subscribe@1.4`, and the four index questions
 * (`resolvePaths`, `searchTitles`, `summarizeSubtrees` and `firstOpenable`).
 * Checked delete and export plans are separately negotiated methods. A peer
 * advertises each only when it serves that method. With a peer that cannot
 * serve the indexed pair, the client stays on `epic.state.subscribe@1`,
 * which still carries the whole index. The manifest is only the upper bound:
 * this lane serves a task
 * only when the status lane's answer for the task selects `state2Index1`
 * (`artifact-pair.ts`). An open that arrives before the selection is decided
 * waits for it, and an authorized open for a task whose selection names the
 * other pair ends with `PAIR_NOT_SELECTED`. There is no mixed mode within a
 * task.
 *
 * ## Levels
 *
 * A LEVEL is the ordered children of one position under one sort
 * ({@link epicIndexLevelKeySchema}). A position is the task root, an
 * artifact, or a plain folder under either. Folder rows are derived by the
 * serving computer from `relativePath`; they are never stored and carry no
 * artifact id.
 *
 * The client watches a level under a handle of its own choosing (`levelId`)
 * with up to {@link EPIC_INDEX_MAX_RANGES_PER_LEVEL} row ranges, by offset
 * under the level's order. Each range is answered with `range`: the level's
 * `revision`, its `total`, its `folders` (how many of its rows are folder
 * rows, which come first) and the rows. A range read REPLACES what the client
 * held for that range. There are no per-row add or remove events inside a
 * level. When anything in a covered level changes - a row added, removed,
 * re-sorted, or changed, its `childCount` included - the server sends
 * `levelsChanged` with the level's new revision, total and folders, and the
 * client re-reads the ranges it wants by watching again.
 *
 * Ordering inside a level, every sort mode:
 *
 * - Folder rows come first. They order by name (the collation below), and the
 *   sort direction applies to them only when the sort field is `name`; ties
 *   break by full path. A folder's place therefore does not depend on what
 *   happens inside it, so a burst of writes in a folder never moves its row.
 *   A change under a folder that changes the folder row's `childCount` gives
 *   the level holding that row a new revision without moving the row.
 * - Artifact rows follow, by the sort field: `updated` reads `updatedAt`,
 *   `created` reads `createdAt`, `name` reads `title`. The direction flips
 *   the field; ties break by artifact id ascending in both directions.
 * - Name order (folder names and titles) is one fixed collation, so the host,
 *   Traycer cloud and any test agree on offsets: normalize both strings to
 *   NFC, compare their `toLowerCase()` forms by UTF-16 code unit (JavaScript's
 *   `<` on strings), then the NFC forms by code unit. No locale is consulted.
 *
 * A folder row is listed wherever any live artifact sits under it.
 * `childCount` counts a row's children, following effective parents, so a
 * chevron needs no child read. A level whose position no longer exists
 * reads as empty: it is not how a deletion is stated.
 *
 * ## Rows are index metadata
 *
 * A level row carries what the task's index publishes about an artifact and
 * nothing about its content: no head, no object reference, no markdown body
 * marker. Content references ride only the `live` answer of a pin held at the
 * `content` grade, as `confirmed`, `local` or `unavailable`: the server
 * answers `confirmed` only from content coverage it holds as confirmed at the
 * same view as the row, `local` only from a computer's own current view
 * (`epicIndexContentSchema`), and never sends a placeholder or a made-up
 * head. A reference describes content and authorises nothing:
 * `epic.readArtifactObject` still decides every read.
 *
 * ## Pins
 *
 * A PIN is one artifact id the client shows outside any level: an open tile, a
 * tab, a chat card or chip. A still-covered pin sent under confirmed standing
 * gets one of `live` (the row with its ancestor chain), `deleted` (the marker),
 * `unknownId`, or `held`. The answer carries the ask's authority epoch and a
 * generation at or above the ask's. A new ask, including one made after
 * standing returns, gets an answer even when it matches the last one sent.
 *
 * The server answers again whenever any part of the answer changes, including
 * an ancestor's title or `relativePath`. A `held` answer gives way to a
 * definite answer as soon as the server can give one. A reader that already
 * drew a row keeps it when the server sends `held`.
 *
 * A pin has a GRADE. `row` is what a tab title, a chat card, a chip or the
 * comments panel needs. `content` adds the content references an open tile,
 * an inline page or canvas, or a file viewer needs; a chat with 200 artifact
 * cards should not pull 200 manifests. A `live` answer carries `content` only
 * for a pin held at the `content` grade; at the `row` grade the member is
 * absent, which says nothing about content and is not `unavailable`. A
 * content change answers again only the pins held at the `content` grade.
 * Pinning a pinned id under a newer generation sets its grade to the one
 * named. The client reference-counts its holders and sends the grade that
 * covers them all (`content` while any holder wants content); the wire holds
 * each id once, at one grade.
 *
 * The server splits pin answers across `pins` frames so a frame stays under
 * {@link EPIC_INDEX_PIN_FRAME_TARGET_BYTES} serialised and never carries more
 * than {@link EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME} answers. One answer is
 * never split, so a single `content` answer can exceed the target alone. Its
 * size is bounded by that artifact's head and ancestor chain, which
 * `epic.state.subscribe@1` already sends whole. The transport carries one
 * logical message of up to `MAX_MUX_MESSAGE_BYTES` in chunks, but each
 * serving computer also bounds what it queues and reserves per stream, so a
 * large answer can meet back-pressure or not fit at all; how a serving
 * computer reports an answer it cannot send is its own resolver's to state.
 *
 * ## Absence proves nothing
 *
 * A row missing from a range or a newer level revision, an uncovered level,
 * or a source still loading never establishes deletion. Only a published
 * marker supports a pin's `deleted` answer, and only a confirmed whole index
 * supports `unknownId`. A bare `held` says the server examined the pin but
 * cannot give a definite answer yet. It carries no row, chain or marker and
 * gives no evidence about the artifact's identity, existence or deletion.
 *
 * A lease's first `standing` follows the computer's first attempt to read
 * its own copy, unless the computer already knows that copy cannot confirm
 * the index. The client may end its initial wait at an unconfirmed standing.
 *
 * ## Delivery order
 *
 * A revision is an opaque token compared for equality only; it cannot say
 * which of two is newer, so order comes from the stream:
 *
 * - For one covered level or pin, the server publishes one state at a time,
 *   drops a computation that a newer change has made obsolete before sending
 *   it, and sends frames in the order of the states they describe.
 * - Every coverage frame the client sends (`watch`, `unwatch`, `pin`,
 *   `unpin`) carries a `generation`, strictly increasing over the connection.
 *   Every `range`, `rangeUnchanged`, `levelsChanged` and `pins` frame carries
 *   the generation of the latest coverage frame the server had processed
 *   when it produced it; a `refused` frame carries the generation its target
 *   states.
 * - The client remembers, per handle (`levelId` or pinned id), the generation
 *   of the coverage frame that last changed it. It drops a server frame for
 *   that handle with a lower generation, and otherwise applies the last frame
 *   received. Generation orders coverage changes; stream order orders the
 *   updates within one. The server never sends a frame for a level or pin
 *   that is not covered when it sends it.
 * - A new revision for a level makes every range the client holds for that
 *   handle at an older revision stale.
 *
 * The server mints revisions so that two equal tokens name the same content
 * for the same authority epoch, source incarnation, caller and level key. It
 * never answers `rangeUnchanged` across a change of any of them - a
 * re-authorization, a switch of serving computer or a stale source always
 * gets fresh content.
 *
 * `rangeUnchanged` answers one declared range of the `watch` that last set the
 * handle, and the coverage generation scopes it as it scopes every frame: an
 * answer to an older watch of the handle has a lower generation and is
 * dropped. It says the rows the client declared for exactly that `start` and
 * `count`, read at `heldRevision` under the same level key, are the level's
 * rows there now.
 * The client declares a held revision only for rows it received for that
 * key, `start` and `count` and has kept whole since. It may keep them across
 * an unwatch or a reconnect and declare them under a new watch: under the
 * scope above, equal revisions prove equal content, so a new coverage
 * lifetime needs no other proof of continuity.
 *
 * ## Budgets
 *
 * Budgets are per connection and aggregate: covered levels, held ranges in
 * total, ranges per level, rows per range and pins (the `EPIC_INDEX_MAX_*`
 * constants below). A request that would exceed one is refused whole with
 * `refused` naming the budget, and is never trimmed. A connection, here and
 * throughout, is one subscription to this lane: two subscriptions, on one
 * stream client or not, each hold their own coverage and budgets.
 *
 * A coverage frame (`watch`, `unwatch`, `pin`, `unpin`) is the unit of
 * refusal, and the only thing the lane refuses. The refusal names it by its
 * generation:
 *
 * - Refused for a budget, it applies nothing it asked for
 *   and leaves every handle it names uncovered - each `levelId` of a `watch`,
 *   each id of a `pin`, one it would have replaced or re-graded included - so
 *   the client never has to guess which coverage survived. Coverage it does
 *   not name is untouched, and its generation is the latest the server has
 *   taken. The client covers those handles again, under a newer generation,
 *   if it still wants them.
 * - Refused because its generation is not above the latest the server has
 *   taken (`generationNotIncreasing`), it changes nothing: coverage and that
 *   latest generation stay as they were. It is a client defect, and the
 *   client's own record of its coverage no longer matches the server's.
 *
 * Each coverage frame has only the reasons that can apply to it
 * ({@link epicIndexRefusalReasonSchema}).
 *
 * ## Authority
 *
 * The lane shares `epic.state.subscribe`'s source and open-view authority and
 * carries the same `authorityEpoch`. `standing` is the first frame. A
 * `standing` with a new epoch voids everything the client holds from the lane;
 * the server follows with fresh content for every covered range, a fresh
 * answer for every pin and a `deletionsChanged`.
 *
 * Server frames:
 *
 * - `standing`         - the authority epoch and whether the index is held as
 *                        confirmed. First, and again on any change of either.
 * - `deletionsChanged` - the task's set of deleted artifacts changed: sent once
 *                        after the first `standing`, then on every change to
 *                        it, a restore, a purge and a change to a marker
 *                        included. It carries no rows and proves nothing about
 *                        any one id: it is only the cue to read the paged
 *                        Deleted list (`epic.deletedArtifacts.list`) again, and
 *                        the client discards any page of it still in flight.
 * - `range`            - one held range's content at a revision.
 * - `rangeUnchanged`   - the content the client declared for a range is current.
 * - `levelsChanged`    - covered levels moved to new revisions.
 * - `pins`             - answers for pinned ids.
 * - `located`          - the answer to one `locate`.
 * - `refused`          - a coverage frame refused, with the reason.
 * - `pong`             - heartbeat response.
 *
 * Client frames:
 *
 * - `watch`       - declare or replace levels and their ranges; answered per range.
 * - `unwatch`     - drop levels.
 * - `pin`/`unpin` - start or stop pinning ids; `pin` names each id's grade.
 *                   Pinning a pinned id answers it again.
 * - `locate`      - where an artifact is under a sort. Asked here,
 *                   not as a unary call, because the offsets must be
 *                   comparable with the revisions this connection reads.
 * - `ping`        - heartbeat.
 *
 * ## Degrade story
 *
 * New method, off the released floor. A peer that does not advertise it serves
 * the artifact rows on `epic.state.subscribe@1` instead.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { getRecordSchema } from "@traycer/protocol/framework/versioned-record";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import {
  epicLaneEpochFrameFields,
  epicLaneTextFrameFields,
} from "@traycer/protocol/host/epic/lane-cursor";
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

// ─── Budgets ────────────────────────────────────────────────────────────────
//
// Provisional numbers. The host ticket measures a 24,000-row level and sets
// them; the names and the refusal are the contract.

/** Levels one connection may cover at once. */
export const EPIC_INDEX_MAX_LEVELS = 64;
/** Ranges one connection may hold across all its levels. */
export const EPIC_INDEX_MAX_RANGES = 128;
/** Ranges one level may hold. */
export const EPIC_INDEX_MAX_RANGES_PER_LEVEL = 4;
/** Rows one range may ask for. */
export const EPIC_INDEX_MAX_ROWS_PER_RANGE = 200;
/** Ids one connection may pin at once. */
export const EPIC_INDEX_MAX_PINS = 1024;
/** Answers one `pins` frame may carry, whatever their size. */
export const EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME = 128;
/**
 * The serialised size the server keeps a `pins` frame under, splitting
 * answers across frames; only a single answer larger than this exceeds it.
 */
export const EPIC_INDEX_PIN_FRAME_TARGET_BYTES = 256 * 1024;

/** Which budget a refusal names. */
export const epicIndexBudgetSchema = lazySchema(() =>
  z.enum(["levels", "ranges", "rangesPerLevel", "rowsPerRange", "pins"]),
);
export type EpicIndexBudget = z.infer<typeof epicIndexBudgetSchema>;

// ─── Scalars ────────────────────────────────────────────────────────────────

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

/** A level's revision: see "Delivery order" above. */
export const epicIndexRevisionSchema = lazySchema(() =>
  z.string().min(1).max(256),
);
export type EpicIndexRevision = z.infer<typeof epicIndexRevisionSchema>;

/** A coverage generation: see "Delivery order" above. */
export const epicIndexGenerationSchema = lazySchema(() =>
  z.number().int().positive(),
);

/** The client's handle for a watched level, unique among its covered levels. */
export const epicIndexLevelIdSchema = lazySchema(() =>
  z.string().min(1).max(64),
);

const artifactIdSchema = lazySchema(() => z.string().min(1));
const countSchema = lazySchema(() => z.number().int().nonnegative());

// ─── Level keys ─────────────────────────────────────────────────────────────

/** What a folder sits under: the task root or an artifact. */
export const epicIndexFolderParentSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("root") }),
    z.object({ kind: z.literal("artifact"), artifactId: artifactIdSchema }),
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
    z.object({ kind: z.literal("artifact"), artifactId: artifactIdSchema }),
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
  id: artifactIdSchema,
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
  id: artifactIdSchema,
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
      childCount: countSchema,
    }),
    z
      .object({
        row: z.literal("folder"),
        path: artifactManifestPathSchema,
        name: z.string().min(1),
        childCount: countSchema,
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
      id: artifactIdSchema,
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
 * Content references with their coverage:
 *
 * - `confirmed` - from content coverage the server holds as confirmed at
 *   the same view as the row.
 * - `local` - from content this serving computer holds in its own current
 *   view, without a claim that Traycer cloud has it: real references, never
 *   a synthetic or placeholder head. It may be content acknowledged before
 *   and read while offline or during an unrelated write; it says neither
 *   that an upload is pending nor that the bytes are on the computer. Only a
 *   computer serving the task itself answers it; Traycer cloud never does.
 * - `unavailable` - otherwise. It says nothing about whether content exists.
 *
 * The server answers a content pin again whenever its coverage changes, in
 * either direction: content acknowledged, a write starting, a rollback, a
 * replacement, authority lost.
 *
 * The app shows `local` content as it shows `confirmed`, through the same
 * authorised object read: an object of `unknown` status is read like any
 * other, and a head with no `capturedAt` shows no time; neither is an error.
 * A reference does not promise the bytes: a read that finds them missing
 * shows that, and never takes the artifact for deleted. A byte reply for a
 * pin answer since replaced is dropped. `local` references are dropped when
 * the serving computer or the authority epoch changes, and are never proof of
 * absence or leave to write.
 */
export const epicIndexContentSchema = lazySchema(() =>
  z.discriminatedUnion("coverage", [
    z.object({
      coverage: z.literal("confirmed"),
      refs: epicIndexContentRefsSchema,
    }),
    z.object({
      coverage: z.literal("local"),
      refs: epicIndexLocalContentRefsSchema,
    }),
    z.object({ coverage: z.literal("unavailable") }),
  ]),
);
export type EpicIndexContent = z.infer<typeof epicIndexContentSchema>;

/**
 * A pinned artifact's row: the level row's fields (`childCount` counts the
 * same children a level row's does), plus its ancestor chain, which serves
 * breadcrumbs, relative links, reveal and tab context without reading levels.
 */
export const epicIndexPinnedRowSchema = lazySchema(() =>
  z
    .object({
      artifact: epicIndexArtifactSchema,
      childCount: countSchema,
      ancestors: z.array(epicIndexAncestorSchema),
    })
    .superRefine(refineAncestorChainSpellsPaths),
);
export type EpicIndexPinnedRow = z.infer<typeof epicIndexPinnedRowSchema>;

/** Which content references each artifact kind has. */
function contentRefsOfKind(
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

function refineContentMatchesKind(
  answer: {
    readonly row: {
      readonly artifact: { readonly kind: EpicIndexArtifact["kind"] };
    };
    readonly content?:
      | {
          readonly coverage: "confirmed" | "local";
          readonly refs: { readonly refs: EpicIndexContentRefs["refs"] };
        }
      | { readonly coverage: "unavailable" }
      | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (answer.content === undefined || answer.content.coverage === "unavailable")
    return;
  if (answer.content.refs.refs === contentRefsOfKind(answer.row.artifact.kind))
    return;
  ctx.addIssue({
    code: "custom",
    path: ["content"],
    message: "Content references are the kind the artifact has.",
  });
}

/** What a pin holds: the row, or the row and its content references. */
export const epicIndexPinGradeSchema = lazySchema(() =>
  z.enum(["row", "content"]),
);
export type EpicIndexPinGrade = z.infer<typeof epicIndexPinGradeSchema>;

/**
 * Exactly one of four answers for a pinned id. `content` is present on a
 * `live` answer exactly when the pin is held at the `content` grade.
 */
export const epicIndexPinAnswerSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z
      .object({
        state: z.literal("live"),
        row: epicIndexPinnedRowSchema,
        content: epicIndexContentSchema.optional(),
      })
      .superRefine(refineContentMatchesKind),
    z.object({
      state: z.literal("deleted"),
      marker: epicIndexDeletedArtifactSchema,
    }),
    z.object({ state: z.literal("unknownId") }),
    z.strictObject({ state: z.literal("held") }),
  ]),
);
export type EpicIndexPinAnswer = z.infer<typeof epicIndexPinAnswerSchema>;

function refineAnswerFitsItsPin(
  entry: {
    readonly artifactId: string;
    readonly grade: EpicIndexPinGrade;
    readonly answer:
      | {
          readonly state: "live";
          readonly row: { readonly artifact: { readonly id: string } };
          readonly content?: unknown;
        }
      | { readonly state: "deleted"; readonly marker: { readonly id: string } }
      | { readonly state: "unknownId" | "held" };
  },
  ctx: z.RefinementCtx,
): void {
  const answer = entry.answer;
  const carried =
    answer.state === "live"
      ? answer.row.artifact.id
      : answer.state === "deleted"
        ? answer.marker.id
        : entry.artifactId;
  if (carried !== entry.artifactId) {
    ctx.addIssue({
      code: "custom",
      path: ["artifactId"],
      message: "A pin answer must carry the artifact it answers for.",
    });
  }
  if (
    answer.state === "live" &&
    (answer.content !== undefined) !== (entry.grade === "content")
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["answer", "content"],
      message:
        "A live answer carries content exactly when the pin is held at the content grade.",
    });
  }
}

/** One pinned id's answer, at the grade the pin is held at. */
export const epicIndexPinEntrySchema = lazySchema(() =>
  z
    .object({
      artifactId: artifactIdSchema,
      grade: epicIndexPinGradeSchema,
      answer: epicIndexPinAnswerSchema,
    })
    .superRefine(refineAnswerFitsItsPin),
);

// ─── Open request ───────────────────────────────────────────────────────────

export const epicIndexSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
  }),
);
export type EpicIndexSubscribeOpenRequestV10 = z.infer<
  typeof epicIndexSubscribeOpenRequestSchemaV10
>;

// ─── Server frames ──────────────────────────────────────────────────────────

/** What a refusal is about: one coverage frame, by its generation; see "Budgets" above. */
export const epicIndexRefusalTargetSchema = lazySchema(() =>
  z.object({
    target: z.literal("coverage"),
    frame: z.enum(["watch", "unwatch", "pin", "unpin"]),
    generation: epicIndexGenerationSchema,
  }),
);

/**
 * Why a coverage frame was refused. Each frame has only these reasons:
 *
 * - `watch` - `budget` (`levels`, `ranges`, `rangesPerLevel`, `rowsPerRange`),
 *   `generationNotIncreasing`.
 * - `pin` - `budget` (`pins`), `generationNotIncreasing`.
 * - `unwatch` or `unpin` - `generationNotIncreasing`.
 */
export const epicIndexRefusalReasonSchema = lazySchema(() =>
  z.discriminatedUnion("reason", [
    z.object({ reason: z.literal("budget"), budget: epicIndexBudgetSchema }),
    // A coverage frame whose generation did not rise.
    z.object({ reason: z.literal("generationNotIncreasing") }),
  ]),
);

type EpicIndexRefusalTarget = z.infer<typeof epicIndexRefusalTargetSchema>;
type EpicIndexRefusalReason = z.infer<typeof epicIndexRefusalReasonSchema>;

function refusalFits(
  target: EpicIndexRefusalTarget,
  reason: EpicIndexRefusalReason,
): boolean {
  switch (reason.reason) {
    case "budget":
      return target.frame === "pin"
        ? reason.budget === "pins"
        : target.frame === "watch" && reason.budget !== "pins";
    case "generationNotIncreasing":
      return true;
  }
}

function refineRefusalFitsItsTarget(
  frame: {
    readonly refusal: EpicIndexRefusalTarget;
    readonly reason: EpicIndexRefusalReason;
  },
  ctx: z.RefinementCtx,
): void {
  if (refusalFits(frame.refusal, frame.reason)) return;
  ctx.addIssue({
    code: "custom",
    path: ["reason"],
    message: "A refusal's reason is one its target can have.",
  });
}

/** One step of a `located` answer, outermost level first. */
export const epicIndexLocatedStepSchema = lazySchema(() =>
  z
    .object({
      position: epicIndexPositionSchema,
      // The offset, in this level, of the row that leads to the artifact (an
      // ancestor, a folder, or the artifact itself in the last step).
      offset: countSchema,
      total: countSchema,
      revision: epicIndexRevisionSchema,
    })
    .superRefine((step, ctx) => {
      if (step.offset < step.total) return;
      ctx.addIssue({
        code: "custom",
        path: ["offset"],
        message: "An offset lies inside its level.",
      });
    }),
);

/**
 * Offsets are hints at the stated revisions: a level can move before the
 * client reads it, so the client confirms the row is in the range it read and
 * asks again if it is not.
 */
export const epicIndexLocatedAnswerSchema = lazySchema(() =>
  z.discriminatedUnion("result", [
    z.object({
      result: z.literal("found"),
      steps: z.array(epicIndexLocatedStepSchema).min(1),
    }),
    z.object({ result: z.literal("deleted") }),
    z.object({ result: z.literal("unknownId") }),
  ]),
);
export type EpicIndexLocatedAnswer = z.infer<
  typeof epicIndexLocatedAnswerSchema
>;

/** A level's folder rows are some of its rows. */
function refineFoldersWithinTotal(
  level: { readonly total: number; readonly folders: number },
  ctx: z.RefinementCtx,
): void {
  if (level.folders <= level.total) return;
  ctx.addIssue({
    code: "custom",
    path: ["folders"],
    message: "A level's folder rows are no more than its total.",
  });
}

const epicIndexServerFrameFields = {
  ...epicLaneEpochFrameFields,
  ...epicLaneTextFrameFields,
} as const;

export const epicIndexSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    /**
     * Sent first on every subscription, and again within it whenever what it
     * states changes. Two obligations on the client:
     *
     * - A `standing` re-sent within one subscription is not a new
     *   subscription: the server still holds the coverage it held, so the
     *   client takes what the frame states and does not replay that
     *   coverage. Replaying all of it follows the first `standing` of a
     *   subscription only.
     * - The client tells its readers `indexConfirmed`, so a reader waits on
     *   it rather than reading an unanswered pin as slow, and asks a question
     *   answered `unavailable` `loading` again once the latest `standing` it
     *   holds says `true`, which may already be so when the answer arrives.
     */
    z.object({
      kind: z.literal("standing"),
      ...epicIndexServerFrameFields,
      /**
       * Whether the serving computer holds the task's whole index as
       * confirmed: until it does, no pin is answered `unknownId` and every
       * `epic.index.*` question from this lane's caller answers `unavailable`
       * `loading`. To confirm, the peer needs a fresh authorized complete
       * copy and a matching projection at the current authority and source.
       * A peer serving checked delete also needs the history and lifetime
       * evidence its subtree tokens bind for every live artifact. A peer
       * serving only unchecked delete can confirm without that evidence.
       *
       * Re-sent on any change. When history continuity is uncertain, the
       * peer withdraws confirmation and confirms again only after fetching
       * a fresh whole copy and applying its matching projection. A history
       * replacement retires the old logical subscription. Retained client
       * rows cannot authorize reads or writes while confirmation is absent.
       */
      indexConfirmed: z.boolean(),
    }),
    z.object({
      kind: z.literal("deletionsChanged"),
      ...epicIndexServerFrameFields,
      revision: epicIndexRevisionSchema,
    }),
    z
      .object({
        kind: z.literal("range"),
        ...epicIndexServerFrameFields,
        generation: epicIndexGenerationSchema,
        levelId: epicIndexLevelIdSchema,
        revision: epicIndexRevisionSchema,
        total: countSchema,
        folders: countSchema,
        start: countSchema,
        rows: z
          .array(epicIndexLevelRowSchema)
          .max(EPIC_INDEX_MAX_ROWS_PER_RANGE),
      })
      .superRefine((frame, ctx) => {
        refineFoldersWithinTotal(frame, ctx);
        if (
          frame.start + frame.rows.length >
          Math.max(frame.total, frame.start)
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["rows"],
            message: "A range holds no row past the level's total.",
          });
        }
        frame.rows.forEach((row, index) => {
          if ((row.row === "folder") === frame.start + index < frame.folders)
            return;
          ctx.addIssue({
            code: "custom",
            path: ["rows", index],
            message:
              "Folder rows are exactly the level's first `folders` rows.",
          });
        });
      }),
    z.object({
      kind: z.literal("rangeUnchanged"),
      ...epicIndexServerFrameFields,
      generation: epicIndexGenerationSchema,
      levelId: epicIndexLevelIdSchema,
      revision: epicIndexRevisionSchema,
      start: countSchema,
    }),
    z.object({
      kind: z.literal("levelsChanged"),
      ...epicIndexServerFrameFields,
      generation: epicIndexGenerationSchema,
      levels: z
        .array(
          z
            .object({
              levelId: epicIndexLevelIdSchema,
              revision: epicIndexRevisionSchema,
              total: countSchema,
              folders: countSchema,
            })
            .superRefine(refineFoldersWithinTotal),
        )
        .min(1)
        .max(EPIC_INDEX_MAX_LEVELS),
    }),
    z.object({
      kind: z.literal("pins"),
      ...epicIndexServerFrameFields,
      generation: epicIndexGenerationSchema,
      answers: z
        .array(epicIndexPinEntrySchema)
        .min(1)
        .max(EPIC_INDEX_MAX_PIN_ANSWERS_PER_FRAME),
    }),
    z.object({
      kind: z.literal("located"),
      ...epicIndexServerFrameFields,
      requestId: z.string().min(1),
      answer: epicIndexLocatedAnswerSchema,
    }),
    z
      .object({
        kind: z.literal("refused"),
        ...epicIndexServerFrameFields,
        refusal: epicIndexRefusalTargetSchema,
        reason: epicIndexRefusalReasonSchema,
      })
      .superRefine(refineRefusalFitsItsTarget),
    z.object({
      kind: z.literal("pong"),
      // No epoch: heartbeats are answered before a resolver is selected.
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type EpicIndexSubscribeServerFrameV10 = z.infer<
  typeof epicIndexSubscribeServerFrameSchemaV10
>;

// ─── Client frames ──────────────────────────────────────────────────────────

/**
 * One range to hold. `heldRevision` is the revision of the content the client
 * already holds for exactly this `start` and `count`, or `null`; the server
 * answers `rangeUnchanged` only when it equals the revision it would serve.
 */
export const epicIndexRangeRequestSchema = lazySchema(() =>
  z.object({
    start: countSchema,
    count: z.number().int().positive(),
    heldRevision: epicIndexRevisionSchema.nullable(),
  }),
);
export type EpicIndexRangeRequest = z.infer<typeof epicIndexRangeRequestSchema>;

function refineRangesAscendingAndDisjoint(
  ranges: readonly { readonly start: number; readonly count: number }[],
  ctx: z.RefinementCtx,
): void {
  for (let index = 1; index < ranges.length; index += 1) {
    const previous = ranges[index - 1];
    if (previous.start + previous.count <= ranges[index].start) continue;
    ctx.addIssue({
      code: "custom",
      path: [index],
      message: "A level's ranges are ascending and do not overlap.",
    });
    return;
  }
}

/** A level to cover, replacing what the client covered under that `levelId`. */
export const epicIndexWatchedLevelSchema = lazySchema(() =>
  z.object({
    levelId: epicIndexLevelIdSchema,
    key: epicIndexLevelKeySchema,
    ranges: z
      .array(epicIndexRangeRequestSchema)
      .min(1)
      .superRefine(refineRangesAscendingAndDisjoint),
  }),
);
export type EpicIndexWatchedLevel = z.infer<typeof epicIndexWatchedLevelSchema>;

function refineUnique(values: readonly string[], ctx: z.RefinementCtx): void {
  if (new Set(values).size === values.length) return;
  ctx.addIssue({
    code: "custom",
    message: "A frame names each id once.",
  });
}

export const epicIndexSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("watch"),
        ...epicLaneTextFrameFields,
        generation: epicIndexGenerationSchema,
        levels: z.array(epicIndexWatchedLevelSchema).min(1),
      })
      .superRefine((frame, ctx) =>
        refineUnique(
          frame.levels.map((level) => level.levelId),
          ctx,
        ),
      ),
    z.object({
      kind: z.literal("unwatch"),
      ...epicLaneTextFrameFields,
      generation: epicIndexGenerationSchema,
      levelIds: z
        .array(epicIndexLevelIdSchema)
        .min(1)
        .superRefine(refineUnique),
    }),
    z.object({
      kind: z.literal("pin"),
      ...epicLaneTextFrameFields,
      generation: epicIndexGenerationSchema,
      pins: z
        .array(
          z.object({
            artifactId: artifactIdSchema,
            grade: epicIndexPinGradeSchema,
          }),
        )
        .min(1)
        .superRefine((pins, ctx) =>
          refineUnique(
            pins.map((pin) => pin.artifactId),
            ctx,
          ),
        ),
    }),
    z.object({
      kind: z.literal("unpin"),
      ...epicLaneTextFrameFields,
      generation: epicIndexGenerationSchema,
      artifactIds: z.array(artifactIdSchema).min(1).superRefine(refineUnique),
    }),
    z.object({
      kind: z.literal("locate"),
      ...epicLaneTextFrameFields,
      // The client's own id; `located` echoes it. A later `locate` supersedes
      // an earlier one for whatever the client asked it for.
      requestId: z.string().min(1).max(64),
      artifactId: artifactIdSchema,
      sort: epicIndexSortSchema,
    }),
    z.object({
      kind: z.literal("ping"),
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type EpicIndexSubscribeClientFrameV10 = z.infer<
  typeof epicIndexSubscribeClientFrameSchemaV10
>;

export const epicIndexSubscribeV10 = defineStreamRpcContract({
  method: "epic.index.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: epicIndexSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicIndexSubscribeServerFrameSchemaV10,
  clientFrameSchema: epicIndexSubscribeClientFrameSchemaV10,
});
