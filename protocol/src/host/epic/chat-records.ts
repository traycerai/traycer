import {
  chatRunSettingsSchema,
  chatRunSettingsSchemaPreProfileBinding,
} from "@traycer/protocol/persistence/epic/foundation";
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
  agentModeSchema,
  chatRunSettingsSchemaPreUltracode,
  chatRunSettingsSchemaPreCommandCode,
  guiHarnessIdSchema,
  permissionModeSchema,
  permissionModeSchemaPreAuto,
} from "@traycer/protocol/persistence/epic/foundation";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";
import { chatDescriptionSchema } from "@traycer/protocol/host/epic/chat-description";
import { chatKindSchema } from "@traycer/protocol/host/bot/schemas";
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

export { chatKindSchema };
export type { ChatKind } from "@traycer/protocol/host/bot/schemas";

/**
 * Where a conversation from before bots in tasks ends, as the chat's own host
 * recorded it, so the app can fold that part away once the person writes
 * again.
 *
 * - `never`: a chat made since bots in tasks that the host labelled later (one
 *   made on a file the host was still holding): it never folds.
 * - `unfolded`: an old chat the host labelled a bot, with nothing sent since;
 *   the whole conversation is the old one.
 * - `folded`: the person's first new message was accepted. `messageId` names
 *   its row, and `at` is the host's row clock at that accept: every row created
 *   before it belongs to the old conversation, a turn still running then
 *   included. While no row named `messageId` exists (still queued, or rewound
 *   away), `at` alone is the cut.
 *
 * It returns to `unfolded` only when that message is withdrawn before it ran.
 * The host stores the same value, so `version` moves with any change of
 * meaning; a value a reader cannot parse reads as absent.
 */
export const chatOldHistorySchema = lazySchema(() =>
  z.discriminatedUnion("state", [
    z.object({ version: z.literal(1), state: z.literal("never") }),
    z.object({ version: z.literal(1), state: z.literal("unfolded") }),
    z.object({
      version: z.literal(1),
      state: z.literal("folded"),
      messageId: z.string().min(1),
      at: z.number().int().nonnegative(),
    }),
  ]),
);
export type ChatOldHistory = z.infer<typeof chatOldHistorySchema>;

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

/** A list row held by a client that may be connected to an older host. */
export type CompatibleChatRecordSummary = ChatRecordSummaryV17 &
  Partial<
    Pick<
      ChatRecordSummaryV112,
      | "publicId"
      | "appearance"
      | "threadOf"
      | "anchorMessageId"
      | "anchorAt"
      | "chatKind"
      | "oldHistory"
      | "description"
      | "external"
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

/**
 * `epic.getChatRunSettings@1.0` - ONE chat's full run-settings tuple.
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

export const getChatRunSettingsResponseSchema = lazySchema(() =>
  z.object({
    settings: chatRunSettingsSchemaPreUltracode.nullable(),
  }),
);
export type GetChatRunSettingsResponse = z.infer<
  typeof getChatRunSettingsResponseSchema
>;

/**
 * `epic.getChatRunSettingsBatch@1.0` - the N-chat counterpart of the unary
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

export const getChatRunSettingsBatchEntrySchema = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    settings: chatRunSettingsSchemaPreUltracode.nullable(),
  }),
);
export type GetChatRunSettingsBatchEntry = z.infer<
  typeof getChatRunSettingsBatchEntrySchema
>;

export const getChatRunSettingsBatchResponseSchema = lazySchema(() =>
  z.object({
    entries: z.array(getChatRunSettingsBatchEntrySchema),
  }),
);
export type GetChatRunSettingsBatchResponse = z.infer<
  typeof getChatRunSettingsBatchResponseSchema
>;

/**
 * Frozen harness id set for `epic.getChatRunSettings@1.0`, as the v1.2.0 tags
 * (2026-08-24) shipped it.
 *
 * This method is the reason the freeze audit cannot stop at the three canonical
 * id-carrying methods: its response embeds the PERSISTED `guiHarnessIdSchema`
 * (`persistence/epic/foundation.ts`), a second, deliberately-independent copy of
 * the harness enum, and nothing about the method's name suggests a catalog. It
 * is also `degrade: unsupported` and outside `RELEASED_FLOOR`, so a plain
 * `bun run test` stays green - only the tag-based `protocol-compat` gate saw it,
 * which is exactly the shape of the Hermes A2A-profiles trap recorded in
 * `adding-a-harness.md`.
 *
 * `.extract()` off the live persisted enum rather than a hand-written list, the
 * same idiom `guiHarnessIdSchemaV70` uses in `agent/shared.ts`: removing an id
 * from the live enum then fails to compile here instead of silently narrowing a
 * released line. Do NOT add ids here - extend the persisted enum and let the
 * v2.0 line carry them.
 */
export const chatRunSettingsHarnessIdSchemaV10 = lazySchema(() =>
  guiHarnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
  ]),
);

/**
 * Frozen `epic.getChatRunSettings@1.0` settings tuple. Hand-copied off
 * `chatRunSettingsSchemaPreUltracode` rather than `.extend()`ed from it, so a field added to
 * the persisted tuple cannot leak onto this released line - the same discipline
 * `providerLoginCapabilitySchemaV10` and `guiHarnessOptionBaseShapeV70` follow,
 * and for the same reason: pinning only the id over a LIVE body is a half
 * freeze.
 *
 * Keeps the persisted variant's `.default(...)` backstops verbatim (see the
 * import comment at the top of this file): this is a READ of a record that may
 * predate `serviceTier` / `profileId`, and the strict schema would fail it.
 *
 * `permissionMode` is pinned for the same half-freeze reason the id is: a v1.0
 * caller decodes this response against a three-mode enum, so an `auto` chat
 * read on that line would fail the whole response rather than one field. 2.0
 * below is RELEASED and carries the identical pin for the identical reason;
 * major 3 first carries `auto` through its frozen tuple. The separate current
 * line carries later additions.
 */
export const chatRunSettingsSchemaV10 = lazySchema(() =>
  z.object({
    harnessId: chatRunSettingsHarnessIdSchemaV10,
    model: z.string().min(1),
    permissionMode: permissionModeSchemaPreAuto,
    reasoningEffort: z.string().nullable(),
    serviceTier: z.string().nullable().default(null),
    agentMode: agentModeSchema,
    profileId: z.string().nullable().default(null),
  }),
);
export type ChatRunSettingsV10 = z.infer<typeof chatRunSettingsSchemaV10>;

export const getChatRunSettingsResponseSchemaV10 = lazySchema(() =>
  z.object({
    settings: chatRunSettingsSchemaV10.nullable(),
  }),
);
export type GetChatRunSettingsResponseV10 = z.infer<
  typeof getChatRunSettingsResponseSchemaV10
>;

/**
 * Frozen harness id set for `epic.getChatRunSettings@2.0`, as the `1.3.0` tags
 * shipped it - everything through Reasonix, before Antigravity.
 *
 * v2.0 was opened to carry the ids v1.0 froze off, and bound the live
 * persisted enum on the reading that it was the unreleased head. 1.3.0 was cut
 * from a branch that predates Antigravity, so the tag froze v2.0 here while
 * `main` widened the enum underneath it - the same trap one line down, which
 * is the argument for pinning a released line the moment it ships rather than
 * when the next id arrives.
 *
 * `.extract()` off the live persisted enum for the reason the V10 note gives:
 * removing an id upstream then fails to compile here instead of silently
 * narrowing a released line.
 */
const chatRunSettingsHarnessIdSchemaV20 = lazySchema(() =>
  guiHarnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
    "reasonix",
  ]),
);

/**
 * Frozen `epic.getChatRunSettings@2.0` settings tuple. Hand-copied off
 * `chatRunSettingsSchemaPreUltracode` for the same reason the V10 copy is: pinning only
 * the id over a LIVE body is a half freeze.
 */
export const chatRunSettingsSchemaV20 = lazySchema(() =>
  z.object({
    harnessId: chatRunSettingsHarnessIdSchemaV20,
    model: z.string().min(1),
    // Pinned pre-`auto` for the same half-freeze reason the id is: 2.0 is
    // RELEASED, so an `auto` chat read on that line would fail the whole
    // response rather than one field. Major 3 first carries `auto` through
    // its frozen tuple; later additions belong to the separate current line.
    permissionMode: permissionModeSchemaPreAuto,
    reasoningEffort: z.string().nullable(),
    serviceTier: z.string().nullable().default(null),
    agentMode: agentModeSchema,
    profileId: z.string().nullable().default(null),
  }),
);
export type ChatRunSettingsV20 = z.infer<typeof chatRunSettingsSchemaV20>;

export const getChatRunSettingsResponseSchemaV20 = lazySchema(() =>
  z.object({
    settings: chatRunSettingsSchemaV20.nullable(),
  }),
);
export type GetChatRunSettingsResponseV20 = z.infer<
  typeof getChatRunSettingsResponseSchemaV20
>;

/**
 * Frozen `epic.getChatRunSettings@3.0` response, as the 1.5.0 tags shipped it:
 * the settings tuple with `harnessId` pinned through Antigravity. 3.0 bound the
 * live tuple on the reading that it was the unreleased head, the same trap the
 * 1.0 and 2.0 notes above record. v4.0 is the head line.
 *
 * The tuple is `chatRunSettingsSchemaPreCommandCode`, shared with the other
 * released reads of a stored tuple rather than copied a third time here. It is
 * the first of these three lines able to spell `auto`.
 */
export const getChatRunSettingsResponseSchemaV30 = lazySchema(() =>
  z.object({
    settings: chatRunSettingsSchemaPreCommandCode.nullable(),
  }),
);
export type GetChatRunSettingsResponseV30 = z.infer<
  typeof getChatRunSettingsResponseSchemaV30
>;

/**
 * Frozen `epic.getChatRunSettingsBatch@1.0` entry and response, as the 1.5.0
 * tags shipped them. v2.0 carries the live tuple.
 */
export const getChatRunSettingsBatchEntrySchemaV10 = lazySchema(() =>
  z.object({
    chatId: z.string().min(1),
    settings: chatRunSettingsSchemaPreCommandCode.nullable(),
  }),
);
export type GetChatRunSettingsBatchEntryV10 = z.infer<
  typeof getChatRunSettingsBatchEntrySchemaV10
>;

export const getChatRunSettingsBatchResponseSchemaV10 = lazySchema(() =>
  z.object({
    entries: z.array(getChatRunSettingsBatchEntrySchemaV10),
  }),
);
export type GetChatRunSettingsBatchResponseV10 = z.infer<
  typeof getChatRunSettingsBatchResponseSchemaV10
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
 * `revision` is per-chat monotonic and the only ordering fact: apply an
 * `upsert` when its revision strictly exceeds the one held for that chat, drop
 * it otherwise. `remove` carries no revision because it needs none - removal is
 * TERMINAL AND ABSORBING, the one lifecycle rule in this design, so it applies
 * unconditionally and idempotently and no later `upsert` resurrects the row on
 * this client.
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

export const getChatRunSettingsResponseSchemaV41 = lazySchema(() =>
  getChatRunSettingsResponseSchema.extend({
    settings: chatRunSettingsSchemaPreProfileBinding.nullable(),
  }),
);
export type GetChatRunSettingsResponseV41 = z.infer<
  typeof getChatRunSettingsResponseSchemaV41
>;
export const getChatRunSettingsBatchEntrySchemaV21 = lazySchema(() =>
  getChatRunSettingsBatchEntrySchema.extend({
    settings: chatRunSettingsSchemaPreProfileBinding.nullable(),
  }),
);
export const getChatRunSettingsBatchResponseSchemaV21 = lazySchema(() =>
  getChatRunSettingsBatchResponseSchema.extend({
    entries: z.array(getChatRunSettingsBatchEntrySchemaV21),
  }),
);
export type GetChatRunSettingsBatchResponseV21 = z.infer<
  typeof getChatRunSettingsBatchResponseSchemaV21
>;

export function projectChatRunSettingsResponseBeforeUltracode(
  response: GetChatRunSettingsResponseV41,
): GetChatRunSettingsResponse {
  if (response.settings === null) return response;
  const { ultracode: _ultracode, ...settings } = response.settings;
  return { settings };
}
export function projectChatRunSettingsBatchResponseBeforeUltracode(
  response: GetChatRunSettingsBatchResponseV21,
): GetChatRunSettingsBatchResponse {
  return {
    entries: response.entries.map((entry) => ({
      chatId: entry.chatId,
      ...projectChatRunSettingsResponseBeforeUltracode(entry),
    })),
  };
}

/** Portable provenance is absent on the released 4.1 / 2.1 read lines. */
export const getChatRunSettingsResponseSchemaV42 = lazySchema(() =>
  getChatRunSettingsResponseSchemaV41.extend({
    settings: chatRunSettingsSchema.nullable(),
  }),
);
export type GetChatRunSettingsResponseV42 = z.infer<
  typeof getChatRunSettingsResponseSchemaV42
>;
export const getChatRunSettingsBatchEntrySchemaV22 = lazySchema(() =>
  getChatRunSettingsBatchEntrySchemaV21.extend({
    settings: chatRunSettingsSchema.nullable(),
  }),
);
export const getChatRunSettingsBatchResponseSchemaV22 = lazySchema(() =>
  getChatRunSettingsBatchResponseSchemaV21.extend({
    entries: z.array(getChatRunSettingsBatchEntrySchemaV22),
  }),
);
export type GetChatRunSettingsBatchResponseV22 = z.infer<
  typeof getChatRunSettingsBatchResponseSchemaV22
>;

// ─── `epic.listChatRecords@1.13` - reading part of the list ─────────────────
//
// The whole read (no `select`) is unchanged: every row, under today's stamp. A
// `select` reads part of the same set: the unarchived rows whole, the archived
// rows a page at a time, rows by id, or a title search.

/**
 * The first `epic.listChatRecords` minor that serves `select`. A floor a
 * caller compares the negotiated minor against, so it stays a literal.
 */
export const CHAT_RECORD_SELECT_LIST_MINOR = 13;

/** The first list minor that accepts a coverage preference. */
export const CHAT_RECORD_PREFER_UNARCHIVED_LIST_MINOR = 14;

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
 * the `@1.12` row, and an archived row carries `archived: true`.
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
 * The `@1.13` request: the `@1.3` request plus `select`. Without it, the
 * whole read, exactly as at `@1.12`.
 *
 * `knownRevision` is the whole list's stamp, strict so that an `unarchived`
 * stamp merged into one is refused rather than stripped to a whole stamp. A
 * request with `select` carries `knownRevision: null`, because the whole
 * list's stamp gates the whole read only. That also settles an older peer: a
 * peer below `@1.13` never sees `select` (the request is projected onto its
 * minor, which strips the key), and the stampless whole read it is left with
 * is answered `snapshot`, never `unchanged`. A caller sends `select` only at
 * {@link CHAT_RECORD_SELECT_LIST_MINOR} or above, and reads the reply's `kind`,
 * which names the select it answers.
 */
export const listChatRecordsRequestV113Schema = lazySchema(() =>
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
export type ListChatRecordsRequestV113 = z.infer<
  typeof listChatRecordsRequestV113Schema
>;

/**
 * The `@1.14` opt-in carries the caller's held cut in the preference, tagged
 * with its coverage. The server chooses coverage before comparing the stamp.
 * A different scope requires a snapshot even when the revision numbers match.
 * The sent stamp names the held membership. The reply may advance the touch
 * revision through its recency patches.
 *
 * Whole reads and the fixed selects keep their `@1.13` meanings. Only the
 * preference can be answered with either whole or unarchived coverage.
 */
export const listChatRecordsRequestV114Schema = lazySchema(() =>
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
export type ListChatRecordsRequestV114 = z.infer<
  typeof listChatRecordsRequestV114Schema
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

type ListChatRecordsReplyV113 = z.infer<
  typeof listChatRecordsResponseV113ArmsSchema
>;

function refinePageReply(
  response: Extract<ListChatRecordsReplyV113, { kind: "page" }>,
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
  response: Extract<ListChatRecordsReplyV113, { kind: "rows" }>,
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
  response: ListChatRecordsReplyV113,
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

const listChatRecordsResponseV113ArmsSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...listChatRecordsResponseV112Schema.options,
    z.object({
      kind: z.literal("unarchivedSnapshot"),
      listStamp: unarchivedRecordListStampSchema.nullable(),
      chats: z.array(chatRecordSummaryV112Schema),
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
        .array(chatRecordSummaryV112Schema)
        .max(LIST_CHAT_RECORDS_PAGE_MAX_ROWS),
      next: listChatRecordsCursorSchema.nullable(),
    }),
    z.object({
      kind: z.literal("rows"),
      chats: z
        .array(chatRecordSummaryV112Schema)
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
 * The `@1.13` response: the `@1.12` arms themselves answer the whole read,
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
export const listChatRecordsResponseV113Schema = lazySchema(() =>
  listChatRecordsResponseV113ArmsSchema.superRefine(refineSelectReply),
);
export type ListChatRecordsResponseV113 = z.infer<
  typeof listChatRecordsResponseV113Schema
>;

/**
 * The `rows` answer to an `ids` select, as a caller may use it: `value`
 * parsed against the `@1.13` response schema, a `rows` answer, and one that
 * accounts for exactly the ids the request named: each once, in `chats`,
 * `absent` or `notChat`, spelled exactly as requested, in any order, and no
 * other id. `null` otherwise, which the caller treats as a failed read. The
 * schema alone cannot check the partition, since it does not see the request.
 */
export function rowsAnswerForIds(
  ids: readonly string[],
  value: unknown,
): Extract<ListChatRecordsResponseV113, { kind: "rows" }> | null {
  const parsed = listChatRecordsResponseV113Schema.safeParse(value);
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
