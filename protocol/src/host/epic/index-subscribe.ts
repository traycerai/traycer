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
 * A client negotiates `epic.state.subscribe@2` only with a peer that also
 * serves this lane, the four `epic.index.*` questions, the checked delete
 * (`epic.index.deleteSubtree`) and the export plan
 * (`epic.index.exportSelection`); with any other peer it stays on
 * `epic.state.subscribe@1`, which still carries the whole index. There is no
 * mixed mode.
 *
 * ## Levels
 *
 * A LEVEL is the ordered children of one position under one sort and one
 * filter ({@link epicIndexLevelKeySchema}). A position is the task root, an
 * artifact, or a plain folder under either. Folder rows are derived by the
 * serving computer from `relativePath`; they are never stored and carry no
 * artifact id.
 *
 * The client watches a level under a handle of its own choosing (`levelId`)
 * with up to {@link EPIC_INDEX_MAX_RANGES_PER_LEVEL} row ranges, by offset
 * under the level's order. Each range is answered with `range`: the level's
 * `revision`, its `total`, and the rows. A range read REPLACES what the client
 * held for that range. There are no per-row add or remove events inside a
 * level. When anything in a covered level changes - a row added, removed,
 * re-sorted, or changed, its `childCount` or its `unread` - the server sends
 * `levelsChanged` with the level's new revision and total, and the client
 * re-reads the ranges it wants by watching again.
 *
 * Ordering inside a level, every sort mode:
 *
 * - Folder rows come first. They order by name (the collation below), and the
 *   sort direction applies to them only when the sort field is `name`; ties
 *   break by full path. A folder's place therefore does not depend on what
 *   happens inside it, so a burst of writes in a folder never moves its row.
 *   A change under a folder still changes that folder row's `childCount` and
 *   `unread` and its ancestors', whatever the sort, and such an aggregate
 *   change gives the level holding the folder row a new revision without
 *   moving the row.
 * - Artifact rows follow, by the sort field: `updated` reads `updatedAt`,
 *   `created` reads `createdAt`, `name` reads `title`. The direction flips
 *   the field; ties break by artifact id ascending in both directions.
 * - Name order (folder names and titles) is one fixed collation, so the host,
 *   Traycer cloud and any test agree on offsets: normalize both strings to
 *   NFC, compare their `toLowerCase()` forms by UTF-16 code unit (JavaScript's
 *   `<` on strings), then the NFC forms by code unit. No locale is consulted.
 *
 * Filters: `statuses` and `kinds` are sets (empty means no constraint) and
 * `read` is `all`, `read` or `unread`; facets combine with AND. A status
 * constraint drops every row whose status is null. `unread` matches an
 * artifact whose own `unread` is `self`; `read` matches one whose own `unread`
 * is not. A filtered level lists the matching rows plus every row needed to
 * reach a match below it (an ancestor artifact or a folder), never an
 * unmatched descendant; a folder with nothing matching below it is not
 * listed. `childCount` counts a row's children under the same filter, so a
 * chevron needs no child read. A level whose position no longer exists reads
 * as empty: it is not how a deletion is stated.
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
 * tab, a chat card or chip. Each pin is answered with exactly one of `live`
 * (the row with its ancestor chain), `deleted` (the marker) or `unknownId`,
 * and answered again whenever any part of that answer changes, an ancestor's
 * title included.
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
 * A row missing from a range, a row that a newer level revision no longer
 * lists (a move or a filter does the same), a level the client does not
 * cover, or a source the server is still loading never establishes that an
 * artifact is deleted. Only an authoritative marker does: a pin's `deleted`
 * answer. The server answers `unknownId` only from a whole index it holds as
 * confirmed; until it can, it holds the answer and its `standing` says
 * `indexConfirmed: false`, and "not answered yet" is a state the client waits
 * in.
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
 * for the same authority epoch, source incarnation, caller, level key,
 * read-mark history and connection read marks. It never answers
 * `rangeUnchanged` across a change of any of them - a re-authorization, a
 * switch of serving computer or a stale source always gets fresh content -
 * and never while the read standing is `withheld`.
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
 * stream client or not, each hold their own coverage, budgets and read marks.
 *
 * A coverage frame (`watch`, `unwatch`, `pin`, `unpin`) is the unit of
 * refusal, and the refusal names it by its generation:
 *
 * - Refused for a budget or for read state, it applies nothing it asked for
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
 * Each target has only the reasons that can apply to it
 * ({@link epicIndexRefusalReasonSchema}).
 *
 * Read marks have a budget of their own, kept by the app (see below).
 *
 * ## Read marks
 *
 * Read state stays on the device. The app sends its marks for the task when it
 * opens this lane and a small update when it reads one artifact or marks
 * everything. The serving computer holds them in memory for this connection
 * only: never in a store, a shared snapshot, a cache or a log line. It stamps
 * `unread` on each row from the shared index plus this connection's marks, so
 * one reader's mark never moves another reader's revision.
 *
 * - An artifact's `activity` is opaque. It is ordered within one read-mark
 *   history, comparable with a watermark from that history, derived only from
 *   rows the server holds as confirmed (never from a write not yet answered),
 *   and never a wall-clock time. It may rise on a rewrite that changed no
 *   value; such an artifact reads as unread until it is marked again. It is
 *   `null` on a row with no confirmed activity yet (a creation not yet
 *   answered, a legacy row), in every standing, and the app records no mark
 *   for a `null` activity.
 * - Activity travels as a decimal string with no leading zeros
 *   ({@link epicIndexActivitySchema}): the record order it comes from can
 *   exceed the integers a JSON number carries exactly in JavaScript. Two
 *   values compare by length first (shorter is lower), then by code unit.
 * - A history token names the history activity values belong to: the task
 *   and the stretch of its records history over which they are comparable.
 *   Opaque, compared for equality only. A mark or a watermark from another
 *   history is never applied.
 * - A watermark the server issues is a cut it holds as confirmed and
 *   published, at or above the activity of every confirmed row the lane had
 *   served when it was issued. Rows that change afterwards sit above it and
 *   read as unread. The app's stored watermark is the highest cut it has been
 *   issued for that history: it only rises.
 * - An artifact is `self` unread when its activity is above the watermark and
 *   above its own mark, if it has one. A row is `inside` when it is not `self`
 *   and something in its subtree is `self`, whatever the level's filter.
 * - A change the person made, once answered, can sit above the confirmed cut
 *   and reads as unread until marked. The app marks the artifact it has open
 *   as it changes, which is how a person's own open artifact stays read.
 * - The `standing` frame states which marks are in force, and is re-sent when
 *   that changes. `applied`: the marks the app sent. `issued`: the server set
 *   this watermark - because the app sent no marks, sent marks from another
 *   history, or marked everything. For a history the app does not hold, the
 *   app replaces what it holds for the task with this watermark and no marks;
 *   for the history it holds, it raises its watermark and drops every mark at
 *   or below it, as the server does, so a mark sent while the answer was on
 *   its way survives it.
 * - `withheld` means no marks are in force, for one of two reasons.
 *   `historyNotEstablished`: the serving computer cannot name a stable
 *   history for what it serves (Traycer cloud's index read carries no
 *   portable history today, so it answers this until it can name one).
 *   `cutNotPublished`: it must issue a watermark and holds no published cut
 *   yet. Under `withheld`, every row's `unread` is `none`, a `watch` naming a
 *   level filtered by read state and a read-filtered `locate` are refused
 *   (`readStateUnavailable`), and the app keeps its stored marks untouched.
 *   On a change into `withheld`, the server stops covering every level
 *   filtered by read state and refuses each one (`level`, with the generation
 *   of the watch that set it), gives every other covered level a new revision
 *   so held rows read `none`, and answers every pin again. On a change out of
 *   it, every covered level gets a new revision and every pin is answered
 *   again; the app watches its read-filtered levels again itself.
 * - The app sends `markRead` and `markAllRead` only under a standing that
 *   names a history (`applied` or `issued`), with that history. Under
 *   `withheld` nothing reads unread, so there is nothing to mark; the server
 *   refuses a `markRead` then (`readStateUnavailable`), and one naming
 *   another history (`historyMismatch`). A `markAllRead` gets its answer
 *   instead.
 * - `markAllRead` names a `requestId` of the app's choosing, unique within
 *   the subscription. On a live subscription it is answered exactly once, by
 *   `markAllAnswered` with that id, across a change of authority epoch too,
 *   so the app infers nothing from silence; only a subscription that ends
 *   first leaves it unanswered. The answer carries the authority epoch in
 *   force when it is sent, not the one the request arrived under: one held
 *   across a change of epoch is answered in the new epoch. The answer is one
 *   of:
 *   - `issued` - everything at or below the watermark now in force is read.
 *     When the request moved the watermark, the `standing` `issued` stating
 *     it is sent before the answer, so the answer finds it in force:
 *     `standing` stays the one statement of the watermark.
 *   - `withheld` - read state was withheld when the request arrived, or
 *     became withheld before it could be answered. Nothing is marked.
 *   - `historyMismatch` - it named a history other than the one in force,
 *     when it arrived or by the time it could be answered. Nothing is
 *     marked.
 *
 *   The server holds an `issued` answer until it has a published cut rather
 *   than issue one from an unconfirmed cut.
 * - The app never holds or sends more than {@link EPIC_INDEX_MAX_READ_MARKS}
 *   marks for a task. When recording a mark would exceed it, the app drops
 *   the mark with the lowest activity (ties: lowest artifact id) until it
 *   fits, and the server applies the same rule to the same updates, so both
 *   hold the same set. The only effect is that an artifact read long ago may
 *   read as unread again; nothing unread is ever marked read. An open request
 *   over the budget fails validation: a defect, not a path to rely on.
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
 * - `standing`         - the authority epoch, the read-mark standing and whether
 *                        the index is held as confirmed. First, and again on
 *                        any change of any of them.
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
 * - `markAllAnswered`  - the answer to one `markAllRead`, by its `requestId`.
 * - `refused`          - a request refused, or a level no longer covered, with
 *                        the reason.
 * - `pong`             - heartbeat response.
 *
 * Client frames:
 *
 * - `watch`       - declare or replace levels and their ranges; answered per range.
 * - `unwatch`     - drop levels.
 * - `pin`/`unpin` - start or stop pinning ids; `pin` names each id's grade.
 *                   Pinning a pinned id answers it again.
 * - `locate`      - where an artifact is under a sort and filter. Asked here,
 *                   not as a unary call, because a read filter needs this
 *                   connection's marks and the offsets must be comparable with
 *                   the revisions this connection reads.
 * - `markRead`    - one artifact read at an activity, within the mark budget.
 * - `markAllRead` - everything read; answered by `markAllAnswered`.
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
/**
 * Read marks the app holds and sends for one task; see "Read marks" above.
 * About 87 bytes a mark, so a full open request stays near 175 KB.
 */
export const EPIC_INDEX_MAX_READ_MARKS = 2_000;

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

/**
 * An artifact's activity, or a watermark: a decimal string with no leading
 * zeros. See "Read marks" above for how two compare.
 */
export const epicIndexActivitySchema = lazySchema(() =>
  z.string().regex(/^(?:0|[1-9][0-9]{0,39})$/),
);
export type EpicIndexActivity = z.infer<typeof epicIndexActivitySchema>;

/** A read-mark history token: see "Read marks" above. */
export const epicIndexHistorySchema = lazySchema(() =>
  z.string().min(1).max(256),
);
export type EpicIndexHistory = z.infer<typeof epicIndexHistorySchema>;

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

/** `self`: the artifact itself is unread. `inside`: it is not, something below it is. */
export const epicIndexUnreadSchema = lazySchema(() =>
  z.enum(["self", "inside", "none"]),
);
export type EpicIndexUnread = z.infer<typeof epicIndexUnreadSchema>;

/** A folder is never unread itself. */
export const epicIndexFolderUnreadSchema = lazySchema(() =>
  z.enum(["inside", "none"]),
);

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
 * Raw status codes, so "Done" in the app is the set `[2, 3]` here. See the
 * file comment for how the facets combine.
 */
export const epicIndexFilterSchema = lazySchema(() =>
  z.object({
    statuses: z.array(ticketStatusSchema).superRefine(refineStrictlyAscending),
    kinds: z.array(epicArtifactKindSchema).superRefine(refineStrictlyAscending),
    read: z.enum(["all", "read", "unread"]),
  }),
);
export type EpicIndexFilter = z.infer<typeof epicIndexFilterSchema>;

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
 * A row moves between the root level and a parent's level whenever its
 * effective parent changes, its parent becoming live or no longer live
 * included. Whatever walks the tree follows effective parents: `childCount`, a
 * `locate` chain, and the tree order and subtrees the questions read
 * (`index-questions.ts`).
 */
export const epicIndexLevelKeySchema = lazySchema(() =>
  z.object({
    position: epicIndexPositionSchema,
    sort: epicIndexSortSchema,
    filter: epicIndexFilterSchema,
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
      assignee: z.string(),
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
 * prove a deletion without the placement or the assignee it had, so those
 * are `null` where the deletion does not carry them; the server never invents
 * them.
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
      assignee: z.string().nullable(),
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
 * One row of a level. An artifact row carries its record, `childCount` under
 * the level's filter, `unread` for this connection and its `activity` so the
 * app can record a mark. A folder row carries its path (relative to the
 * level's root or artifact, the token a folder position hands back), its name,
 * `childCount` and `unread`.
 */
export const epicIndexLevelRowSchema = lazySchema(() =>
  z.discriminatedUnion("row", [
    z.object({
      row: z.literal("artifact"),
      artifact: epicIndexArtifactSchema,
      childCount: countSchema,
      unread: epicIndexUnreadSchema,
      activity: epicIndexActivitySchema.nullable(),
    }),
    z
      .object({
        row: z.literal("folder"),
        path: artifactManifestPathSchema,
        name: z.string().min(1),
        childCount: countSchema,
        unread: epicIndexFolderUnreadSchema,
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
 */
export const epicIndexAncestorSchema = lazySchema(() =>
  z.discriminatedUnion("step", [
    z.object({
      step: z.literal("artifact"),
      id: artifactIdSchema,
      kind: epicArtifactKindSchema,
      title: z.string(),
      folderName: z.string(),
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
 * the serving computer or the authority epoch changes, and are never
 * confirmed activity, a watermark, proof of absence or leave to write.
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
 * A pinned artifact's row: the level row's fields with no level filter
 * (`childCount` counts every child), plus its ancestor chain, which serves
 * breadcrumbs, relative links, reveal and tab context without reading levels.
 */
export const epicIndexPinnedRowSchema = lazySchema(() =>
  z.object({
    artifact: epicIndexArtifactSchema,
    childCount: countSchema,
    unread: epicIndexUnreadSchema,
    activity: epicIndexActivitySchema.nullable(),
    ancestors: z.array(epicIndexAncestorSchema),
  }),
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
 * Exactly one of three answers for a pinned id. `content` is present on a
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
      | { readonly state: "unknownId" };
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

// ─── Read marks ─────────────────────────────────────────────────────────────

/** This device read the artifact when its activity was `activity`. */
export const epicIndexReadMarkSchema = lazySchema(() =>
  z.object({
    artifactId: artifactIdSchema,
    activity: epicIndexActivitySchema,
  }),
);
export type EpicIndexReadMark = z.infer<typeof epicIndexReadMarkSchema>;

/**
 * The device's read state for one task: everything at or below `watermark` is
 * read, and each mark records one artifact read above it. A mark at or below
 * the watermark says nothing and is ignored; of two marks for one artifact the
 * higher holds. At most {@link EPIC_INDEX_MAX_READ_MARKS}, by the app's own
 * rule in "Read marks" above.
 */
export const epicIndexReadMarksSchema = lazySchema(() =>
  z.object({
    history: epicIndexHistorySchema,
    watermark: epicIndexActivitySchema,
    marks: z.array(epicIndexReadMarkSchema).max(EPIC_INDEX_MAX_READ_MARKS),
  }),
);
export type EpicIndexReadMarks = z.infer<typeof epicIndexReadMarksSchema>;

/** Which marks this connection reads with: see "Read marks" above. */
export const epicIndexReadStandingSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ state: z.literal("applied"), history: epicIndexHistorySchema }),
    z.object({
      state: z.literal("issued"),
      history: epicIndexHistorySchema,
      watermark: epicIndexActivitySchema,
    }),
    z.object({
      state: z.literal("withheld"),
      reason: z.enum(["historyNotEstablished", "cutNotPublished"]),
    }),
  ]),
);
export type EpicIndexReadStanding = z.infer<typeof epicIndexReadStandingSchema>;

// ─── Open request ───────────────────────────────────────────────────────────

/**
 * `readMarks` is required and nullable: `null` says the device holds no marks
 * for this task, which the server answers by issuing a watermark.
 */
export const epicIndexSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    readMarks: epicIndexReadMarksSchema.nullable(),
  }),
);
export type EpicIndexSubscribeOpenRequestV10 = z.infer<
  typeof epicIndexSubscribeOpenRequestSchemaV10
>;

// ─── Server frames ──────────────────────────────────────────────────────────

/** How a `markAllRead` was answered; see "Read marks". */
export const epicIndexMarkAllOutcomeSchema = lazySchema(() =>
  z.enum(["issued", "withheld", "historyMismatch"]),
);
export type EpicIndexMarkAllOutcome = z.infer<
  typeof epicIndexMarkAllOutcomeSchema
>;

/** What a refusal is about. */
export const epicIndexRefusalTargetSchema = lazySchema(() =>
  z.discriminatedUnion("target", [
    // One coverage frame, by its generation; see "Budgets" above.
    z.object({
      target: z.literal("coverage"),
      frame: z.enum(["watch", "unwatch", "pin", "unpin"]),
      generation: epicIndexGenerationSchema,
    }),
    // A covered level the server stopped covering on a change into
    // `withheld`, with the generation of the watch that set it, so a client
    // that has watched that handle again since drops the refusal.
    z.object({
      target: z.literal("level"),
      levelId: epicIndexLevelIdSchema,
      generation: epicIndexGenerationSchema,
    }),
    z.object({ target: z.literal("locate"), requestId: z.string().min(1) }),
    z.object({ target: z.literal("markRead"), artifactId: artifactIdSchema }),
  ]),
);

/**
 * Why a request was refused. Each target has only these reasons:
 *
 * - `coverage` `watch` - `budget` (`levels`, `ranges`, `rangesPerLevel`,
 *   `rowsPerRange`), `readStateUnavailable`, `generationNotIncreasing`.
 * - `coverage` `pin` - `budget` (`pins`), `generationNotIncreasing`.
 * - `coverage` `unwatch` or `unpin` - `generationNotIncreasing`.
 * - `level` and `locate` - `readStateUnavailable`.
 * - `markRead` - `readStateUnavailable`, `historyMismatch`.
 */
export const epicIndexRefusalReasonSchema = lazySchema(() =>
  z.discriminatedUnion("reason", [
    z.object({ reason: z.literal("budget"), budget: epicIndexBudgetSchema }),
    // The read standing is `withheld`.
    z.object({ reason: z.literal("readStateUnavailable") }),
    // A mark frame named a history other than the connection's.
    z.object({ reason: z.literal("historyMismatch") }),
    // A coverage frame whose generation did not rise.
    z.object({ reason: z.literal("generationNotIncreasing") }),
  ]),
);

type EpicIndexRefusalTarget = z.infer<typeof epicIndexRefusalTargetSchema>;
type EpicIndexRefusalReason = z.infer<typeof epicIndexRefusalReasonSchema>;

function coverageRefusalFits(
  frame: "watch" | "unwatch" | "pin" | "unpin",
  reason: EpicIndexRefusalReason,
): boolean {
  switch (reason.reason) {
    case "budget":
      return frame === "pin"
        ? reason.budget === "pins"
        : frame === "watch" && reason.budget !== "pins";
    case "readStateUnavailable":
      return frame === "watch";
    case "generationNotIncreasing":
      return true;
    case "historyMismatch":
      return false;
  }
}

function refusalFits(
  target: EpicIndexRefusalTarget,
  reason: EpicIndexRefusalReason,
): boolean {
  switch (target.target) {
    case "coverage":
      return coverageRefusalFits(target.frame, reason);
    case "level":
    case "locate":
      return reason.reason === "readStateUnavailable";
    case "markRead":
      return (
        reason.reason === "readStateUnavailable" ||
        reason.reason === "historyMismatch"
      );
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
    // Live, and the filter hides it: a filter that matches it shows it.
    z.object({ result: z.literal("filteredOut") }),
    z.object({ result: z.literal("deleted") }),
    z.object({ result: z.literal("unknownId") }),
  ]),
);
export type EpicIndexLocatedAnswer = z.infer<
  typeof epicIndexLocatedAnswerSchema
>;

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
     *   subscription only. Coverage the server has stopped holding is
     *   another matter: read-filtered levels refused on a change into
     *   `withheld` are watched again on the change out of it (Read marks).
     * - The client tells its readers `indexConfirmed`, so a reader waits on
     *   it rather than reading an unanswered pin as slow, and asks a question
     *   answered `unavailable` `loading` again once the latest `standing` it
     *   holds says `true`, which may already be so when the answer arrives.
     */
    z.object({
      kind: z.literal("standing"),
      ...epicIndexServerFrameFields,
      readMarks: epicIndexReadStandingSchema,
      /**
       * Whether the serving computer holds the task's whole index as
       * confirmed: until it does, no pin is answered `unknownId` and every
       * `epic.index.*` question from this lane's caller answers `unavailable`
       * `loading`. It holds it as confirmed only once it can also name the
       * history its subtree tokens bind and holds the lifetime evidence
       * they bind for every live artifact (`index-questions.ts`), so a
       * question's `loading` never outlasts confirmation. Re-sent on any
       * change, in either direction: a restore or a change of authority drops
       * it.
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
        start: countSchema,
        rows: z
          .array(epicIndexLevelRowSchema)
          .max(EPIC_INDEX_MAX_ROWS_PER_RANGE),
      })
      .superRefine((frame, ctx) => {
        if (
          frame.start + frame.rows.length <=
          Math.max(frame.total, frame.start)
        )
          return;
        ctx.addIssue({
          code: "custom",
          path: ["rows"],
          message: "A range holds no row past the level's total.",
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
          z.object({
            levelId: epicIndexLevelIdSchema,
            revision: epicIndexRevisionSchema,
            total: countSchema,
          }),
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
    z.object({
      kind: z.literal("markAllAnswered"),
      // `authorityEpoch` is the one in force when the answer is sent.
      ...epicIndexServerFrameFields,
      // The `requestId` of the `markAllRead` this answers.
      requestId: z.string().min(1).max(64),
      outcome: epicIndexMarkAllOutcomeSchema,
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
      filter: epicIndexFilterSchema,
    }),
    z.object({
      kind: z.literal("markRead"),
      ...epicLaneTextFrameFields,
      history: epicIndexHistorySchema,
      artifactId: artifactIdSchema,
      activity: epicIndexActivitySchema,
    }),
    z.object({
      kind: z.literal("markAllRead"),
      ...epicLaneTextFrameFields,
      // The client's own id, unique within the subscription;
      // `markAllAnswered` echoes it.
      requestId: z.string().min(1).max(64),
      history: epicIndexHistorySchema,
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
