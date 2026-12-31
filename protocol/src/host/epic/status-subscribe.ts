/**
 * `epic.status.subscribe@1.0` - the epic's CONTROL lane: how healthy is this
 * session.
 *
 * The urgent-delivery sibling of `epic.state.subscribe`. It carries the facts
 * that change what a client is ALLOWED or ABLE to do - permission and its
 * security epoch, whether the host's cloud connection is up, whether the host
 * still holds unacknowledged work, whether the epic was deleted underneath the
 * tab, and the lifecycle of a major migration.
 *
 * ## Why two lanes and not one, and not five
 *
 * "What is in the epic" and "how healthy is the session" have different urgency
 * (a permission revocation must not queue behind a delta backlog), different
 * cursor needs (control state is a fixed-size snapshot, not a log), and
 * different consumers (the sync pill and the permission gates never read the
 * artifact tree). Splitting finer than this adds subscriptions with no gain;
 * the monolith's mistake was bundling unrelated cursor domains onto one channel
 * so that neither could be reasoned about.
 *
 * ## No resume cursor at `@1.0`, deliberately
 *
 * Every fact on this lane is CURRENT-STATE, not history: the entire control
 * state fits in one `snapshot` frame, and a client that missed transitions
 * while disconnected converges by reading the next snapshot rather than by
 * replaying them. There is no delta log behind this lane, so a cursor would be
 * a promise the wire made and the implementation could not keep - the same
 * judgement `host.chatRecords.subscribe@1.0` recorded for the same reason. A
 * cursor is exactly the kind of thing a later ADDITIVE MINOR can add once
 * something exists to seek in.
 *
 * `authorityEpoch` is still stamped on every frame, and is not a cursor: it is
 * how the client learns the host's replica was replaced (migration, compaction,
 * or a host that upgraded from the legacy monolith under an open tab) so it can
 * reconcile this lane against `epic.state.subscribe`, which re-seeds on the
 * same event.
 *
 * ## THE RULE THAT MAKES CURSOR-LESS HONEST
 *
 * Dropping the cursor is only defensible if the snapshot is COMPLETE. So:
 *
 *   **Every non-`snapshot` server frame kind MUST have a current-state
 *   projection on the `snapshot` frame, or a stated reason why absence is
 *   itself the state.**
 *
 * Without that rule, a transition-only fact silently becomes unrecoverable
 * across a reconnect: the client missed the frame, no cursor can replay it, and
 * the snapshot does not mention it - so the fact is simply gone, and the client
 * renders a session it believes is healthy. This is not hypothetical; the
 * migration frames shipped that way in the first cut of this contract, and a
 * client reconnecting mid-migration could not distinguish "no migration" from
 * "migration running, next progress frame pending" while the state lane held
 * its snapshot for the same migration.
 *
 * The sweep, kind by kind - extend it when adding a frame:
 *
 * | Frame kind            | Projection on `snapshot`      |
 * | --------------------- | ----------------------------- |
 * | `permissionChanged`   | `permissionRole`, `securityEpoch` |
 * | `cloudSyncStatus`     | `cloudSyncStatus` + the durability legs |
 * | `dirtyChanged`        | `dirty`                       |
 * | `epicDeleted`         | `deletion`                    |
 * | `migrationStarted`    | `migration.state === "running"` |
 * | `migrationProgress`   | `migration.progress`          |
 * | `migrationFailed`     | `migration.state === "failed"` |
 * | `migrationNotAllowed` | `migration.state === "notAllowed"` |
 * | `chatMigrationResult` | restated: one `chatMigrationResult` right after every `snapshot`, matched by `chatMigrationGeneration` |
 * | `artifactPairSelected` | `artifactPair` (`@1.4`) |
 * | `pong`                | none - transport heartbeat, carries no session state |
 *
 * `pong` is the only exempt kind, and it is exempt because it is not a fact
 * about the epic at all. `chatMigrationResult` is projected by a frame rather
 * than a snapshot field because its lists are per recipient and as long as
 * the task's leftovers; the snapshot carries only the generation the frames
 * are matched to.
 *
 * ## Aggregate dirty, and the two places UNKNOWN lives
 *
 * `dirty` is ONE aggregate per epic: the host folds root and every live room
 * into it, because that aggregation is over the host's own durability legs and
 * the per-room granularity the monolith shipped had no consumer - the sync pill
 * only ever read `unknown | clean | dirty`.
 *
 * Snapshot-then-delta, and UNKNOWN is never clean. Under-reporting dirtiness is
 * the dangerous direction: a pill that says "all changes synced" over work the
 * cloud has never seen is a claim about the user's data that nothing supports.
 * This is the rule `epic.subscribe@1.1`'s `dirtySnapshot` established, and it is
 * restated here because it was learned rather than designed.
 *
 * UNKNOWN now has TWO representations, and they are different situations:
 *
 * 1. **Pre-snapshot silence.** No snapshot has arrived; the client knows
 *    nothing about any field. Out of band, by construction.
 * 2. **`dirty: null` INSIDE a snapshot.** A snapshot has arrived and the host is
 *    explicitly stating it has not established dirtiness. In band, because the
 *    snapshot-first invariant forces a truthful snapshot before the epic is
 *    open - see the pre-open basis section below.
 *
 * The second exists because the first could not cover it without breaking the
 * lane's own ordering rule. Buffering the snapshot until dirtiness is knowable
 * would mean no snapshot during a migration - the exact window a client most
 * needs one - and synthesizing `false` would be the false-clean claim above. So
 * "not established" became a value rather than a delay. Both map onto the same
 * pill state; neither may be rendered as clean.
 *
 * ## The pre-open control basis
 *
 * Migrations run DURING the epic open, and this lane is snapshot-first, so the
 * host must emit a truthful snapshot BEFORE the epic is open. Every field has to
 * have an honest value in that state, and only two did not:
 *
 * | Snapshot field    | Pre-open value | Why it is truthful there |
 * | ----------------- | -------------- | ------------------------ |
 * | `authorityEpoch`  | the host's current replica identity | host-owned, always known |
 * | `securityEpoch`   | the persisted host-local epoch | host-owned, persisted beside the lane cursors |
 * | `permissionRole`  | `null` | already means "not known here", not "no access" |
 * | `cloudSyncStatus` | `disconnected` | an OBSERVATION - no room is open, so nothing is connected. Safe direction |
 * | `migration`       | the real state | host-domain state the host owns directly; this is *why* the pre-open snapshot exists |
 * | `dirty`           | `null` | composes from live-connection state; offline teardown folds edits back into the seed, so disk cannot distinguish unsynced from reconciled |
 * | `deletion`        | `{state:"unknown"}` | deletion leaves no local marker in either direction - a local delete unlinks the seed dir (an absence), a remote delete leaves nothing until the room reports |
 *
 * The rule this encodes: a snapshot field either has a truthful value in every
 * state the lane can be in, or it carries an explicit NOT-ESTABLISHED value.
 * Never a synthesized default, and never a buffered snapshot.
 *
 * Frame ordering for a failed open, since it is the sequence that motivated all
 * of this and the one a client is most likely to get wrong:
 *
 *     snapshot(pre-open basis, migration running) -> migrationProgress... ->
 *     migrationFailed -> [LANE STAYS OPEN]
 *
 * **The lane does not terminate on a failed open.** `migrationFailed` is
 * emitted INSTEAD of a fatal close (see the frame's own doc below), and failure
 * then becomes a STABLE SNAPSHOT CONDITION rather than a moment that passed: a
 * client attaching afterwards receives `snapshot` with
 * `migration: {state: "failed", ...}` and needs no replay to learn it. That is
 * the completeness rule applied to the one state where a lane is most tempted to
 * hang up.
 *
 * Staying open is what makes retry work at all. `epic.retryMigration` reuses
 * THIS live session - the host releases the epic for replacement and the
 * observing session drives the retry - so a lane that closed on failure would
 * take the modal's channel down with it and leave the user with a Retry button
 * wired to nothing.
 *
 * Termination on this lane is reserved for two things: an adjudicated verdict
 * (a cloud denial, which is authorization and not migration), and the client
 * closing. A failed migration is neither.
 *
 * Note the contrast with the HANDLE-REQUIRING lanes - `epic.state.subscribe`
 * and `artifact.subscribe` still terminate RETRYABLE on a failed open, because
 * they have no rows and no document to serve. This lane is the one built to be
 * alive precisely when the doc is not, which is why it alone reports the failure
 * instead of inheriting it.
 *
 * The client renders the migration modal off the SNAPSHOT, not off
 * `migrationStarted` - which it may never see, because the migration was already
 * running when it attached.
 *
 * What this lane emits is one INPUT to the sync pill, not the pill. Aggregating
 * the host's durability legs into a boolean is fine; blending unrelated
 * CLASSES - transport status, cloud freshness, unacked commands, rejected
 * commands - into one displayed claim is what the north-star forbids, and this
 * lane deliberately does not do it: the other inputs stay separate fields and
 * separate lanes.
 *
 * ## The durability legs ride on this lane, not on a sibling
 *
 * `epic.subscribe@1.4`-`@1.6` grew five optional keys on its `cloudSyncStatus`
 * frame - `durability`, `pauseReason`, `promotionState`, `localProtection`,
 * `freshness` - and the lanes shipped their first cut WITHOUT them. A GUI on
 * the lane arm therefore had no durability wire at all: the store read
 * `{kind: "legacy"}` for every epic, the durability badge rendered nothing,
 * and an unpromoted local-homed epic with the cloud down was indistinguishable
 * from a healthy cloud-homed one. Measured on the local-first E2E run
 * (2026-09-05), and the exact silence-as-reassurance defect the `@1.6` minor
 * was minted to end.
 *
 * The same five keys, the SAME schemas (imported, never restated), on the same
 * two frames the monolith carries them on: the `snapshot` - because a client
 * reconnecting mid-promotion must learn where its bytes are from the one frame
 * it is guaranteed - and `cloudSyncStatus`, because the host re-emits that
 * frame when a leg moves with the connection status unchanged (a promotion
 * finishing, a WAL arm being refused, a mirror converging to `current`).
 *
 * ABSENCE RULE, inherited verbatim from `@1.6`: an absent `durability` or
 * `localProtection` key means UNKNOWN, never synced and never protected. The
 * keys are optional so a host build that cannot answer (no store, a registry
 * read that timed out) can say nothing rather than something false; a client
 * reads that silence conservatively, exactly as it reads a `@1.6` peer's.
 *
 * Added to `@1.0` in place rather than as `@1.1`, on the same terms the
 * three-state `deletion` was redefined: no released host or client speaks
 * this lane yet, so there is no peer to stay additive for.
 *
 * ## The security epoch, scoped honestly
 *
 * `securityEpoch` is HOST-LOCAL at `@1.0`. The host increments it when IT
 * learns of a permission change - today that means a cloud denial on the next
 * operation, or a permission frame from the room - persists it beside the lane
 * cursors, and stamps permission frames with it. Privileged unaries validate
 * against the host's current epoch, so a client acting on a stale epoch is
 * refused rather than served.
 *
 * An authoritative cloud->host revocation PUSH does not exist today and this
 * contract does not assume one. That propagation contract is recorded as open
 * work, not as a dependency of this lane, and the field is named for what it
 * is so a later reader cannot mistake it for a cloud-issued epoch. The honest
 * promise is access CESSATION, not retroactive erasure: a partitioned client
 * retains what it already decrypted.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import {
  epicLaneEpochFrameFields,
  epicLaneTextFrameFields,
} from "@traycer/protocol/host/epic/lane-cursor";
// The cloud-sync and migration-phase vocabularies are imported from the
// monolith rather than restated, so the lanes and the `@1` line that keeps
// serving released GUIs cannot drift into two spellings of one fact.
//
// The coupling runs one way and must be respected: both enums are FROZEN by
// `epic.subscribe@1.x`'s released baseline. A new member added to either const
// would grow a released line, silently, on a method whose name gives no hint it
// carries an enum - the `chatRunSettingsHarnessIdSchemaV10` trap. When this
// lane needs a value the monolith never shipped, fork a `...V11` copy HERE and
// leave the shared const alone.
import {
  epicCloudFreshnessSchema,
  epicCloudSyncStatusSchema,
  epicDurabilityPauseReasonSchemaV15,
  epicDurabilityStatusSchemaV15,
  epicLocalProtectionSchema,
  epicMigrationPhaseSchema,
  epicPromotionStateSchema,
} from "@traycer/protocol/host/epic/subscribe";
import {
  REFUSED_CHANGES_MAX,
  refusedChangeSchema,
} from "@traycer/protocol/host/epic/refused-changes";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { epicMigrationLessonSchema } from "@traycer/protocol/host/epic/migration-lesson";
import {
  epicArtifactPairSchema,
  epicArtifactPairSchemaV17,
  type EpicArtifactPair,
} from "@traycer/protocol/host/epic/artifact-pair";

const permissionRoleSchema = getRecordSchema(
  commonRecordRegistry,
  "permission-role",
  "latest",
);

/**
 * WHO deleted the epic, when the host observed a remote deletion.
 *
 * One shape used in TWO places - the `epicDeleted` transition frame and the
 * snapshot's current-state projection of it - rather than two flat field pairs
 * that could drift. Both members are nullable because attribution is
 * best-effort: the host may know the epic is gone without knowing who removed
 * it, and "deleted by nobody we can name" must stay renderable.
 */
export const epicDeletionAttributionSchema = lazySchema(() =>
  z.object({
    deletedByDisplayName: z.string().nullable(),
    deletedByTraycerUserId: z.string().nullable(),
  }),
);
export type EpicDeletionAttribution = z.infer<
  typeof epicDeletionAttributionSchema
>;

/**
 * Whether this epic has been deleted - as THREE states, not two.
 *
 * ## Why a discriminated union and not `attribution | null`
 *
 * The obvious shape - attribution when deleted, `null` otherwise - encodes two
 * states, and this fact has three. The third is "not established yet", and it
 * is not a hypothetical: the snapshot-first invariant obliges the host to send a
 * truthful snapshot BEFORE the epic is open (see the pre-open basis section in
 * the module doc), and at that point NOTHING ON DISK CAN ANSWER THIS QUESTION.
 *
 * Deletion leaves no local marker to read, in either direction. A local delete
 * UNLINKS the seed directory - the evidence is an absence, and an absence is
 * equally consistent with "never opened here". A remote delete leaves nothing at
 * all until the cloud room reports it. So a pre-open host that answered "not
 * deleted" would be asserting a fact it cannot observe, for an epic that may
 * have been deleted by a collaborator while this host was offline - and the
 * client would render a healthy session for an epic that no longer exists.
 *
 * `null` was already TAKEN by the two-state shape, meaning "not deleted". A
 * third state could only have been squeezed in by overloading it, which would
 * make the SAFE reading and the UNKNOWN reading the same wire value - exactly
 * the collapse the `dirty` tri-state exists to prevent one field over. So the
 * shape is redefined rather than extended, which is free here: the line is
 * unreleased.
 *
 * ## The states
 *
 * - `unknown`  - the host cannot answer yet. Render the epic, do NOT claim it
 *   is alive, and do not act on deletion either way. Resolves to one of the
 *   other two once the epic is open.
 * - `none`     - ESTABLISHED not-deleted. The host has an open room (or an
 *   authoritative local answer) and the epic is live.
 * - `deleted`  - the epic is gone, with whatever attribution the host has.
 *
 * `unknown` is NOT a one-way latch. A snapshot re-issued after an
 * `authorityEpoch` change may legitimately return to `unknown`, because a
 * replica replacement puts the host back in the pre-open state it was in the
 * first time.
 *
 * The `deleted` arm carries {@link epicDeletionAttributionSchema} - the SAME
 * shape the `epicDeleted` transition frame carries, so the transition and its
 * current-state projection cannot disagree about what attribution is. Nesting
 * it under the arm rather than beside the discriminator also means attribution
 * exists only where it is meaningful; there is no `unknown` state carrying a
 * vestigial null attribution for a reader to misinterpret.
 */
export const epicDeletionStatusSchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ state: z.literal("unknown") }),
    z.object({ state: z.literal("none") }),
    z.object({
      state: z.literal("deleted"),
      attribution: epicDeletionAttributionSchema,
    }),
  ]),
);
export type EpicDeletionStatus = z.infer<typeof epicDeletionStatusSchema>;

/**
 * The CURRENT state of a major migration, as the snapshot projects it.
 *
 * This exists because the control lane has no resume cursor, and that model is
 * only honest if the snapshot is COMPLETE. Without this field a client
 * reconnecting mid-migration receives a snapshot that says nothing about the
 * migration and cannot distinguish "no migration" from "a migration is running
 * and the next progress frame has not arrived yet" - while the state lane is
 * silently holding its own snapshot for the same migration. The client would
 * render an epic that appears merely slow, with no modal and no explanation,
 * for as long as the migration takes.
 *
 * Discriminated on `state` rather than flattened into nullable siblings so the
 * per-state fields cannot be read in a combination that never occurs (a
 * `reason` on a running migration, a `phase` on a failed one).
 *
 * - `running`   - started, and not yet finished or failed. `progress` is `null`
 *   between `migrationStarted` and the first `migrationProgress`, which is a
 *   real window a reconnect can land in - encoding it as `0 / 1` instead would
 *   claim a determinate fraction the host has not measured.
 * - `failed`    - terminal for this attempt; `epic.retryMigration` is the way
 *   out. `reason` carries the same host-side summary the `migrationFailed`
 *   frame does, and is likewise never rendered as product copy.
 * - `notAllowed` - the epic needs a migration this caller lacks the write
 *   access to perform. Terminal and NOT retryable, which is the whole reason it
 *   is a separate state rather than a `failed` with a particular reason.
 *
 * There is no `completed` state: a finished migration leaves the epic in its
 * ordinary condition under a new `authorityEpoch`, so `null` covers both "never
 * needed one" and "finished". Adding a terminal success state would create a
 * value every snapshot would have to carry forever with nothing to say.
 */
const epicMigrationStatusSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({
      state: z.literal("running"),
      progress: z
        .object({
          phase: epicMigrationPhaseSchema,
          chunksDone: z.number().int().nonnegative(),
          chunksTotal: z.number().int().positive(),
        })
        .nullable(),
    }),
    z.object({
      state: z.literal("failed"),
      reason: z.string(),
    }),
    z.object({
      state: z.literal("notAllowed"),
    }),
  ]),
);
// A wait explains an unchanged step. Older peers and unknown reasons leave
// the ordinary progress line in place.
const migrationWaitFields = {
  waitingFor: lazySchema(() =>
    z.literal("removal").optional().catch(undefined),
  ),
};

export const epicMigrationStatusSchema = lazySchema(() => {
  const [running, ...others] = epicMigrationStatusSchemaV10.options;
  return z.discriminatedUnion("state", [
    running.extend({
      progress: running.shape.progress
        .unwrap()
        .extend(migrationWaitFields)
        .nullable(),
    }),
    ...others,
  ]);
});
export type EpicMigrationStatus = z.infer<typeof epicMigrationStatusSchema>;

/**
 * The host-local authorization epoch for this epic/member.
 *
 * Monotonic per host and NOT comparable across hosts - it names how many times
 * THIS host has learned that the caller's access changed, which is a different
 * number on a peer host serving the same shared epic. A client keys it
 * alongside the `hostId` its tab is bound to, and never compares two hosts'
 * epochs.
 *
 * A number rather than an opaque string, unlike `authorityEpoch`: the only
 * useful operation is "is this newer than the one I acted under", which is an
 * ORDER, and the host is the sole writer so the order is well defined.
 */
export const epicSecurityEpochSchema = lazySchema(() =>
  z.number().int().nonnegative(),
);
export type EpicSecurityEpoch = z.infer<typeof epicSecurityEpochSchema>;

/**
 * The durability legs, carried on the `snapshot` and `cloudSyncStatus` frames.
 * See the module doc: the schemas are `epic.subscribe@1.6`'s own, every key is
 * optional, and an absent `durability` / `localProtection` means UNKNOWN.
 */
export const epicStatusDurabilityLegFields = {
  durability: lazySchema(() => epicDurabilityStatusSchemaV15.optional()),
  /** Meaningful only beside `durability: "paused"`. */
  pauseReason: lazySchema(() => epicDurabilityPauseReasonSchemaV15.optional()),
  /** Meaningful only beside `durability: "promoting"`. */
  promotionState: lazySchema(() => epicPromotionStateSchema.optional()),
  localProtection: lazySchema(() => epicLocalProtectionSchema.optional()),
  freshness: lazySchema(() => epicCloudFreshnessSchema.optional()),
} as const;

const epicStatusDurabilityLegsSchema = lazySchema(() =>
  z.object(epicStatusDurabilityLegFields),
);
export type EpicStatusDurabilityLegs = z.infer<
  typeof epicStatusDurabilityLegsSchema
>;

/**
 * The open request. `epicId` and nothing else - see the module doc for why
 * there is no resume cursor at `@1.0`.
 */
export const epicStatusSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
  }),
);
export type EpicStatusSubscribeOpenRequestV10 = z.infer<
  typeof epicStatusSubscribeOpenRequestSchemaV10
>;

/**
 * The atomic control-lane snapshot. Exactly one per subscribe / resubscribe
 * cycle, and the FIRST frame of that cycle.
 *
 * Receipt of this single frame IS snapshot completion - there is no sentinel
 * and no ordering contract over N separate frames, which is the shape
 * `epic.subscribe@1.1`'s `dirtySnapshot` settled on after the per-signal
 * alternative proved unorderable. Every field below is restated in full even
 * when unchanged since the previous cycle, because a client reconnecting has no
 * way to know what it missed.
 *
 * Before this frame arrives, every field it carries is UNKNOWN to the client -
 * emphatically including `dirty`, which must not render as clean.
 */
const epicStatusSubscribeSnapshotFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...epicLaneEpochFrameFields,
    securityEpoch: epicSecurityEpochSchema,
    /**
     * The caller's role on this epic, or `null` when the host cannot currently
     * attribute one. `null` is not "no access" - it is "not known here" - and a
     * client must gate on an authority check rather than reading it as a
     * permission verdict.
     */
    permissionRole: permissionRoleSchema.nullable(),
    /**
     * Host-observed cloud room state. Truthful even on a pre-open snapshot: a
     * host that has not opened the room has no cloud connection for this epic, so
     * `disconnected` is an OBSERVATION, not a placeholder, and it is the safe
     * direction (nothing renders as synced). Do not "fix" this into a tri-state -
     * unlike `dirty` and `deletion` below, this field has a truthful value in
     * every state the lane can be in.
     */
    cloudSyncStatus: epicCloudSyncStatusSchema,
    /**
     * The aggregate dirty flag, or `null` when the host cannot answer yet.
     *
     * Three states, mapping 1:1 onto the pill's `unknown | clean | dirty`.
     * `null` is not a default and never synthesized - it is the host stating that
     * it has not established dirtiness, which is the honest answer on a snapshot
     * emitted before the epic is open.
     *
     * Why it cannot be answered pre-open: dirtiness composes from LIVE CONNECTION
     * state, and the offline-teardown path folds a session's edits back into the
     * seed. Nothing on disk distinguishes a seed carrying unsynced offline edits
     * from a fully reconciled one. So `false` pre-open would be precisely the
     * false-clean claim this lane forbids - "all changes synced" over work the
     * cloud has never seen.
     *
     * `null` is NOT a one-way latch: a snapshot re-issued after an
     * `authorityEpoch` change may return to `null`, because a replica replacement
     * puts the host back in the pre-open state.
     */
    dirty: z.boolean().nullable(),
    /**
     * The current migration state, or `null` when no migration is running,
     * failed, or blocked. See {@link epicMigrationStatusSchema} - this field is
     * what makes the cursor-less model honest for a client that reconnects
     * mid-migration.
     *
     * Truthful pre-open, unlike its two neighbours: a migration is host-domain
     * state the host owns directly, so it knows whether one is running before any
     * room is open. This is in fact the reason a pre-open snapshot has to exist at
     * all - see the module doc.
     */
    migration: epicMigrationStatusSchemaV10.nullable(),
    /**
     * Whether the epic has been deleted - `unknown` / `none` / `deleted`, never a
     * bare nullable. See {@link epicDeletionStatusSchema} for why this fact needs
     * three states and why `null` could not be reused for the third.
     *
     * The current-state projection of the `epicDeleted` frame. Without it, a
     * client reconnecting after a deletion - a persisted tab list, or a reconnect
     * that raced the delete - would receive a snapshot describing a healthy
     * session for an epic that no longer exists, and could only learn otherwise
     * if a transition frame it already missed were somehow re-sent.
     */
    deletion: epicDeletionStatusSchema,
    ...epicLaneTextFrameFields,
  }),
);

/**
 * A permission transition, STAMPED with the epoch that produced it.
 *
 * The stamp is the point of the frame. A bare role change tells a client what
 * to render; the epoch tells it which of its in-flight privileged operations
 * were authorized under a verdict that no longer holds, which is what makes
 * "stop further hydration and mutation the moment any serving node learns"
 * enforceable rather than aspirational.
 */
const epicStatusSubscribePermissionChangedFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("permissionChanged"),
    ...epicLaneEpochFrameFields,
    securityEpoch: epicSecurityEpochSchema,
    permissionRole: permissionRoleSchema.nullable(),
    ...epicLaneTextFrameFields,
  }),
);

/**
 * Host-observed cloud room connection state. The client's own transport to
 * the host can be healthy while this is `disconnected`, which is exactly
 * why the pill cannot derive cloud freshness from its own socket.
 */
const epicStatusSubscribeCloudSyncStatusFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("cloudSyncStatus"),
    ...epicLaneEpochFrameFields,
    status: epicCloudSyncStatusSchema,
    ...epicLaneTextFrameFields,
  }),
);

export const epicStatusSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    // These two lead the tuple because `@1.1` below rebuilds the union from
    // it: the leg-carrying variants are replaced by position, and every other
    // variant is shared by reference so the two minors cannot drift apart in
    // any way except the legs.
    epicStatusSubscribeSnapshotFrameSchemaV10,
    epicStatusSubscribeCloudSyncStatusFrameSchemaV10,
    epicStatusSubscribePermissionChangedFrameSchemaV10,
    /**
     * Transition delta for the aggregate dirty flag, after this cycle's
     * `snapshot`. Absence means clean ONLY after that snapshot has been
     * received; before it, dirtiness is unknown.
     *
     * `dirty` here is a PLAIN BOOLEAN while the snapshot's is nullable, and the
     * asymmetry is deliberate rather than an oversight. A transition can only
     * be emitted once the host has established the fact - there is no event
     * "dirtiness became unknown", because the host does not un-learn it within a
     * subscription. So this frame carries `true` or `false` and never null, and
     * THE FIRST `dirtyChanged` AFTER A NULL SNAPSHOT IS WHAT ESTABLISHES THE
     * FACT: a client sitting on `unknown` leaves that state here, not by
     * timeout and not by assumption.
     *
     * Returning to unknown is possible, but it is a REPLICA event rather than a
     * dirtiness event: it arrives as an `authorityEpoch` change followed by a
     * fresh snapshot whose `dirty` is null again.
     */
    z.object({
      kind: z.literal("dirtyChanged"),
      ...epicLaneEpochFrameFields,
      dirty: z.boolean(),
      ...epicLaneTextFrameFields,
    }),
    /**
     * The host observed a REMOTE deletion of this epic - someone else deleted
     * it while this client had it open - carrying the attribution so the
     * renderer can force-close the tab and say who did it. One-shot and
     * terminal for the epic, not merely for this subscription.
     */
    z.object({
      kind: z.literal("epicDeleted"),
      ...epicLaneEpochFrameFields,
      /**
       * The same shape the snapshot's `deleted` field carries, deliberately:
       * the transition and its current-state projection must not be able to
       * disagree about what attribution IS.
       */
      attribution: epicDeletionAttributionSchema,
      ...epicLaneTextFrameFields,
    }),
    /**
     * A major migration is starting. Emitted before any `migrationProgress` so
     * the GUI can replace a silent skeleton with the migration modal
     * immediately.
     *
     * This is the CROSS-LANE half of the migration contract: while these frames
     * run, `epic.state.subscribe` holds its snapshot, and both lanes resume
     * from the post-migration `authorityEpoch`. That coordination replaces the
     * monolith's "migrate inside initialize" serialization, and it is a
     * designed contract precisely because it used to be an emergent one.
     */
    z.object({
      kind: z.literal("migrationStarted"),
      ...epicLaneEpochFrameFields,
      ...epicLaneTextFrameFields,
    }),
    /**
     * Progress for an in-flight migration. `chunksDone` / `chunksTotal` are an
     * opaque tick fraction for the active `phase`; only `upload` is
     * determinate, and for `prepare` / `finalize` the host sends `0 / 1` and
     * the renderer shows a spinner.
     */
    z.object({
      kind: z.literal("migrationProgress"),
      ...epicLaneEpochFrameFields,
      phase: epicMigrationPhaseSchema,
      chunksDone: z.number().int().nonnegative(),
      chunksTotal: z.number().int().positive(),
      ...epicLaneTextFrameFields,
    }),
    /**
     * Terminal for the ATTEMPT, not for the lane - and the distinction is the
     * whole point of the frame.
     *
     * Emitted INSTEAD of a fatal stream close, so the session stays alive and
     * the modal can drive `epic.retryMigration`, which reuses this very session.
     * A lane that closed here would take down the channel the Retry button
     * needs. See the failed-open ordering in the module doc: after this frame
     * the lane REMAINS OPEN and failure becomes a stable snapshot condition, so
     * a later attacher reads it off `snapshot.migration` rather than needing
     * this frame replayed.
     *
     * `reason` is a short, user-safe summary for host-side logging; the modal
     * copy is fixed and never renders this string.
     */
    z.object({
      kind: z.literal("migrationFailed"),
      ...epicLaneEpochFrameFields,
      reason: z.string(),
      ...epicLaneTextFrameFields,
    }),
    /**
     * This epic needs a major migration and the caller lacks the write access
     * to perform it. One-shot and terminal: the host does not attempt the
     * migration, so there is nothing to retry, which is the whole distinction
     * from `migrationFailed` - a retry from THIS caller can never succeed.
     */
    z.object({
      kind: z.literal("migrationNotAllowed"),
      ...epicLaneEpochFrameFields,
      ...epicLaneTextFrameFields,
    }),
    z.object({
      kind: z.literal("pong"),
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type EpicStatusSubscribeServerFrameV10 = z.infer<
  typeof epicStatusSubscribeServerFrameSchemaV10
>;

/**
 * The first `epic.status.subscribe` minor carrying the durability legs, and
 * therefore the floor the host must clear before putting them on the wire.
 *
 * Exported because the schema and the emission gate are ONE fact. The legs
 * were originally added to `@1.0` itself, on the reading that five optional
 * keys cannot break anyone; cli-v1.3.0 then shipped `@1.0`, and the release
 * baseline named the mistake. Optionality protects a NEW client reading an
 * OLD host - it does nothing for the case that matters here, an old client
 * strict-decoding a new host's extra keys.
 */
export const EPIC_STATUS_DURABILITY_LEGS_MINOR = 1;

/**
 * `@1.1` server frames: `@1.0` plus the durability legs on the two frames
 * that carry epic-level state (`snapshot`, `cloudSyncStatus`).
 *
 * Composed from `@1.0`'s tuple rather than restated. Sharing members with a
 * frozen minor normally invites a later edit to rewrite it silently; here the
 * direction is safe by construction (nothing may edit `@1.0` again) and the
 * released-baseline gate reddens on any attempt, so the composition buys the
 * stronger property instead: `@1.1` differs from `@1.0` in exactly the two
 * variants named below, and no reviewer has to diff 130 lines to believe it.
 */
const epicStatusSubscribeSnapshotFrameSchemaV11 = lazySchema(() =>
  epicStatusSubscribeSnapshotFrameSchemaV10.extend(
    epicStatusDurabilityLegFields,
  ),
);
/** Re-emitted whenever a leg moves, connection status unchanged or not - see
 * the module doc's durability section. */
const epicStatusSubscribeCloudSyncStatusFrameSchemaV11 = lazySchema(() =>
  epicStatusSubscribeCloudSyncStatusFrameSchemaV10.extend(
    epicStatusDurabilityLegFields,
  ),
);

export const epicStatusSubscribeServerFrameSchemaV11 = lazySchema(() => {
  // Read inside the thunk: a module-scope `.options` read builds `@1.0`'s
  // union at import.
  const [, , ...epicStatusSubscribeSharedFrameSchemasV10] =
    epicStatusSubscribeServerFrameSchemaV10.options;
  return z.discriminatedUnion("kind", [
    epicStatusSubscribeSnapshotFrameSchemaV11,
    epicStatusSubscribeCloudSyncStatusFrameSchemaV11,
    ...epicStatusSubscribeSharedFrameSchemasV10,
  ]);
});
export type EpicStatusSubscribeServerFrameV11 = z.infer<
  typeof epicStatusSubscribeServerFrameSchemaV11
>;

/**
 * The first `epic.status.subscribe` minor carrying `artifactSync`, and the
 * floor the host must clear before putting it on the wire.
 */
export const EPIC_STATUS_ARTIFACT_SYNC_MINOR = 2;

/**
 * Whether this task's artifacts are reaching the cloud, as far as the host can
 * say from the rooms it holds and the new artifacts it is holding for one.
 *
 * - `rooms`: `current` is nothing owed or every room carried; `retrying` is
 *   something on this host still trying on its own; `stopped` is a room owed
 *   the cloud that nothing will try again until a new credential or a new
 *   open. A surface must not promise a retry on `stopped`.
 * - `waitingNewArtifacts`: artifacts created on this host with no room yet.
 *
 * ABSENT MEANS UNKNOWN, as with the durability legs: a host that does not send
 * it has said nothing about the rooms, and a surface keeps what it showed
 * before this minor.
 */
export const epicArtifactSyncSchema = lazySchema(() =>
  z.object({
    rooms: z.enum(["current", "retrying", "stopped"]),
    waitingNewArtifacts: z.number().int().nonnegative(),
  }),
);
export type EpicArtifactSync = z.infer<typeof epicArtifactSyncSchema>;

const epicStatusArtifactSyncFields = {
  artifactSync: lazySchema(() => epicArtifactSyncSchema.optional()),
} as const;

/** `@1.2` server frames: `@1.1` plus `artifactSync` on the same two frames. */
const epicStatusSubscribeSnapshotFrameSchemaV12 = lazySchema(() =>
  epicStatusSubscribeSnapshotFrameSchemaV11.extend(
    epicStatusArtifactSyncFields,
  ),
);
const epicStatusSubscribeCloudSyncStatusFrameSchemaV12 = lazySchema(() =>
  epicStatusSubscribeCloudSyncStatusFrameSchemaV11.extend(
    epicStatusArtifactSyncFields,
  ),
);

export const epicStatusSubscribeServerFrameSchemaV12 = lazySchema(() => {
  const [, , ...epicStatusSubscribeSharedFrameSchemasV11] =
    epicStatusSubscribeServerFrameSchemaV11.options;
  return z.discriminatedUnion("kind", [
    epicStatusSubscribeSnapshotFrameSchemaV12,
    epicStatusSubscribeCloudSyncStatusFrameSchemaV12,
    ...epicStatusSubscribeSharedFrameSchemasV11,
  ]);
});
export type EpicStatusSubscribeServerFrameV12 = z.infer<
  typeof epicStatusSubscribeServerFrameSchemaV12
>;

/**
 * The first `epic.status.subscribe` minor carrying the chat migration: the
 * `chatMigrationResult` frame and the snapshot's `chatMigrationGeneration`.
 * The floor the host must clear before sending either.
 *
 * 1.3 is unreleased: no release tag speaks it, so its frame still grows in
 * place (`chatCreateReadiness`, unchecked reasons, `progress`). If `main` reaches its own 1.3 first, this
 * line is renumbered above main's at the merge, and this floor moves with
 * it. Once a released host speaks 1.3, a new field needs a new minor, a strip
 * below it and a `COMPATIBILITY.md` entry.
 */
export const EPIC_STATUS_CHAT_MIGRATION_MINOR = 3;

/**
 * A chat the chat migration names: its owner and its id, the key the task's
 * record listing uses. Only chats whose origin host is the host this lane is
 * bound to are ever named, and only those the recipient's own listing serves.
 */
export const epicChatMigrationChatSchema = lazySchema(() =>
  z.object({
    ownerUserId: z.string().min(1),
    chatId: z.string().min(1),
  }),
);
export type EpicChatMigrationChat = z.infer<typeof epicChatMigrationChatSchema>;

/** Only an unreachable restore can be retried by the person opening this chat. */
const epicChatMigrationUncheckedChatSchema = lazySchema(() =>
  epicChatMigrationChatSchema.extend({
    reason: z.enum(["no-evidence", "unreachable", "team"]),
  }),
);
export type EpicChatMigrationUncheckedChat = z.infer<
  typeof epicChatMigrationUncheckedChatSchema
>;

const chatCreateReadinessSchema = lazySchema(() =>
  z.enum(["unknown", "file-converting", "ready"]),
);
export type ChatCreateReadiness = z.infer<typeof chatCreateReadinessSchema>;

/**
 * Where the task's chats stand:
 * - `updating`: a run is labelling them now;
 * - `done`: the last run finished; its leftovers are in the lists;
 * - `waiting-for-next-open`: the task's chat file is still in its old format.
 *   It is updated in the background and finishes at the task's next fresh
 *   open, once nothing in it is running or open for a few minutes, or after a
 *   restart;
 * - `could-not-finish`: the last run stopped on `reason`.
 */
export const epicChatMigrationOutcomeSchema = lazySchema(() =>
  z.enum(["updating", "done", "waiting-for-next-open", "could-not-finish"]),
);
export type EpicChatMigrationOutcome = z.infer<
  typeof epicChatMigrationOutcomeSchema
>;

/** Why a run could not finish. A closed list: a new value is a new minor. */
export const epicChatMigrationReasonSchema = lazySchema(() =>
  z.enum([
    "storage",
    "newer-format",
    "label-write-failed",
    "label-mismatch",
    "unexpected-error",
  ]),
);
export type EpicChatMigrationReason = z.infer<
  typeof epicChatMigrationReasonSchema
>;

const epicChatMigrationCountSchema = lazySchema(() =>
  z.number().int().nonnegative(),
);

/**
 * The chat migration's state for this task on this host: why its chats with
 * no kind are read-only, and what Try again can do. Display only: the host
 * refuses a write to a chat that carries a reason whatever this frame said.
 *
 * ## When it is sent
 *
 * - once when a run with labelling work starts (`outcome: "updating"`);
 * - when a run ends, or, for a run that sent `updating` and ended with no
 *   result, the state as it stands after it;
 * - when a held chat file steps and `chatCreateReadiness` changes;
 * - restated right after every `snapshot`, from the current state. With no
 *   state at all it is the empty payload: `runId: 0`, `quiet: false`,
 *   `outcome: "done"`, `reason: null`, `kindlessAreUpdating: false`, empty
 *   lists and zero counts.
 *
 * ## Order
 *
 * A client resets its migration state on every `snapshot`, then for each
 * frame: a `generation` other than the snapshot's `chatMigrationGeneration`
 * is dropped; an empty state takes the frame; otherwise the frame is taken
 * only when its `seq` is higher than the one held. `seq` is one counter per
 * task per host process and grows on every change of this state, so a run's
 * result replaces its `updating`, and a stale frame never replaces a newer
 * one. `runId` names a run, for reports and logs; it does not order frames.
 *
 * ## The lists
 *
 * Per recipient: each names only chats the recipient's own record listing
 * serves, whose origin host is this lane's host. `counts` are task aggregates.
 *
 * - `kindlessAreUpdating`: every chat of this host with no kind is being
 *   updated while the file is held or a run is labelling;
 * - `chatCreateReadiness`: only a verified store format allows a blocked
 *   create to be sent again. Independent of the labelling outcome;
 * - `uncheckedChatIds`: chats without a verified label and why;
 * - `setAsideChatIds`: chats whose stored data could not be converted.
 *
 * On team computers there is no run. Each visible chat without a kind
 * is named unchecked with reason `team`, even on a runId 0 frame.
 */
const epicStatusSubscribeChatMigrationResultFrameSchemaV13 = lazySchema(() =>
  z.object({
    kind: z.literal("chatMigrationResult"),
    ...epicLaneEpochFrameFields,
    /** Matched to the snapshot's `chatMigrationGeneration`, never ordered. */
    generation: z.string().min(1),
    seq: z.number().int().nonnegative(),
    /** 0 when there has been no run; a real run starts at 1. */
    runId: z.number().int().nonnegative(),
    /** The run only rechecks chats that already could not be checked. */
    quiet: z.boolean(),
    outcome: epicChatMigrationOutcomeSchema,
    /** Set only on `could-not-finish`. */
    reason: epicChatMigrationReasonSchema.nullable(),
    kindlessAreUpdating: z.boolean(),
    chatCreateReadiness: chatCreateReadinessSchema,
    uncheckedChatIds: z.array(epicChatMigrationUncheckedChatSchema),
    setAsideChatIds: z.array(epicChatMigrationChatSchema),
    counts: z.object({
      labelled: epicChatMigrationCountSchema,
      unchecked: epicChatMigrationCountSchema,
      setAside: epicChatMigrationCountSchema,
      /** This host's chats with no kind on a file still in its old format. */
      waiting: epicChatMigrationCountSchema,
    }),
    /**
     * How many of the task's old chats on this host are updated, of how
     * many, across this host process's runs: `total` the chats any run listed
     * (set-aside ones included), `done` those given their kind. Sent while a
     * run walks, about every tenth, and with every result. `null` before any
     * run listed one; absent from a host before this field.
     */
    progress: z
      .object({
        done: epicChatMigrationCountSchema,
        total: epicChatMigrationCountSchema,
      })
      .nullable()
      .optional(),
    ...epicLaneTextFrameFields,
  }),
);

/**
 * `@1.3` snapshot: `@1.2`'s plus `chatMigrationGeneration`, the host process's
 * generation for this task, which every `chatMigrationResult` frame under this
 * snapshot carries as its `generation`.
 *
 * ABSENT MEANS NO MIGRATION STATE: a host that keeps none for this lane sends
 * no `chatMigrationResult`, and a client accepts none under this snapshot.
 */
/**
 * `@1.3` optional sync-status fields carried on `snapshot` and
 * `cloudSyncStatus` for room-free tasks whose outbound sync and inbound live
 * invalidation run on separate planes. Omitted means `false`, or none, so
 * legacy room-backed tasks and older hosts stay unchanged.
 */
const epicStatusNativeSyncFields = {
  /** True when the host's live-invalidation subscription for this task is not delivering. */
  liveUpdatesDelayed: lazySchema(() => z.boolean().optional()),
  /** True when the task's outbound sync batch is blocked by a refusal (e.g. forbidden). */
  outboundSyncBlocked: lazySchema(() => z.boolean().optional()),
  /**
   * This person's offline changes the server refused later, at most
   * {@link REFUSED_CHANGES_MAX}. Every frame carries the whole list; absent
   * means there are none or the host does not say.
   */
  refusedChanges: lazySchema(() =>
    z.array(refusedChangeSchema).max(REFUSED_CHANGES_MAX).optional(),
  ),
};

const epicStatusSubscribeSnapshotFrameSchemaV13 = lazySchema(() =>
  epicStatusSubscribeSnapshotFrameSchemaV12.extend({
    migration: epicMigrationStatusSchema.nullable(),
    chatMigrationGeneration: z.string().min(1).optional(),
    ...epicStatusNativeSyncFields,
  }),
);

const epicStatusSubscribeCloudSyncStatusFrameSchemaV13 = lazySchema(() =>
  epicStatusSubscribeCloudSyncStatusFrameSchemaV12.extend(
    epicStatusNativeSyncFields,
  ),
);

/** `@1.3` server frames: `@1.2` with the `@1.3` snapshot/status fields and `chatMigrationResult`. */
export const epicStatusSubscribeServerFrameSchemaV13 = lazySchema(() => {
  const [, , permission, dirty, deleted, started, progress, ...rest] =
    epicStatusSubscribeServerFrameSchemaV12.options;
  return z.discriminatedUnion("kind", [
    epicStatusSubscribeSnapshotFrameSchemaV13,
    epicStatusSubscribeCloudSyncStatusFrameSchemaV13,
    permission,
    dirty,
    deleted,
    started,
    progress.extend(migrationWaitFields),
    ...rest,
    epicStatusSubscribeChatMigrationResultFrameSchemaV13,
  ]);
});
export type EpicStatusSubscribeServerFrameV13 = z.infer<
  typeof epicStatusSubscribeServerFrameSchemaV13
>;

/**
 * The minor from which the `snapshot` carries `artifactPair` and the
 * `artifactPairSelected` frame exists.
 */
export const EPIC_STATUS_ARTIFACT_PAIR_MINOR = 4;

/**
 * `@1.4` snapshot: `@1.3`'s plus `artifactPair` (`artifact-pair.ts`), the pair
 * that serves this task's artifacts under the snapshot's `authorityEpoch`.
 *
 * - **A pair** once the server has decided the selection for this epoch,
 *   whether or not the epic is open yet.
 * - **`null`** only while the selection is still undecided: not established,
 *   as `dirty` is not on a pre-open snapshot. A snapshot sent then, such as
 *   one carrying a running or failed migration, says `null` rather than being
 *   held back, and may precede authorization. `null` selects nothing, exactly
 *   as a refused open selects nothing. The first `artifactPairSelected` after
 *   it establishes the pair.
 * - **`none`** exactly when `deletion` is `deleted`. A deleted task's snapshot
 *   selects nothing, and only a deleted task's snapshot names `none`. The
 *   pool's report of a deleted task, which it sends without reading the task,
 *   is one, and it carries `permissionRole: null`. A client that applies
 *   `epicDeleted` holds `none` too.
 *
 * `null` is not a one-way latch: a snapshot re-issued after an
 * `authorityEpoch` change may return to it, as `dirty` may.
 *
 * Which server sends `null`, and when:
 * - **A computer**, only on a pre-open snapshot whose selection is still
 *   undecided: for example during a major migration, before authorization.
 * - **The pool never does on a live task.** It decides the selection after
 *   the grant, before the live snapshot and before any root work, so every
 *   live snapshot it sends names the pair. Its deleted-task report names
 *   `none`.
 *
 * The schema admits `null` from any server, so a client handles it the same
 * from every server, and never treats it as an error.
 */
const epicStatusSubscribeSnapshotFrameSchemaV14 = lazySchema(() =>
  epicStatusSubscribeSnapshotFrameSchemaV13
    .extend({
      artifactPair: z
        .union([epicArtifactPairSchema, z.literal("none")])
        .nullable(),
    })
    .superRefine(refineNoPairExactlyWhenDeleted),
);

/**
 * The selection for this `authorityEpoch`, established after a snapshot whose
 * `artifactPair` is `null`. Its current-state projection is the snapshot's
 * `artifactPair`.
 *
 * The selection is one per session, task and epoch; its delivery is per
 * status subscription. Each subscription whose latest snapshot in this epoch
 * said `null` gets this frame once, when the selection is decided, so two
 * subscriptions waiting in the same pre-open epoch each get it, naming the
 * same pair. If the epoch moves before the selection, the new epoch's
 * snapshot, or this frame after it, carries the answer.
 *
 * Never sent before the open is authorized: the selection is made only after
 * authorization. Only a computer sends it, after a pre-open snapshot; the pool
 * names the pair on its live snapshot and never needs it. It never changes a
 * selection: a server that would select differently ends the epoch, and the
 * fresh snapshot carries the new answer (`artifact-pair.ts`).
 */
const epicStatusSubscribeArtifactPairSelectedFrameSchemaV14 = lazySchema(() =>
  z.object({
    kind: z.literal("artifactPairSelected"),
    ...epicLaneEpochFrameFields,
    artifactPair: epicArtifactPairSchema,
    ...epicLaneTextFrameFields,
  }),
);

function refineNoPairExactlyWhenDeleted(
  frame: {
    readonly artifactPair: EpicArtifactPair | "none" | null;
    readonly deletion: EpicDeletionStatus;
  },
  ctx: z.RefinementCtx,
): void {
  if ((frame.artifactPair === "none") === (frame.deletion.state === "deleted"))
    return;
  ctx.addIssue({
    code: "custom",
    path: ["artifactPair"],
    message: "A snapshot names no pair exactly when its task is deleted.",
  });
}

/**
 * `@1.4` server frames: `@1.3` with the `@1.4` snapshot, plus
 * `artifactPairSelected`.
 */
export const epicStatusSubscribeServerFrameSchemaV14 = lazySchema(() => {
  const [, ...epicStatusSubscribeSharedFrameSchemasV13] =
    epicStatusSubscribeServerFrameSchemaV13.options;
  return z.discriminatedUnion("kind", [
    epicStatusSubscribeSnapshotFrameSchemaV14,
    ...epicStatusSubscribeSharedFrameSchemasV13,
    epicStatusSubscribeArtifactPairSelectedFrameSchemaV14,
  ]);
});
export type EpicStatusSubscribeServerFrameV14 = z.infer<
  typeof epicStatusSubscribeServerFrameSchemaV14
>;

/**
 * The minor from which `snapshot` and `cloudSyncStatus` carry `conversionLoss`.
 */
export const EPIC_STATUS_CONVERSION_LOSS_MINOR = 5;

export const epicConversionLossItemSchema = lazySchema(() =>
  z.object({
    name: z.string(),
    kind: z.enum(["document", "canvas", "file"]),
    why: z.enum(["older", "partial", "lost"]),
  }),
);
export type EpicConversionLossItem = z.infer<
  typeof epicConversionLossItemSchema
>;

export const epicConversionLossSchema = lazySchema(() =>
  z.object({
    items: z.array(epicConversionLossItemSchema),
    more: z.number().int().nonnegative(),
  }),
);
export type EpicConversionLoss = z.infer<typeof epicConversionLossSchema>;

const epicStatusSubscribeSnapshotFrameSchemaV15 = lazySchema(() =>
  epicStatusSubscribeSnapshotFrameSchemaV13
    .extend({
      artifactPair: z
        .union([epicArtifactPairSchema, z.literal("none")])
        .nullable(),
      conversionLoss: epicConversionLossSchema.optional(),
    })
    .superRefine(refineNoPairExactlyWhenDeleted),
);

const epicStatusSubscribeCloudSyncStatusFrameSchemaV15 = lazySchema(() =>
  epicStatusSubscribeCloudSyncStatusFrameSchemaV13.extend({
    conversionLoss: epicConversionLossSchema.optional(),
  }),
);

/**
 * `@1.5` server frames: `@1.4` plus optional `conversionLoss` on `snapshot`
 * and `cloudSyncStatus`.
 */
export const epicStatusSubscribeServerFrameSchemaV15 = lazySchema(() => {
  const [, , ...epicStatusSubscribeSharedFrameSchemasV13] =
    epicStatusSubscribeServerFrameSchemaV13.options;
  return z.discriminatedUnion("kind", [
    epicStatusSubscribeSnapshotFrameSchemaV15,
    epicStatusSubscribeCloudSyncStatusFrameSchemaV15,
    ...epicStatusSubscribeSharedFrameSchemasV13,
    epicStatusSubscribeArtifactPairSelectedFrameSchemaV14,
  ]);
});
export type EpicStatusSubscribeServerFrameV15 = z.infer<
  typeof epicStatusSubscribeServerFrameSchemaV15
>;

/** The minor from which `snapshot` and `cloudSyncStatus` carry `lesson`. */
export const EPIC_STATUS_LESSON_MINOR = 6;

/**
 * Each of the two frames states the word as it is when the frame is sent, so
 * one without `lesson` takes back the word before it. No other frame says
 * anything about it. A word this build does not know reads as absent.
 */
const epicStatusLessonFields = {
  lesson: lazySchema(() =>
    epicMigrationLessonSchema.optional().catch(undefined),
  ),
};

const epicStatusSubscribeSnapshotFrameSchemaV16 = lazySchema(() =>
  epicStatusSubscribeSnapshotFrameSchemaV15.safeExtend(epicStatusLessonFields),
);

const epicStatusSubscribeCloudSyncStatusFrameSchemaV16 = lazySchema(() =>
  epicStatusSubscribeCloudSyncStatusFrameSchemaV15.extend(
    epicStatusLessonFields,
  ),
);

/**
 * `@1.6` server frames: `@1.5` plus optional `lesson` on `snapshot` and
 * `cloudSyncStatus`.
 */
export const epicStatusSubscribeServerFrameSchemaV16 = lazySchema(() => {
  const [, , ...epicStatusSubscribeSharedFrameSchemasV15] =
    epicStatusSubscribeServerFrameSchemaV15.options;
  return z.discriminatedUnion("kind", [
    epicStatusSubscribeSnapshotFrameSchemaV16,
    epicStatusSubscribeCloudSyncStatusFrameSchemaV16,
    ...epicStatusSubscribeSharedFrameSchemasV15,
  ]);
});
export type EpicStatusSubscribeServerFrameV16 = z.infer<
  typeof epicStatusSubscribeServerFrameSchemaV16
>;

/** Status can name the read pair only on this minor and later. */
export const EPIC_STATUS_ARTIFACT_READ_PAIR_MINOR = 7;

const epicStatusSubscribeSnapshotFrameSchemaV17 = lazySchema(() =>
  epicStatusSubscribeSnapshotFrameSchemaV13
    .extend({
      artifactPair: z
        .union([epicArtifactPairSchemaV17, z.literal("none")])
        .nullable(),
      conversionLoss: epicConversionLossSchema.optional(),
      ...epicStatusLessonFields,
    })
    .superRefine(refineNoPairExactlyWhenDeleted),
);
const epicStatusSubscribeArtifactPairSelectedFrameSchemaV17 = lazySchema(() =>
  epicStatusSubscribeArtifactPairSelectedFrameSchemaV14.extend({
    artifactPair: epicArtifactPairSchemaV17,
  }),
);

export const epicStatusSubscribeServerFrameSchemaV17 = lazySchema(() => {
  const [, , ...epicStatusSubscribeSharedFrameSchemasV13] =
    epicStatusSubscribeServerFrameSchemaV13.options;
  return z.discriminatedUnion("kind", [
    epicStatusSubscribeSnapshotFrameSchemaV17,
    epicStatusSubscribeCloudSyncStatusFrameSchemaV16,
    ...epicStatusSubscribeSharedFrameSchemasV13,
    epicStatusSubscribeArtifactPairSelectedFrameSchemaV17,
  ]);
});
export type EpicStatusSubscribeServerFrameV17 = z.infer<
  typeof epicStatusSubscribeServerFrameSchemaV17
>;

function epicStatusFrameBelowLesson(
  frame: EpicStatusSubscribeServerFrameV16,
): EpicStatusSubscribeServerFrameV15 {
  if (frame.kind !== "snapshot" && frame.kind !== "cloudSyncStatus") {
    return frame;
  }
  const { lesson: _lesson, ...projected } = frame;
  return projected;
}

function stripConversionLoss<
  Frame extends Extract<
    EpicStatusSubscribeServerFrameV15,
    { readonly kind: "snapshot" | "cloudSyncStatus" }
  >,
>(frame: Frame): Omit<Frame, "conversionLoss"> {
  if (!("conversionLoss" in frame)) return frame;
  const { conversionLoss: _conversionLoss, ...rest } = frame;
  return rest;
}

/**
 * The downgrade bridge for a peer below {@link EPIC_STATUS_LESSON_MINOR},
 * {@link EPIC_STATUS_CONVERSION_LOSS_MINOR},
 * {@link EPIC_STATUS_ARTIFACT_PAIR_MINOR},
 * {@link EPIC_STATUS_CHAT_MIGRATION_MINOR},
 * {@link EPIC_STATUS_ARTIFACT_SYNC_MINOR} or
 * {@link EPIC_STATUS_DURABILITY_LEGS_MINOR}: the frame as that peer's minor
 * carries it, or `null` when that minor has no such frame and nothing is sent.
 *
 * The host composes `@1.4` frames unconditionally and projects here, per
 * SUBSCRIBER, on the way out. Per subscriber rather than per frame because the
 * `cloudSyncStatus` frame is a BROADCAST: one session fans a single frame out
 * to subscribers that negotiated different minors, so a decision taken where
 * the frame is built would have to be right for all of them at once, and
 * cannot be.
 *
 * A peer below `@1.4` gets no `artifactPair` and no `artifactPairSelected`: it
 * reads the connection's negotiated `epic.state.subscribe` major, as before. A
 * peer below `@1.3` gets
 * no `chatMigrationResult` and no `chatMigrationGeneration`: it keeps today's
 * chat behaviour, and the host's own refusals still apply to it.
 */
export function epicStatusFrameForNegotiatedMinor(
  frame: EpicStatusSubscribeServerFrameV16,
  negotiatedMinor: number,
):
  | EpicStatusSubscribeServerFrameV16
  | EpicStatusSubscribeServerFrameV15
  | EpicStatusSubscribeServerFrameV14
  | EpicStatusSubscribeServerFrameV13
  | null {
  if (negotiatedMinor >= EPIC_STATUS_LESSON_MINOR) return frame;
  const withoutLesson = epicStatusFrameBelowLesson(frame);
  if (negotiatedMinor >= EPIC_STATUS_CONVERSION_LOSS_MINOR)
    return withoutLesson;
  const withoutConversionLoss: EpicStatusSubscribeServerFrameV14 =
    withoutLesson.kind === "snapshot"
      ? stripConversionLoss(withoutLesson)
      : withoutLesson.kind === "cloudSyncStatus"
        ? stripConversionLoss(withoutLesson)
        : withoutLesson;
  if (negotiatedMinor >= EPIC_STATUS_ARTIFACT_PAIR_MINOR)
    return withoutConversionLoss;
  if (withoutConversionLoss.kind === "artifactPairSelected") return null;
  if (withoutConversionLoss.kind === "snapshot") {
    const { artifactPair: _artifactPair, ...belowArtifactPair } =
      withoutConversionLoss;
    return epicStatusFrameBelowArtifactPair(belowArtifactPair, negotiatedMinor);
  }
  return epicStatusFrameBelowArtifactPair(
    withoutConversionLoss,
    negotiatedMinor,
  );
}

/**
 * The projection for a server whose status line stops below
 * {@link EPIC_STATUS_ARTIFACT_PAIR_MINOR}. Such a server composes `@1.3`
 * frames, which carry no `artifactPair` and no `artifactPairSelected`, and
 * projects each one here per subscriber, for a negotiated minor from 0 to 3.
 * At 3 the frame passes unchanged. Below 3 it is the frame as that minor
 * carries it, or `null` when that minor has no such frame and nothing is sent.
 */
export function epicStatusFrameBelowArtifactPair(
  frame: EpicStatusSubscribeServerFrameV13,
  negotiatedMinor: number,
): EpicStatusSubscribeServerFrameV13 | null {
  if (negotiatedMinor >= EPIC_STATUS_CHAT_MIGRATION_MINOR) return frame;
  if (frame.kind === "chatMigrationResult") return null;
  if (frame.kind === "migrationProgress") {
    const { waitingFor: _waitingFor, ...progress } = frame;
    return progress;
  }
  if (frame.kind === "snapshot") {
    const {
      chatMigrationGeneration: _chatMigrationGeneration,
      liveUpdatesDelayed: _liveUpdatesDelayed,
      outboundSyncBlocked: _outboundSyncBlocked,
      refusedChanges: _refusedChanges,
      ...projected
    } = frame;
    const { migration } = projected;
    if (migration?.state === "running" && migration.progress !== null) {
      const { waitingFor: _waitingFor, ...progress } = migration.progress;
      projected.migration = { state: "running", progress };
    }
    return epicStatusFrameBelowChatMigration(projected, negotiatedMinor);
  }
  if (frame.kind === "cloudSyncStatus") {
    const {
      liveUpdatesDelayed: _liveUpdatesDelayed,
      outboundSyncBlocked: _outboundSyncBlocked,
      refusedChanges: _refusedChanges,
      ...projected
    } = frame;
    return epicStatusFrameBelowChatMigration(projected, negotiatedMinor);
  }
  return epicStatusFrameBelowChatMigration(frame, negotiatedMinor);
}

/**
 * The `@1.2` frame for a peer below `@1.3`.
 *
 * Dropping keys rather than refusing to send: the legs are decoration on
 * frames that carry epoch, role, sync status and dirtiness. An `@1.0` peer is
 * entitled to all of that, and its own absence rule already reads a missing
 * `durability` as UNKNOWN - which is exactly what it is, from a host that
 * cannot tell it.
 */
function epicStatusFrameBelowChatMigration(
  frame: EpicStatusSubscribeServerFrameV12,
  negotiatedMinor: number,
): EpicStatusSubscribeServerFrameV10 {
  if (negotiatedMinor >= EPIC_STATUS_ARTIFACT_SYNC_MINOR) {
    // Each minor is a superset of the last in TYPE as well as on the wire, so
    // the frame passes through unchanged and the return type stays honest:
    // every `@1.0` reader can read it, it just ignores what it does not know.
    return frame;
  }
  if (frame.kind !== "snapshot" && frame.kind !== "cloudSyncStatus") {
    return frame;
  }
  const { artifactSync: _artifactSync, ...withoutArtifactSync } = frame;
  if (negotiatedMinor >= EPIC_STATUS_DURABILITY_LEGS_MINOR) {
    return withoutArtifactSync;
  }
  const {
    durability: _durability,
    pauseReason: _pauseReason,
    promotionState: _promotionState,
    localProtection: _localProtection,
    freshness: _freshness,
    ...projected
  } = withoutArtifactSync;
  return projected;
}

/**
 * `ping` and nothing else.
 *
 * The monolith carried a `retryMigration` CLIENT frame, and that is the one
 * thing deliberately not ported: a retry is a command, it needs a reply, and a
 * frame on a fire-and-forget stream can give it neither. It moves to
 * `epic.retryMigration` as a unary.
 */
export const epicStatusSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type EpicStatusSubscribeClientFrameV10 = z.infer<
  typeof epicStatusSubscribeClientFrameSchemaV10
>;

export const epicStatusSubscribeV10 = defineStreamRpcContract({
  method: "epic.status.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: epicStatusSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStatusSubscribeServerFrameSchemaV10,
  clientFrameSchema: epicStatusSubscribeClientFrameSchemaV10,
});

/** Additive minor: same open request and client frames; the durability legs
 * join the `snapshot` and `cloudSyncStatus` server frames. `@1.0` shipped in
 * cli-v1.3.0 and is frozen there. */
export const epicStatusSubscribeV11 = defineStreamRpcContract({
  method: "epic.status.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: epicStatusSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStatusSubscribeServerFrameSchemaV11,
  clientFrameSchema: epicStatusSubscribeClientFrameSchemaV10,
});

/** Additive minor: `artifactSync` joins the same two server frames. */
export const epicStatusSubscribeV12 = defineStreamRpcContract({
  method: "epic.status.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: epicStatusSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStatusSubscribeServerFrameSchemaV12,
  clientFrameSchema: epicStatusSubscribeClientFrameSchemaV10,
});

/** Additive minor: the `chatMigrationResult` frame, and the snapshot's
 * `chatMigrationGeneration` it is matched to. */
export const epicStatusSubscribeV13 = defineStreamRpcContract({
  method: "epic.status.subscribe",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: epicStatusSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStatusSubscribeServerFrameSchemaV13,
  clientFrameSchema: epicStatusSubscribeClientFrameSchemaV10,
});

/** Additive minor: the snapshot's `artifactPair`, and the
 * `artifactPairSelected` frame that establishes it. */
export const epicStatusSubscribeV14 = defineStreamRpcContract({
  method: "epic.status.subscribe",
  schemaVersion: { major: 1, minor: 4 } as const,
  openRequestSchema: epicStatusSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStatusSubscribeServerFrameSchemaV14,
  clientFrameSchema: epicStatusSubscribeClientFrameSchemaV10,
});

/** Additive minor: optional `conversionLoss` on `snapshot` and `cloudSyncStatus`. */
export const epicStatusSubscribeV15 = defineStreamRpcContract({
  method: "epic.status.subscribe",
  schemaVersion: { major: 1, minor: 5 } as const,
  openRequestSchema: epicStatusSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStatusSubscribeServerFrameSchemaV15,
  clientFrameSchema: epicStatusSubscribeClientFrameSchemaV10,
});

/** Additive minor: optional `lesson` on `snapshot` and `cloudSyncStatus`. */
export const epicStatusSubscribeV16 = defineStreamRpcContract({
  method: "epic.status.subscribe",
  schemaVersion: { major: 1, minor: 6 } as const,
  openRequestSchema: epicStatusSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStatusSubscribeServerFrameSchemaV16,
  clientFrameSchema: epicStatusSubscribeClientFrameSchemaV10,
});

/** Additive minor: the host can select the artifact read and notice pair. */
export const epicStatusSubscribeV17 = defineStreamRpcContract({
  method: "epic.status.subscribe",
  schemaVersion: {
    major: 1,
    minor: EPIC_STATUS_ARTIFACT_READ_PAIR_MINOR,
  } as const,
  openRequestSchema: epicStatusSubscribeOpenRequestSchemaV10,
  serverFrameSchema: epicStatusSubscribeServerFrameSchemaV17,
  clientFrameSchema: epicStatusSubscribeClientFrameSchemaV10,
});
