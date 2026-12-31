/**
 * `artifact.subscribe@1.0` - the DOC lane: one artifact body, bidirectionally
 * synced.
 *
 * Open a binary lane per open tile so a connection need not fetch every
 * body. Yjs handles concurrent edits. The records lane carries typed rows.
 *
 * ## Attach IS the open request
 *
 * A per-artifact lane needs no attach or detach client frames: opening the
 * stream attaches, and closing it detaches.
 *
 * ## Every attach names its generations - both of them
 *
 * Two independent identities are checked at open, and conflating them is how
 * histories get spliced:
 *
 * - `authorityEpoch` - the EPIC's replica identity, the same value
 *   `epic.state.subscribe` stamps. Required and non-null: a tile can only
 *   render a body for an artifact it learned about from the records lane, so
 *   the epoch is always in hand, and making it optional would only create a
 *   path where the check is silently skipped. An attach naming an epoch the
 *   host is not serving is refused with a terminal
 *   `unavailable / staleAuthorityEpoch`; the client re-reads the records lane
 *   and reattaches.
 * - `docGuid` - the BODY's identity, inside the seed offer below. An artifact
 *   deleted and recreated keeps neither, and a delta computed against the
 *   wrong one would union two logically different documents.
 *
 * The failure modes are deliberately different because the remedies are: a
 * stale epoch means the client's whole epic view is void, while a stale doc
 * guid means only this body must be re-seeded - which the host does silently,
 * by answering with a full `doc` frame instead of a delta.
 *
 * ## No windowing, deliberately
 *
 * Artifact bodies are typically smaller than chat transcripts. Revisit
 * windowing if telemetry shows unusually large bodies.
 *
 * ## Awareness lives here, and root awareness is gone
 *
 * Carets use the artifact document's awareness. Root awareness has no
 * consumer.
 */
import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  epicLaneAuthorityEpochSchema,
  epicLaneEpochFrameFields,
  epicLaneTextFrameFields,
} from "@traycer/protocol/host/epic/lane-cursor";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { epicIndexIdentityGuardSchema } from "@traycer/protocol/host/epic/index-export";

/**
 * The state a reattaching client already holds for THIS body, so the host can
 * answer with a Yjs delta instead of re-shipping the document.
 *
 * Pair the vector with its document identity so a recreated artifact cannot
 * merge unrelated histories. Keep the offer optional without a default.
 * Adding an absent key during parsing would split subscription cache keys.
 */
export const artifactSubscribeSeedOfferSchema = lazySchema(() =>
  z.object({
    /**
     * The `docGuid` this client's replica was seeded from - taken off the `doc`
     * frame that seeded it, never derived from `artifactId`. A body that was
     * deleted and recreated has a NEW guid under the same artifact id, so the
     * artifact id cannot answer "is my replica the same document as yours".
     */
    knownDocGuid: z.string().min(1),
    /**
     * Base64 `Y.encodeStateVector` of the replica the client still holds. The
     * host answers `Y.encodeStateAsUpdate(doc, thisVector)` - everything it has
     * that the client does not.
     */
    stateVectorBase64: z.string().min(1),
  }),
);
export type ArtifactSubscribeSeedOffer = z.infer<
  typeof artifactSubscribeSeedOfferSchema
>;

export const artifactSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    artifactId: z.string().min(1),
    /**
     * Use the records lane's authorityEpoch for the epic generation.
     */
    authorityEpoch: epicLaneAuthorityEpochSchema,
    seedOffer: artifactSubscribeSeedOfferSchema.optional(),
  }),
);
export type ArtifactSubscribeOpenRequestV10 = z.infer<
  typeof artifactSubscribeOpenRequestSchemaV10
>;

/**
 * WHY a body is not being served.
 *
 * Clients branch on the closed code to reattach or show unavailability.
 * Adding a reason requires a new minor. Reserve free text for logs.
 *
 * - `staleAuthorityEpoch` - the attach named an epoch this host is not serving.
 *   Always terminal. The client's whole epic view is void: re-read
 *   `epic.state.subscribe`, then reattach under the epoch it reports.
 * - `artifactNotFound` - no such artifact under this epic at this epoch, or it
 *   is tombstoned. Terminal; the records lane is authoritative about why.
 * - `bodyUnavailable` - the artifact exists and the host cannot currently
 *   materialize its body. NOT necessarily terminal - see `terminal`.
 */
export const artifactSubscribeUnavailableCodeSchema = lazySchema(() =>
  z.enum(["staleAuthorityEpoch", "artifactNotFound", "bodyUnavailable"]),
);
export type ArtifactSubscribeUnavailableCode = z.infer<
  typeof artifactSubscribeUnavailableCodeSchema
>;

/**
 * Repeat the request's artifactId to identify multiplexed frames in logs
 * and captures. A mismatch is a host bug. Never reroute the frame.
 */
const artifactSubscribeAddressFields = {
  artifactId: lazySchema(() => z.string().min(1)),
} as const;

/**
 * The body is not being served. `code` says what a client should DO; `reason`
 * is a short host-side summary for logs and must never be parsed or rendered
 * as product copy.
 */
const artifactSubscribeUnavailableFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("unavailable"),
    ...epicLaneEpochFrameFields,
    ...artifactSubscribeAddressFields,
    code: artifactSubscribeUnavailableCodeSchema,
    reason: z.string(),
    /**
     * Whether this lane is finished. `true` means no later frame will arrive
     * on this subscription and the client must close and (if it still wants
     * the body) reattach; `false` means the host is retrying and the tile
     * should show a transient unavailable state without tearing down.
     *
     * bodyUnavailable can be transient or terminal, so the code alone
     * cannot tell clients whether the host will retry.
     */
    terminal: z.boolean(),
    hasBinaryPayload: z.literal(false),
  }),
);

export const MAX_ARTIFACT_SEED_SNAPSHOT_BASE64_CHARS = 4096;

/** The producing editor's coverage at the exact revision fold. */
export const artifactSeedCoverageSchema = lazySchema(() =>
  z.strictObject({
    docGuid: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[\x20-\x7e]+$/u),
    snapshotBase64: z
      .base64()
      .min(4)
      .max(MAX_ARTIFACT_SEED_SNAPSHOT_BASE64_CHARS)
      .refine((value) => {
        if (value.endsWith("==")) return /[AQgw]==$/u.test(value);
        if (value.endsWith("=")) return /[AEIMQUYcgkosw048]=$/u.test(value);
        return true;
      }),
  }),
);
export type ArtifactSeedCoverage = z.infer<typeof artifactSeedCoverageSchema>;

/**
 * The body seed. Binary payload is either a full
 * `Y.encodeStateAsUpdate` over the host's doc, or a DELTA against the
 * client's offer - `seededFromOffer` is the only thing that distinguishes
 * them, and it is load-bearing.
 */
const artifactSubscribeDocFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("doc"),
    ...epicLaneEpochFrameFields,
    ...artifactSubscribeAddressFields,
    /**
     * The identity of the document these bytes belong to. A client whose
     * offer named a DIFFERENT guid must discard its replica and install this
     * one wholesale - that is the reseed, and it is how a deleted-and-
     * recreated artifact can never splice histories.
     */
    docGuid: z.string().min(1),
    /**
     * Base64 `Y.encodeStateVector` of the host's doc AFTER the bytes carried
     * here. The client's coverage watermark for this body: compare it against
     * the local replica to decide whether the body is converged or still owes
     * the host an update.
     */
    stateVectorBase64: z.string(),
    /**
     * Present ONLY when the payload is a delta against the offer this client
     * sent - i.e. the bytes are NOT self-sufficient and MUST be merged into
     * the very replica that produced the offer.
     *
     * Absence means a full seed, and every non-delta case is deliberately
     * indistinguishable: a cold attach, an offer whose `knownDocGuid` did not
     * match, an unparseable state vector, and any host-side fallback all look
     * identical. A full seed is always safe to install, so collapsing them
     * removes every branch where a client could mistake one for the other.
     *
     * Absence is the sole full-seed marker. Both forms use Y.applyUpdate,
     * but merge a delta into the existing document because it may omit
     * bytes the client already holds.
     */
    seededFromOffer: z.literal(true).optional(),
    hasBinaryPayload: z.literal(true),
  }),
);

/**
 * An incremental update to the body identified by `docGuid`. A client that
 * holds a different guid must DROP these rather than apply them: they describe
 * a document it does not have.
 */
const artifactSubscribeDocUpdateFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("docUpdate"),
    ...epicLaneEpochFrameFields,
    ...artifactSubscribeAddressFields,
    docGuid: z.string().min(1),
    hasBinaryPayload: z.literal(true),
  }),
);

/**
 * Coverage acknowledgement for updates the CLIENT pushed: the host's state
 * vector after applying them.
 *
 * Text-only and separate from `docUpdate` because it carries no bytes - it
 * answers "how much of what I sent have you got", which is what lets a client
 * retire its unsynced watermark without waiting for its own edit to echo back
 * through the room.
 */
const artifactSubscribeDocAckFrameSchemaV10 = lazySchema(() =>
  z.object({
    kind: z.literal("docAck"),
    ...epicLaneEpochFrameFields,
    ...artifactSubscribeAddressFields,
    docGuid: z.string().min(1),
    coverageStateVectorBase64: z.string(),
    hasBinaryPayload: z.literal(false),
  }),
);

export const artifactSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    artifactSubscribeDocFrameSchemaV10,
    artifactSubscribeDocUpdateFrameSchemaV10,
    artifactSubscribeDocAckFrameSchemaV10,
    /**
     * Awareness (carets, selections, presence) for this body.
     *
     * EPHEMERA: fire-and-forget, never cursored, and loss is correct behaviour
     * rather than a gap to fill. It carries no `docGuid` because a caret is not
     * document state - replaying one after a reseed would place a cursor from a
     * document that no longer exists.
     */
    z.object({
      kind: z.literal("awareness"),
      ...epicLaneEpochFrameFields,
      ...artifactSubscribeAddressFields,
      hasBinaryPayload: z.literal(true),
    }),
    artifactSubscribeUnavailableFrameSchemaV10,
    z.object({
      kind: z.literal("pong"),
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type ArtifactSubscribeServerFrameV10 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV10
>;

export const artifactSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    /**
     * A local edit, pushed to the host. `docGuid` is the generation guard on
     * the WRITE path: a host that has reseeded the body since this client last
     * heard from it must DROP an update naming the old guid rather than merge
     * it, or a client's stale replica would resurrect content the reseed
     * deliberately replaced.
     */
    z.object({
      kind: z.literal("applyUpdate"),
      ...artifactSubscribeAddressFields,
      docGuid: z.string().min(1),
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("awareness"),
      ...artifactSubscribeAddressFields,
      hasBinaryPayload: z.literal(true),
    }),
    z.object({
      kind: z.literal("ping"),
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type ArtifactSubscribeClientFrameV10 = z.infer<
  typeof artifactSubscribeClientFrameSchemaV10
>;

export const artifactSubscribeV10 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV10,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV10,
});

// ─── `artifact.subscribe@1.1` - additive: the `bodySync` frame ────────────
//
// Let the editor show hydrated local content while cloud sync continues.
// Gate bodySync on the negotiated minor. Frozen @1.0 peers cannot read it.

/**
 * Where the body the host is serving stands against the cloud.
 *
 * - `syncing` - served from the host's local copy; the cloud has not yet
 *   reconciled with it. Edits are accepted and durable on the host, and reach
 *   the cloud when the sync completes.
 * - `synced` - the host's copy has completed its sync with the cloud.
 *
 * A host whose body has no cloud side at all (a local-only epic) sends
 * neither, and ABSENCE is the only honest reading then: it is not a claim of
 * either state. Later connection drops are the epic-level
 * `cloudSyncStatus`'s to report on `epic.status.subscribe`, not this frame's;
 * `synced` is not withdrawn by a socket flap.
 */
export const artifactBodySyncStateSchema = lazySchema(() =>
  z.enum(["syncing", "synced"]),
);
export type ArtifactBodySyncState = z.infer<typeof artifactBodySyncStateSchema>;

/**
 * The body's sync state, sent after each `doc` frame and again whenever it
 * changes. A pool host may also send `syncing` before the first `doc`. Keep
 * that state across a pool seed until the host restates it, so the seed
 * does not briefly appear current. For other hosts, the doc frame clears
 * the previous sync state. Discard the state when the body becomes unavailable.
 */
const artifactSubscribeBodySyncFrameSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("bodySync"),
    ...epicLaneEpochFrameFields,
    ...artifactSubscribeAddressFields,
    state: artifactBodySyncStateSchema,
    hasBinaryPayload: z.literal(false),
  }),
);

export const artifactSubscribeServerFrameSchemaV11 = lazySchema(() =>
  // Read inside the thunk: a module-scope `.options` read builds `@1.0`'s
  // union at import.
  z.discriminatedUnion("kind", [
    ...artifactSubscribeServerFrameSchemaV10.options,
    artifactSubscribeBodySyncFrameSchemaV11,
  ]),
);
export type ArtifactSubscribeServerFrameV11 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV11
>;

/**
 * The minor at which `bodySync` exists. A producer gates on it per
 * subscription; a consumer on a lower minor never sees the frame.
 */
export const ARTIFACT_SUBSCRIBE_BODY_SYNC_MINOR = 1;

export const artifactSubscribeV11 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV11,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV10,
});

// ─── `artifact.subscribe@1.2` - additive: the `bodyMoved` code ────────────
//
// A markdown artifact's body moves off its shared artifact room onto the
// revision chain when its epic reaches the markdown body epoch
// (`MARKDOWN_BODY_EPOCH_FIELD`). A lane attached to the room before that keeps
// reading and writing the room, which is no longer the body. The host ends
// such a lane, and refuses a write made on it, with `unavailable` and a code
// that says where the body went, so the client reattaches at once and is
// served the body where it lives now, with the refused write's change already
// in it. Below `@1.2` the same refusal reads as a terminal `bodyUnavailable`,
// and the refused write is not carried.
//
// @1.0 and @1.1 stay installed and FROZEN: the host gates the code on the
// negotiated minor.

/**
 * `@1.0`'s codes and one more:
 *
 * - `bodyMoved` - the body is no longer served from what this lane attached
 *   to: it moved to the artifact's revision chain. Always terminal. An edit
 *   the lane carried was not applied to the room; it is carried to the body
 *   where it lives now. Reattach to be served that body; a reattach is never
 *   answered `bodyMoved`.
 */
export const artifactSubscribeUnavailableCodeSchemaV12 = lazySchema(() =>
  z.enum([...artifactSubscribeUnavailableCodeSchema.options, "bodyMoved"]),
);
export type ArtifactSubscribeUnavailableCodeV12 = z.infer<
  typeof artifactSubscribeUnavailableCodeSchemaV12
>;

const artifactSubscribeUnavailableFrameSchemaV12 = lazySchema(() =>
  artifactSubscribeUnavailableFrameSchemaV10.extend({
    code: artifactSubscribeUnavailableCodeSchemaV12,
  }),
);

export const artifactSubscribeServerFrameSchemaV12 = lazySchema(() =>
  // Keep .options inside the thunk to avoid building unions at import.
  z.discriminatedUnion("kind", [
    artifactSubscribeUnavailableFrameSchemaV12,
    ...artifactSubscribeServerFrameSchemaV11.options.filter(
      (option) => option !== artifactSubscribeUnavailableFrameSchemaV10,
    ),
  ]),
);
export type ArtifactSubscribeServerFrameV12 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV12
>;

/**
 * The minor at which `bodyMoved` exists. A producer gates on it per
 * subscription; a consumer on a lower minor never sees the code.
 */
export const ARTIFACT_SUBSCRIBE_BODY_MOVED_MINOR = 2;

export const artifactSubscribeV12 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV12,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV10,
});

export const ARTIFACT_SUBSCRIBE_READ_ONLY_BODY_MINOR = 3;

const artifactSubscribeDocFrameSchemaV13 = lazySchema(() =>
  artifactSubscribeDocFrameSchemaV10.extend({
    /** The authority serves this body without accepting edits to it. */
    readOnly: z.literal(true).optional(),
  }),
);

export const artifactSubscribeServerFrameSchemaV13 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    artifactSubscribeDocFrameSchemaV13,
    ...artifactSubscribeServerFrameSchemaV12.options.filter(
      (
        option,
      ): option is Exclude<
        typeof option,
        typeof artifactSubscribeDocFrameSchemaV10
      > => option !== artifactSubscribeDocFrameSchemaV10,
    ),
  ]),
);
export type ArtifactSubscribeServerFrameV13 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV13
>;

export const artifactSubscribeV13 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV13,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV10,
});

export const ARTIFACT_SUBSCRIBE_SEED_COVERAGE_MINOR = 4;

const artifactSubscribeDocFrameSchemaV14 = lazySchema(() =>
  artifactSubscribeDocFrameSchemaV13.extend({
    /** The selected revision's producer coverage, when it can be proved. */
    seedCoverage: artifactSeedCoverageSchema.optional().catch(undefined),
  }),
);

export const artifactSubscribeServerFrameSchemaV14 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    artifactSubscribeDocFrameSchemaV14,
    ...artifactSubscribeServerFrameSchemaV13.options.filter(
      (
        option,
      ): option is Exclude<
        typeof option,
        typeof artifactSubscribeDocFrameSchemaV13
      > => option !== artifactSubscribeDocFrameSchemaV13,
    ),
  ]),
);
export type ArtifactSubscribeServerFrameV14 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV14
>;

export const artifactSubscribeV14 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: { major: 1, minor: ARTIFACT_SUBSCRIBE_SEED_COVERAGE_MINOR },
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV14,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV10,
});

// ─── `artifact.subscribe@1.5` - additive: the published position ──────────
//
// A server's copy of a markdown body derives from a revision on the artifact's
// chain. A revision lands only on the chain's current head and takes that
// head's position plus one, so a copy derived from position `s` holds every
// revision at or below `s`. `@1.5` lets a server say so: the position its
// copy derives from, on the seed and again on a refresh when the copy
// advances, and the position of the revision an acknowledged update landed
// in. Each is optional. A server that cannot state one omits it, and a client
// then proves the body as below `@1.5`.
//
// @1.0-@1.4 stay installed and FROZEN: a producer gates the field on the
// negotiated minor, and an earlier minor's schema drops it.

/**
 * The minor at which `publishedSeq` exists on `doc`, `docUpdate` and `docAck`.
 * A producer gates on it per subscription; a consumer on a lower minor never
 * sees it.
 */
export const ARTIFACT_SUBSCRIBE_PUBLISHED_POSITION_MINOR = 5;

/**
 * A position on the artifact's revision chain. A malformed value reads as
 * absent, never as a parse failure: the frame stays usable and the position
 * unknown.
 */
const publishedSeqSchema = lazySchema(() =>
  z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .optional()
    .catch(undefined),
);

const artifactSubscribeDocFrameSchemaV15 = lazySchema(() =>
  artifactSubscribeDocFrameSchemaV14.extend({
    /**
     * The chain position the seeded copy derives from: the copy holds every
     * revision at or below it. Absent when the server cannot state one.
     */
    publishedSeq: publishedSeqSchema,
  }),
);

const artifactSubscribeDocUpdateFrameSchemaV15 = lazySchema(() =>
  artifactSubscribeDocUpdateFrameSchemaV10.extend({
    /**
     * The chain position the server's copy derives from after this update,
     * sent when the copy advances. Absent when the server cannot state one.
     */
    publishedSeq: publishedSeqSchema,
  }),
);

const artifactSubscribeDocAckFrameSchemaV15 = lazySchema(() =>
  artifactSubscribeDocAckFrameSchemaV10.extend({
    /**
     * The chain position of the revision the acknowledged updates landed in.
     * Absent when the server cannot state one.
     */
    publishedSeq: publishedSeqSchema,
  }),
);

export const artifactSubscribeServerFrameSchemaV15 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    artifactSubscribeDocFrameSchemaV15,
    artifactSubscribeDocUpdateFrameSchemaV15,
    artifactSubscribeDocAckFrameSchemaV15,
    ...artifactSubscribeServerFrameSchemaV14.options.filter(
      (
        option,
      ): option is Exclude<
        typeof option,
        | typeof artifactSubscribeDocFrameSchemaV14
        | typeof artifactSubscribeDocUpdateFrameSchemaV10
        | typeof artifactSubscribeDocAckFrameSchemaV10
      > =>
        option !== artifactSubscribeDocFrameSchemaV14 &&
        option !== artifactSubscribeDocUpdateFrameSchemaV10 &&
        option !== artifactSubscribeDocAckFrameSchemaV10,
    ),
  ]),
);
export type ArtifactSubscribeServerFrameV15 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV15
>;

export const artifactSubscribeV15 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: {
    major: 1,
    minor: ARTIFACT_SUBSCRIBE_PUBLISHED_POSITION_MINOR,
  },
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV15,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV10,
});

export const ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR = 6;

export const artifactSubscribeClientFrameSchemaV16 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...artifactSubscribeClientFrameSchemaV10.options,
    z.object({
      kind: z.literal("needPublishedSeq"),
      ...artifactSubscribeAddressFields,
      docGuid: z.string().min(1),
      minPublishedSeq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type ArtifactSubscribeClientFrameV16 = z.infer<
  typeof artifactSubscribeClientFrameSchemaV16
>;

export const artifactSubscribeV16 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: {
    major: 1,
    minor: ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR,
  },
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV15,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV16,
});

// ─── `artifact.subscribe@1.7` - additive: records of earlier documents ────
//
// A client whose answers were lost may still hold edits made in a document
// the server no longer serves. `@1.7` lets it name those documents and ask
// how much of each a saved revision holds. The question is a frame of its
// own, not part of the open request: a client may read held edits from disk,
// or take them over from another window, while the subscription is open.
//
// Only a readable `record` proves anything. `none`, an entry that is missing
// or unreadable, and no answer at all prove nothing, and the client then keeps
// the edits: text that stands twice can be deleted, lost text cannot be
// restored. The negotiated minor alone does not promise an answer.
//
// The server alone decides whether a record fits: it names only edits that the
// document it serves on this subscription already took in. No position crosses
// the wire, since a client and the revision chain number revisions differently.
// An answer counts only for the document it names, on the subscription that
// asked; a client that gets another document asks again.

export const ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR = 7;

/** How many documents one question may name. */
export const MAX_ARTIFACT_SESSION_RECORDS = 16;

const sessionRecordsRequestIdSchema = lazySchema(() =>
  z.string().min(1).max(128),
);

/** Asks what saved revisions hold of the documents in `sessions`. */
const artifactSubscribeNeedSessionRecordsFrameSchemaV17 = lazySchema(() =>
  z.object({
    kind: z.literal("needSessionRecords"),
    ...artifactSubscribeAddressFields,
    /** The document the client holds now. */
    docGuid: z.string().min(1),
    /** The client's own name for this question, repeated in its answer. */
    requestId: sessionRecordsRequestIdSchema,
    /** The documents the held edits were made in, as `doc` frames named them. */
    sessions: z
      .array(artifactSeedCoverageSchema.shape.docGuid)
      .min(1)
      .max(MAX_ARTIFACT_SESSION_RECORDS),
    ...epicLaneTextFrameFields,
  }),
);

export const artifactSubscribeClientFrameSchemaV17 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...artifactSubscribeClientFrameSchemaV16.options,
    artifactSubscribeNeedSessionRecordsFrameSchemaV17,
  ]),
);
export type ArtifactSubscribeClientFrameV17 = z.infer<
  typeof artifactSubscribeClientFrameSchemaV17
>;

const artifactSessionRecordSchema = lazySchema(() =>
  z.discriminatedUnion("result", [
    z.object({
      result: z.literal("record"),
      docGuid: artifactSeedCoverageSchema.shape.docGuid,
      /** The edits of `docGuid` that the served document took in. */
      snapshotBase64: artifactSeedCoverageSchema.shape.snapshotBase64,
    }),
    /** Searched to the first revision, and no usable record found. */
    z.object({
      result: z.literal("none"),
      docGuid: artifactSeedCoverageSchema.shape.docGuid,
    }),
  ]),
);
export type ArtifactSessionRecord = z.infer<typeof artifactSessionRecordSchema>;

/** The one answer to a `needSessionRecords`. */
const artifactSubscribeSessionRecordsFrameSchemaV17 = lazySchema(() =>
  z.object({
    kind: z.literal("sessionRecords"),
    ...epicLaneEpochFrameFields,
    ...artifactSubscribeAddressFields,
    /** Both from the question. */
    docGuid: z.string().min(1),
    requestId: sessionRecordsRequestIdSchema,
    /**
     * A document the search could not settle is missing here. An entry this
     * reader cannot read is `null`, and leaves the others usable.
     */
    records: z
      .array(artifactSessionRecordSchema.nullable().catch(null))
      .max(MAX_ARTIFACT_SESSION_RECORDS),
    ...epicLaneTextFrameFields,
  }),
);

export const artifactSubscribeServerFrameSchemaV17 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...artifactSubscribeServerFrameSchemaV15.options,
    artifactSubscribeSessionRecordsFrameSchemaV17,
  ]),
);
export type ArtifactSubscribeServerFrameV17 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV17
>;

export const artifactSubscribeV17 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: {
    major: 1,
    minor: ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR,
  },
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV17,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV17,
});

// ─── `artifact.subscribe@1.8` - additive: what a window placed again ──────
//
// A client whose document moved to another server places its unsaved edits
// again, as new edits of the document that server serves. A server that later
// meets the same edits in another copy could only compare words. `@1.8` lets
// the client say, in the message that places them, how far its edits of each
// earlier document are saved or placed here.
//
// The statement and the edits are one message, so neither arrives alone. The
// message names the position of the copy the client placed them on. A server
// that has taken in another server's revision since refuses the whole message
// with `placedRefused`: part of the edits may have come in with that revision.
// It then applies nothing more from this subscription, and the client opens
// the document anew and places what is still missing.
//
// A server below `@1.8` reads the message as an ordinary edit.
//
// `@1.8` also lets a server say that nothing of an earlier document has
// arrived, which `none` leaves open. For that the client names the last
// position it had been told when it typed the first edit it still holds: no
// revision at or below it can hold one of them. `nothing` is only ever an
// answer to a question that named that position.

export const ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR = 8;

/** How much one snapshot of placed edits may take. A larger one is left out. */
export const MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS = 2_800;

const placedIdSchema = lazySchema(() => z.string().min(1).max(128));

export const artifactPlacingSchema = lazySchema(() =>
  z.object({
    /** The client's own name for this placing, repeated in a refusal. */
    placedId: placedIdSchema,
    /** The chain position of the copy the edits were placed on. */
    onPublishedSeq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    /**
     * For each earlier document, the edits this client made in it that are
     * saved or placed here. A snapshot names only the client's own Yjs ids,
     * each from its first edit on without a gap, and only deletions the client
     * carried out itself. A document it cannot say that of is left out.
     */
    sessions: z
      .array(
        z.object({
          docGuid: artifactSeedCoverageSchema.shape.docGuid,
          snapshotBase64:
            artifactSeedCoverageSchema.shape.snapshotBase64.refine(
              (value) =>
                value.length <= MAX_ARTIFACT_PLACED_SNAPSHOT_BASE64_CHARS,
            ),
        }),
      )
      .min(1)
      .max(MAX_ARTIFACT_SESSION_RECORDS)
      .refine(
        (sessions) =>
          new Set(sessions.map(({ docGuid }) => docGuid)).size ===
          sessions.length,
      ),
  }),
);
export type ArtifactPlacing = z.infer<typeof artifactPlacingSchema>;

export const artifactSubscribeClientFrameSchemaV18 = lazySchema(() => {
  const [applyUpdate, ...others] =
    artifactSubscribeClientFrameSchemaV17.options;
  return z.discriminatedUnion("kind", [
    applyUpdate.extend({
      /** Only on the message that places edits of earlier documents. */
      placed: artifactPlacingSchema.optional(),
    }),
    artifactSubscribeNeedSessionRecordsFrameSchemaV17.extend({
      /**
       * The `publishedSeq` the client had been told when the first of all its
       * held edits was typed. Absent when it does not know one.
       */
      heldSince: publishedSeqSchema,
    }),
    ...others.filter(
      (
        option,
      ): option is Exclude<
        typeof option,
        typeof artifactSubscribeNeedSessionRecordsFrameSchemaV17
      > => option !== artifactSubscribeNeedSessionRecordsFrameSchemaV17,
    ),
  ]);
});
export type ArtifactSubscribeClientFrameV18 = z.infer<
  typeof artifactSubscribeClientFrameSchemaV18
>;

export const artifactSessionRecordSchemaV18 = lazySchema(() =>
  z.discriminatedUnion("result", [
    ...artifactSessionRecordSchema.options,
    /** The document the client holds has none of its held edits of `docGuid`. */
    z.object({
      result: z.literal("nothing"),
      docGuid: artifactSeedCoverageSchema.shape.docGuid,
    }),
  ]),
);
export type ArtifactSessionRecordV18 = z.infer<
  typeof artifactSessionRecordSchemaV18
>;

const artifactSubscribeSessionRecordsFrameSchemaV18 = lazySchema(() =>
  artifactSubscribeSessionRecordsFrameSchemaV17.extend({
    /** As in `@1.7`. `nothing` only where the question named `heldSince`. */
    records: z
      .array(artifactSessionRecordSchemaV18.nullable().catch(null))
      .max(MAX_ARTIFACT_SESSION_RECORDS),
  }),
);

export const artifactSubscribeServerFrameSchemaV18 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    artifactSubscribeSessionRecordsFrameSchemaV18,
    ...artifactSubscribeServerFrameSchemaV17.options.filter(
      (
        option,
      ): option is Exclude<
        typeof option,
        typeof artifactSubscribeSessionRecordsFrameSchemaV17
      > => option !== artifactSubscribeSessionRecordsFrameSchemaV17,
    ),
    /** A placing the server did not take, nor anything sent after it. */
    z.object({
      kind: z.literal("placedRefused"),
      ...epicLaneEpochFrameFields,
      ...artifactSubscribeAddressFields,
      /** Both from the refused message. */
      docGuid: z.string().min(1),
      placedId: placedIdSchema,
      ...epicLaneTextFrameFields,
    }),
  ]),
);
export type ArtifactSubscribeServerFrameV18 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV18
>;

export const artifactSubscribeV18 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: {
    major: 1,
    minor: ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR,
  },
  openRequestSchema: artifactSubscribeOpenRequestSchemaV10,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV18,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV18,
});

// ─── `artifact.subscribe@1.9` - the identity guard ─────────────────────────
//
// A guarded read binds the open to one incarnation of the artifact.
// `@1.9` carries the guard on the open and adds the code that refuses it.
//
// @1.0-@1.8 stay installed and FROZEN: a peer below `@1.9` neither reads the
// guard nor sends the code.

/**
 * The minor from which the open carries `identityGuard` and the server may
 * answer `identityChanged`. A client sends a non-null guard only on a
 * subscription that negotiated at least this minor; a producer sends the code
 * only there.
 */
export const ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR = 9;

/**
 * `@1.0`'s open and the guard. The key is required from `@1.9`: an open that
 * reaches the server without it was dropped by a relay parsing an earlier
 * minor, and is refused rather than served unguarded.
 *
 * - `null` - an ordinary open, served exactly as below `@1.9`.
 * - a guard - the body is served only while the artifact at `artifactId` is
 *   the incarnation the guard names:
 *   - The serving computer checks the guard before it sends anything for the
 *     body: no `doc`, `docUpdate`, `docAck`, `awareness` or `bodySync`, whether
 *     the body would come from a fresh load, a cache, or a room or lease it
 *     already holds open.
 *   - It answers a guard that does not name the artifact there now with a
 *     terminal `identityChanged`, a deleted artifact with `artifactNotFound`,
 *     and a guard from another backend or history with
 *     `staleAuthorityEpoch`. None sends a byte of the body.
 *   - The body stays guarded while the subscription lives: should the
 *     artifact at that id become another incarnation, the subscription ends
 *     with `identityChanged` instead of serving it.
 *
 * The client never downgrades a guarded open. It opens one only through a
 * subscribe pinned at {@link ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR}, on
 * every reconnect too, so a peer below it is refused before any subscribe is
 * sent; a transport that cannot pin refuses the open. The app then skips the
 * read and never opens without the guard in its place. A body for a guarded read is
 * never taken from a subscription opened without that guard, the app's own
 * open tiles included.
 */
export const artifactSubscribeOpenRequestSchemaV19 = lazySchema(() =>
  artifactSubscribeOpenRequestSchemaV10.extend({
    identityGuard: epicIndexIdentityGuardSchema.nullable(),
  }),
);
export type ArtifactSubscribeOpenRequestV19 = z.infer<
  typeof artifactSubscribeOpenRequestSchemaV19
>;

/**
 * `@1.2`'s codes and one more:
 *
 * - `identityChanged` - the artifact at this id is not the incarnation the
 *   open's guard names: it was deleted and replaced, or replaced in place.
 *   Always terminal (`terminal: true`), and sent only on a guarded open. The
 *   read skips this body; reattaching with the same guard is never served
 *   the replacement.
 */
export const artifactSubscribeUnavailableCodeSchemaV19 = lazySchema(() =>
  z.enum([
    ...artifactSubscribeUnavailableCodeSchemaV12.options,
    "identityChanged",
  ]),
);
export type ArtifactSubscribeUnavailableCodeV19 = z.infer<
  typeof artifactSubscribeUnavailableCodeSchemaV19
>;

function refineIdentityChangedIsTerminal(
  frame: {
    readonly code: ArtifactSubscribeUnavailableCodeV19;
    readonly terminal: boolean;
  },
  ctx: z.RefinementCtx,
): void {
  if (frame.code !== "identityChanged" || frame.terminal) return;
  ctx.addIssue({
    code: "custom",
    path: ["terminal"],
    message: "`identityChanged` ends the subscription.",
  });
}

export const artifactSubscribeServerFrameSchemaV19 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    artifactSubscribeUnavailableFrameSchemaV10
      .extend({ code: artifactSubscribeUnavailableCodeSchemaV19 })
      .superRefine(refineIdentityChangedIsTerminal),
    ...artifactSubscribeServerFrameSchemaV18.options.filter(
      (
        option,
      ): option is Exclude<
        typeof option,
        typeof artifactSubscribeUnavailableFrameSchemaV12
      > => option !== artifactSubscribeUnavailableFrameSchemaV12,
    ),
  ]),
);
export type ArtifactSubscribeServerFrameV19 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV19
>;

export const artifactSubscribeV19 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: {
    major: 1,
    minor: ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
  },
  openRequestSchema: artifactSubscribeOpenRequestSchemaV19,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV19,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV18,
});

// ─── `artifact.subscribe@1.10` - records that could not be read ────────────
//
// Below `@1.10` a document whose records the server could not read is missing
// from the answer, like one the server never looked for. `@1.10` names it.
//
// @1.0-@1.9 stay installed and FROZEN: a peer below `@1.10` gets the answer
// without the entry.

/**
 * The minor from which a `sessionRecords` answer names the documents whose
 * records the server could not read. A producer sends the entry only on a
 * subscription that negotiated at least this minor.
 */
export const ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR = 10;

export const artifactSessionRecordSchemaV110 = lazySchema(() =>
  z.discriminatedUnion("result", [
    ...artifactSessionRecordSchemaV18.options,
    /**
     * The records of `docGuid` could not be read, so it is not known what the
     * served document took in of it. `none` says they were read and name
     * nothing.
     */
    z.object({
      result: z.literal("unread"),
      docGuid: artifactSeedCoverageSchema.shape.docGuid,
      /** Whether the same question may be answered differently shortly. */
      askAgain: z.boolean(),
    }),
  ]),
);
export type ArtifactSessionRecordV110 = z.infer<
  typeof artifactSessionRecordSchemaV110
>;

const artifactSubscribeSessionRecordsFrameSchemaV110 = lazySchema(() =>
  artifactSubscribeSessionRecordsFrameSchemaV18.extend({
    /**
     * A server that sends `unread` names every document of the question once.
     * An entry this reader cannot read is `null`, as in `@1.7`.
     */
    records: z
      .array(artifactSessionRecordSchemaV110.nullable().catch(null))
      .max(MAX_ARTIFACT_SESSION_RECORDS),
  }),
);

export const artifactSubscribeServerFrameSchemaV110 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    artifactSubscribeSessionRecordsFrameSchemaV110,
    ...artifactSubscribeServerFrameSchemaV19.options.filter(
      (
        option,
      ): option is Exclude<
        typeof option,
        typeof artifactSubscribeSessionRecordsFrameSchemaV18
      > => option !== artifactSubscribeSessionRecordsFrameSchemaV18,
    ),
  ]),
);
export type ArtifactSubscribeServerFrameV110 = z.infer<
  typeof artifactSubscribeServerFrameSchemaV110
>;

export const artifactSubscribeV110 = defineStreamRpcContract({
  method: "artifact.subscribe",
  schemaVersion: {
    major: 1,
    minor: ARTIFACT_SUBSCRIBE_UNREAD_RECORDS_MINOR,
  },
  openRequestSchema: artifactSubscribeOpenRequestSchemaV19,
  serverFrameSchema: artifactSubscribeServerFrameSchemaV110,
  clientFrameSchema: artifactSubscribeClientFrameSchemaV18,
});
