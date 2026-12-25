import { z } from "zod";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { cloudChatVisibilitySchema } from "@traycer/protocol/host/epic/cloud-chat";
import {
  recordListRecencyPatchSchema,
  recordListRevisionSchema,
  recordListStampSchema,
} from "@traycer/protocol/host/epic/record-list-revision";
// The PERSISTED variant, with its `.default(...)` backstops, and not the
// wire-strict one: this is a read of a record that may have been written before
// `serviceTier` or `profileId` existed, and the strict schema exists to stop a
// partial WRITE from null-clobbering fields it never looked at. Parsing a
// legacy record with it would fail the read outright.
import {
  chatRunSettingsSchema,
  permissionModeSchema,
} from "@traycer/protocol/persistence/epic/foundation";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";
import { chatDescriptionSchema } from "@traycer/protocol/host/epic/chat-description";
import {
  chatHistoryFactSchema,
  chatKindSchema,
  chatOldHistorySchema,
  chatRevisionedHistoryFactSchema,
} from "@traycer/protocol/host/bot/schemas";
import { CHAT_SEARCH_MAX_QUERY_CHARS } from "@traycer/protocol/host/chat-search/schemas";
import { BULK_QOS_BODY_THRESHOLD_BYTES } from "@traycer/protocol/host-transport/chunking";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";

const textFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
} as const;

const sha256HexSchema = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/));

/**
 * The epic's chat RECORDS, as its serving host's chat registry holds them.
 *
 * ## Why this method exists at all
 *
 * The renderer's chat record set - which chats exist, what they are called,
 * where they sit in the agent tree, whether they are archived - had exactly one
 * producer: the epic Y.Doc's `chats` map. That was true while the document was
 * the registry. It stopped being true in chat-sync-v2: creation no longer writes
 * a doc record (ticket 19, single-write) and the upgrade sweep DELETES the
 * records that are already published (ticket 20). "No doc record" became the
 * ordinary steady state, and the renderer's record layer became a shrinking set
 * of pre-upgrade frozen entries converging on empty - so a migrated chat lost
 * its tree row, its rename/archive affordances, and (through a record-gated
 * subscribe) its live open, on its own owning host.
 *
 * This read is the missing half: the host serves the store-backed rows, and the
 * client folds them into the same record table the doc projection feeds. The
 * document keeps whatever frozen entries it still has - the client's union is
 * what makes the two populations one list.
 *
 * ## What a row is, and what it deliberately is not
 *
 * One row per LIVE chat, field-for-field what the registry row carries and
 * nothing derived. Deleted chats are absent (the registry holds a tombstone;
 * nothing outside the store wants one). `runSettingsSummary` is the registry's
 * own settings summary - the harness id and only the harness id, because that
 * is all the row holds; the full run-settings tuple lives in the chat's own
 * stream, not in a list read.
 *
 * ## Scope: everything this host may show the viewer, own AND foreign
 *
 * Originally the viewer's OWN rows only, because the host's registry held
 * nothing else. With the record layer's two-way SQLite <-> cloud sync it also
 * holds FOREIGN rows - replicas of chats owned by other hosts (or other
 * identities) that the server delivered into this host's per-viewer inbox. So
 * the response is the complete, ALREADY-AUTHORIZATION-FILTERED list, and
 * `origin` is what tells the two populations apart.
 *
 * The authorization decision is not made here and never was. Own rows are the
 * caller's by construction; foreign rows are in the local store only because
 * the server put them in this viewer's change feed, and a revocation removes
 * them through the same feed. The enumeration-oracle property therefore holds
 * unchanged: an epic the caller cannot see and an epic in which nothing is
 * visible to them answer identically.
 *
 * ## Optional, with a degrade story
 *
 * Registered `degrade: { kind: "unsupported" }` and not on the released floor.
 * A host predating this method answers `E_HOST_UNSUPPORTED`, and the client's
 * contract is DOC-ONLY MODE: the record table is exactly the doc projection,
 * which is precisely how that host's own records behave. There is no failure to
 * render, because there is nothing the user could do about it except upgrade the
 * host they are already talking to.
 */
export const listChatRecordsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
  }),
);
export type ListChatRecordsRequest = z.infer<
  typeof listChatRecordsRequestSchema
>;

/**
 * Row origin, from the SERVING host's point of view.
 *
 * - `own`     - this host is the row's authoritative writer. It minted the
 *   chat, its registry row is the source of truth for every host-authoritative
 *   field, and its outbox is what replicates them outward.
 * - `foreign` - a READ-ONLY REPLICA this host pulled from its per-viewer
 *   change feed. Every host-authoritative field on it is a copy of another
 *   host's state, and a mutation aimed at it has to go to the owning host.
 *
 * Host-stated rather than client-derived. It is not
 * `ownerUserId === signedInUserId`: a user's chat living on ANOTHER of their
 * own hosts is FOREIGN here, because authority follows the chat-host binding,
 * not the identity. Nor is it a comparison the client should make against
 * `originHostId`, which names the MINTING host and answers a different
 * question than "may this host write the row". The host knows which of its
 * rows its outbox owns; that fact is what ships.
 */
export const chatRecordOriginSchema = lazySchema(() =>
  z.enum(["own", "foreign"]),
);
export type ChatRecordOrigin = z.infer<typeof chatRecordOriginSchema>;

/**
 * One chat, as the serving host's registry knows it.
 *
 * Archive state ships as BOTH `archived` (the boolean every row can answer,
 * because it is what the cloud row stores) and `archivedAt` (the timestamp only
 * an own row has, because it is what the host registry stores). Neither field
 * subsumes the other: dropping the boolean would misread every foreign archived
 * chat as active, and dropping the timestamp would force the renderer - whose
 * projection has always carried one - to invent one on the way back.
 *
 * ONE row shape, shared by the list read below and by the delta stream's
 * `upsert` frame, deliberately: the host applies its inbox to SQLite and then
 * pushes the same rows to its clients, so a poll and a push that disagreed
 * about the shape would be a bug with two places to fix.
 *
 * BOTH surfaces have now shipped (`epic.listChatRecords@1.0`,
 * `host.chatRecords.subscribe@1.0`-`@1.2`), so this const is FROZEN: it is the
 * row those released minors promised, and editing it in place would silently
 * rewrite four released shapes at once. Every further field goes onto a fork,
 * never here.
 *
 * The two surfaces' live rows have since DIVERGED, and the fork is per
 * surface rather than shared: the list serves
 * {@link chatRecordSummaryV12Schema} (this row plus `docResident` plus `head`)
 * and the stream carries {@link chatRecordSummaryStreamV13Schema} (this row
 * plus `head` alone). `docResident` is the field that cannot be shared - see
 * the stream row's note for why a delta may not state it.
 */
export const chatRecordSummarySchema = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    /**
     * IDENTITY-BEARING, not informational. `chatId` is host-minted and therefore
     * NOT globally unique: server-side a chat is identified by the triple
     * `(taskId, ownerUserId, chatId)`, and two users can legitimately hold the
     * same `chatId` within one task. Anything that keys, caches, dedupes or
     * unions these rows must key on the owner too - dropping it collapses two
     * different people's chats into one entry, which is a privacy bug wearing a
     * UI costume. Non-empty for the same reason `chatId` is: an empty owner
     * would give every owner-less row one shared record key, so the wire
     * boundary rejects it rather than letting a consumer discover the collision.
     */
    ownerUserId: z.string().min(1),
    /** The host that MINTED the chat - the registry's `originHostId`. Identity
     * for host-scoped keying (a chat is bound to its minting host for life), so
     * non-empty like the other two identity components. */
    originHostId: z.string().min(1),
    title: z.string(),
    isTitleEditedByUser: z.boolean(),
    parentChatId: z.string().nullable(),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
    /**
     * Whether the chat is archived. THE RENDERING-AUTHORITATIVE FIELD, and the
     * only one of this pair that every row can answer.
     *
     * It exists because the two planes disagree about the TYPE of this fact: the
     * host registry stores an archive TIMESTAMP, the cloud row stores a BOOLEAN,
     * and a foreign row is a replica of the cloud row. So a client that derived
     * archived-ness from `archivedAt` would read every foreign archived chat as
     * active. For an own row this is exactly `archivedAt !== null`; for a foreign
     * row it is the only truth there is.
     */
    archived: z.boolean(),
    /**
     * WHEN the chat was archived, or `null`.
     *
     * `null` means one of two different things and cannot distinguish them:
     * an active chat, or a FOREIGN archived chat whose timestamp never crossed
     * the cloud row (which carries only the boolean). Read `archived` for the
     * state; read this only to DISPLAY a time, and only when `archived` is true.
     */
    archivedAt: z.number().int().nonnegative().nullable(),
    /**
     * The registry's run-settings SUMMARY: the harness id, or `null` when the
     * chat has no settings (or was written before the field existed). Not the
     * settings tuple - the registry does not hold one.
     */
    runSettingsSummary: z.string().nullable(),
    /**
     * Per-chat MONOTONIC revision of this row's state.
     *
     * The record layer's staleness test, and the only ordering fact on the row.
     * The owning host bumps it on every host-authoritative write and the server
     * bumps it on every server-authoritative one; a consumer - the inbox
     * applying a feed op, or a client applying a stream `upsert` - accepts a row
     * only when its revision strictly exceeds the one already held, and drops it
     * otherwise. That is what makes replayed, reordered and duplicated deltas
     * harmless without any merge logic.
     *
     * Per CHAT, so revisions from two different chats are incomparable, and it
     * is NOT a timestamp: host clocks skew, and `updatedAt` is display metadata
     * that no ordering decision may read.
     */
    revision: z.number().int().nonnegative(),
    /**
     * Who may read the chat - SERVER-AUTHORITATIVE, replicated in.
     *
     * The same vocabulary the cloud row defines, reused rather than restated:
     * this field IS that row's value, carried into the host's SQLite by the
     * inbox, so a second enum here would be a seam where two spellings of one
     * fact could drift apart. `private` is the owner alone; `task` is every
     * collaborator holding a task permission.
     *
     * A host may never write it. A row that has not yet been published, or whose
     * host has never heard from the server about it, reads `private` - the
     * closed default, so an unsynced row is never rendered as shared.
     */
    visibility: cloudChatVisibilitySchema,
    /** Whether the serving host owns this row or holds a read-only replica. */
    origin: chatRecordOriginSchema,
  }),
);
export type ChatRecordSummary = z.infer<typeof chatRecordSummarySchema>;

// ─── `epic.listChatRecords@1.1` - the doc-remainder union ──────────────────
//
// ## The failure it prevents
//
// `epic.listChatRecords@1.0` answers out of this host's chat registry. That was
// the whole population while every client also held an epic-doc replica and
// unioned the doc's `chats` subtree in itself. The lanes DELETE that replica -
// `epic.state.subscribe` carries typed rows, not a document - so any chat that
// lives only in the doc reaches a lane client here or nowhere.
//
// Two populations are still doc-resident and neither is hypothetical:
//
//   1. NOT-YET-SWEPT rows. The chat-sync-v2 upgrade sweep deletes doc records
//      once they are published; until an epic has been opened by an upgraded
//      host, its pre-upgrade entries are still only in the document.
//   2. FOREIGN-HOST rows. The sweep is gated on the BINDING host - it refuses
//      to touch an entry another host owns, because that host may still be
//      writing it. So a serving host's doc map legitimately holds entries bound
//      to un-upgraded PEER hosts, and no registry read can produce them.
//
// They do not error; they are simply absent.
//
// ## The gate is the CALLER'S DECLARATION, not its version
//
// Serving the remainder is correct for a caller with no doc replica and WRONG
// for one that has it - duplicate rows, and a union that must then choose
// between its live doc entry and this host's poll-time copy of the same entry.
// That choice has no good answer.
//
// Gating on this method's own negotiated minor CANNOT answer the question:
// whether a caller holds a replica is decided by which epic READ LANE it
// subscribed to, negotiated independently on the same connection. A renderer
// speaking `listChatRecords@1.1` while still on the monolith is not
// hypothetical - it is every build between this change and the lane cutover.
//
// So `@1.1` grows its REQUEST. The client is the only party that knows, and a
// fact it declares cannot drift out of step with a version it negotiated
// elsewhere.

/**
 * The `@1.1` row: the `@1.0` summary plus its ORIGIN PLANE.
 *
 * Not to be confused with `origin`, which is already on the row and answers a
 * different question - `own` / `foreign` is about WRITE AUTHORITY (does this
 * host's outbox own the row), while `docResident` is about WHICH STORE the row
 * was read out of. A foreign registry replica and a doc-resident entry are both
 * un-writable here and are not the same thing: the first is addressable through
 * the record-backed affordances by routing to its owning host, the second is
 * not addressable through them at all.
 *
 * ## Why the client is told, rather than handed a seamless union
 *
 * A `@1.0` client derived exactly this bit from its own doc replica, and the
 * GUI still routes on it: a doc-resident chat is NOT addressable through the
 * registry-backed mutations, so a client that could not tell the two apart
 * would send `epic.renameChat` / `epic.reparentChat` an id naming no registry
 * row. Serving the union without the marker would fix the disappearance and
 * silently introduce that mis-route - the worse bug of the two, because it
 * fails on WRITE instead of on render.
 *
 * So the marker is not metadata. It is the doc-replica-derived distinction,
 * preserved for a client that no longer has a doc replica to derive it from.
 */
export const chatRecordSummaryV11Schema = lazySchema(() =>
  chatRecordSummarySchema.extend({
    docResident: z.boolean(),
  }),
);
export type ChatRecordSummaryV11 = z.infer<typeof chatRecordSummaryV11Schema>;

/**
 * The `@1.1` request: the `@1.0` request plus the caller's own answer to the
 * only question that decides what this method should serve.
 *
 * `hasDocReplica: true` means the caller still holds a live epic-doc replica
 * (it subscribed on `epic.subscribe@1`) and therefore already sees every
 * doc-resident entry continuously, without this method's help. It gets registry
 * rows only - exactly `@1.0` content.
 *
 * `false` means it has no replica (it reads the epic through
 * `epic.state.subscribe`), so the doc-resident remainder reaches it here or
 * nowhere.
 *
 * REQUIRED, not optional: a `@1.1` caller always knows this about itself, and
 * an absent field would have to be given a default - which is precisely the
 * host-side guess this field exists to remove.
 */
export const listChatRecordsRequestV11Schema = lazySchema(() =>
  listChatRecordsRequestSchema.extend({
    hasDocReplica: z.boolean(),
  }),
);
export type ListChatRecordsRequestV11 = z.infer<
  typeof listChatRecordsRequestV11Schema
>;

/**
 * The chat's CLOUD PUBLICATION stamp, as the record row carries it.
 *
 * Restated here rather than imported from the internal `@traycerai/common`
 * chat schemas: this package is the OSS client<->host contract and may not
 * depend on an internal one. The same three fields the cloud row holds, and
 * the same meanings - it IS that stamp, replicated into the host's record
 * table by the inbox and pushed on to clients.
 *
 * ## Why all three fields, when only one is read for freshness
 *
 * `headSha256` is the digest of the head document's exact bytes, and it is the
 * only field a consumer keys a re-read on: it changes exactly when the
 * published transcript changes, so it is a cache key that cannot produce a
 * false hit. `publishedAt` is the ORDERING fact - server-monotonic, clamped
 * inside the CAS so it strictly rises under the row lock - and it is what lets
 * a consumer merge a head independently of `revision`, which orders METADATA
 * and nothing else. `throughRecordSeq` is display/diagnostic only: two forked
 * histories both number their turns, so ordering by it would permit exactly the
 * overwrite the digest exists to refuse (the same warning
 * `cloudChatSummarySchema` carries).
 */
export const chatRecordHeadStampSchema = lazySchema(() =>
  z.object({
    /** Digest of the head document's exact bytes. The freshness key. */
    headSha256: sha256HexSchema,
    /** Sequence the head was pinned at. A projection - never an ordering fact. */
    throughRecordSeq: z.number().int().nonnegative(),
    /**
     * Server-monotonic publication time. The head's ONLY ordering fact. Bounded
     * like the row's other timestamps: the server stamps and clamps it as an
     * integer millisecond count, so a negative or fractional value cannot be a
     * publication time and is refused at the wire.
     */
    publishedAt: z.number().int().nonnegative(),
  }),
);
export type ChatRecordHeadStamp = z.infer<typeof chatRecordHeadStampSchema>;

// ─── `epic.listChatRecords@1.2` - the publication head on the row ───────────
//
// The live-sync half of the published-copy tile. A viewer holding a published
// COPY of a chat - a collaborator's, or an owner's whose host is unreachable -
// read the cloud once per tile mount and never again, because nothing in the
// record row told it a new turn had been published. This carries the cloud
// head stamp, so the copy can follow completed turns off a plane that already
// exists.
//
// Additive minor on `@1.1`, whose REQUEST it takes unchanged: `hasDocReplica`
// answers a question this change does not touch, and re-asking it would be a
// second spelling of one fact. The `@1.1 -> @1.2` upgrade is therefore the
// IDENTITY, leaving `head` absent rather than writing `null` - see the row's
// own note on why those two are not the same statement.

/**
 * The `@1.2` row: the `@1.1` row plus the chat's cloud publication head.
 *
 * `.extend()`ed off {@link chatRecordSummaryV11Schema} rather than hand-copied
 * BECAUSE that const is the released `@1.1` shape (the
 * `tuiAgentRecordSummaryV11Schema` idiom, one file over): the derivation runs
 * from the released shape into the new one, so nothing can flow the other way
 * and rewrite a shipped line. The hand-copy discipline
 * `chatRunSettingsSchemaV10` follows is the opposite direction - pinning a
 * frozen copy of a schema that is still LIVE - and does not apply.
 *
 * ## `head` is optional AND nullable, and the two absences are not the same
 *
 * `null` is the host's positive statement that the row has no publication to
 * point at: an own row (this host's live chat - the tile never reads a copy of
 * something it is already serving), or a foreign row whose owner has never
 * published. ABSENT is the wire's older story - a `@1.0`/`@1.1` peer's row
 * upgraded onto this shape, which never carried the field at all. Consumers
 * collapse the two (`record.head ?? null`); the schema keeps them apart so an
 * upgrade path is never forced to put an affirmative "no head" claim in an
 * older peer's mouth.
 *
 * The optionality is also what makes this a MINOR: an added key on a
 * non-strict object is stripped by an older peer's schema, so the row still
 * projects onto every released minor.
 */
export const chatRecordSummaryV12Schema = lazySchema(() =>
  chatRecordSummaryV11Schema.extend({
    head: chatRecordHeadStampSchema.nullable().optional(),
  }),
);
export type ChatRecordSummaryV12 = z.infer<typeof chatRecordSummaryV12Schema>;

// ─── `epic.listChatRecords@1.3` - revision gating ───────────────────────────
//
// ## What it costs today
//
// The list is polled on a fixed 20s cadence per open epic tab, and neither
// request carries anything but `{ epicId, hasDocReplica }`. The host
// re-assembles every row, re-parses it, JSON-encodes the body and ships it -
// on a large epic a multi-MB answer that is almost always identical to the
// previous one. Over a megabyte the transport classifies the body BULK, so
// each answer also occupies the relay uplink for seconds and can mute other
// subscribers behind it.
//
// ## The shape, and where the reasoning lives
//
// The client sends the stamp it holds; the host answers `snapshot` (the `@1.2`
// body plus the new keys) or `unchanged` (the stamp plus recency patches).
// `record-list-revision.ts` carries the vocabulary - why the epoch is
// load-bearing, why quiet writes get a second counter.
//
// The row is UNCHANGED from `@1.2`.

/**
 * The `@1.2` request plus the stamp the caller holds.
 *
 * REQUIRED and nullable on the `hasDocReplica` precedent: a `@1.3` caller
 * always knows whether it holds one, and an absent field would have to be
 * given a host-side default - the guess the field exists to remove. The value
 * is whatever the last answer's `listStamp` carried, sent back verbatim; a
 * client must never synthesize one, and must drop the one it holds when the
 * store it was read into is replaced.
 */
export const listChatRecordsRequestV13Schema = lazySchema(() =>
  listChatRecordsRequestV11Schema.extend({
    knownRevision: recordListStampSchema.nullable(),
  }),
);
export type ListChatRecordsRequestV13 = z.infer<
  typeof listChatRecordsRequestV13Schema
>;

// ─── `epic.listChatRecords@1.4` - whether the host holds the chat's records ──
//
// A host may drop a published chat's local records once the cloud holds them,
// and bring them back when the chat is written to again. While they are gone
// the host cannot serve the transcript; the server pool serves it from the
// published copy. The row says so, so a client routes the chat's tile without
// a round trip to the serving witness first.
//
// Request unchanged from `@1.3`; the row gains one key, which an older peer's
// schema strips. Nothing is drawn from it: an evicted chat reads like any
// other.

/**
 * The `@1.4` row: the `@1.2` row plus `evicted`.
 *
 * `evicted` is `true` while the serving host has dropped this chat's records
 * (its eviction marker is set, whatever state the drop or the bring-back is
 * in). Only an own store row can be `true`: a replica or a doc-resident entry
 * is not this host's to drop, and reads `false`.
 *
 * Required rather than optional: an older host never evicts, so the
 * `@1.3 -> @1.4` upgrade can state `false` as a fact about that peer.
 *
 * LIST-ONLY, like `docResident`: the stream row
 * ({@link chatRecordSummaryStreamV13Schema}) does not carry it, so a consumer
 * keeps the value the last list answer stated across a stream upsert. A drop
 * or a bring-back writes no registry row, so the stream has nothing to say
 * about it; the list's stamp moves instead, and the next poll answers a
 * snapshot.
 */
export const chatRecordSummaryV14Schema = lazySchema(() =>
  chatRecordSummaryV12Schema.extend({
    evicted: z.boolean(),
  }),
);
export type ChatRecordSummaryV14 = z.infer<typeof chatRecordSummaryV14Schema>;

// `epic.listChatRecords@1.5`: request unchanged from `@1.3`; the row gains one
// optional key, which an older peer's schema strips.

/**
 * Who the chat's work is attributed to: its recorded creator, else a person owner,
 * else `"system"`. Absent on a record saved before the field and on every foreign
 * replica row. Set with the record and never patched, so no list revision moves for it.
 */
const chatRecordStarterUserIdSchema = lazySchema(() =>
  z.string().min(1).optional(),
);

/** The `@1.5` row: the `@1.4` row plus `starterUserId`. */
export const chatRecordSummaryV15Schema = lazySchema(() =>
  chatRecordSummaryV14Schema.extend({
    starterUserId: chatRecordStarterUserIdSchema,
  }),
);
export type ChatRecordSummaryV15 = z.infer<typeof chatRecordSummaryV15Schema>;

/**
 * Whether the serving host is still converting this row from a terminal agent
 * into a chat. A pending row renders under its title and cannot be opened:
 * nothing may start a session on it until the conversion completes, and the
 * host then sends the row again with `false`, which turns it into the chat in
 * place (same id, same row).
 *
 * Only an own row can be `true`. A replica or a doc-resident entry is never
 * one this host is converting, and reads `false`.
 */
const chatRecordPendingMoveSchema = lazySchema(() => z.boolean());

/**
 * The permission mode a chat with no committed settings starts in, or `null`
 * (absent from a replica or doc-resident row, which never has one). The
 * composer seeds a settings-less chat from it ahead of its own last-used and
 * default modes; the host clears it once the first send commits settings.
 */
const chatRecordInitialPermissionModeSchema = lazySchema(() =>
  permissionModeSchema.nullable().optional(),
);

// `epic.listChatRecords@1.7`: the `@1.5` row plus `pendingMove`. Every client
// at compatibility epoch 4 speaks this minor, so every older one is retired:
// a client below epoch 4 is refused before it reaches this method, and an
// older minor would serve a terminal agent's pending row as an openable chat.

/** The `@1.7` row: the `@1.5` row plus `pendingMove` and `initialPermissionMode`. */
export const chatRecordSummaryV17Schema = lazySchema(() =>
  chatRecordSummaryV15Schema.extend({
    pendingMove: chatRecordPendingMoveSchema,
    initialPermissionMode: chatRecordInitialPermissionModeSchema,
  }),
);
export type ChatRecordSummaryV17 = z.infer<typeof chatRecordSummaryV17Schema>;

/** The `@1.6` response with `@1.7` rows on the `snapshot` arm. */
export const listChatRecordsResponseV17Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      listStamp: recordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV17Schema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("unchanged"),
      listStamp: recordListStampSchema,
      touched: z.array(recordListRecencyPatchSchema),
      publicationRedirectRevision: z.string().nullable(),
    }),
  ]),
);
export type ListChatRecordsResponseV17 = z.infer<
  typeof listChatRecordsResponseV17Schema
>;

export {
  chatHistoryFactSchema,
  chatKindSchema,
  chatOldHistorySchema,
  chatRevisionedHistoryFactSchema,
};
export type {
  ChatHistoryFact,
  ChatKind,
  ChatOldHistory,
  ChatRevisionedHistoryFact,
} from "@traycer/protocol/host/bot/schemas";

/**
 * What a chat says about itself as a bot, on both row forks from
 * `epic.listChatRecords@1.10` and `host.chatRecords.subscribe@1.9`. Every key is
 * optional and absent on a chat that never set it, on a row from an older host
 * and on a foreign replica the cloud has not told about it.
 *
 * - `appearance`: the chat's mascot. Mutable.
 * - `threadOf`: the chat id of the bot this chat is a thread of, with the bot
 *   message it was branched from (`anchorMessageId`, `anchorAt`). Set when the
 *   chat is created and never changed.
 * - `chatKind`: {@link chatKindSchema}, set when the chat is created and never
 *   changed. Absent on a chat created where the kind could not be stored, and
 *   on every chat created before the field existed.
 * - `oldHistory`: {@link chatOldHistorySchema}. Absent when the chat's host
 *   stated nothing about it.
 */
const chatRecordBotFactsShape = {
  appearance: lazySchema(() => chatAppearanceSchema.optional()),
  threadOf: lazySchema(() => z.string().min(1).optional()),
  anchorMessageId: lazySchema(() => z.string().min(1).optional()),
  anchorAt: lazySchema(() => z.number().int().nonnegative().optional()),
  chatKind: lazySchema(() => chatKindSchema.optional()),
  oldHistory: lazySchema(() => chatOldHistorySchema.optional()),
} as const;

/**
 * The bot facts from `epic.listChatRecords@1.11` and
 * `host.chatRecords.subscribe@1.10`: the facts above plus `description`, what
 * the bot is for ({@link chatDescriptionSchema}). Mutable, and absent on a
 * chat that has none, on a row from an older host and on a foreign replica the
 * cloud has not told about it.
 */
const chatRecordBotFactsShapeV111 = {
  ...chatRecordBotFactsShape,
  description: lazySchema(() => chatDescriptionSchema.optional()),
} as const;

/**
 * The chat's public id as the host knows it, so the app can match typed text
 * against its own list without asking. Filled only on a row the viewer may
 * see, from the host's confirmed binding for its own row or the authenticated
 * list for a held copy; never the storage id echoed back (compared with letter
 * case folded), never a sender's, and null on a document-projection row. A
 * change to it moves the viewer's list stamp for that task, so an `unchanged`
 * answer never hides one.
 *
 * Required at this minor: null when the host knows no public id for the row.
 * A host before it sends no key; the list's upgrade path fills null for it, so
 * a client that must tell "an older host" from "no known public id" reads the
 * negotiated minor ({@link CHAT_RECORD_PUBLIC_ID_LIST_MINOR}), not the value.
 * A stream frame below the minor parses at its own minor and keeps no key.
 */
const chatRecordPublicIdSchema = lazySchema(() => z.string().min(1).nullable());

/** The first `epic.listChatRecords` minor whose rows state `publicId`. */
export const CHAT_RECORD_PUBLIC_ID_LIST_MINOR = 8;

/** The `@1.8` row: the `@1.7` row plus `publicId`. */
export const chatRecordSummaryV18Schema = lazySchema(() =>
  chatRecordSummaryV17Schema.extend({
    publicId: chatRecordPublicIdSchema,
  }),
);
export type ChatRecordSummaryV18 = z.infer<typeof chatRecordSummaryV18Schema>;

/** The `@1.7` response with `@1.8` rows on the `snapshot` arm. */
export const listChatRecordsResponseV18Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      listStamp: recordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV18Schema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("unchanged"),
      listStamp: recordListStampSchema,
      touched: z.array(recordListRecencyPatchSchema),
      publicationRedirectRevision: z.string().nullable(),
    }),
  ]),
);
export type ListChatRecordsResponseV18 = z.infer<
  typeof listChatRecordsResponseV18Schema
>;

// `epic.listChatRecords@1.10`: the `@1.8` row plus the bot facts, optional
// added keys a `@1.9` peer's schema strips, so its rows upgrade unchanged.

/** The `@1.10` row: the `@1.8` row plus the bot facts. */
export const chatRecordSummaryV110Schema = lazySchema(() =>
  chatRecordSummaryV18Schema.extend(chatRecordBotFactsShape),
);
export type ChatRecordSummaryV110 = z.infer<typeof chatRecordSummaryV110Schema>;

/** The `@1.8` response with `@1.10` rows on the `snapshot` arm. */
export const listChatRecordsResponseV110Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      listStamp: recordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV110Schema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("unchanged"),
      listStamp: recordListStampSchema,
      touched: z.array(recordListRecencyPatchSchema),
      publicationRedirectRevision: z.string().nullable(),
    }),
  ]),
);
export type ListChatRecordsResponseV110 = z.infer<
  typeof listChatRecordsResponseV110Schema
>;

// `epic.listChatRecords@1.11`: the `@1.10` row plus `description`, an optional
// added key a `@1.10` peer's schema strips, so its rows upgrade unchanged.

/** The `@1.11` row: the `@1.8` row plus the `@1.11` bot facts. */
export const chatRecordSummaryV111Schema = lazySchema(() =>
  chatRecordSummaryV18Schema.extend(chatRecordBotFactsShapeV111),
);
export type ChatRecordSummaryV111 = z.infer<typeof chatRecordSummaryV111Schema>;

/** The `@1.8` response with `@1.11` rows on the `snapshot` arm. */
export const listChatRecordsResponseV111Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      listStamp: recordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV111Schema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("unchanged"),
      listStamp: recordListStampSchema,
      touched: z.array(recordListRecencyPatchSchema),
      publicationRedirectRevision: z.string().nullable(),
    }),
  ]),
);
export type ListChatRecordsResponseV111 = z.infer<
  typeof listChatRecordsResponseV111Schema
>;

/** A conversation linked to a thread whose parent remains `threadOf`. */
export const externalThreadOriginSchema = lazySchema(() =>
  z.object({
    provider: z.string().min(1),
    conversationId: z.string().min(1),
    title: z.string(),
    url: z
      .string()
      .url()
      .max(2_048)
      .refine((value) => {
        try {
          const url = new URL(value);
          return (
            url.protocol === "https:" &&
            url.username === "" &&
            url.password === "" &&
            url.search === "" &&
            url.hash === ""
          );
        } catch {
          return false;
        }
      })
      .nullable(),
  }),
);
export type ExternalThreadOrigin = z.infer<typeof externalThreadOriginSchema>;

function refineExternalThreadFacts(
  row: {
    readonly external?: ExternalThreadOrigin | null | undefined;
    readonly threadOf?: string | undefined;
    readonly anchorMessageId?: string | undefined;
    readonly anchorAt?: number | undefined;
    readonly chatKind?: string | undefined;
  },
  context: z.RefinementCtx,
): void {
  if (
    row.external !== null &&
    row.external !== undefined &&
    (row.threadOf === undefined ||
      row.anchorMessageId !== undefined ||
      row.anchorAt !== undefined ||
      (row.chatKind !== undefined && row.chatKind !== "thread"))
  ) {
    context.addIssue({
      code: "custom",
      path: ["external"],
      message: "An external thread needs a parent and no message anchor.",
    });
  }
}

/** The `@1.12` row: the `@1.11` row plus the external conversation of a thread. */
export const chatRecordSummaryV112Schema = lazySchema(() =>
  chatRecordSummaryV111Schema
    .extend({ external: externalThreadOriginSchema.nullable().optional() })
    .superRefine(refineExternalThreadFacts),
);
export type ChatRecordSummaryV112 = z.infer<typeof chatRecordSummaryV112Schema>;

/**
 * A chat's TRANSFER WATERMARK: the server's `owner_epoch` for the chat row,
 * which the server creates at 0 and moves up by one on every authority move
 * (a transfer or a claim), the same move that rewrites the row's owner host.
 *
 * A chat's identity is `(taskId, ownerUserId, originHostId, chatId)`, and a
 * move rewrites `originHostId`, so it ends one identity and starts another.
 * Every row and every removal states the watermark it was written at, and a
 * client ignores a row or removal whose watermark is strictly below the one it
 * already applied for that identity: a removal of `A`'s copy written when the
 * chat moved `A -> B` cannot take down the copy the move `B -> A` installed
 * after it. Equal watermarks are ordered by the revision and removal rules as
 * before, so a deletion of an unmoved chat still applies.
 *
 * An own row states the epoch its copy was adopted at, and 0 for a chat its
 * host created and never adopted: the server created that row at 0, so every
 * source states the same number. A foreign row states the cloud row's.
 */
export const chatRecordOwnerEpochSchema = lazySchema(() =>
  z.number().int().nonnegative(),
);

/**
 * The watermark a row or a removal states: an owner epoch
 * ({@link chatRecordOwnerEpochSchema}), or `"unstated"` for a replica a host
 * stored before it kept the cloud row's epoch. `"unstated"` is ordered below
 * every epoch: any stated row or removal of the identity replaces or removes
 * it, an unstated row is absorbed by any stated removal, and an unstated
 * removal never removes a stated row. The host's next list of the task states
 * the epoch.
 */
export const chatRecordWatermarkSchema = lazySchema(() =>
  z.union([chatRecordOwnerEpochSchema, z.literal("unstated")]),
);
export type ChatRecordWatermark = z.infer<typeof chatRecordWatermarkSchema>;

/**
 * The `@1.13` row: the `@1.12` row plus the transfer watermark.
 *
 * `ownerEpoch` is `null` ONLY on a row upgraded from a host below `@1.13`,
 * which states none: the pre-T7 host's answer. A `@1.13` host always states a
 * {@link chatRecordWatermarkSchema} watermark. A client records no row whose
 * watermark is `null` and reads the host as an older Traycer; this arm goes
 * when the compatibility epoch next moves.
 */
export const chatRecordSummaryV113Schema = lazySchema(() =>
  chatRecordSummaryV111Schema
    .extend({
      external: externalThreadOriginSchema.nullable().optional(),
      ownerEpoch: chatRecordWatermarkSchema.nullable(),
    })
    .superRefine(refineExternalThreadFacts),
);
export type ChatRecordSummaryV113 = z.infer<typeof chatRecordSummaryV113Schema>;

/**
 * When the first message was accepted into the chat, as its own host states
 * it: `null` when nothing has ever been sent to it. Set once, at that first
 * accept, and never cleared, whatever later happens to the message. A
 * foreign row repeats the owning host's value.
 *
 * Optional, and an ABSENT key is not `null`: it is a peer that does not say,
 * which a reader treats as written, so no row is hidden on a guess.
 */
export const chatRecordFirstMessageAtSchema = lazySchema(() =>
  z.number().int().nonnegative().nullable().optional(),
);

/**
 * The `@1.14` row: the `@1.13` row plus `firstMessageAt`
 * ({@link chatRecordFirstMessageAtSchema}), an optional key a `@1.13` peer's
 * schema strips.
 */
export const chatRecordSummaryV114Schema = lazySchema(() =>
  chatRecordSummaryV111Schema
    .extend({
      external: externalThreadOriginSchema.nullable().optional(),
      ownerEpoch: chatRecordWatermarkSchema.nullable(),
      firstMessageAt: chatRecordFirstMessageAtSchema,
    })
    .superRefine(refineExternalThreadFacts),
);
export type ChatRecordSummaryV114 = z.infer<typeof chatRecordSummaryV114Schema>;

/** First-message evidence shared by the list, stream and cloud row contracts. */
export interface ChatRecordFirstMessageFields {
  readonly firstMessageAt?: number | null | undefined;
  readonly firstMessageWithoutTime?: true | undefined;
}

export type FirstMessageProjection = "absent" | "exact" | "full";

export function firstMessageProjection(
  minor: number,
  fullMinor: number,
): FirstMessageProjection {
  if (minor >= fullMinor) return "full";
  return minor === fullMinor - 1 ? "exact" : "absent";
}

export function projectFirstMessage(
  { firstMessageAt, firstMessageWithoutTime }: ChatRecordFirstMessageFields,
  view: FirstMessageProjection,
): ChatRecordFirstMessageFields {
  if (view === "absent") return {};
  if (typeof firstMessageAt === "number" && firstMessageAt >= 0)
    return { firstMessageAt };
  if (view === "exact") return {};
  if (firstMessageWithoutTime === true) return { firstMessageWithoutTime };
  return firstMessageAt === null ? { firstMessageAt } : {};
}

export const chatRecordFirstMessageWithoutTimeSchema = lazySchema(() =>
  z.literal(true).optional(),
);

export function refineChatRecordFirstMessage(
  row: ChatRecordFirstMessageFields,
  ctx: z.RefinementCtx,
): void {
  if (
    row.firstMessageWithoutTime === true &&
    row.firstMessageAt !== undefined
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["firstMessageWithoutTime"],
      message: "Writing without a known time cannot also state firstMessageAt",
    });
  }
}

/** The @1.14 list row plus positive evidence of writing without a known time. */
export const chatRecordSummaryV115Schema = lazySchema(() =>
  chatRecordSummaryV114Schema
    .safeExtend({
      firstMessageWithoutTime: chatRecordFirstMessageWithoutTimeSchema,
    })
    .superRefine(refineChatRecordFirstMessage),
);
export type ChatRecordSummaryV115 = z.infer<typeof chatRecordSummaryV115Schema>;

/**
 * What a chat's `parentChatId` names, stated by the serving computer from the
 * task's index and chats, so classifying a chat needs no artifact index:
 *
 * - `artifact` - a live artifact of the task.
 * - `deleted-artifact` - an artifact of the task that is deleted.
 * - `chat` - a chat of the task.
 * - `none` - confirmed: no parent, or a parent that is none of the above.
 *   `parentChatId` still says which.
 * - `unconfirmed` - the serving computer has not confirmed the parent's kind
 *   yet (its index or chats are not loaded), or the row came from a peer
 *   below the minor that carries the field. Never read as `none`.
 *
 * The kind can change while the chat does not: its parent artifact is deleted
 * or restored, or the serving computer comes to hold the index. The chat's
 * own `revision` does not move then.
 *
 * The serving computer must, on such a change:
 *
 * - move the task's list stamp, so a `knownRevision` request is never
 *   answered `unchanged` over the old kind. A server that sends no stamp
 *   answers every list request with a snapshot, which carries the kind
 *   anyway;
 * - upsert the row on the stream under the next list revision, with the
 *   row's own `revision` unchanged and the new kind.
 *
 * A client must take `parentKind`, and only that field, from a row whose
 * `revision` equals the one it holds from the same `originHostId`, unless the
 * row says `unconfirmed`: an `unconfirmed` row at an equal revision never
 * replaces a stated kind. The take is ordered by request: an answer to a list
 * request sent before the client last took that row, from a delta or another
 * answer, does not replace it. With no list stamp, two answers are ordered by
 * when their requests were sent, so a late answer to an older request cannot
 * put an old kind back.
 */
export const chatParentKindSchema = lazySchema(() =>
  z.enum(["artifact", "deleted-artifact", "chat", "none", "unconfirmed"]),
);
export type ChatParentKind = z.infer<typeof chatParentKindSchema>;

/** `artifact`, `deleted-artifact` and `chat` each name a parent. */
function refineParentKindNamesAParent(
  row: {
    readonly parentChatId: string | null;
    readonly parentKind: ChatParentKind;
  },
  ctx: z.RefinementCtx,
): void {
  if (
    row.parentChatId !== null ||
    row.parentKind === "none" ||
    row.parentKind === "unconfirmed"
  )
    return;
  ctx.addIssue({
    code: "custom",
    path: ["parentKind"],
    message: "A parent kind other than none or unconfirmed names a parent.",
  });
}

/**
 * The `@1.16` row: the `@1.15` row plus `parentKind`, required. The list's
 * upgrade path gives a row from a `@1.15` peer `unconfirmed`.
 */
export const chatRecordSummaryV116Schema = lazySchema(() =>
  chatRecordSummaryV115Schema
    .safeExtend({ parentKind: chatParentKindSchema })
    .superRefine(refineParentKindNamesAParent),
);
export type ChatRecordSummaryV116 = z.infer<typeof chatRecordSummaryV116Schema>;

/** A list row held by a client that may be connected to an older host. */
export type CompatibleChatRecordSummary = ChatRecordSummaryV17 &
  Pick<ChatRecordSummaryV115, "ownerEpoch"> &
  Partial<
    Pick<
      ChatRecordSummaryV116,
      | "publicId"
      | "appearance"
      | "threadOf"
      | "anchorMessageId"
      | "anchorAt"
      | "chatKind"
      | "oldHistory"
      | "description"
      | "external"
      | "firstMessageAt"
      | "firstMessageWithoutTime"
      | "parentKind"
    >
  >;

/** The `@1.8` response with `@1.12` rows on the `snapshot` arm. */
export const listChatRecordsResponseV112Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      listStamp: recordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV112Schema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("unchanged"),
      listStamp: recordListStampSchema,
      touched: z.array(recordListRecencyPatchSchema),
      publicationRedirectRevision: z.string().nullable(),
    }),
  ]),
);
export type ListChatRecordsResponseV112 = z.infer<
  typeof listChatRecordsResponseV112Schema
>;

/** The `@1.8` response with `@1.13` rows on the `snapshot` arm. */
export const listChatRecordsResponseV113Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      listStamp: recordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV113Schema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("unchanged"),
      listStamp: recordListStampSchema,
      touched: z.array(recordListRecencyPatchSchema),
      publicationRedirectRevision: z.string().nullable(),
    }),
  ]),
);
export type ListChatRecordsResponseV113 = z.infer<
  typeof listChatRecordsResponseV113Schema
>;

/** The `@1.8` response with `@1.14` rows on the `snapshot` arm. */
export const listChatRecordsResponseV114Schema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      listStamp: recordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV114Schema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("unchanged"),
      listStamp: recordListStampSchema,
      touched: z.array(recordListRecencyPatchSchema),
      publicationRedirectRevision: z.string().nullable(),
    }),
  ]),
);
export type ListChatRecordsResponseV114 = z.infer<
  typeof listChatRecordsResponseV114Schema
>;

export const listChatRecordsResponseV115Schema = lazySchema(() => {
  const [snapshot, unchanged] = listChatRecordsResponseV114Schema.options;
  return z.discriminatedUnion("kind", [
    snapshot.extend({ chats: z.array(chatRecordSummaryV115Schema) }),
    unchanged,
  ]);
});
export type ListChatRecordsResponseV115 = z.infer<
  typeof listChatRecordsResponseV115Schema
>;

/** The `@1.15` response with `@1.16` rows on the `snapshot` arm. */
export const listChatRecordsResponseV116Schema = lazySchema(() => {
  const [snapshot, unchanged] = listChatRecordsResponseV115Schema.options;
  return z.discriminatedUnion("kind", [
    snapshot.extend({ chats: z.array(chatRecordSummaryV116Schema) }),
    unchanged,
  ]);
});
export type ListChatRecordsResponseV116 = z.infer<
  typeof listChatRecordsResponseV116Schema
>;

/**
 * The `host.chatRecords.subscribe@1.3` chat row: the FROZEN base row plus the
 * publication head - and deliberately NOT {@link chatRecordSummaryV12Schema}.
 *
 * ## Why the stream row does not carry `docResident`
 *
 * `docResident` is a LIST-only field, and adding it here would make the host
 * assert something it cannot know. The delta plane's own reasoning, in
 * `chat-record-table.ts`'s `applyDelta`: this stream carries the base row,
 * which says nothing about the home, and - unlike the terminal-agent twin -
 * "a doc-homed row cannot produce a delta" is FALSE for chats, because
 * `ChatRegistryService.acquire` deliberately announces doc-homed chats through
 * `hydrateLegacyDocSecondary`. Stamping `docResident: false` on those rows
 * would route their renames to a writer that cannot address them. So the
 * consumer seeds `docResident: null` from a delta and lets the next `@1.1`+
 * list answer state the home; `HeldChatRecordRow.docResident` is nullable for
 * exactly that reason, and `chatRowSupersedesOnSnapshot` carries the waiver
 * that lets the answer fill it.
 *
 * Do not "unify" this with the list row. The two surfaces answer different
 * questions about provenance, and collapsing them re-introduces the routing
 * bug above.
 *
 * `head` has the same optional-and-nullable meaning it has on the list row.
 */
export const chatRecordSummaryStreamV13Schema = lazySchema(() =>
  chatRecordSummarySchema.extend({
    head: chatRecordHeadStampSchema.nullable().optional(),
  }),
);
export type ChatRecordSummaryStreamV13 = z.infer<
  typeof chatRecordSummaryStreamV13Schema
>;

/** The `@1.3` stream row plus `starterUserId`, as on the list row: the app's table takes rows from both. */
export const chatRecordSummaryStreamV15Schema = lazySchema(() =>
  chatRecordSummaryStreamV13Schema.extend({
    starterUserId: chatRecordStarterUserIdSchema,
  }),
);
export type ChatRecordSummaryStreamV15 = z.infer<
  typeof chatRecordSummaryStreamV15Schema
>;

/**
 * The `@1.5` stream row plus `pendingMove` and `initialPermissionMode`, as on
 * the `@1.7` list row.
 */
export const chatRecordSummaryStreamV16Schema = lazySchema(() =>
  chatRecordSummaryStreamV15Schema.extend({
    pendingMove: chatRecordPendingMoveSchema,
    initialPermissionMode: chatRecordInitialPermissionModeSchema,
  }),
);
export type ChatRecordSummaryStreamV16 = z.infer<
  typeof chatRecordSummaryStreamV16Schema
>;

/** The `@1.6` stream row plus `publicId`, as on the `@1.8` list row. */
export const chatRecordSummaryStreamV17Schema = lazySchema(() =>
  chatRecordSummaryStreamV16Schema.extend({
    publicId: chatRecordPublicIdSchema,
  }),
);
export type ChatRecordSummaryStreamV17 = z.infer<
  typeof chatRecordSummaryStreamV17Schema
>;

/** The `@1.7` stream row plus the bot facts, as on the `@1.10` list row. */
export const chatRecordSummaryStreamV19Schema = lazySchema(() =>
  chatRecordSummaryStreamV17Schema.extend(chatRecordBotFactsShape),
);
export type ChatRecordSummaryStreamV19 = z.infer<
  typeof chatRecordSummaryStreamV19Schema
>;

/** The `@1.7` stream row plus the `@1.11` list row's bot facts. */
export const chatRecordSummaryStreamV110Schema = lazySchema(() =>
  chatRecordSummaryStreamV17Schema.extend(chatRecordBotFactsShapeV111),
);
export type ChatRecordSummaryStreamV110 = z.infer<
  typeof chatRecordSummaryStreamV110Schema
>;

/** The `@1.10` stream row plus the external conversation, as on the `@1.12` list row. */
export const chatRecordSummaryStreamV111Schema = lazySchema(() =>
  chatRecordSummaryStreamV110Schema
    .extend({ external: externalThreadOriginSchema.nullable().optional() })
    .superRefine(refineExternalThreadFacts),
);
export type ChatRecordSummaryStreamV111 = z.infer<
  typeof chatRecordSummaryStreamV111Schema
>;

/** The `@1.11` stream row plus the transfer watermark. */
export const chatRecordSummaryStreamV112Schema = lazySchema(() =>
  chatRecordSummaryStreamV110Schema
    .extend({
      external: externalThreadOriginSchema.nullable().optional(),
      ownerEpoch: chatRecordWatermarkSchema,
    })
    .superRefine(refineExternalThreadFacts),
);
export type ChatRecordSummaryStreamV112 = z.infer<
  typeof chatRecordSummaryStreamV112Schema
>;

/** The `@1.12` stream row plus `firstMessageAt`, an optional key. */
export const chatRecordSummaryStreamV113Schema = lazySchema(() =>
  chatRecordSummaryStreamV110Schema
    .extend({
      external: externalThreadOriginSchema.nullable().optional(),
      ownerEpoch: chatRecordWatermarkSchema,
      firstMessageAt: chatRecordFirstMessageAtSchema,
    })
    .superRefine(refineExternalThreadFacts),
);
export type ChatRecordSummaryStreamV113 = z.infer<
  typeof chatRecordSummaryStreamV113Schema
>;

/** The @1.13 stream row plus positive evidence of writing without a known time. */
export const chatRecordSummaryStreamV114Schema = lazySchema(() =>
  chatRecordSummaryStreamV113Schema
    .safeExtend({
      firstMessageWithoutTime: chatRecordFirstMessageWithoutTimeSchema,
    })
    .superRefine(refineChatRecordFirstMessage),
);
export type ChatRecordSummaryStreamV114 = z.infer<
  typeof chatRecordSummaryStreamV114Schema
>;

/**
 * The `@1.14` stream row plus `parentKind`, required, as on the `@1.16` list
 * row. A frame below `@1.15` parses at its own minor and carries no key; the
 * client reads that as `unconfirmed`.
 */
export const chatRecordSummaryStreamV115Schema = lazySchema(() =>
  chatRecordSummaryStreamV114Schema
    .safeExtend({ parentKind: chatParentKindSchema })
    .superRefine(refineParentKindNamesAParent),
);
export type ChatRecordSummaryStreamV115 = z.infer<
  typeof chatRecordSummaryStreamV115Schema
>;

/**
 * `epic.getChatRunSettings` - ONE chat's full run-settings tuple.
 *
 * ## Why a second read exists next to the row above
 *
 * The row carries `runSettingsSummary` - the harness id and nothing else -
 * because the registry index it is served from must hold every chat in an epic
 * at once, and a growing chat-shaped settings object has no place in it (see
 * `chat-registry-row.ts`). That was the whole tuple's only client-side source
 * once the single-write pivot stopped writing doc chat entries, so every
 * surface that renders resolved settings for a chat it has not opened - the
 * sidebar's agent hover card is the one that exists - lost model, reasoning
 * effort, service tier, profile and permission mode at the same moment.
 *
 * This is the narrow read that gives them back WITHOUT widening the list: it is
 * keyed on one chat, it is issued only when such a surface actually asks (the
 * hover card fetches on open, beside `worktree.getBinding`), and it answers
 * from the same store the row does - one keyed `json_extract`, no transcript
 * materialized. A list read would pay that cost for every chat in the epic to
 * serve the one the pointer is resting on.
 *
 * ## `settings` is nullable, and the two nulls mean different things
 *
 * `null` covers both "this host holds no projection for that chat" and "the
 * chat has no persisted settings" (a legacy record written before the field, or
 * one that has never run a turn). Deliberately NOT distinguished and
 * deliberately NOT an error: every caller renders the same nothing for both,
 * and a chat id this host does not know is a routing answer the CLIENT already
 * has - it addresses the read to the chat's owning host, so a miss here means
 * the row moved, not that the caller asked wrongly.
 *
 * ## Owner-scoped, like every other chat read
 *
 * Rows owned by the calling identity only. A chat living on ANOTHER of the
 * viewer's hosts is served by THAT host - the client resolves a requester for
 * the chat's `originHostId` rather than asking whichever host its tab happens
 * to be bound to - so this method never needs a foreign arm. A foreign replica
 * carries only the summary anyway (the cloud metadata row does not replicate
 * the tuple), so serving one here would be inventing detail this host was never
 * told.
 *
 * ## Optional, with a degrade story
 *
 * Registered `degrade: { kind: "unsupported" }` and not on the released floor.
 * A host predating it answers `E_HOST_UNSUPPORTED` and the caller renders what
 * the row already gave it - the harness mark - which is strictly what that
 * host's own client showed before this method existed.
 */
export const getChatRunSettingsRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatId: z.string().min(1),
  }),
);
export type GetChatRunSettingsRequest = z.infer<
  typeof getChatRunSettingsRequestSchema
>;

export const getChatRunSettingsResponseSchemaV42 = lazySchema(() =>
  z.object({
    settings: chatRunSettingsSchema.nullable(),
  }),
);
export type GetChatRunSettingsResponseV42 = z.infer<
  typeof getChatRunSettingsResponseSchemaV42
>;

/**
 * `epic.getChatRunSettingsBatch` - the N-chat counterpart of the unary
 * above. Same owner-scoped nulls, same store-first precedence, one round trip.
 *
 * Cap matches `epic.getTaskContexts` so id-batch methods share one number.
 * The client chunks a longer sibling list; the host never sees more than this.
 */
export const GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS = 50;

export const getChatRunSettingsBatchRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string().min(1),
    chatIds: z
      .array(z.string().min(1))
      .min(1)
      .max(GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS),
  }),
);
export type GetChatRunSettingsBatchRequest = z.infer<
  typeof getChatRunSettingsBatchRequestSchema
>;

export const getChatRunSettingsBatchEntrySchemaV22 = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    settings: chatRunSettingsSchema.nullable(),
  }),
);

export const getChatRunSettingsBatchResponseSchemaV22 = lazySchema(() =>
  z.object({
    entries: z.array(getChatRunSettingsBatchEntrySchemaV22),
  }),
);
export type GetChatRunSettingsBatchResponseV22 = z.infer<
  typeof getChatRunSettingsBatchResponseSchemaV22
>;

/**
 * `host.chatRecords.subscribe@1.0` - the record-change PUSH stream, the
 * freshness half of the read above.
 *
 * ## Why host-scoped and not per-epic
 *
 * One subscription per client, for every epic that host has open, plus its own
 * rows regardless of which epic they belong to. A per-epic stream would need a
 * socket per open epic to say the same things, and it could not carry own-row
 * changes at all: the outbox drains whether or not the epic it belongs to is
 * open, so those deltas exist outside any epic subscription's lifetime. Frames
 * therefore NAME their epic and per-epic filtering is the client's, exactly as
 * `host.notifications.feed.subscribe` and `agent.activity.subscribe` are
 * host-scoped for the same reason.
 *
 * ## Two ops, and they are the same two the cloud feed speaks
 *
 * `upsert` and `remove`, end to end: the host pulls its per-viewer change feed
 * from the cloud in this grammar, applies it to SQLite, and re-emits in this
 * grammar to its clients. A thin client is a host client, never a feed client -
 * it holds no cursor, contacts no cloud, and learns one delta language.
 *
 * `remove` exists because the transitions it carries are INEXPRESSIBLE as
 * state for the affected viewer: unshare, shared -> private, epic-membership
 * loss, deletion. A row that left the viewer's entitlement cannot announce its
 * own departure through an updated copy of itself, which is precisely why the
 * plane below this one is a change feed and not a filtered snapshot.
 *
 * ## No snapshot frame, no resume cursor - deliberately, at 1.0
 *
 * `epic.listChatRecords` IS the snapshot, and the client already polls it. So
 * the stream carries deltas only, and (re)connect means: re-read the list,
 * then apply what arrives. Deltas are self-describing and revision-guarded, so
 * a client that missed some while disconnected converges on its next poll
 * rather than on a replay this host would have to retain a log to serve.
 *
 * A cursor is exactly the kind of thing a later ADDITIVE MINOR can add to the
 * open request once a delta log exists to resume from; shipping the field now,
 * against a host with nothing to seek in, would be a promise the wire made and
 * the implementation could not keep.
 *
 * ## Ordering and staleness
 *
 * `revision` is per-chat monotonic: apply an `upsert` when its revision
 * strictly exceeds the one held for that chat, drop it otherwise. Below
 * `@1.12`, `remove` carries no revision and is TERMINAL AND ABSORBING for the
 * chat id. From `@1.12` both frames name a whole chat identity and carry its
 * transfer watermark ({@link chatRecordWatermarkSchema}), which orders before
 * the revision does: a frame below the watermark already applied for that
 * identity is ignored, a removal absorbs every row at or below its own, and a
 * row above it starts the identity again.
 *
 * ## Optional, with a degrade story
 *
 * Post-v1.0.0 stream method, so it is implicitly optional: the `/stream`
 * handshake checks compatibility per method at subscribe time, a host that
 * predates it never advertises it, and the client's subscription resolves to
 * `onMethodSupport(method, "unsupported")`. The contract for that arm is that
 * the client KEEPS THE POLL and loses nothing but latency - `epic.listChatRecords`
 * (and, on a host older still, its own doc-only degrade) already produces the
 * whole record table. Never add this name to the unary released floor
 * (`released-floor.ts`), which is fail-closed on the name set.
 */
export const hostChatRecordsSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({}),
);
export type HostChatRecordsSubscribeOpenRequestV10 = z.infer<
  typeof hostChatRecordsSubscribeOpenRequestSchemaV10
>;

/**
 * WHY a row stopped being visible to this viewer.
 *
 * - `deleted` - the chat is gone for everyone. Terminal everywhere.
 * - `revoked` - the chat still exists; this viewer may no longer see it
 *   (unshared, flipped back to private, or removed from the epic).
 *
 * The distinction is not bookkeeping: it is the difference between the two
 * honest things an OPEN tab can say when its record disappears underneath it -
 * "this chat was deleted" versus "this chat is no longer shared with you" -
 * and a client handed only "gone" would have to guess which.
 *
 * CLOSED enum. A reason this contract version cannot represent would leave a
 * client unable to render the end state at all, so widening it is a NEW MINOR,
 * never a silent addition.
 */
export const chatRecordRemovalReasonSchema = lazySchema(() =>
  z.enum(["deleted", "revoked"]),
);
export type ChatRecordRemovalReason = z.infer<
  typeof chatRecordRemovalReasonSchema
>;

/**
 * The `@1.12` reasons: the two above plus `moved` - the chat's authority moved
 * to another host, which ended this identity (its `originHostId`) and started
 * the one the new host serves. Nothing about the chat ended: an open tab bound
 * to the old host keeps its own end state, and the chat lists the new identity.
 */
export const chatRecordRemovalReasonV112Schema = lazySchema(() =>
  z.enum(["deleted", "revoked", "moved"]),
);
export type ChatRecordRemovalReasonV112 = z.infer<
  typeof chatRecordRemovalReasonV112Schema
>;

/**
 * `epicId` / `chatId` / `revision` are the ENVELOPE - what the delta addresses
 * and where it sits in that chat's order - and every frame carries the parts it
 * can. `remove` has no row to put them in; `upsert` repeats its row's own
 * `chatId` and `revision` at the envelope so both frame kinds are addressed and
 * ordered the same way. INVARIANT, validated below rather than left as prose:
 * on an `upsert`, `chatId` equals `record.chatId` and `revision` equals
 * `record.revision`. A frame where they disagree is addressing one chat while
 * carrying another's row (or ordering a row by a revision it does not hold),
 * and whichever field a consumer happened to read would decide which chat it
 * corrupts - so the contract refuses the combination outright (the
 * `resolveCloudChatHeadResponseSchema` pattern).
 */
type EnvelopeCheckedFrame =
  | {
      readonly kind: "upsert";
      readonly chatId: string;
      readonly revision: number;
      readonly record: { readonly chatId: string; readonly revision: number };
    }
  | { readonly kind: "remove" }
  | { readonly kind: "pong" };

function refineChatUpsertEnvelope(
  frame: EnvelopeCheckedFrame,
  ctx: z.RefinementCtx,
): void {
  if (frame.kind !== "upsert") return;
  const upsert = frame;
  if (upsert.chatId !== upsert.record.chatId) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["chatId"],
      message:
        "An upsert's envelope must address the row it carries - `chatId` must equal `record.chatId`.",
    });
  }
  if (upsert.revision !== upsert.record.revision) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["revision"],
      message:
        "An upsert's envelope must order by the row it carries - `revision` must equal `record.revision`.",
    });
  }
}

// Every record delta carries the list revision the write produced, so a
// client that applies the delta advances its own stamp and the next poll
// answers `unchanged`; a snapshot ships only on a genuine gap. The client's
// rule is `epoch` equal AND `revision === held + 1`. Anything else is a gap -
// it invalidates and re-reads the list - which is why the stamp must be the
// composite AFTER the write and why one registry change must produce exactly
// one delta. `pong` carries NO `listRevision`: it is a liveness frame, not a
// record change.
//
// `host.chatRecords.subscribe@1.6`: the chat row carries `pendingMove`, and the
// terminal-agent arms are gone. A terminal agent the host has not converted yet
// is a pending chat row on `upsert`, and its removal is a `remove`. Dropping
// arms is not additive, so every older minor is retired with `@1.6`: every
// client at compatibility epoch 4 speaks it, and an older client is refused
// before it subscribes.
export const hostChatRecordsSubscribeServerFrameSchemaV16 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("upsert"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        revision: z.number().int().nonnegative(),
        listRevision: recordListRevisionSchema,
        record: chatRecordSummaryStreamV16Schema,
      }),
      z.object({
        kind: z.literal("remove"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        listRevision: recordListRevisionSchema,
        reason: chatRecordRemovalReasonSchema,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ])
    .superRefine(refineChatUpsertEnvelope),
);
export type HostChatRecordsSubscribeServerFrameV16 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV16
>;

// `host.chatRecords.subscribe@1.7`: the `@1.6` frames, the chat row stating
// its `publicId`.
export const hostChatRecordsSubscribeServerFrameSchemaV17 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("upsert"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        revision: z.number().int().nonnegative(),
        listRevision: recordListRevisionSchema,
        record: chatRecordSummaryStreamV17Schema,
      }),
      z.object({
        kind: z.literal("remove"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        listRevision: recordListRevisionSchema,
        reason: chatRecordRemovalReasonSchema,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ])
    .superRefine(refineChatUpsertEnvelope),
);
export type HostChatRecordsSubscribeServerFrameV17 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV17
>;

export const hostChatRecordsSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      ...textFrameFields,
    }),
  ]),
);
export type HostChatRecordsSubscribeClientFrameV10 = z.infer<
  typeof hostChatRecordsSubscribeClientFrameSchemaV10
>;

export const hostChatRecordsSubscribeV16 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 6 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV16,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

export const hostChatRecordsSubscribeV17 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 7 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV17,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

// Same frames as 1.7; the client re-evaluates creator-scoped origin on viewer changes.
export const hostChatRecordsSubscribeV18 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 8 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV17,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

// `host.chatRecords.subscribe@1.9`: the `@1.7` chat row gains the bot facts,
// optional added keys a `@1.8` subscriber's schema strips; every `@1.7` arm
// restated beside it.
export const hostChatRecordsSubscribeServerFrameSchemaV19 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("upsert"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        revision: z.number().int().nonnegative(),
        listRevision: recordListRevisionSchema,
        record: chatRecordSummaryStreamV19Schema,
      }),
      z.object({
        kind: z.literal("remove"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        listRevision: recordListRevisionSchema,
        reason: chatRecordRemovalReasonSchema,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ])
    .superRefine(refineChatUpsertEnvelope),
);
export type HostChatRecordsSubscribeServerFrameV19 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV19
>;

export const hostChatRecordsSubscribeV19 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 9 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV19,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

// `host.chatRecords.subscribe@1.10`: the `@1.9` frames, the chat row adding
// `description` to its bot facts, an optional added key a `@1.9` subscriber's
// schema strips.
export const hostChatRecordsSubscribeServerFrameSchemaV110 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("upsert"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        revision: z.number().int().nonnegative(),
        listRevision: recordListRevisionSchema,
        record: chatRecordSummaryStreamV110Schema,
      }),
      z.object({
        kind: z.literal("remove"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        listRevision: recordListRevisionSchema,
        reason: chatRecordRemovalReasonSchema,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ])
    .superRefine(refineChatUpsertEnvelope),
);
export type HostChatRecordsSubscribeServerFrameV110 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV110
>;

export const hostChatRecordsSubscribeV110 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 10 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV110,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

// `host.chatRecords.subscribe@1.11`: the `@1.10` frames, the chat row adding
// `external`, an optional added key a `@1.10` subscriber's schema strips.
export const hostChatRecordsSubscribeServerFrameSchemaV111 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("upsert"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        revision: z.number().int().nonnegative(),
        listRevision: recordListRevisionSchema,
        record: chatRecordSummaryStreamV111Schema,
      }),
      z.object({
        kind: z.literal("remove"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        listRevision: recordListRevisionSchema,
        reason: chatRecordRemovalReasonSchema,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ])
    .superRefine(refineChatUpsertEnvelope),
);
export type HostChatRecordsSubscribeServerFrameV111 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV111
>;

export const hostChatRecordsSubscribeV111 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 11 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV111,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

// `host.chatRecords.subscribe@1.12`: every frame addresses a whole chat
// identity. The row states its transfer watermark, and a `remove` names the
// owner, the origin host and the watermark of the identity it ends, with the
// `moved` reason added - an older `remove` named the chat id alone, which a
// client could only apply to every chat with that id.
export const hostChatRecordsSubscribeServerFrameSchemaV112 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("upsert"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        revision: z.number().int().nonnegative(),
        listRevision: recordListRevisionSchema,
        record: chatRecordSummaryStreamV112Schema,
      }),
      z.object({
        kind: z.literal("remove"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        ownerUserId: z.string().min(1),
        originHostId: z.string().min(1),
        ownerEpoch: chatRecordWatermarkSchema,
        listRevision: recordListRevisionSchema,
        reason: chatRecordRemovalReasonV112Schema,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ])
    .superRefine(refineChatUpsertEnvelope),
);
export type HostChatRecordsSubscribeServerFrameV112 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV112
>;

export const hostChatRecordsSubscribeV112 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 12 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV112,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

// `host.chatRecords.subscribe@1.13`: the `@1.12` frames, with the row stating
// `firstMessageAt`, an optional key a `@1.12` subscriber's schema strips.
export const hostChatRecordsSubscribeServerFrameSchemaV113 = lazySchema(() =>
  z
    .discriminatedUnion("kind", [
      z.object({
        kind: z.literal("upsert"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        revision: z.number().int().nonnegative(),
        listRevision: recordListRevisionSchema,
        record: chatRecordSummaryStreamV113Schema,
      }),
      z.object({
        kind: z.literal("remove"),
        ...textFrameFields,
        epicId: z.string().min(1),
        chatId: z.string().min(1),
        ownerUserId: z.string().min(1),
        originHostId: z.string().min(1),
        ownerEpoch: chatRecordWatermarkSchema,
        listRevision: recordListRevisionSchema,
        reason: chatRecordRemovalReasonV112Schema,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ])
    .superRefine(refineChatUpsertEnvelope),
);
export type HostChatRecordsSubscribeServerFrameV113 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV113
>;

export const hostChatRecordsSubscribeV113 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 13 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV113,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

export const hostChatRecordsSubscribeServerFrameSchemaV114 = lazySchema(() => {
  const [upsert, remove, pong] =
    hostChatRecordsSubscribeServerFrameSchemaV113.options;
  return z
    .discriminatedUnion("kind", [
      upsert.extend({ record: chatRecordSummaryStreamV114Schema }),
      remove,
      pong,
    ])
    .superRefine(refineChatUpsertEnvelope);
});
export type HostChatRecordsSubscribeServerFrameV114 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV114
>;

export const hostChatRecordsSubscribeV114 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 14 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV114,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

// `host.chatRecords.subscribe@1.15`: the `@1.14` frames, the chat row adding
// the required `parentKind`, a key a `@1.14` subscriber's schema strips.
export const hostChatRecordsSubscribeServerFrameSchemaV115 = lazySchema(() => {
  const [upsert, remove, pong] =
    hostChatRecordsSubscribeServerFrameSchemaV114.options;
  return z
    .discriminatedUnion("kind", [
      upsert.extend({ record: chatRecordSummaryStreamV115Schema }),
      remove,
      pong,
    ])
    .superRefine(refineChatUpsertEnvelope);
});
export type HostChatRecordsSubscribeServerFrameV115 = z.infer<
  typeof hostChatRecordsSubscribeServerFrameSchemaV115
>;

export const hostChatRecordsSubscribeV115 = defineStreamRpcContract({
  method: "host.chatRecords.subscribe",
  schemaVersion: { major: 1, minor: 15 } as const,
  openRequestSchema: hostChatRecordsSubscribeOpenRequestSchemaV10,
  serverFrameSchema: hostChatRecordsSubscribeServerFrameSchemaV115,
  clientFrameSchema: hostChatRecordsSubscribeClientFrameSchemaV10,
});

// ─── `epic.listChatRecords@1.17` - reading part of the list ─────────────────
//
// The whole read (no `select`) is unchanged: every row, under today's stamp. A
// `select` reads part of the same set: the unarchived rows whole, the archived
// rows a page at a time, rows by id, or a title search.

/**
 * The first `epic.listChatRecords` minor that serves `select`. A floor a
 * caller compares the negotiated minor against, so it stays a literal.
 */
export const CHAT_RECORD_SELECT_LIST_MINOR = 17;

/** The first list minor that accepts a coverage preference. */
export const CHAT_RECORD_PREFER_UNARCHIVED_LIST_MINOR = 18;

/**
 * Ids one `ids` select may name: {@link GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS},
 * the number this method family's chat-id batches share with
 * `epic.getTaskContexts`.
 */
export const LIST_CHAT_RECORDS_MAX_IDS = GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS;

/**
 * Rows one page may hold, and the largest `limit`: the cloud list's
 * `MAX_LIST_CHATS_LIMIT` (`@traycerai/common`, which this package cannot
 * import), restated equal so a pool passing a page through never needs two
 * cloud requests for it.
 */
export const LIST_CHAT_RECORDS_PAGE_MAX_ROWS = 1000;

/**
 * The most a `page` reply may encode to as UTF-8 JSON, the whole reply with
 * its `kind`, rows and actual `next` counted; a reply of exactly this many
 * bytes fits. It is the transport's bulk threshold,
 * {@link BULK_QOS_BODY_THRESHOLD_BYTES}, a scheduling target rather than a
 * transport limit, so a page is about as large as a body the transport sends
 * without bulk flow control. The response frame around the reply adds its
 * request id, method and version.
 *
 * A server ends a page, with `next`, before a second row would cross the
 * bound, and never skips a row to stay within it. A page of one row may cross
 * it, with the `next` that row needs, because a row that alone crosses it
 * could otherwise never be served; the transport's message cap
 * (`MAX_MUX_MESSAGE_BYTES`, `host-transport/mux.ts`) still bounds that page.
 */
export const LIST_CHAT_RECORDS_PAGE_MAX_BYTES = BULK_QOS_BODY_THRESHOLD_BYTES;

/**
 * A chat's role in its task, as a `search` select's `roles` names it. A role
 * is read after the identity rules ({@link listChatRecordsSelectSchema}): only
 * for a row the viewer is granted, and against the parents the viewer is
 * shown. The first rule that applies decides, on every serving peer as in the
 * app:
 *
 * 1. a stated `chatKind`: `bot`, `thread` or `agent`;
 * 2. a stated `threadOf`: `thread`, whatever the parent, one the viewer is not
 *    shown included;
 * 3. no parent: `bot`;
 * 4. a parent among the task's artifacts, live or deleted: `artifact-chat`;
 * 5. a parent that is a chat or terminal agent of the task the viewer is
 *    shown: `agent`.
 *
 * A row no rule places (no stated kind, no `threadOf`, and a parent that is
 * neither an artifact nor a chat or terminal agent the viewer is shown) has
 * no role: only `roles: null` matches it. These are the cases in
 * `host/epic/__fixtures__/task-chat-role-cases.ts`, which every reader of a
 * role tests against; its `unresolved-bot` case is the row with no role.
 */
export const taskChatRoleSchema = lazySchema(() =>
  z.enum(["bot", "thread", "agent", "artifact-chat"]),
);
export type TaskChatRole = z.infer<typeof taskChatRoleSchema>;

/**
 * The stamp of an `unarchived` answer: the whole list's stamp at the moment
 * the answer was cut, tagged with its scope. It has no counter of its own.
 *
 * ## Its own namespace
 *
 * It parses neither as a whole read's `knownRevision` (it has no `epoch`) nor
 * the reverse (a whole stamp has no `scope`), and both are strict, so an
 * object carrying the keys of both parses as neither. A server compares a
 * stamp only within its scope. A whole read must never answer `unchanged` to
 * a client that holds only the unarchived rows: that client would believe it
 * holds the archive.
 *
 * ## Against the record stream
 *
 * `host.chatRecords.subscribe` stamps each `upsert` and `remove` frame with a
 * `listRevision` in the whole namespace, the namespace of `cutAt`; a `pong`
 * carries none and leaves the stamp as it is. Of this task's frames, one is:
 *
 * - already reflected in the answer when its epoch equals `cutAt.epoch` and
 *   its revision is at most `cutAt.revision`;
 * - the next change when its epoch equals `cutAt.epoch` and its revision is
 *   `cutAt.revision + 1`: the caller applies it and advances `cutAt.revision`
 *   to it;
 * - otherwise a gap, another epoch included: the caller drops the stamp and
 *   reads again.
 *
 * A frame for an archived row advances `cutAt` like any other. The stream
 * carries every row the viewer may see and the caller holds what it delivers,
 * so the unarchived rows the caller holds are still those at the new
 * position. No frame advances `touchRevision`.
 *
 * A server answers `unarchivedUnchanged` exactly when `cutAt` names its
 * current epoch and revision.
 */
export const unarchivedRecordListStampSchema = lazySchema(() =>
  z
    .object({
      scope: z.literal("unarchived"),
      cutAt: recordListStampSchema.strict(),
    })
    .strict(),
);
export type UnarchivedRecordListStamp = z.infer<
  typeof unarchivedRecordListStampSchema
>;

/**
 * An opaque page cursor, minted by the serving peer. It holds the last row's
 * full sort key and continues only the request it came from: the same viewer,
 * task, `hasDocReplica` and select, and for `search` the same `text`, `roles`
 * and `archived`.
 * It has no length bound of its own, because that key holds a chat id and a
 * chat id has no length bound on this wire; the transport's message cap
 * (`MAX_MUX_MESSAGE_BYTES`, `host-transport/mux.ts`) bounds it.
 */
const listChatRecordsCursorSchema = lazySchema(() => z.string().min(1));

const listChatRecordsPageLimitSchema = lazySchema(() =>
  z.number().int().min(1).max(LIST_CHAT_RECORDS_PAGE_MAX_ROWS),
);

/**
 * Which part of the task's chats a request reads.
 *
 * Every select reads the set the whole read lists (`hasDocReplica` decides
 * the doc-resident rows, as there), under the identity rules below. Rows are
 * the `@1.16` row, and an archived row carries `archived: true`.
 *
 * - `unarchived`: every unarchived row, whole. `knownRevision` is the stamp
 *   of the caller's last `unarchived` answer, advanced by the stream frames
 *   it applied since ({@link unarchivedRecordListStampSchema}), or `null`.
 * - `archived`: the archived rows, a page at a time from `after` (`null` for
 *   the first page). Most recently archived first (on a host
 *   `archivedAt ?? updatedAt`, on the cloud `metadata_updated_at`), then
 *   binary chat id ascending. An edit to an archived row moves it, so the
 *   order can change while a caller pages: a caller dedupes by chat id and
 *   restarts from the first page after any change to an archived row.
 * - `ids`: the rows of these chat ids, each named once.
 * - `search`: rows whose own title contains `text`, as an escaped literal
 *   folded the way the cloud's title column compares. Nothing else matches: not
 *   a parent's title, an owner or a kind. `roles` keeps rows of those roles
 *   ({@link taskChatRoleSchema}), `null` every row; `archived` keeps the
 *   unarchived (`exclude`) or the archived (`only`) rows. Titles starting with
 *   `text` come first, then the rest; within each, the newest `createdAt`
 *   first, then binary chat id ascending. An empty `text` matches every row in
 *   scope, all of them in the first class.
 *
 * ## Identity
 *
 * Every serving peer, host or cloud, answers every select alike:
 *
 * 1. Start from the rows the asking viewer is granted, through every grant
 *    that applies, a team environment's member path included.
 * 2. Union the grants and dedupe exact (owner, chat) identities, before any
 *    paging.
 * 3. Choose each case-sensitive chat id's winner across tenants, with
 *    point-read precedence.
 * 4. Only then apply tenant, role, archive state, title and seek.
 * 5. Never substitute a losing row for a winner a filter drops, and never
 *    expose a parent the viewer is not shown through a label.
 * 6. A bare id returns only its current visible winner.
 */
export const listChatRecordsSelectSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("unarchived"),
      knownRevision: unarchivedRecordListStampSchema.nullable(),
    }),
    z.object({
      kind: z.literal("archived"),
      after: listChatRecordsCursorSchema.nullable(),
      limit: listChatRecordsPageLimitSchema,
    }),
    z.object({
      kind: z.literal("ids"),
      ids: z
        .array(z.string().min(1))
        .min(1)
        .max(LIST_CHAT_RECORDS_MAX_IDS)
        .refine((ids) => new Set(ids).size === ids.length, {
          message: "An `ids` select names each chat id once.",
        }),
    }),
    z.object({
      kind: z.literal("search"),
      text: z.string().max(CHAT_SEARCH_MAX_QUERY_CHARS),
      roles: z.array(taskChatRoleSchema).min(1).nullable(),
      archived: z.enum(["exclude", "only"]),
      after: listChatRecordsCursorSchema.nullable(),
      limit: listChatRecordsPageLimitSchema,
    }),
  ]),
);
export type ListChatRecordsSelect = z.infer<typeof listChatRecordsSelectSchema>;

/**
 * The `@1.17` request: the `@1.3` request plus `select`. Without it, the
 * whole read, exactly as at `@1.16`.
 *
 * `knownRevision` is the whole list's stamp, strict so that an `unarchived`
 * stamp merged into one is refused rather than stripped to a whole stamp. A
 * request with `select` carries `knownRevision: null`, because the whole
 * list's stamp gates the whole read only. That also settles an older peer: a
 * peer below `@1.17` never sees `select` (the request is projected onto its
 * minor, which strips the key), and the stampless whole read it is left with
 * is answered `snapshot`, never `unchanged`. A caller sends `select` only at
 * {@link CHAT_RECORD_SELECT_LIST_MINOR} or above, and reads the reply's `kind`,
 * which names the select it answers.
 */
export const listChatRecordsRequestV117Schema = lazySchema(() =>
  listChatRecordsRequestV13Schema
    .extend({
      knownRevision: recordListStampSchema.strict().nullable(),
      select: listChatRecordsSelectSchema.optional(),
    })
    .superRefine((request, context) => {
      if (request.select !== undefined && request.knownRevision !== null) {
        context.addIssue({
          code: "custom",
          path: ["knownRevision"],
          message: "A request with `select` carries `knownRevision: null`.",
        });
      }
    }),
);
export type ListChatRecordsRequestV117 = z.infer<
  typeof listChatRecordsRequestV117Schema
>;

/**
 * The `@1.18` opt-in carries the caller's held cut in the preference, tagged
 * with its coverage. The server chooses coverage before comparing the stamp.
 * A different scope requires a snapshot even when the revision numbers match.
 * The sent stamp names the held membership. The reply may advance the touch
 * revision through its recency patches.
 *
 * Whole reads and the fixed selects keep their `@1.17` meanings. Only the
 * preference can be answered with either whole or unarchived coverage.
 */
export const listChatRecordsRequestV118Schema = lazySchema(() =>
  listChatRecordsRequestV13Schema
    .extend({
      knownRevision: recordListStampSchema.strict().nullable(),
      select: z
        .discriminatedUnion("kind", [
          ...listChatRecordsSelectSchema.options,
          z.strictObject({
            kind: z.literal("preferUnarchived"),
            knownRevision: z
              .discriminatedUnion("scope", [
                unarchivedRecordListStampSchema,
                z.strictObject({
                  scope: z.literal("whole"),
                  cutAt: recordListStampSchema.strict(),
                }),
              ])
              .nullable(),
          }),
        ])
        .optional(),
    })
    .refine(
      (request) =>
        request.select === undefined || request.knownRevision === null,
      {
        path: ["knownRevision"],
        message: "A request with `select` carries `knownRevision: null`.",
      },
    ),
);
export type ListChatRecordsRequestV118 = z.infer<
  typeof listChatRecordsRequestV118Schema
>;

function refineDistinctChatIds(
  ids: readonly string[],
  path: string,
  context: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (seen.has(id)) {
      context.addIssue({
        code: "custom",
        path: [path, index],
        message: "A chat id appears once in a page or a rows answer.",
      });
    }
    seen.add(id);
  });
}

type ListChatRecordsReplyV117 = z.infer<
  typeof listChatRecordsResponseV117ArmsSchema
>;

function refinePageReply(
  response: Extract<ListChatRecordsReplyV117, { kind: "page" }>,
  context: z.RefinementCtx,
): void {
  if (response.next !== null && response.chats.length === 0) {
    context.addIssue({
      code: "custom",
      path: ["next"],
      message: "A page with rows after it carries at least one row.",
    });
  }
  refineDistinctChatIds(
    response.chats.map((row) => row.chatId),
    "chats",
    context,
  );
  if (
    response.chats.length > 1 &&
    utf8ByteLength(JSON.stringify(response)) > LIST_CHAT_RECORDS_PAGE_MAX_BYTES
  ) {
    context.addIssue({
      code: "custom",
      path: ["chats"],
      message: "A page of more than one row stays within the page byte bound.",
    });
  }
}

function refineRowsReply(
  response: Extract<ListChatRecordsReplyV117, { kind: "rows" }>,
  context: z.RefinementCtx,
): void {
  const notChat = response.notChat ?? [];
  if (
    response.chats.length + response.absent.length + notChat.length >
    LIST_CHAT_RECORDS_MAX_IDS
  ) {
    context.addIssue({
      code: "custom",
      path: ["absent"],
      message: "A rows answer names at most as many ids as a request may.",
    });
  }
  refineDistinctChatIds(
    response.chats.map((row) => row.chatId),
    "chats",
    context,
  );
  refineDistinctChatIds(response.absent, "absent", context);
  refineDistinctChatIds(notChat, "notChat", context);
  const answered = new Set(response.chats.map((row) => row.chatId));
  response.absent.forEach((id, index) => {
    if (answered.has(id)) {
      context.addIssue({
        code: "custom",
        path: ["absent", index],
        message: "An id with a row in `chats` is not `absent`.",
      });
    }
  });
  const absent = new Set(response.absent);
  notChat.forEach((id, index) => {
    if (answered.has(id) || absent.has(id)) {
      context.addIssue({
        code: "custom",
        path: ["notChat", index],
        message: "An id in `notChat` is neither in `chats` nor `absent`.",
      });
    }
  });
}

function refineSelectReply(
  response: ListChatRecordsReplyV117,
  context: z.RefinementCtx,
): void {
  switch (response.kind) {
    case "unarchivedSnapshot":
      response.chats.forEach((row, index) => {
        if (row.archived) {
          context.addIssue({
            code: "custom",
            path: ["chats", index, "archived"],
            message: "An unarchived snapshot carries unarchived rows only.",
          });
        }
      });
      return;
    case "page":
      refinePageReply(response, context);
      return;
    case "rows":
      refineRowsReply(response, context);
      return;
    default:
      return;
  }
}

const listChatRecordsResponseV117ArmsSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...listChatRecordsResponseV116Schema.options,
    z.object({
      kind: z.literal("unarchivedSnapshot"),
      listStamp: unarchivedRecordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV116Schema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("unarchivedUnchanged"),
      listStamp: unarchivedRecordListStampSchema,
      touched: z.array(recordListRecencyPatchSchema),
      publicationRedirectRevision: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("page"),
      chats: z
        .array(chatRecordSummaryV116Schema)
        .max(LIST_CHAT_RECORDS_PAGE_MAX_ROWS),
      next: listChatRecordsCursorSchema.nullable(),
    }),
    z.object({
      kind: z.literal("rows"),
      chats: z
        .array(chatRecordSummaryV116Schema)
        .max(LIST_CHAT_RECORDS_MAX_IDS),
      absent: z.array(z.string().min(1)).max(LIST_CHAT_RECORDS_MAX_IDS),
      notChat: z
        .array(z.string().min(1))
        .max(LIST_CHAT_RECORDS_MAX_IDS)
        .optional(),
    }),
  ]),
);

/**
 * The `@1.17` response: the `@1.16` arms themselves answer the whole read,
 * and each select has its own.
 *
 * - `unarchivedSnapshot`: every unarchived row, under its stamp
 *   ({@link unarchivedRecordListStampSchema}), `null` from a server with no
 *   revision to report.
 * - `unarchivedUnchanged`: the caller's stamp still holds. `touched` is the
 *   recency of every row a quiet write touched since `cutAt.touchRevision`,
 *   archived ones included, since a caller may hold archived rows; a caller
 *   drops a patch for a row it does not hold.
 * - `page` (for `archived` and `search`): at most `limit` rows, encoding to at
 *   most {@link LIST_CHAT_RECORDS_PAGE_MAX_BYTES} unless it holds a single
 *   row. `next` continues it, and is `null` on the last page.
 * - `rows` (for `ids`): each requested id once, as its winner's row in
 *   `chats`, in `absent` or in `notChat`, so the three together name at most
 *   {@link LIST_CHAT_RECORDS_MAX_IDS} ids ({@link rowsAnswerForIds}).
 *   `absent` means no visible winner for that id in a complete, successful,
 *   authorized answer. It is never proof of deletion. `notChat` means a
 *   complete, authorized read established that the id's visible winner is
 *   not a chat, such as a terminal agent, and has no chat row to answer with;
 *   omitted, it is empty. A chat whose row cannot be read is not `notChat`.
 *   Where an address hint, incomplete evidence, an unreadable or invalid row,
 *   or a failed authorization keeps a server from placing an id in one of
 *   the three, it fails the request.
 */
export const listChatRecordsResponseV117Schema = lazySchema(() =>
  listChatRecordsResponseV117ArmsSchema.superRefine(refineSelectReply),
);
export type ListChatRecordsResponseV117 = z.infer<
  typeof listChatRecordsResponseV117Schema
>;

/**
 * The `rows` answer to an `ids` select, as a caller may use it: `value`
 * parsed against the `@1.17` response schema, a `rows` answer, and one that
 * accounts for exactly the ids the request named: each once, in `chats`,
 * `absent` or `notChat`, spelled exactly as requested, in any order, and no
 * other id. `null` otherwise, which the caller treats as a failed read. The
 * schema alone cannot check the partition, since it does not see the request.
 */
export function rowsAnswerForIds(
  ids: readonly string[],
  value: unknown,
): Extract<ListChatRecordsResponseV117, { kind: "rows" }> | null {
  const parsed = listChatRecordsResponseV117Schema.safeParse(value);
  if (!parsed.success || parsed.data.kind !== "rows") return null;
  const response = parsed.data;
  const named = [
    ...response.chats.map((row) => row.chatId),
    ...response.absent,
    ...(response.notChat ?? []),
  ];
  const requested = new Set(ids);
  return requested.size === ids.length &&
    named.length === ids.length &&
    new Set(named).size === named.length &&
    named.every((id) => requested.has(id))
    ? response
    : null;
}
