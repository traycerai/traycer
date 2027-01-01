/**
 * `epic.state.subscribe@1.0` - the epic's RECORDS lane: what is in the epic.
 *
 * One of the three lanes that retire the monolithic `epic.subscribe`. This one
 * carries the server-arbitrated row set - artifact index and tombstones, epic
 * metadata, comment threads - as a typed snapshot followed
 * by seq-ordered transactional deltas. It is the ONLY source of those rows: the
 * root Y.Doc replica that used to produce them client-side does not exist for a
 * lane client.
 *
 * `@2.0` carries no artifact rows: the index rides `epic.index.subscribe`. See
 * the `@2.0` section at the foot of this file.
 *
 * ## Text-only, by contract
 *
 * Every frame declares `hasBinaryPayload: false`. The monolith's defining cost
 * was a whole-epic Y.Doc snapshot at open (chat transcript residue included);
 * this lane cannot regress into that because the literal makes a binary frame
 * unconstructible. Artifact BODIES - the only genuinely CRDT-shaped data in an
 * epic - ride `artifact.subscribe`, per open tile.
 *
 * ## Snapshot-then-deltas on ONE ordered channel
 *
 * The snapshot rides the stream and never a unary. A unary snapshot plus a
 * separate delta channel reintroduces the join-vs-fetch race - the client must
 * decide whether a delta it already received belongs before or after a snapshot
 * it fetched concurrently - and every fix for that race is a re-derivation of
 * what one ordered channel gives for free.
 *
 * The resolver's ordering obligation is inherited verbatim from
 * `epic.subscribe@2.0`, which is this lane's primary donor: install the
 * observers BEFORE reading the snapshot, buffer and coalesce their output until
 * the snapshot frame has been emitted, then flush it in `seq` order. A mutation
 * must never land between the snapshot read and observer registration. The
 * snapshot carries its own high-water mark so the client can drop the buffered
 * deltas the snapshot already contains rather than guessing from arrival order.
 *
 * ## Exactly one LEAD frame per subscription
 *
 * A subscription opens with exactly one of `snapshot` or `resumed`, before any
 * `delta`. That is the whole of the resume contract, and it is total:
 *
 * - No `resume` offered, or an offer the host cannot serve -> `snapshot`, whose
 *   `basis` states which of the three cases it is.
 * - An offer the host CAN serve -> `resumed`, naming the epoch and position it
 *   is continuing from, then the deltas above it.
 *
 * `resume-too-old` is therefore explicit, never an error and never silence
 * (wire-lane invariant 3). It is also not a rare path: a resume across a host
 * restart may legally degrade to a fresh snapshot, because serving deltas
 * across a restart would need a persisted record-change journal these contracts
 * do not promise.
 *
 * The `resumed` acknowledgement exists so that "your cursor was accepted and
 * nothing has happened since" is a STATEMENT rather than an absence. Without
 * it, a caught-up resume and a host that has not gotten around to answering are
 * the same observation, and every client would grow a timeout to tell them
 * apart.
 *
 * ## Deltas are transactional envelopes
 *
 * One `delta` frame is one commit. A reorder, a move, or a delete ships ALL
 * affected rows and tombstones in that single frame, so no client ever observes
 * an impossible intermediate tree (two artifacts claiming one folder name, a
 * child whose parent has already been removed). Per-row frames could expose a
 * partially applied reparenting.
 *
 * ## Two orders, and they are not interchangeable
 *
 * `seq` is TRANSACTION order - where a commit sits in the lane. `revision` is
 * ENTITY order - how many times one row has changed. Every row and every
 * removal on this lane carries a revision, because the runtime's reconciler
 * needs a per-entity fence that transaction order cannot provide: one envelope
 * at one `seq` carries rows at many different revisions, so synthesizing a
 * revision from `seq` would stamp every row a commit touched with the same
 * value and make unrelated rows falsely comparable.
 *
 * The guard is the one the record layer already proves elsewhere
 * (`chatRecordSummarySchema.revision`): apply an upsert only when its revision
 * strictly exceeds the one held, and treat a removal as TERMINAL AND ABSORBING
 * - it applies unconditionally, at any revision, and no later upsert resurrects
 * the row on that client. {@link epicLaneRowRevisionSchema} states both rules
 * in full, including why the second one is not simply "higher revision wins".
 *
 * The guard is not decoration even though this lane is the only PUSH source for
 * these rows. EVERY population has a cold-read path that races it -
 * `epic.listCommentThreads` for threads,
 * `epic.getWorkspaceContext`'s `epicLight` for the epic TITLE - and an
 * optimistic local write is a further racer for all of them.
 *
 * Artifact and comment rows have individual revisions. Epic metadata has one
 * revision because the host commits `title` and `updatedAt` together
 * ({@link epicStateMetaProjectionSchema}).
 *
 * ## Seed-first, with the trust labelled
 *
 * The host serves this lane from its own local replica the moment it has one,
 * and reconciles with the cloud in the background - "hold the client while I
 * ask upstream" is forbidden. `reconciledWithCloud` says which of the two a
 * given seed is, so the client can render immediately, LABEL the staleness, and
 * gate privileged actions on an authority check rather than on a guess.
 *
 * Trust is a fact with a LIFETIME, not a property of one frame, so it appears
 * in three places and they are one contract:
 *
 * - on `snapshot`, as the value at the moment the rows were read;
 * - on `resumed`, restated because a resuming client cannot inherit it (the
 *   serving host may have restarted seed-only since the cursor was persisted);
 * - as `trustChanged`, when the background reconcile flips it mid-subscription.
 *
 * Reconciliation can change trust without a row delta or a fresh snapshot.
 * Send trustChanged so clients can lift gates on privileged actions.
 *
 * Trust stays on THIS lane and is never derived from the control lane's
 * `cloudSyncStatus`: that is the host's connection state, this is whether these
 * rows have been reconciled, and blending the two would be one displayed claim
 * over two classes.
 *
 * Seed-first is CONDITIONAL by nature and the contract does not pretend
 * otherwise: a first open on a host - fresh install, newly shared epic, new
 * device - has no seed and its snapshot still waits on the cloud sync. That gap
 * is an accepted, telemetered limitation, not something a wire field can close.
 *
 * ## Comment threads are records here, not invalidation pings
 *
 * Sending rows avoids refetch bursts after invalidations. A cached
 * thread stays renderable across a flaky connection. `epic.listCommentThreads`
 * remains for cold reads and for surfaces that never open the lane.
 */
import { z } from "zod";
import {
  epicArtifactsChangedSchema,
  epicArtifactsChangedWithRestoresSchema,
} from "@traycer/protocol/host/epic/index-read";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  epicLaneAuthorityEpochSchema,
  epicLaneCursorSchema,
  epicLaneEpochFrameFields,
  epicLanePositionSchema,
  epicLaneRowRevisionFields,
  epicLaneTextFrameFields,
} from "@traycer/protocol/host/epic/lane-cursor";
import {
  commentThreadWireSchema,
  commentThreadWireSchemaPreAnchor,
  commentThreadWireSchemaPreCanvasPoint,
  commentThreadWireSchemaPreNoteId,
  commentThreadWireSchemaPreBesideQuote,
  commentThreadWireSchemaPreBoardSpot,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  deletedHtmlArtifactSchema,
  deletedHtmlArtifactSchemaPreCancelled,
  deletedCanvasArtifactSchema,
  deletedCanvasArtifactSchemaPreCancelled,
  deletedFileArtifactSchema,
  deletedFileArtifactSchemaPreCancelled,
  htmlArtifactSchema,
  canvasArtifactSchema,
  fileArtifactSchema,
  specArtifactSchemaPreHtml,
  ticketArtifactSchemaPreHtml,
  storyArtifactSchemaPreHtml,
  reviewArtifactSchemaPreHtml,
  deletedReviewArtifactSchema,
  deletedReviewArtifactSchemaPreCancelled,
  deletedSpecArtifactSchema,
  deletedSpecArtifactSchemaPreCancelled,
  deletedStoryArtifactSchema,
  deletedStoryArtifactSchemaPreCancelled,
  deletedTicketArtifactSchema,
  deletedTicketArtifactSchemaPreCancelled,
  MARKDOWN_BODY_FIELD,
  reviewArtifactSchema,
  reviewArtifactSchemaPreCancelled,
  specArtifactSchema,
  specArtifactSchemaPreCancelled,
  storyArtifactSchema,
  storyArtifactSchemaPreCancelled,
  ticketArtifactSchema,
  ticketArtifactSchemaPreCancelled,
} from "@traycer/protocol/persistence/epic/artifacts";
import { TicketStatusSchemaPreCancelled } from "@traycer/protocol/common/registry";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * One artifact record on the records lane.
 *
 * Derived from the released PERSISTENCE variants rather than restating a second
 * field/status vocabulary: an artifact's kind, status and parentage mean the
 * same thing on disk and on the wire, and two spellings of that would be a seam
 * where they could drift.
 *
 * `revision` is added at the WIRE layer, not pushed down into the persisted
 * shape: it is a property of this host replica's delivery of the row, not of
 * the artifact itself, and a persisted artifact copied to another host is the
 * same artifact at a different revision. See
 * {@link epicLaneRowRevisionSchema} for the guard it powers, and note that
 * `updatedAt` - which the persisted shape does carry - is display metadata that
 * must never be read as an ordering fact in its place.
 *
 * `artifactRoomId` is omitted, and that omission is load-bearing rather than
 * tidy. Room routing is how the HOST reaches an artifact body in the cloud; a
 * lane client addresses bodies by `artifactId` through `artifact.subscribe` and
 * has no use for a room id except to construct a connection it must never
 * construct. Shipping it would make the client's dependence on host-internal
 * topology invisible until the topology changed.
 *
 * Keep the pre-HTML artifact shape frozen.
 */
export const epicArtifactRecordSchemaPreHtml = lazySchema(() =>
  z.discriminatedUnion("kind", [
    specArtifactSchemaPreHtml
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    ticketArtifactSchemaPreHtml
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    storyArtifactSchemaPreHtml
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    reviewArtifactSchemaPreHtml
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
  ]),
);

export const epicArtifactRecordSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    specArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    ticketArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    storyArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    reviewArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    htmlArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    canvasArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    fileArtifactSchema.extend(epicLaneRowRevisionFields),
  ]),
);
// State minors through 1.5 predate markdown object bodies. Keep their live
// records frozen even as the persistence schemas gain body-home metadata.
const epicArtifactRecordSchemaPreMarkdownObject = lazySchema(() =>
  z.discriminatedUnion("kind", [
    specArtifactSchema
      .omit({ artifactRoomId: true, head: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    ticketArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, head: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    storyArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, head: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    reviewArtifactSchema
      .omit({ artifactRoomId: true, head: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    htmlArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    canvasArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    fileArtifactSchema.extend(epicLaneRowRevisionFields),
  ]),
);
export type EpicArtifactRecord = z.infer<typeof epicArtifactRecordSchema>;

/** The 1.6 rows: {@link epicArtifactRecordSchema} before Cancelled. */
export const epicArtifactRecordSchemaPreCancelled = lazySchema(() =>
  z.discriminatedUnion("kind", [
    specArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    ticketArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    storyArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    reviewArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    htmlArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    canvasArtifactSchema
      .omit({ artifactRoomId: true })
      .extend(epicLaneRowRevisionFields),
    fileArtifactSchema.extend(epicLaneRowRevisionFields),
  ]),
);

/**
 * Tombstone counterpart of {@link epicArtifactRecordSchema}. Same derivation,
 * same room-routing omission.
 *
 * Tombstones are carried rather than implied by absence because absence cannot
 * distinguish "deleted" from "not in this snapshot": the artifact tree renders
 * deleted-artifact affordances, and a client that inferred deletion from a
 * missing row would resurrect an artifact the moment a snapshot arrived that
 * legitimately did not mention it.
 *
 * A tombstone carries the same `revision` a live row does, and for a reason
 * that reads backwards at first: it does NOT gate whether the tombstone
 * applies. Removal is ABSORBING - a tombstone whose revision is LOWER than an
 * upsert the client already applied still removes the artifact, because "this
 * row was deleted" is terminal against later upserts at any revision. The
 * number is what lets the reconciler place the removal in the entity's history
 * (ordering removals against each other, and distinguishing a
 * delete-then-recreate from a recreate-then-delete). See
 * {@link epicLaneRowRevisionSchema} rule 2.
 */
export const epicDeletedArtifactRecordSchemaPreHtml = lazySchema(() =>
  z.discriminatedUnion("kind", [
    deletedSpecArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedTicketArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedStoryArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedReviewArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
  ]),
);

export const epicDeletedArtifactRecordSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    deletedSpecArtifactSchema
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedTicketArtifactSchema
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedStoryArtifactSchema
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedReviewArtifactSchema
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    // A deleted rich artifact's content pointer and placement are for the
    // host's restore, so this projection omits them. The legacy replica
    // stream's binary root document still carries them.
    deletedHtmlArtifactSchema
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        head: true,
      })
      .extend(epicLaneRowRevisionFields),
    deletedCanvasArtifactSchema
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        head: true,
      })
      .extend(epicLaneRowRevisionFields),
    deletedFileArtifactSchema
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        object: true,
      })
      .extend(epicLaneRowRevisionFields),
  ]),
);
export type EpicDeletedArtifactRecord = z.infer<
  typeof epicDeletedArtifactRecordSchema
>;

/**
 * Who removed an artifact on `epic.state.subscribe@1.9` and later.
 *
 * Omitted when no remover was proven (for example an external disk removal).
 * A `"person"` carries the authenticated user id; an `"agent"` carries an
 * optional display label.
 */
export const epicArtifactRemoverSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("person"), userId: z.string().min(1) }),
    z.object({
      kind: z.literal("agent"),
      label: z.string().min(1).optional(),
    }),
  ]),
);
export type EpicArtifactRemover = z.infer<typeof epicArtifactRemoverSchema>;

/**
 * `epic.state.subscribe@1.9` tombstones: extends {@link epicDeletedArtifactRecordSchema}
 * with optional removal attribution (`removedBy`) and folder-takeover pointer
 * (`takenOverByArtifactId`). Pre-1.9 frames stay frozen on
 * {@link epicDeletedArtifactRecordSchema}.
 */
export const epicDeletedArtifactRecordSchemaV19 = lazySchema(() => {
  const attribution = {
    removedBy: epicArtifactRemoverSchema.optional(),
    takenOverByArtifactId: z.string().min(1).optional(),
  };
  return z.discriminatedUnion("kind", [
    deletedSpecArtifactSchema
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields)
      .extend(attribution),
    deletedTicketArtifactSchema
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields)
      .extend(attribution),
    deletedStoryArtifactSchema
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields)
      .extend(attribution),
    deletedReviewArtifactSchema
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields)
      .extend(attribution),
    deletedHtmlArtifactSchema
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        head: true,
      })
      .extend(epicLaneRowRevisionFields)
      .extend(attribution),
    deletedCanvasArtifactSchema
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        head: true,
      })
      .extend(epicLaneRowRevisionFields)
      .extend(attribution),
    deletedFileArtifactSchema
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        object: true,
      })
      .extend(epicLaneRowRevisionFields)
      .extend(attribution),
  ]);
});
export type EpicDeletedArtifactRecordV19 = z.infer<
  typeof epicDeletedArtifactRecordSchemaV19
>;

/** The 1.3-1.6 tombstones: {@link epicDeletedArtifactRecordSchema} before Cancelled. */
export const epicDeletedArtifactRecordSchemaPreCancelled = lazySchema(() =>
  z.discriminatedUnion("kind", [
    deletedSpecArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedTicketArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedStoryArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedReviewArtifactSchemaPreCancelled
      .omit({ artifactRoomId: true, [MARKDOWN_BODY_FIELD]: true })
      .extend(epicLaneRowRevisionFields),
    deletedHtmlArtifactSchemaPreCancelled
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        head: true,
      })
      .extend(epicLaneRowRevisionFields),
    deletedCanvasArtifactSchemaPreCancelled
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        head: true,
      })
      .extend(epicLaneRowRevisionFields),
    deletedFileArtifactSchemaPreCancelled
      .omit({
        artifactRoomId: true,
        deletionUnderstood: true,
        layout: true,
        relativePath: true,
        object: true,
      })
      .extend(epicLaneRowRevisionFields),
  ]),
);

/**
 * {@link epicDeletedArtifactRecordSchema} as `cli-v1.3.0` / `host-v1.3.0`
 * shipped it on `epic.state.subscribe@1.0`, hand-frozen.
 *
 * The live tombstone grew the artifact's metadata (`folderName`, `parentId`,
 * `createdAt`, `createdManually`, and a nullish `status` on every kind) so a
 * deleted artifact can be revived with what it had. A released `@1.0` peer's
 * schema neither carries those keys nor tolerates `status` missing on a ticket
 * or story, so the `@1.0` line stays bound to THIS copy
 * and `@1.1` below takes the live union. Written out in full rather than
 * derived from the live persistence schemas on purpose: a frozen copy that
 * reads a live sub-schema freezes nothing (`.omit()`/`.extend()` off
 * `deletedTicketArtifactSchema` would have grown right along with it).
 *
 * The host gates on the negotiated minor: a `@1.0` subscriber is served frames
 * reparsed through this schema, which strips the newer keys, so the runtime
 * payload matches what the released peer strict-decodes. See
 * `EpicStateStreamResolver` in the internal repo.
 */
const frozenDeletedArtifactRecordFieldsV10 = {
  id: lazySchema(() => z.string()),
  title: lazySchema(() => z.string()),
  deletedAt: lazySchema(() => z.string()),
  ...epicLaneRowRevisionFields,
} as const;
export const epicDeletedArtifactRecordSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("spec"),
      ...frozenDeletedArtifactRecordFieldsV10,
    }),
    z.object({
      kind: z.literal("ticket"),
      ...frozenDeletedArtifactRecordFieldsV10,
      status: TicketStatusSchemaPreCancelled,
    }),
    z.object({
      kind: z.literal("story"),
      ...frozenDeletedArtifactRecordFieldsV10,
      status: TicketStatusSchemaPreCancelled,
    }),
    z.object({
      kind: z.literal("review"),
      ...frozenDeletedArtifactRecordFieldsV10,
    }),
  ]),
);
export type EpicDeletedArtifactRecordV10 = z.infer<
  typeof epicDeletedArtifactRecordSchemaV10
>;

/**
 * The epic-level metadata the records lane owns.
 *
 * Deliberately small. Everything a tab needs BEFORE the lane can answer -
 * repos, workspace folders, repo mapping, `epicLight`, permission role - is the
 * workspace context, and it is served by `epic.getWorkspaceContext` at tab open
 * precisely so this lane does not have to block on a cloud room to hand the
 * renderer a title.
 */
export const epicMetaSchema = lazySchema(() =>
  z.object({
    title: z.string(),
    updatedAt: z.number(),
  }),
);
export type EpicMeta = z.infer<typeof epicMetaSchema>;

/**
 * Epic metadata as a REVISIONED ROW, which is how it travels on both frames.
 *
 * ## Why meta needs a revision at all
 *
 * It is a row like any other on this lane, and it has the same racing cold-read
 * problem the other populations do: `epic.getWorkspaceContext` serves
 * `epicLight`, which carries the epic TITLE. So a slow workspace-context answer
 * can land after a newer title push, and without a per-entity fence the client
 * has no way to reject it - the exact "a slow answer can never regress a newer
 * push" case the guard exists for. The host records the revision with
 * recordEntity(epicLaneEpicMetaEntityKey(), ...).
 *
 * ## Why ONE revision for the whole record, not one per field
 *
 * Meta is revisioned as a single entity because `title` and `updatedAt` are not independently
 * reconcilable rows, they are two fields of one thing the host commits
 * together. A per-field revision would invite a consumer to accept a newer
 * `title` beside an older `updatedAt` and materialize a meta record that never
 * existed on the host.
 *
 * ## Why a WRAPPER rather than `revision` inline on the record
 *
 * The other rows (artifacts, tombstones) carry `revision` inline, and meta
 * deliberately does not - because of the DELTA, where meta travels as a
 * PARTIAL. A partial's key set means "the fields this commit changed", so a
 * `revision` sitting inside it is a key that is present on every patch while
 * not being a patched field. A consumer spreading the patch over its held
 * record would write `revision` into the meta itself.
 *
 * The wrapper makes that separation structural instead of conventional, so
 * there is no rule for a later reader to know. It is also why the inline form
 * cannot simply be `.partial()`d: applying `.partial()` to a revision-extended
 * record makes `revision` OPTIONAL, silently deleting the guard on the one
 * frame that most needs it.
 */
export const epicStateMetaProjectionSchema = lazySchema(() =>
  z.object({
    ...epicLaneRowRevisionFields,
    meta: epicMetaSchema,
  }),
);
export type EpicStateMetaProjection = z.infer<
  typeof epicStateMetaProjectionSchema
>;

/**
 * The delta counterpart: the meta fields this commit changed, at the revision
 * the whole record reached.
 *
 * `meta` is PARTIAL - `title` and `updatedAt` move independently and a
 * whole-object push would force the host to restate a title it did not re-read.
 * `revision` is REQUIRED and describes the record, not the patch: it is the
 * entity's revision AFTER this commit, so a consumer applies the patch only
 * when it strictly exceeds the revision it holds.
 */
export const epicStateMetaPatchSchema = lazySchema(() =>
  z.object({
    ...epicLaneRowRevisionFields,
    meta: epicMetaSchema.partial(),
  }),
);
export type EpicStateMetaPatch = z.infer<typeof epicStateMetaPatchSchema>;

/**
 * One comment thread, as a ROW on the records lane.
 *
 * Older minors retain the pre-anchor thread shape shared with the released
 * unary responses. The current record adds optional HTML/canvas anchor data;
 * only state.subscribe@1.4 and later carry it.
 *
 * Two fields are added around it:
 *
 * - `artifactId` - threads are per-artifact, and `(artifactId, threadId)` is
 *   the row key. The artifact KIND is deliberately absent: it is already on the
 *   artifact record this thread hangs off, and carrying a second copy would let
 *   a frame assert a kind that contradicts the record it references.
 * - `revision` - the per-row monotonic staleness test every row on this lane
 *   carries (see {@link epicLaneRowRevisionSchema}). It matters most acutely
 *   here, because comment threads have a SECOND delivery path
 *   (`epic.listCommentThreads`, kept for cold reads), so a slow unary answer
 *   can genuinely land after a newer push. Apply an upsert only when its
 *   revision strictly EXCEEDS the one held.
 */
export const epicCommentThreadRecordSchemaPreAnchor = lazySchema(() =>
  commentThreadWireSchemaPreAnchor.extend({
    artifactId: z.string().min(1),
    ...epicLaneRowRevisionFields,
  }),
);
export const epicCommentThreadRecordSchemaPreCanvasPoint = lazySchema(() =>
  commentThreadWireSchemaPreCanvasPoint.extend({
    artifactId: z.string().min(1),
    ...epicLaneRowRevisionFields,
  }),
);
/** 1.5 adds the canvas-point anchor kind; 1.4 keeps its frozen enum. */
export const epicCommentThreadRecordSchemaPreNoteId = lazySchema(() =>
  commentThreadWireSchemaPreNoteId.extend({
    artifactId: z.string().min(1),
    ...epicLaneRowRevisionFields,
  }),
);
/** 1.8 adds the drawn item a canvas-point anchor is on; 1.5 to 1.7 stay frozen. */
export const epicCommentThreadRecordSchemaPreBesideQuote = lazySchema(() =>
  commentThreadWireSchemaPreBesideQuote.extend({
    artifactId: z.string().min(1),
    ...epicLaneRowRevisionFields,
  }),
);
/** 1.10 adds the words beside the quote of an artifact anchor; 1.8 and 1.9 stay frozen. */
export const epicCommentThreadRecordSchemaPreBoardSpot = lazySchema(() =>
  commentThreadWireSchemaPreBoardSpot.extend({
    artifactId: z.string().min(1),
    ...epicLaneRowRevisionFields,
  }),
);
/**
 * 1.11 adds the board a canvas-point anchor is on; 1.10 stays frozen. On the
 * second major both arrive with 2.1: 2.0.0 released 2.0, which stays at the
 * rows of 1.8.
 */
export const epicCommentThreadRecordSchema = lazySchema(() =>
  commentThreadWireSchema.extend({
    artifactId: z.string().min(1),
    ...epicLaneRowRevisionFields,
  }),
);
export type EpicCommentThreadRecord = z.infer<
  typeof epicCommentThreadRecordSchema
>;

/**
 * A comment thread's removal, addressed by its row key.
 *
 * Removal is TERMINAL AND ABSORBING: it applies unconditionally and
 * idempotently, and no later upsert - however high its revision - resurrects
 * the thread on a client that has seen this. That is what makes replayed and
 * reordered deltas harmless without any merge logic (the
 * `host.chatRecords.subscribe` `remove` precedent).
 *
 * It carries a `revision` anyway, and the two statements are not in tension.
 * The revision does not GATE the removal - a tombstone at a lower revision than
 * an upsert the client already applied still absorbs. It records WHERE in the
 * thread's history the removal sits, which is what lets a reconciler order two
 * removals against each other and keep retraction memory that survives a
 * reconnect. Without it, "removed" is a fact with no position, and the
 * client seam has nowhere to put it.
 */
export const epicCommentThreadRemovalSchema = lazySchema(() =>
  z.object({
    artifactId: z.string().min(1),
    threadId: z.string().min(1),
    ...epicLaneRowRevisionFields,
  }),
);
export type EpicCommentThreadRemoval = z.infer<
  typeof epicCommentThreadRemovalSchema
>;

/**
 * WHY a subscription received a full snapshot instead of a resume.
 *
 * CLOSED enum. A basis this contract version cannot represent would leave the
 * client unable to distinguish a routine cold open from a replica replacement,
 * which are the same frame but not the same event - so widening it is a NEW
 * MINOR, never a silent addition.
 *
 * - `cold` - the open carried no `resume`. First open of this epic on this
 *   client, or a client that deliberately discarded its cursor.
 * - `authorityEpochChanged` - a cursor was offered, and its `authorityEpoch` is
 *   not the one this host is serving. The replica was replaced, compacted or
 *   migrated underneath the client. Everything the client held for this epic is
 *   void, INCLUDING per-artifact body state: an artifact deleted and recreated
 *   across an epoch is a different document, and splicing the two histories is
 *   the failure this basis exists to prevent.
 * - `resumeTooOld` - the epoch MATCHED and the position did not: the host can
 *   no longer serve deltas from there (compaction below the cursor, or a
 *   restart, which is explicitly permitted to degrade this way). The replica is
 *   the same one, so per-artifact body state remains valid; only the row set
 *   re-seeds.
 *
 * The two failure bases are distinguished rather than folded into one
 * `resumeTooOld` because they demand different amounts of discarding, and a
 * client handed only "your cursor did not work" would have to take the
 * pessimistic branch every time - throwing away hot artifact docs on every
 * compaction.
 */
export const epicStateSnapshotBasisSchema = lazySchema(() =>
  z.enum(["cold", "authorityEpochChanged", "resumeTooOld"]),
);
export type EpicStateSnapshotBasis = z.infer<
  typeof epicStateSnapshotBasisSchema
>;

/**
 * The open request.
 *
 * `resume` is REQUIRED AND NULLABLE rather than optional, on the
 * `epic.communicationGraph.subscribe` `sinceCursor` precedent: "start from the
 * beginning" and "I forgot to send a cursor" must never be the same request on
 * the wire. The distinction matters more here than there - a missing cursor
 * silently costs a full snapshot, which looks like a slow host rather than a
 * client bug, so the honest encoding is the one where the intent is always
 * stated.
 */
export const epicStateSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    /**
     * The furthest point on THIS lane the client has already applied, or `null`
     * for a cold open. Only rows above it are delivered, and only when the host
     * can still serve from there - otherwise the answer is a fresh `snapshot`
     * naming the basis, never an error and never silence.
     */
    resume: epicLaneCursorSchema.nullable(),
  }),
);
export type EpicStateSubscribeOpenRequestV10 = z.infer<
  typeof epicStateSubscribeOpenRequestSchemaV10
>;

/**
 * The typed state snapshot: one of the two possible LEAD frames, and a complete
 * replacement of the client's row set for this epic.
 *
 * Complete replacement, not a merge. A client applying this must drop every row
 * it held for the epic and install exactly what this frame carries - the four
 * row populations below are the whole of the lane's state, and a merge would
 * silently retain rows the host has since forgotten.
 */
const epicStateSubscribeSnapshotFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...epicLaneEpochFrameFields,
    /**
     * This snapshot's HIGH-WATER MARK: the lane position the row set below
     * reflects. Deltas at or below it are already contained in this frame and
     * must be dropped; the buffered deltas the resolver flushes after this frame
     * begin above it.
     *
     * Carried on the snapshot rather than inferred from the first delta because
     * a quiet epic may never send one, and a client that had to wait for a delta
     * to learn its own cursor could not persist a resume point at all.
     */
    position: epicLanePositionSchema,
    basis: epicStateSnapshotBasisSchema,
    /**
     * Whether this snapshot reflects a replica the host has RECONCILED with the
     * cloud, or a local seed it is serving ahead of that reconcile.
     *
     * `false` is the normal, expected state on a warm open and is not an error:
     * the host serves from its own replica immediately by design. It is a
     * FRESHNESS label - the client renders either way, marks the staleness where
     * a user could act on it, and gates privileged mutations and secret
     * hydration on an authority check rather than on this boolean.
     *
     * A cloud denial arriving after a seed-served open terminates the lane with
     * the adjudicated verdict; it does not flip this field, because by then the
     * question is authorization, not freshness.
     */
    reconciledWithCloud: z.boolean(),
    epicMeta: epicStateMetaProjectionSchema,
    artifactRecords: z.array(epicArtifactRecordSchemaPreHtml),
    /**
     * Tombstones ride the SNAPSHOT, unlike removed comment threads below, and
     * the asymmetry is not an oversight.
     *
     * A deleted artifact is still RENDERED - the tree shows deleted-artifact
     * affordances, and a link to one must resolve to "deleted" rather than to
     * nothing - so its tombstone is live state a snapshot has to carry. A removed
     * comment thread renders as nothing at all, so a snapshot that simply omits
     * it has already said everything there is to say. Carrying thread tombstones
     * here would grow the snapshot without end for a fact no consumer reads.
     */
    deletedArtifacts: z.array(epicDeletedArtifactRecordSchemaV10),
    /** Every LIVE thread on this epic. Removed threads are simply absent. */
    commentThreads: z.array(epicCommentThreadRecordSchemaPreAnchor),
    ...epicLaneTextFrameFields,
  }),
);

/**
 * The other possible LEAD frame: the host accepted the offered cursor and is
 * continuing from it. No rows travel here - the client keeps everything it
 * holds, and the deltas above `position` follow.
 *
 * It echoes the accepted `(authorityEpoch, position)` rather than staying
 * empty so the acknowledgement is self-describing: a client that persisted a
 * cursor, restarted, and reconnected can verify the host resumed from the point
 * it meant rather than from a stale copy it still had in memory.
 *
 * It also restates `reconciledWithCloud`, which is the ONE fact a resuming
 * client cannot carry over from its previous session. Every other thing this
 * frame omits is genuinely unchanged - the client still holds its rows, and
 * that is the point of resuming. Trust is not row state: it describes the
 * SERVING HOST'S replica, which may have restarted seed-only since the cursor
 * was persisted. A client that kept its old value would resume believing it was
 * reconciled against a host that is not, which is the more dangerous direction
 * of the same bug `trustChanged` exists to fix.
 */
const epicStateSubscribeResumedFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("resumed"),
    ...epicLaneEpochFrameFields,
    position: epicLanePositionSchema,
    /** Current trust, restated - see the frame doc above for why it cannot be
     * inherited from the client's previous session. */
    reconciledWithCloud: z.boolean(),
    ...epicLaneTextFrameFields,
  }),
);

/**
 * The seed-trust marker FLIPPED. No rows changed, and that is precisely why
 * this frame has to exist.
 *
 * ## Why the delta path cannot carry it
 *
 * A background reconcile that finds the local replica already correct changes
 * NO ROW. There is nothing for a `delta` envelope to carry, and the envelope
 * refuses to be empty by design - an empty envelope would consume a lane
 * position for a commit that never happened. Nor can the host re-emit a
 * `snapshot`: `basis` has no member a trust flip could honestly claim (`cold`,
 * `authorityEpochChanged` and `resumeTooOld` are all false), and re-sending
 * every row to move one boolean is the whole-document behaviour these lanes
 * exist to retire.
 *
 * Without a transition frame, privileged actions could stay blocked for the
 * entire subscription.
 *
 * ## Why it is not read off the control lane
 *
 * `epic.status.subscribe`'s `cloudSyncStatus` is a different fact with a
 * different lifetime: it is the host's CONNECTION state, while this is whether
 * THIS LANE'S rows have been reconciled against the cloud. A connected socket
 * does not mean the reconcile finished, and a dropped socket does not un-do one
 * that did. Deriving trust from the other lane would also blend two classes
 * into one displayed claim, which the north-star forbids - freshness is labelled
 * PER CLASS, and this is the records class's own label.
 *
 * ## Ordering
 *
 * Carries no `seq` and consumes no lane position, for the same reason the delta
 * path could not carry it: nothing was committed. It is ordered only by
 * arrival, within its `authorityEpoch`. A client applies it by overwriting its
 * held trust value - there is no revision guard because there is no entity, and
 * the host is the sole writer.
 *
 * The snapshot's and `resumed`'s `reconciledWithCloud` are this frame's
 * CURRENT-STATE PROJECTION - the completeness rule the control lane states in
 * full, applied here: a client that attaches after the flip reads trust off its
 * lead frame and needs no replay.
 */
const epicStateSubscribeTrustChangedFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("trustChanged"),
    ...epicLaneEpochFrameFields,
    reconciledWithCloud: z.boolean(),
    ...epicLaneTextFrameFields,
  }),
);

/**
 * ONE COMMIT. Every row and tombstone the commit touched, atomically.
 *
 * All six change fields are REQUIRED, with empty arrays and `null` carrying
 * "nothing in this category" - not optional keys. An optional key makes
 * "unchanged" and "the producer forgot" the same wire observation, and the
 * consumer's only recourse is to guess. Required-and-empty is checkable, which
 * is what makes the invariant below enforceable at the schema boundary instead
 * of in prose.
 *
 * The atomicity obligation is on the PRODUCER and cannot be expressed in a type:
 * a reparent that moves a child ships both the child's new row and every
 * sibling whose order changed; a delete ships the tombstone AND any row whose
 * parentage the delete rewrote. The rule a resolver must follow is that a
 * client applying one envelope in full must never be able to observe a tree
 * that could not exist.
 */
const epicStateSubscribeDeltaFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("delta"),
    ...epicLaneEpochFrameFields,
    /**
     * This commit's position in the lane's order. Strictly increasing within an
     * epoch, and the value a client persists as its resume cursor once the
     * envelope is fully applied - never before, or a crash mid-apply resumes past
     * work it did not finish.
     */
    seq: epicLanePositionSchema,
    artifactUpserts: z.array(epicArtifactRecordSchemaPreHtml),
    /**
     * Artifacts deleted by this commit. ABSORBING: a client that applies one of
     * these must not resurrect the artifact from a later upsert in the same
     * envelope or from a stale row it holds elsewhere.
     */
    artifactTombstones: z.array(epicDeletedArtifactRecordSchemaV10),
    commentThreadUpserts: z.array(epicCommentThreadRecordSchemaPreAnchor),
    commentThreadRemovals: z.array(epicCommentThreadRemovalSchema),
    /**
     * The epic metadata this commit changed, at the revision the record reached,
     * or `null` when the commit changed no metadata. See
     * {@link epicStateMetaPatchSchema} - the revision sits OUTSIDE the partial so
     * it cannot be mistaken for a patched field, and so `.partial()` cannot make
     * it optional.
     */
    epicMeta: epicStateMetaPatchSchema.nullable(),
    ...epicLaneTextFrameFields,
  }),
);

/**
 * The minimal SUPERTYPE the envelope invariant reads, declared by hand so the
 * refine can be shared across future minors' unions without a circular
 * const/type reference (an inferred type would name the refine that builds it).
 * This is the `EnvelopeCheckedFrame` idiom from `chat-records.ts`.
 */
type EmptinessCheckedFrame =
  | {
      readonly kind: "delta";
      readonly artifactUpserts: readonly unknown[];
      readonly artifactTombstones: readonly unknown[];
      readonly commentThreadUpserts: readonly unknown[];
      readonly commentThreadRemovals: readonly unknown[];
      readonly epicMeta: unknown;
    }
  | { readonly kind: "snapshot" }
  | { readonly kind: "resumed" }
  | { readonly kind: "trustChanged" }
  | { readonly kind: "pong" };

/**
 * An envelope must carry at least one change.
 *
 * Validated rather than left as prose because an empty envelope is not merely
 * useless - it CONSUMES A POSITION. A resolver that emitted one per observed
 * no-op would advance every client's cursor for changes that never happened,
 * and the resulting "resume from N" would be indistinguishable from a real
 * commit at N. Refusing the shape outright is the only place that can be caught
 * once rather than in every consumer.
 */
function refineDeltaCarriesChange(
  frame: EmptinessCheckedFrame,
  ctx: z.RefinementCtx,
): void {
  if (frame.kind !== "delta") return;
  const carriesChange =
    frame.artifactUpserts.length > 0 ||
    frame.artifactTombstones.length > 0 ||
    frame.commentThreadUpserts.length > 0 ||
    frame.commentThreadRemovals.length > 0 ||
    frame.epicMeta !== null;
  if (carriesChange) return;
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: ["kind"],
    message:
      "A delta envelope must carry at least one change - an empty envelope consumes a lane position for a commit that never happened.",
  });
}

export const epicStateSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV10,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV10,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({
        kind: z.literal("pong"),
        // No epoch stamp: heartbeats are intercepted by the shared connection
        // handler before a resolver is selected, so there is no resolver to mint
        // one. Same transport-level shape as every other lane's `pong`.
        ...epicLaneTextFrameFields,
      }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV10 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV10
>;

/**
 * `ping` and nothing else.
 *
 * The records lane is READ-ONLY on the wire. Mutations ride the existing
 * unaries with client-generated command ids, which is what lets a write be
 * retried after a reconnect without the stream having to remember it. A write
 * frame here would be a second write path with no command identity and no
 * lifecycle - exactly the "silent rollback" the north-star forbids.
 */
export const epicStateSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type EpicStateSubscribeClientFrameV10 = z.infer<
  typeof epicStateSubscribeClientFrameSchemaV10
>;

export const epicStateSubscribeV10 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV10,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/**
 * `@1.1` uses `@1.0` frames with the frozen pre-HTML tombstone union in both
 * slots.
 *
 * Tombstones carry the deleted artifact's metadata so a revive can restore
 * it (see {@link epicDeletedArtifactRecordSchema}); every other frame, the
 * open request and the client frames are `@1.0`'s by reference. Stream minors
 * negotiate to the highest both peers share, so a `1.1`-capable GUI on a
 * `1.1`-capable host lands here and an older peer settles on `@1.0`, whose
 * frozen copy above the host reparses outgoing frames through.
 */
const epicStateSubscribeSnapshotFrameSchemaV11 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV10.extend({
    deletedArtifacts: z.array(epicDeletedArtifactRecordSchemaPreHtml),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV11 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV10.extend({
    artifactTombstones: z.array(epicDeletedArtifactRecordSchemaPreHtml),
  }),
);
export const epicStateSubscribeServerFrameSchemaV11 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV11,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV11,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({
        kind: z.literal("pong"),
        ...epicLaneTextFrameFields,
      }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV11 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV11
>;

export const epicStateSubscribeV11 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV11,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/**
 * 1.2 carried the files arm of the files plane, removed before any release
 * shipped it. Keep this empty minor so 1.3 keeps its number across three branches.
 */
export const epicStateSubscribeServerFrameSchemaV12 =
  epicStateSubscribeServerFrameSchemaV11;
export type EpicStateSubscribeServerFrameV12 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV12
>;

export const epicStateSubscribeV12 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV12,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** 1.3 carries all seven artifact kinds; older frames keep their frozen unions. */
const epicStateSubscribeSnapshotFrameSchemaV13 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV11.extend({
    artifactRecords: z.array(epicArtifactRecordSchemaPreMarkdownObject),
    deletedArtifacts: z.array(epicDeletedArtifactRecordSchemaPreCancelled),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV13 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV11.extend({
    artifactUpserts: z.array(epicArtifactRecordSchemaPreMarkdownObject),
    artifactTombstones: z.array(epicDeletedArtifactRecordSchemaPreCancelled),
  }),
);
export const epicStateSubscribeServerFrameSchemaV13 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV13,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV13,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV13 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV13
>;
export const epicStateSubscribeV13 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV13,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** 1.4 carries HTML/canvas comment anchors; older minors strip these keys. */
const epicStateSubscribeSnapshotFrameSchemaV14 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV13.extend({
    commentThreads: z.array(epicCommentThreadRecordSchemaPreCanvasPoint),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV14 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV13.extend({
    commentThreadUpserts: z.array(epicCommentThreadRecordSchemaPreCanvasPoint),
  }),
);
export const epicStateSubscribeServerFrameSchemaV14 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV14,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV14,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV14 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV14
>;
export const epicStateSubscribeV14 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 4 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV14,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/**
 * 1.5 adds the canvas-point anchor kind to the thread rows, which is value
 * growth over 1.4's frozen enum: the host serves a pre-1.5 subscriber a
 * point thread anchored to the whole artifact instead.
 */
const epicStateSubscribeSnapshotFrameSchemaV15 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV14.extend({
    commentThreads: z.array(epicCommentThreadRecordSchemaPreNoteId),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV15 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV14.extend({
    commentThreadUpserts: z.array(epicCommentThreadRecordSchemaPreNoteId),
  }),
);
export const epicStateSubscribeServerFrameSchemaV15 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV15,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV15,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV15 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV15
>;
export const epicStateSubscribeV15 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 5 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV15,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** 1.6 carries markdown revision heads and the born-object body marker. */
const epicStateSubscribeSnapshotFrameSchemaV16 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV15.extend({
    artifactRecords: z.array(epicArtifactRecordSchemaPreCancelled),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV16 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV15.extend({
    artifactUpserts: z.array(epicArtifactRecordSchemaPreCancelled),
  }),
);
export const epicStateSubscribeServerFrameSchemaV16 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV16,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV16,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV16 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV16
>;
export const epicStateSubscribeV16 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 6 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV16,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** 1.7 carries cancelled tickets and stories; older minors read one as done. */
const epicStateSubscribeSnapshotFrameSchemaV17 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV16.extend({
    artifactRecords: z.array(epicArtifactRecordSchema),
    deletedArtifacts: z.array(epicDeletedArtifactRecordSchema),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV17 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV16.extend({
    artifactUpserts: z.array(epicArtifactRecordSchema),
    artifactTombstones: z.array(epicDeletedArtifactRecordSchema),
  }),
);
export const epicStateSubscribeServerFrameSchemaV17 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV17,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV17,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV17 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV17
>;
export const epicStateSubscribeV17 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 7 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV17,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** 1.8 carries the drawn item a comment is on; older minors strip the key. */
const epicStateSubscribeSnapshotFrameSchemaV18 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV17.extend({
    commentThreads: z.array(epicCommentThreadRecordSchemaPreBesideQuote),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV18 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV17.extend({
    commentThreadUpserts: z.array(epicCommentThreadRecordSchemaPreBesideQuote),
  }),
);
export const epicStateSubscribeServerFrameSchemaV18 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV18,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV18,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV18 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV18
>;
export const epicStateSubscribeV18 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 8 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV18,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** 1.9 tombstones carry optional removal attribution and takeover pointers. */
const epicStateSubscribeSnapshotFrameSchemaV19 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV18.extend({
    deletedArtifacts: z.array(epicDeletedArtifactRecordSchemaV19),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV19 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV18.extend({
    artifactTombstones: z.array(epicDeletedArtifactRecordSchemaV19),
  }),
);
export const epicStateSubscribeServerFrameSchemaV19 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV19,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV19,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV19 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV19
>;
export const epicStateSubscribeV19 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 9 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV19,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** 1.10 carries the words beside a quote; older minors strip the keys. */
const epicStateSubscribeSnapshotFrameSchemaV110 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV19.extend({
    commentThreads: z.array(epicCommentThreadRecordSchemaPreBoardSpot),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV110 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV19.extend({
    commentThreadUpserts: z.array(epicCommentThreadRecordSchemaPreBoardSpot),
  }),
);
export const epicStateSubscribeServerFrameSchemaV110 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV110,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV110,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV110 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV110
>;
export const epicStateSubscribeV110 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 10 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV110,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** 1.11 carries the board a spot is on; older minors strip the keys. */
const epicStateSubscribeSnapshotFrameSchemaV111 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV110.extend({
    commentThreads: z.array(epicCommentThreadRecordSchema),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV111 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV110.extend({
    commentThreadUpserts: z.array(epicCommentThreadRecordSchema),
  }),
);
export const epicStateSubscribeServerFrameSchemaV111 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV111,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV111,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChange),
);
export type EpicStateSubscribeServerFrameV111 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV111
>;
export const epicStateSubscribeV111 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 1, minor: 11 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV111,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

// ─── `@2.0`: the records lane without the artifact index ────────────────────

/**
 * `epic.state.subscribe@2.0` - epic metadata, comment threads and trust, with
 * no artifact rows and no tombstones. The artifact index rides
 * `epic.index.subscribe`, which the serving computer answers from the same
 * source and authority.
 *
 * A new major because dropping `artifactRecords`, `deletedArtifacts`,
 * `artifactUpserts` and `artifactTombstones` is not additive. `@1` stays
 * installed beside it until the app no longer reads artifact rows from it.
 *
 * Everything the `@1` notes above say about lead frames, transactional
 * deltas, revisions, trust and comment threads holds here, except the cursor.
 *
 * ## Pairing with the index lane
 *
 * A client negotiates `@2` only with a peer that also serves the index lane,
 * every method beside it that `index-subscribe.ts` lists under "Pairing", and
 * `epic.status.subscribe@1.4`; with any other peer it stays on `@1`, which
 * carries the whole index. That manifest is only the upper bound. Which major
 * serves one task is the status lane's answer for the task: its snapshot's
 * `artifactPair`, or the `artifactPairSelected` after it (`artifact-pair.ts`). An open that arrives before the selection is decided
 * waits for it, and an authorized open at a major the decided selection does
 * not name ends with `PAIR_NOT_SELECTED`. There is no mixed mode within a
 * task.
 *
 * ## Its own cursor, contiguous
 *
 * Positions on `@2` are a projected counter of this lane's commits alone. The
 * serving computer's obligations:
 *
 * - a commit that changes epic metadata or a comment thread advances it by
 *   exactly one; a commit that changes only artifacts does not advance it;
 * - it resets only where `@1`'s epoch resets, with a new `authorityEpoch`;
 * - it answers a `snapshot` whenever it holds no safe replay window from the
 *   offered position, never a guessed resume.
 *
 * So a lead frame names position P, the next `delta` has `seq` P + 1, and
 * each one after it exactly one more. A delta whose `seq` is not the held
 * position plus one is a gap: the client opens again with the cursor it
 * holds rather than apply it.
 *
 * ## Never across majors
 *
 * A `@1` position also counts artifact commits, so the two orders name
 * different points. The `@2` cursor names its position `projectedPosition`,
 * so `@1`'s cursor schema (which strips unknown keys) rejects it for want of
 * `position`, and `@2`'s rejects a `@1` cursor for want of `major` and
 * `projectedPosition`. The client stores a cursor per major, never offers one
 * on the other major, and never downgrades one; a change of major opens cold.
 * It chooses the frame schema by the negotiated major before it parses any
 * frame (in its `epic.state.subscribe` stream client), so no frame is ever
 * tried against both majors.
 */
export const epicStateLaneCursorSchemaV20 = lazySchema(() =>
  z.object({
    major: z.literal(2),
    authorityEpoch: epicLaneAuthorityEpochSchema,
    projectedPosition: epicLanePositionSchema,
  }),
);
export type EpicStateLaneCursorV20 = z.infer<
  typeof epicStateLaneCursorSchemaV20
>;

export const epicStateSubscribeOpenRequestSchemaV20 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    /** Required and nullable, as on `@1`: `null` is a cold open. */
    resume: epicStateLaneCursorSchemaV20.nullable(),
  }),
);
export type EpicStateSubscribeOpenRequestV20 = z.infer<
  typeof epicStateSubscribeOpenRequestSchemaV20
>;

/** A complete replacement of the client's meta and threads for this epic. */
const epicStateSubscribeSnapshotFrameSchemaV20 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...epicLaneEpochFrameFields,
    /** The high-water mark on `@2`'s projected counter; the cursor's `projectedPosition`. */
    position: epicLanePositionSchema,
    basis: epicStateSnapshotBasisSchema,
    reconciledWithCloud: z.boolean(),
    epicMeta: epicStateMetaProjectionSchema,
    /** Every LIVE thread on this epic. Removed threads are simply absent. */
    commentThreads: z.array(epicCommentThreadRecordSchemaPreBesideQuote),
    ...epicLaneTextFrameFields,
  }),
);

/** ONE COMMIT on this lane. Required-and-empty fields, as on `@1`. */
const epicStateSubscribeDeltaFrameSchemaV20 = lazySchema(() =>
  z.object({
    kind: z.literal("delta"),
    ...epicLaneEpochFrameFields,
    /** Exactly the held position plus one; see the cursor note above. */
    seq: epicLanePositionSchema,
    commentThreadUpserts: z.array(epicCommentThreadRecordSchemaPreBesideQuote),
    commentThreadRemovals: z.array(epicCommentThreadRemovalSchema),
    epicMeta: epicStateMetaPatchSchema.nullable(),
    ...epicLaneTextFrameFields,
  }),
);

type EmptinessCheckedFrameV20 =
  | {
      readonly kind: "delta";
      readonly commentThreadUpserts: readonly unknown[];
      readonly commentThreadRemovals: readonly unknown[];
      readonly epicMeta: unknown;
    }
  | { readonly kind: "snapshot" }
  | { readonly kind: "resumed" }
  | { readonly kind: "trustChanged" }
  | { readonly kind: "artifactsChanged" }
  | { readonly kind: "pong" };

/** As on `@1`: an empty envelope would consume a position for no commit. */
function refineDeltaCarriesChangeV20(
  frame: EmptinessCheckedFrameV20,
  ctx: z.RefinementCtx,
): void {
  if (frame.kind !== "delta") return;
  if (
    frame.commentThreadUpserts.length > 0 ||
    frame.commentThreadRemovals.length > 0 ||
    frame.epicMeta !== null
  )
    return;
  ctx.addIssue({
    code: "custom",
    path: ["kind"],
    message:
      "A delta envelope must carry at least one change - an empty envelope consumes a lane position for a commit that never happened.",
  });
}

export const epicStateSubscribeServerFrameSchemaV20 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV20,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV20,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
    ])
    .superRefine(refineDeltaCarriesChangeV20),
);
export type EpicStateSubscribeServerFrameV20 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV20
>;

export const epicStateSubscribeV20 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: { major: 2, minor: 0 } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV20,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV20,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** The minor supporting artifact change notices outside the projected cursor. */
export const EPIC_STATE_ARTIFACT_NOTICES_MINOR = 1;

/** 2.1 also carries the words beside a quote and the board a spot is on. */
const epicStateSubscribeSnapshotFrameSchemaV21 = lazySchema(() =>
  epicStateSubscribeSnapshotFrameSchemaV20.extend({
    commentThreads: z.array(epicCommentThreadRecordSchema),
  }),
);
const epicStateSubscribeDeltaFrameSchemaV21 = lazySchema(() =>
  epicStateSubscribeDeltaFrameSchemaV20.extend({
    commentThreadUpserts: z.array(epicCommentThreadRecordSchema),
  }),
);
export const epicStateSubscribeServerFrameSchemaV21 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV21,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV21,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
      epicArtifactsChangedSchema,
    ])
    .superRefine(refineDeltaCarriesChangeV20),
);
export type EpicStateSubscribeServerFrameV21 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV21
>;

export const epicStateSubscribeV21 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: {
    major: 2,
    minor: EPIC_STATE_ARTIFACT_NOTICES_MINOR,
  } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV20,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV21,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});

/** The minor that names restores in the artifact change notice. */
export const EPIC_STATE_RESTORE_NOTICES_MINOR = 2;

export const epicStateSubscribeServerFrameSchemaV22 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      epicStateSubscribeSnapshotFrameSchemaV21,
      epicStateSubscribeResumedFrameSchemaV10,
      epicStateSubscribeDeltaFrameSchemaV21,
      epicStateSubscribeTrustChangedFrameSchemaV10,
      z.object({ kind: z.literal("pong"), ...epicLaneTextFrameFields }),
      epicArtifactsChangedWithRestoresSchema,
    ])
    .superRefine(refineDeltaCarriesChangeV20),
);
export type EpicStateSubscribeServerFrameV22 = z.infer<
  typeof epicStateSubscribeServerFrameSchemaV22
>;
export const epicStateSubscribeV22 = defineStreamRpcContract({
  method: "epic.state.subscribe",
  schemaVersion: {
    major: 2,
    minor: EPIC_STATE_RESTORE_NOTICES_MINOR,
  } as const,
  openRequestSchema: epicStateSubscribeOpenRequestSchemaV20,
  serverFrameSchema: epicStateSubscribeServerFrameSchemaV22,
  clientFrameSchema: epicStateSubscribeClientFrameSchemaV10,
});
