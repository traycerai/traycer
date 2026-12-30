/**
 * `epic.communicationGraph.subscribe@1.0` - versioned streaming-RPC contract
 * for the per-epic communication event log that backs the Communication Graph
 * tile (agent nodes, A2A edges, playback timeline).
 *
 * Shape follows the established `chat.subscribe` stream pattern: the client opens with `{ epicId, sinceCursor }`, the host
 * emits exactly one `snapshot` frame, then `event` frames for as long as the
 * subscription is open.
 *
 * WHAT THE STREAM GUARANTEES - the delivery contract is about ORDER and
 * COMPLETENESS, not about which frame kind a row arrives in:
 *
 *   1. Rows are delivered strictly `id`-ASCENDING per subscription, across
 *      both frame kinds - the snapshot's last row precedes the first `event`.
 *   2. Delivery is EXACTLY-ONCE and GAP-FREE relative to the client's cursor,
 *      for every WIRE-REPRESENTABLE row: each row above `sinceCursor` whose
 *      `kind` this contract version can represent arrives exactly once, in
 *      order, with nothing skipped.
 *
 * That is the whole contract. `snapshot` is a transport batching optimization
 * (see its frame doc below), NOT a claim that the backlog is complete, so a
 * client that treats "snapshot ended" as "caught up to now" is relying on
 * something the host never promised.
 *
 * THE REPRESENTABILITY EXCEPTION to clause 2 - deliberate, and the one case
 * where an `id` legitimately never reaches the client. A stored row whose
 * `kind` the SERVING host cannot represent in this contract version (a
 * hand-edited database; a value written by a newer host build sharing the same
 * log) is SKIPPED, and the cursor advances past it. It is not held back, not
 * retried, and not surfaced.
 *
 * Skipping is the point: holding such a row would wedge the subscription
 * forever behind one corrupt or foreign row, taking the whole epic's graph
 * down with it, and a client cannot act on a row it has no schema for anyway.
 * The cost is a silent hole - `id` gaps are therefore NOT evidence of loss and
 * a client must never treat them as such (no "missing row" retry, no
 * re-request of a lower cursor; both would loop forever).
 *
 * This is a HOST-SIDE REPRESENTABILITY POLICY, not a client-visible signal:
 * nothing on the wire says a skip happened, by design, because the alternative
 * shapes - a placeholder frame or a fallback `kind` - would hand clients a row
 * they cannot render and invite exactly the guesswork this contract avoids
 * elsewhere. If a genuinely new event kind ever ships, the remedy is to grow
 * `epicCommunicationGraphEventKindSchema` in a NEW MINOR so both peers agree
 * on it; the skip is the interim behaviour that keeps an old client working
 * against a newer host, not a substitute for that minor.
 *
 * FRAME KIND CARRIES NO ACTIVITY SEMANTICS. An `event` frame does NOT mean
 * "something just happened": it is equally how a reconnect gap-fill and how
 * snapshot overflow (pre-existing backlog past the snapshot's bound) reach the
 * client. Newness - what to animate, what to badge, where to park a live
 * cursor - MUST be derived from row content (`timestamp`) and the client's own
 * state, never from the frame kind that carried the row. This was already
 * unavoidable for the multi-host merge below, where frames from several
 * subscriptions interleave and no single stream's framing means anything
 * globally; the bounded snapshot only makes it explicit.
 *
 * Delivery model:
 *
 *   - The host's capture points (broker A2A delivery, inactivity notices)
 *     write an append-only row to the host's SQLite event log. Rows are never
 *     updated or deleted.
 *   - The row's autoincrement `id` is BOTH the primary key and the RPC cursor,
 *     so the log is totally ordered per host and the wire needs no separate
 *     sequence number.
 *   - After the write, capture points wake an in-process per-epic emitter that
 *     fans out to open subscriptions. The write is the source of truth; the
 *     emitter is purely a wake-up, so a dropped notification costs at most a
 *     reconnect, never an event.
 *
 * Resume: on reconnect the client passes the highest `id` it has already
 * applied as `sinceCursor` and receives only the rows ABOVE it - the gap, not
 * the whole log. Because ids are monotonic and rows are immutable, that makes
 * resume dedup-free: the client never sees a row twice and never has to
 * reconcile a re-sent snapshot. The gap arrives as a snapshot batch followed
 * by however many `event` frames the rest of it needs; the split point is not
 * meaningful and the client should not read anything into it.
 *
 * Multi-host epics: A2A is host-local (cross-host sends are rejected), so
 * per-host event sets are DISJOINT. The tile opens one subscription per host referenced by the
 * epic and merges frames client-side by `timestamp`; no dedup is needed and no
 * host-side merge exists. Wall clocks can skew between hosts, but both ends of
 * any conversation live on one host, so message-passing causality is never
 * violated - only unrelated exchanges can misorder relative to each other.
 *
 * COMPAT POSTURE - additive, post-v1.0.0 OPTIONAL stream method. A host that
 * predates this method simply does not advertise it in its `/stream` manifest.
 * Stream compatibility is checked PER METHOD at subscribe time
 * (`checkStreamMethodCompatibility`), not across the union of both manifests,
 * so an old host is not handshake-fatal here: the client's subscription
 * resolves to `onMethodSupport(method, "unsupported")` and the tile renders
 * that host's agents with a "no edge data" affordance while every other host
 * in the same epic keeps streaming. This is the `resources.subscribe`
 * precedent, and it is why the method must never be added to the unary
 * released floor (`released-floor.ts`), which is fail-closed on the name set.
 */
import { z } from "zod";
import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { chatKindSchema } from "@traycer/protocol/host/bot/schemas";

const textFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
} as const;

/**
 * Event classes captured at the host's choke points:
 *
 * - `a2a_message`   - one delivered agent→agent message (every surface combo,
 *   including TUI↔TUI, where this row is the ONLY durable record).
 * - `a2a_notice`    - a broker inactivity/stalled-receiver notice. In-memory
 *   only today, so the row is likewise the only durable record.
 * - `agent_created` - one agent creating another (`agent.create` / fork with
 *   an agent sender). This is what puts the lineage edge on the canvas at
 *   birth instead of only after the first message crosses it.
 *
 * CLOSED enum, unlike the open-string `noticeReason`. The asymmetry is
 * deliberate: that field annotates a row that is fully renderable without it,
 * so an unknown value degrades to "show the raw string", whereas
 * `kind` decides WHICH FIELDS on the row mean anything - a client handed an
 * unknown kind has no way to render it at all. A stored row whose kind the
 * serving host cannot represent here is therefore skipped outright (see the
 * representability exception in the module doc), and adding a kind is a NEW
 * MINOR, never a silent widening.
 */
export const epicCommunicationGraphEventKindSchemaV10 = lazySchema(() =>
  z.enum(["a2a_message", "a2a_notice", "agent_created"]),
);
export type EpicCommunicationGraphEventKindV10 = z.infer<
  typeof epicCommunicationGraphEventKindSchemaV10
>;

/**
 * @1.1 adds `host_agent_verb` so a remote host-agent invocation is visible
 * on the local graph. @1.0 stays frozen: a client that negotiated it never
 * receives the new kind (the serving host skips those rows under the
 * representability exception).
 */
export const epicCommunicationGraphEventKindSchema = lazySchema(() =>
  z.enum(["a2a_message", "a2a_notice", "agent_created", "host_agent_verb"]),
);
export type EpicCommunicationGraphEventKind = z.infer<
  typeof epicCommunicationGraphEventKindSchema
>;

/**
 * Where the event can be re-opened in the product, so a timeline entry can
 * jump to its exact source:
 *
 * - `gui_block` / `gui_message` - a GUI chat transcript anchor; `originChatId`
 *   is the chat and `originRefId` the block/message id to scroll to.
 * - `tui_session`              - a terminal-agent session; opening the session
 *   is the whole behavior (there is no in-transcript anchor).
 */
export const epicCommunicationGraphOriginKindSchemaV10 = lazySchema(() =>
  z.enum(["gui_block", "gui_message", "tui_session"]),
);
export type EpicCommunicationGraphOriginKindV10 = z.infer<
  typeof epicCommunicationGraphOriginKindSchemaV10
>;

/**
 * @1.1 adds `remote_host` so capture can name the verified origin host of a
 * host-agent verb. @1.0 stays frozen.
 */
export const epicCommunicationGraphOriginKindSchema = lazySchema(() =>
  z.enum(["gui_block", "gui_message", "tui_session", "remote_host"]),
);
export type EpicCommunicationGraphOriginKind = z.infer<
  typeof epicCommunicationGraphOriginKindSchema
>;

/**
 * One row of the host's append-only event log, on the wire.
 *
 * Deliberately FLAT with nullable per-kind fields rather than a
 * `kind`-discriminated union: it mirrors the SQLite row one-for-one, so the
 * host resolver projects a row to a frame with no reshaping and the client's
 * merged timeline array is a single uniform type. Which fields are populated
 * follows from `kind`:
 *
 * - `a2a_message` - `senderAgentId`, `receiverAgentId`, `responseId`,
 *   `expectReply`, `messageText`; `inReplyTo` set when the message answers an
 *   earlier request (this is what distinguishes a reply edge from a new-request
 *   edge, and what makes an open thread derivable: an `expectReply` send with
 *   no later row carrying its `responseId` in `inReplyTo`).
 * - `a2a_notice`  - the same A2A identity fields, plus `noticeReason` (WHY the
 *   broker gave up on the thread) with `messageText` carrying the notice
 *   detail verbatim. `noticeReason` is populated for this kind ONLY.
 * - `agent_created` - `senderAgentId` is the CREATOR, `receiverAgentId` the
 *   agent it brought into the epic. Every other per-kind field is null: the
 *   row is pure lineage, and the created agent's current identity (name,
 *   surface) is the epic projection's to answer, not a snapshot to go stale
 *   here.
 *
 * `messageText` carries the FULL message body, never a truncation or a
 * summary: for TUI-received and TUI↔TUI messages nothing else durable exists,
 * so truncating here would silently destroy the record.
 */
export const epicCommunicationGraphEventSchema = lazySchema(() =>
  z.object({
    /**
     * Autoincrement row id. Monotonic per host and doubles as the resume cursor
     * (`sinceCursor`). Not comparable across hosts.
     */
    id: z.number().int().positive(),
    kind: epicCommunicationGraphEventKindSchema,
    /** Host wall clock at capture, epoch millis. Ordering key for the timeline. */
    timestamp: z.number().int(),
    /** The sending agent. */
    senderAgentId: z.string().nullable(),
    /** The receiving agent. */
    receiverAgentId: z.string().nullable(),
    /** The broker thread id (reused across a directed pair). */
    responseId: z.string().nullable(),
    /**
     * The `responseId` this message answers, or null for a new request. Drives
     * reply-vs-request edge styling and open-thread detection.
     */
    inReplyTo: z.string().nullable(),
    /** Whether the sender asked for a reply. */
    expectReply: z.boolean().nullable(),
    /** The FULL message or notice text. */
    messageText: z.string().nullable(),
    /**
     * `a2a_notice` ONLY: why the broker gave up on the thread (`turn-ended`,
     * `errored`, `awaiting-input`, ...). Null on every other kind.
     *
     * Deliberately an open `string`, NOT the broker's closed notice-reason
     * enum: that enum has grown before, and this log is HISTORICAL - a row captured today must still
     * parse years later, and a reason added after this minor froze must not make
     * old rows unreadable or force a new minor. Consumers should switch on the
     * values they know and fall back to showing the raw string.
     */
    noticeReason: z.string().nullable(),
    /** Origin ref: surface the event can be re-opened on, or null if unknown. */
    originKind: epicCommunicationGraphOriginKindSchema.nullable(),
    /** Origin ref: owning chat / terminal-agent id. */
    originChatId: z.string().nullable(),
    /** Origin ref: block or message id to anchor on within `originChatId`. */
    originRefId: z.string().nullable(),
    /**
     * @1.1: the task at the far end of a cross-task `a2a_message`. A
     * cross-task message is recorded in BOTH tasks' logs, each row naming the
     * other task here, so the graph can draw that end as a task stub node
     * rather than an agent it has no record of. Null for every same-task row
     * and every other kind.
     *
     * Defaulted rather than required: a host serving @1.1 from before the field
     * existed omits it, and its frames must still parse.
     */
    peerEpicId: z.string().nullable().default(null),
  }),
);
export type EpicCommunicationGraphEvent = z.infer<
  typeof epicCommunicationGraphEventSchema
>;

/**
 * Frozen @1.0 event row: the three original kinds only, and no `peerEpicId`.
 * A hand-written copy, never derived from the live schema above, so growth on
 * @1.1 can never leak into the released @1.0 line; a @1.0 client's reparse
 * strips the key.
 */
export const epicCommunicationGraphEventSchemaV10 = lazySchema(() =>
  z.object({
    id: z.number().int().positive(),
    kind: epicCommunicationGraphEventKindSchemaV10,
    timestamp: z.number().int(),
    senderAgentId: z.string().nullable(),
    receiverAgentId: z.string().nullable(),
    responseId: z.string().nullable(),
    inReplyTo: z.string().nullable(),
    expectReply: z.boolean().nullable(),
    messageText: z.string().nullable(),
    noticeReason: z.string().nullable(),
    originKind: epicCommunicationGraphOriginKindSchemaV10.nullable(),
    originChatId: z.string().nullable(),
    originRefId: z.string().nullable(),
  }),
);
export type EpicCommunicationGraphEventV10 = z.infer<
  typeof epicCommunicationGraphEventSchemaV10
>;

export const epicCommunicationGraphSubscribeOpenRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    /**
     * Highest event `id` the client has already applied FOR THIS HOST, or null
     * for a first open. Only rows strictly above it are delivered - beginning
     * with the `snapshot` batch and continuing as `event` frames until the gap
     * is drained. Required-and-nullable rather than optional so the resume
     * intent is always explicit on the wire - "start from the beginning" and
     * "I forgot to send a cursor" are not the same request.
     */
    sinceCursor: z.number().int().nonnegative().nullable(),
  }),
);
export type EpicCommunicationGraphSubscribeOpenRequest = z.infer<
  typeof epicCommunicationGraphSubscribeOpenRequestSchema
>;

export const epicCommunicationGraphSubscribeServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    /**
     * Exactly one per subscription, emitted first: the INITIAL BATCH of rows
     * above the open's `sinceCursor`, ordered by `id` ascending.
     *
     * BOUNDED, and therefore NOT a completeness claim. The host caps how many
     * rows one snapshot carries (an implementation-defined limit it may change
     * without a schema version), so on a large backlog this frame is a prefix
     * of the gap, not the whole gap - the remainder follows as `event` frames.
     * The bound exists because an unbounded snapshot would let one enormous
     * epic starve the connection and balloon host memory. Treat this frame as
     * a transport batching optimization - "here are the first N rows in one
     * message instead of N messages" - and nothing more.
     *
     * Consequences a consumer must respect:
     *
     *   - Do NOT treat the end of the snapshot as "caught up to now". A
     *     quiescent epic with a long backlog legally delivers pre-existing
     *     rows as `event` frames long after the snapshot lands.
     *   - Do NOT gate first paint on it if you need the full history; gate on
     *     row content instead.
     *
     * Empty when there is nothing above the cursor - either a caught-up resume
     * or an epic with no captured events (one that predates the feature stays
     * empty; there is no backfill).
     */
    z.object({
      kind: z.literal("snapshot"),
      epicId: z.string(),
      events: z.array(epicCommunicationGraphEventSchema),
      /**
       * Highest row id this host's log held when the subscription OPENED, or
       * null when the log was empty. This - not the snapshot's own last row -
       * is the arrival boundary: because the snapshot is bounded, backlog
       * PAST its bound legally arrives as `event` frames, and a client that
       * classes "id above the snapshot's last row" as new would animate that
       * day-old overflow as live traffic. Rows at or below `headId` are
       * history the client is merely learning, however they were framed;
       * rows above it were captured after the subscription opened.
       */
      headId: z.number().int().positive().nullable(),
      ...textFrameFields,
    }),
    /**
     * One row, delivered after the snapshot, continuing the same strictly
     * `id`-ascending sequence. Never a replay and never a correction: rows are
     * immutable, so a client applies these by appending, never by reconciling.
     *
     * NOT a liveness signal. A row arrives here for any of three reasons the
     * client cannot tell apart and must not try to:
     *
     *   - it was just captured (genuinely live);
     *   - it is backlog past the snapshot's bound (pre-existing, possibly
     *     hours or days old);
     *   - it is a reconnect gap-fill.
     *
     * So "animate on `event`" is wrong - it would flash a day-old backlog as
     * if the agents were working right now. Drive newness off `timestamp` and
     * the client's own notion of where its cursor sits.
     */
    z.object({
      kind: z.literal("event"),
      epicId: z.string(),
      event: epicCommunicationGraphEventSchema,
      ...textFrameFields,
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);
export type EpicCommunicationGraphSubscribeServerFrame = z.infer<
  typeof epicCommunicationGraphSubscribeServerFrameSchema
>;

export const epicCommunicationGraphSubscribeClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("ping"),
      ...textFrameFields,
    }),
  ]),
);
export type EpicCommunicationGraphSubscribeClientFrame = z.infer<
  typeof epicCommunicationGraphSubscribeClientFrameSchema
>;

export const epicCommunicationGraphSubscribeServerFrameSchemaV10 = lazySchema(
  () =>
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("snapshot"),
        epicId: z.string(),
        events: z.array(epicCommunicationGraphEventSchemaV10),
        headId: z.number().int().positive().nullable(),
        ...textFrameFields,
      }),
      z.object({
        kind: z.literal("event"),
        epicId: z.string(),
        event: epicCommunicationGraphEventSchemaV10,
        ...textFrameFields,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ]),
);

export const epicCommunicationGraphSubscribeV10 = defineStreamRpcContract({
  method: "epic.communicationGraph.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: epicCommunicationGraphSubscribeOpenRequestSchema,
  serverFrameSchema: epicCommunicationGraphSubscribeServerFrameSchemaV10,
  clientFrameSchema: epicCommunicationGraphSubscribeClientFrameSchema,
});

export const epicCommunicationGraphSubscribeV11 = defineStreamRpcContract({
  method: "epic.communicationGraph.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: epicCommunicationGraphSubscribeOpenRequestSchema,
  serverFrameSchema: epicCommunicationGraphSubscribeServerFrameSchema,
  clientFrameSchema: epicCommunicationGraphSubscribeClientFrameSchema,
});

/**
 * `host.communicationGraph.subscribe@1.0` - the CLOUD-relayed
 * counterpart of `epic.communicationGraph.subscribe` above: a per-epic
 * Communication Graph feed sourced from Traycer Cloud (any host the user is
 * signed into, not just the one that captured the rows) rather than this
 * host's own local event log.
 *
 * Shape follows `epic.communicationGraph.subscribe`'s cursor/snapshot/event
 * pattern, NOT `host.notifications.cloudFeed.subscribe`'s whole-snapshot
 * pattern: the cloud graph is a per-epic append-only log the same way the
 * local one is, so resuming above a retained cursor - never re-reading the
 * whole feed on every open - is both possible and required (a head change
 * must never become a bootstrap/full read; see the governing plan's design
 * invariants). The two differences from the local contract:
 *
 *   - the cursor is the cloud's compound `{ ingestVersion, eventId }` pair,
 *     not a local autoincrement id - it names a position in the CLOUD's
 *     ingestion order, which can differ from any row's own capture time (an
 *     old event uploaded late still lands above the cursor it arrives at,
 *     never below);
 *   - the cloud relay is one more hop than a direct local read (host to
 *     server to host to client) and can go transiently unavailable
 *     independent of the local host - `connectionState: "reconnecting"`
 *     communicates that without tearing down the client's retained graph or
 *     cursor, mirroring `host.notifications.cloudFeed.subscribe`'s frame of
 *     the same name.
 *
 * `historicalUpload` on each event is carried straight from the cloud row
 * (see `CommunicationGraphReadEventV1` in `@traycerai/common`): true for a
 * row uploaded as backlog, false for one captured by an already-caught-up
 * replication lane. Only a `false` row is eligible for a live pulse - a
 * `historicalUpload: true` row is inserted into the timeline and model but
 * must never become the client's "just happened" arrival, regardless of
 * which frame kind carries it (frame kind carries no activity semantics
 * here either, for the same reason as the local contract above).
 *
 * COMPAT POSTURE - additive, post-v1.0.0 OPTIONAL stream method, same
 * posture as `epic.communicationGraph.subscribe`: a host that predates it
 * (or was built without cloud replication) simply does not advertise it, a
 * client's subscription resolves to `onMethodSupport(method, "unsupported")`,
 * and this must never be added to the unary released floor
 * (`released-floor.ts`), which is fail-closed on the name set.
 */
export const hostCommunicationGraphCloudFeedCursorSchema = lazySchema(() =>
  z.object({
    ingestVersion: z.number().int().nonnegative(),
    eventId: z.string().min(1).max(191),
  }),
);
export type HostCommunicationGraphCloudFeedCursor = z.infer<
  typeof hostCommunicationGraphCloudFeedCursorSchema
>;

/**
 * One cloud-ingested row on the wire. Reuses the same closed `kind` /
 * `originKind` enums as the local contract above - both describe events
 * captured at the same host choke points, and a cloud row whose `kind` this
 * contract version cannot represent is skipped under the identical
 * representability policy (see the local contract's module doc), never
 * held back or surfaced as a placeholder.
 */
export const hostCommunicationGraphCloudFeedEventSchema = lazySchema(() =>
  z.object({
    /** The cloud's globally stable identity for this event; opaque to the client. */
    eventId: z.string().min(1).max(191),
    /** Which host originally captured this event - display/navigation metadata,
     * not authorization. A source jump to an offline origin host is disabled,
     * never redirected. */
    originHostId: z.string().min(1),
    /** The origin host's own per-host local sequence at capture time. */
    originSequence: z.number().int().nonnegative(),
    /** The cloud's ingestion-order position for this row; half of its cursor. */
    ingestVersion: z.number().int().nonnegative(),
    kind: epicCommunicationGraphEventKindSchema,
    /**
     * The feed's stored time, epoch millis: the time the origin host gave, or
     * the time the row reached the feed when that is earlier. Never negative:
     * the cloud refuses an upload with a time before 1970, so no row has one.
     */
    capturedAt: z.number().int(),
    senderAgentId: z.string().nullable(),
    receiverAgentId: z.string().nullable(),
    responseId: z.string().nullable(),
    inReplyTo: z.string().nullable(),
    expectReply: z.boolean().nullable(),
    messageText: z.string().nullable(),
    noticeReason: z.string().nullable(),
    originKind: epicCommunicationGraphOriginKindSchema.nullable(),
    originChatId: z.string().nullable(),
    originRefId: z.string().nullable(),
    /** True for backlog uploaded by a lane that had not yet caught up when this
     * row was captured; false for a row captured by an already-live lane. Only
     * `false` is eligible for a live pulse - see the module doc above. */
    historicalUpload: z.boolean(),
    /**
     * @1.1: the far end's task of a cross-task message, exactly as the cloud
     * row carries it - see `epicCommunicationGraphEventSchema.peerEpicId`. Null
     * for same-task rows and for rows ingested before the cloud stored it.
     */
    peerEpicId: z.string().nullable().default(null),
  }),
);
export type HostCommunicationGraphCloudFeedEvent = z.infer<
  typeof hostCommunicationGraphCloudFeedEventSchema
>;

/**
 * Frozen @1.0 cloud row: original kinds, no `peerEpicId`. Hand-written for
 * the same reason as `epicCommunicationGraphEventSchemaV10`.
 */
export const hostCommunicationGraphCloudFeedEventSchemaV10 = lazySchema(() =>
  z.object({
    eventId: z.string().min(1).max(191),
    originHostId: z.string().min(1),
    originSequence: z.number().int().nonnegative(),
    ingestVersion: z.number().int().nonnegative(),
    kind: epicCommunicationGraphEventKindSchemaV10,
    capturedAt: z.number().int(),
    senderAgentId: z.string().nullable(),
    receiverAgentId: z.string().nullable(),
    responseId: z.string().nullable(),
    inReplyTo: z.string().nullable(),
    expectReply: z.boolean().nullable(),
    messageText: z.string().nullable(),
    noticeReason: z.string().nullable(),
    originKind: epicCommunicationGraphOriginKindSchemaV10.nullable(),
    originChatId: z.string().nullable(),
    originRefId: z.string().nullable(),
    historicalUpload: z.boolean(),
  }),
);
export type HostCommunicationGraphCloudFeedEventV10 = z.infer<
  typeof hostCommunicationGraphCloudFeedEventSchemaV10
>;

export const hostCommunicationGraphCloudFeedSubscribeOpenRequestSchemaV10 =
  lazySchema(() =>
    z.object({
      epicId: z.string(),
      /**
       * Highest cursor the client has already applied FOR THE CLOUD FEED, or
       * null for a first open / no retained checkpoint. Required-and-nullable
       * for the same reason as the local contract's `sinceCursor`: "start from
       * the beginning" and "I forgot to send a cursor" must never be the same
       * request on the wire.
       */
      sinceCursor: hostCommunicationGraphCloudFeedCursorSchema.nullable(),
    }),
  );
export type HostCommunicationGraphCloudFeedSubscribeOpenRequestV10 = z.infer<
  typeof hostCommunicationGraphCloudFeedSubscribeOpenRequestSchemaV10
>;

export const hostCommunicationGraphCloudFeedSubscribeServerFrameSchemaV10 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      /**
       * Host-authoritative confirmation that this stream serves the cloud
       * plane. The renderer never derives this verdict from subscription
       * state itself. Relay failures use
       * `connectionState`; terminal refusals close the stream with a typed code.
       */
      z.object({
        kind: z.literal("availability"),
        availability: z.literal("available"),
        ...textFrameFields,
      }),
      /**
       * The first frame of this kind in an available-authority epoch is the
       * bounded initial batch above the retained cursor. A later cloud read may
       * send another snapshot in the SAME epoch when its deletion frontier
       * changes. Such a later snapshot is cursor-continuing: it neither starts
       * a new authority/history epoch nor resets the retained cursor or arrival
       * boundary. No availability frame in this contract revokes the plane or
       * starts another epoch; a later subscription resumes from the cursor the
       * client supplies.
       */
      z.object({
        kind: z.literal("snapshot"),
        epicId: z.string(),
        events: z.array(hostCommunicationGraphCloudFeedEventSchemaV10),
        /**
         * On the initial snapshot, the cloud's headVersion as of the first read:
         * the arrival boundary, exactly like the local contract's `headId`. On a
         * later frontier-bearing snapshot, the headVersion is THAT current
         * read's boundary; it does not revise the epoch's established arrival
         * boundary or reset the cursor. Never negative; a graph with nothing
         * ingested yet reports 0, not null, because the cloud's version is a
         * counter, not a "last row" pointer.
         */
        headVersion: z.number().int().nonnegative(),
        /** Optional retained-row deletion boundary. Rows below it are obsolete. */
        frontier: z.number().int().nonnegative().optional(),
        ...textFrameFields,
      }),
      /** One row, continuing the same cursor-ascending sequence after the
       * initial snapshot and across any later frontier-bearing snapshots. Same
       * "not a liveness signal" caveat as the local contract. */
      z.object({
        kind: z.literal("event"),
        epicId: z.string(),
        event: hostCommunicationGraphCloudFeedEventSchemaV10,
        ...textFrameFields,
      }),
      /**
       * Explicit proof that every cloud row through `headVersion` has been
       * accounted for, including rows the serving host skipped because this
       * wire version cannot represent them. `cursor` is the exact raw cloud
       * resume position after that accounting; it may therefore advance beyond
       * the last event frame visible to this client.
       */
      z.object({
        kind: z.literal("caughtUp"),
        epicId: z.string(),
        headVersion: z.number().int().nonnegative(),
        cursor: hostCommunicationGraphCloudFeedCursorSchema.nullable(),
        ...textFrameFields,
      }),
      /**
       * The relay could not currently reach the cloud feed (transient HTTP
       * failure, or the relay has not yet re-authenticated). The client keeps
       * its retained graph and cursor untouched and waits for either a later
       * `event`/`snapshot` frame or a reconnect - never a reason to discard
       * state or fall back to a bootstrap read.
       */
      z.object({
        kind: z.literal("connectionState"),
        connectionState: z.literal("reconnecting"),
        ...textFrameFields,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ]),
  );
export type HostCommunicationGraphCloudFeedSubscribeServerFrameV10 = z.infer<
  typeof hostCommunicationGraphCloudFeedSubscribeServerFrameSchemaV10
>;

export const hostCommunicationGraphCloudFeedSubscribeClientFrameSchemaV10 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("ping"),
        ...textFrameFields,
      }),
    ]),
  );
export type HostCommunicationGraphCloudFeedSubscribeClientFrameV10 = z.infer<
  typeof hostCommunicationGraphCloudFeedSubscribeClientFrameSchemaV10
>;

export const hostCommunicationGraphCloudFeedSubscribeV10 =
  defineStreamRpcContract({
    method: "host.communicationGraph.subscribe",
    schemaVersion: { major: 1, minor: 0 } as const,
    openRequestSchema:
      hostCommunicationGraphCloudFeedSubscribeOpenRequestSchemaV10,
    serverFrameSchema:
      hostCommunicationGraphCloudFeedSubscribeServerFrameSchemaV10,
    clientFrameSchema:
      hostCommunicationGraphCloudFeedSubscribeClientFrameSchemaV10,
  });

export const hostCommunicationGraphCloudFeedSubscribeServerFrameSchemaV11 =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      z.object({
        kind: z.literal("availability"),
        availability: z.literal("available"),
        ...textFrameFields,
      }),
      z.object({
        kind: z.literal("snapshot"),
        epicId: z.string(),
        events: z.array(hostCommunicationGraphCloudFeedEventSchema),
        headVersion: z.number().int().nonnegative(),
        frontier: z.number().int().nonnegative().optional(),
        ...textFrameFields,
      }),
      z.object({
        kind: z.literal("event"),
        epicId: z.string(),
        event: hostCommunicationGraphCloudFeedEventSchema,
        ...textFrameFields,
      }),
      z.object({
        kind: z.literal("caughtUp"),
        epicId: z.string(),
        headVersion: z.number().int().nonnegative(),
        cursor: hostCommunicationGraphCloudFeedCursorSchema.nullable(),
        ...textFrameFields,
      }),
      z.object({
        kind: z.literal("connectionState"),
        connectionState: z.literal("reconnecting"),
        ...textFrameFields,
      }),
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ]),
  );

export const hostCommunicationGraphCloudFeedSubscribeV11 =
  defineStreamRpcContract({
    method: "host.communicationGraph.subscribe",
    schemaVersion: { major: 1, minor: 1 } as const,
    openRequestSchema:
      hostCommunicationGraphCloudFeedSubscribeOpenRequestSchemaV10,
    serverFrameSchema:
      hostCommunicationGraphCloudFeedSubscribeServerFrameSchemaV11,
    clientFrameSchema:
      hostCommunicationGraphCloudFeedSubscribeClientFrameSchemaV10,
  });

/**
 * # `host.communicationGraph.readPairPage@2.0` - one page of a pair's messages
 *
 * The messages two sides of a task sent each other, from the newest back, one
 * bounded page at a time: what a view of one conversation shows at once,
 * instead of waiting for the task's whole feed. A side is the chats that stand
 * for one participant (a bot with its listed threads); a message from either
 * side to the other is in the pair, matched byte for byte. Only `a2a_message`
 * events are returned, with their text and origin.
 *
 * Read from cloud history, like `host.communicationGraph.subscribe`: a
 * computer relays the read on the caller's credential, and the pool answers
 * it itself.
 *
 * - A page goes by the time the feed stores for a message,
 *   `(capturedAt, eventId)`, as a page of the whole feed does
 *   (`host.communicationGraph.readPage`, "Two orders"). A message uploaded late
 *   is where it was sent, and not where it arrived.
 * - Go by `next`, never by the number of events. A read picks messages once,
 *   and its page holds what of them can still be given. That may be fewer than
 *   asked for, down to none. A `next` that is not null means that older messages
 *   may exist: send it back as `before` to go on. Null alone means that there is
 *   no further page for this reader.
 * - `next` is a place to go on from, and not a message to look up. It can name
 *   one withheld from the caller, or one gone since.
 * - Paging back by `next` gives, once each, every message the feed held when
 *   the first page was read and the caller may still read. One uploaded later
 *   may fall in a stretch already read; only the live feed, read without a gap
 *   from the first page's `resumeCursor`, brings it. The same message can come
 *   from both, so go by `eventId`. One that becomes readable only after a page
 *   has passed it is not given to a caller who goes on from there.
 * - The newest picked message that can still be given always comes, whatever
 *   its size. Two or more never exceed `maxBytes`.
 * - Every page returns `resumeCursor`, a position in the live feed's order and
 *   never one to page from. It is of the snapshot in which the page's messages
 *   were picked, not of the moment the answer is sent. Opening
 *   `host.communicationGraph.subscribe` with the FIRST page's as `sinceCursor`
 *   delivers, each once, exactly the rows of the task ingested after that
 *   snapshot that the caller may read and the stream's negotiated version can
 *   represent. A message ingested before it is not delivered there, also when
 *   it was uploaded after the page was asked for. A later page's is past
 *   messages that may have been uploaded into a stretch already read. Null
 *   when the feed had no events in the snapshot: open it from the start.
 * - It takes no idempotency key: a kept answer would hide the messages that
 *   arrived since. A peer refuses a call with one.
 * - No peer serves `@1.0` beside it. That version pages by arrival, and its
 *   first request has the same shape as this one's, so only the major tells the
 *   two apart. Between a caller of one and a peer of the other the call fails,
 *   and the caller reads the feed as before.
 * - A view reads this method only through `readCommunicationGraphPairPage`
 *   (`clients/shared/host-client/communication-graph-reads.ts`), which parses
 *   what a peer of its own version hands on unread.
 *
 * The bounds are the cloud's own, so a request this contract accepts is one
 * the cloud accepts: an id the cloud would refuse is refused here, before it
 * can become a failed read instead of a fallback.
 *
 * OPTIONAL (`degrade: unsupported`), and a supported peer may still answer
 * `unavailable` when the cloud cannot serve the read. Every reason means
 * "read the feed as before":
 *
 * - `index-missing`: the index the read goes by is not deployed yet.
 * - `too-many-pairs`: the sides name more directed pairs than one read serves.
 * - `upgrade-required`: the cloud has the read and does not speak the version
 *   the peer asked in.
 * - `server-unsupported`: the cloud does not have the read. A peer answers it
 *   for one cloud reply alone, the enveloped 404 `ROUTE_NOT_FOUND`. The three
 *   others are the cloud's own answer, handed on as they are. Any other 404, a
 *   denial, and a transient failure stay errors.
 *
 * ## Host 2.1 and environment 1.1
 *
 * `after` reads strictly newer messages and `around` centers one page on a
 * receipt or stored position. Set at most one of `before`, `after` and
 * `around`. Events are oldest first in every mode.
 *
 * Set the dispatch floor to host 2.1 or environment 1.1 for `after` and
 * `around`. A lower minor can discard the new fields and return the newest
 * page.
 *
 * A receipt identifies a sender, receiver and transcript message ID. The
 * lookup is limited to that directed pair within the requested sides. The
 * surrounding page covers the full requested sides. A receipt that cannot
 * be resolved yields `not-found` without a reason. A supported, authorized
 * position read always yields a page, including when the position has no
 * message.
 *
 * Use `next` as the next `before` and `newer` as the next `after`.
 * Either bound can name a message that was removed or could no longer be
 * given when its payload was read. A page can be empty and still go on in
 * either direction.
 */

/**
 * The cloud's own event id rule, a lowercase UUIDv7 (the cloud's resume key at
 * a head, `ffffffff-ffff-7fff-bfff-ffffffffffff`, is one).
 */
const hostCommunicationGraphCursorEventIdSchemaV10 = lazySchema(() =>
  z
    .string()
    .uuidv7()
    .refine(
      (value) => value === value.toLowerCase(),
      "eventId must be a lowercase UUIDv7",
    ),
);

/** A position in the live feed's order: when an event arrived at the cloud. */
const hostCommunicationGraphArrivalCursorSchemaV10 = lazySchema(() =>
  z.object({
    ingestVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    eventId: hostCommunicationGraphCursorEventIdSchemaV10,
  }),
);

/**
 * A position in a feed page's order: a stored time and an event id. An arrival
 * cursor has no `capturedAt`, so neither is ever read as the other. A stored
 * time is never negative, so every row's position fits here.
 */
const hostCommunicationGraphFeedPagePositionSchemaV10 = lazySchema(() =>
  z.object({
    capturedAt: z.number().int().nonnegative(),
    eventId: hostCommunicationGraphCursorEventIdSchemaV10,
  }),
);

/** One message of a pair: a cloud-feed event that is always `a2a_message`. */
const hostCommunicationGraphPairEventSchemaV10 = lazySchema(() =>
  hostCommunicationGraphCloudFeedEventSchema.extend({
    kind: z.literal("a2a_message"),
  }),
);

export const hostCommunicationGraphPairPageRequestSchemaV20 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1).max(191),
    sides: z.object({
      a: z.array(z.string().min(1).max(191)).min(1).max(32),
      b: z.array(z.string().min(1).max(191)).min(1).max(32),
    }),
    /** Exclusive: the page holds messages strictly older than this position.
     * Null starts from the newest. */
    before: hostCommunicationGraphFeedPagePositionSchemaV10.nullable(),
    maxRows: z.number().int().min(1).max(200),
    /** At least 1 KiB, so an empty page always fits; one larger message is
     * still returned alone. */
    maxBytes: z
      .number()
      .int()
      .min(1024)
      .max(1024 * 1024),
  }),
);

export const hostCommunicationGraphPairPageResponseSchemaV20 = lazySchema(() =>
  z.discriminatedUnion("result", [
    z.object({
      result: z.literal("page"),
      /** Oldest first within the page; at most the request's `maxRows`. */
      events: z.array(hostCommunicationGraphPairEventSchemaV10).max(200),
      /** The next older page's `before`. Null when there is no further page for
       * this reader. */
      next: hostCommunicationGraphFeedPagePositionSchemaV10.nullable(),
      /** Where the live feed resumes: of the snapshot this page was read in.
       * Null when the feed has no events yet. */
      resumeCursor: hostCommunicationGraphArrivalCursorSchemaV10.nullable(),
    }),
    z.object({
      result: z.literal("unavailable"),
      reason: z.enum([
        "index-missing",
        "server-unsupported",
        "too-many-pairs",
        "upgrade-required",
      ]),
    }),
  ]),
);
export type HostCommunicationGraphPairPageResponseV20 = z.infer<
  typeof hostCommunicationGraphPairPageResponseSchemaV20
>;

export const hostCommunicationGraphReadPairPageV20 = defineRpcContract({
  method: "host.communicationGraph.readPairPage",
  schemaVersion: { major: 2, minor: 0 } as const,
  requestSchema: hostCommunicationGraphPairPageRequestSchemaV20,
  responseSchema: hostCommunicationGraphPairPageResponseSchemaV20,
});

/**
 * `environment.communicationGraph.readPairPage@1.0`: the same page of a team
 * environment's feed for the task, for a member of the environment. Only the
 * pool serves it, and its `resumeCursor` opens
 * `environment.communicationGraph.subscribe`. Messages the member may not read
 * are left out, as they are on that stream.
 */
export const environmentCommunicationGraphPairPageRequestSchemaV10 = lazySchema(
  () =>
    hostCommunicationGraphPairPageRequestSchemaV20.extend({
      environmentId: z.string().min(1).max(36),
    }),
);

export const environmentCommunicationGraphReadPairPageV10 = defineRpcContract({
  method: "environment.communicationGraph.readPairPage",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentCommunicationGraphPairPageRequestSchemaV10,
  responseSchema: hostCommunicationGraphPairPageResponseSchemaV20,
});

export const hostCommunicationGraphPairPageAnchorSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("receipt"),
      senderAgentId: z.string().min(1).max(191),
      receiverAgentId: z.string().min(1).max(191),
      messageId: z.string().min(1).max(16_383),
    }),
    hostCommunicationGraphFeedPagePositionSchemaV10.extend({
      kind: z.literal("position"),
    }),
  ]),
);
export type HostCommunicationGraphPairPageAnchor = z.infer<
  typeof hostCommunicationGraphPairPageAnchorSchema
>;

export const hostCommunicationGraphPairPageRequestSchemaV21 = lazySchema(() =>
  hostCommunicationGraphPairPageRequestSchemaV20
    .extend({
      /** Exclusive. Starts at the nearest message strictly newer than this position. */
      after: hostCommunicationGraphFeedPagePositionSchemaV10
        .nullable()
        .optional(),
      /** Centers one page on a receipt or stored position, within the same budgets. */
      around: hostCommunicationGraphPairPageAnchorSchema.nullable().optional(),
    })
    .refine(
      ({ before, after, around }) =>
        Number(before !== null) +
          Number(after != null) +
          Number(around != null) <=
        1,
      "Specify at most one of before, after, and around",
    ),
);
export type HostCommunicationGraphPairPageRequestV21 = z.infer<
  typeof hostCommunicationGraphPairPageRequestSchemaV21
>;

export const hostCommunicationGraphPairPageResponseSchemaV21 = lazySchema(() =>
  z.discriminatedUnion("result", [
    hostCommunicationGraphPairPageResponseSchemaV20.options[0].extend({
      /** The next older page's before on newest, before and around pages, or
       * null once the reader has reached the older end in those modes.
       * Always null on after pages, even if older messages exist. */
      next: hostCommunicationGraphFeedPagePositionSchemaV10.nullable(),
      /** The next newer page's after on after and around pages, or null once
       * the reader has reached the newer end in those modes. Always null on
       * newest and before pages, including upgrades from the previous minor,
       * even if newer messages exist. */
      newer: hostCommunicationGraphFeedPagePositionSchemaV10.nullable(),
      /** The position of the receipt or requested position for around. */
      anchor: hostCommunicationGraphFeedPagePositionSchemaV10.nullable(),
    }),
    hostCommunicationGraphPairPageResponseSchemaV20.options[1],
    /** The receipt did not resolve to a readable message in its directed pair. */
    z.object({ result: z.literal("not-found") }),
  ]),
);
export type HostCommunicationGraphPairPageResponseV21 = z.infer<
  typeof hostCommunicationGraphPairPageResponseSchemaV21
>;

export const hostCommunicationGraphReadPairPageV21 = defineRpcContract({
  method: "host.communicationGraph.readPairPage",
  schemaVersion: { major: 2, minor: 1 } as const,
  requestSchema: hostCommunicationGraphPairPageRequestSchemaV21,
  responseSchema: hostCommunicationGraphPairPageResponseSchemaV21,
});

function upgradePairPageResponse(
  response: HostCommunicationGraphPairPageResponseV20,
): HostCommunicationGraphPairPageResponseV21 {
  return response.result === "page"
    ? { ...response, newer: null, anchor: null }
    : response;
}

export const hostCommunicationGraphReadPairPageUpgradeV20ToV21 =
  defineUpgradePath<
    typeof hostCommunicationGraphReadPairPageV20,
    typeof hostCommunicationGraphReadPairPageV21
  >({
    from: hostCommunicationGraphReadPairPageV20.schemaVersion,
    to: hostCommunicationGraphReadPairPageV21.schemaVersion,
    upgradeRequest: (request) => request,
    upgradeResponse: upgradePairPageResponse,
  });

export const environmentCommunicationGraphPairPageRequestSchemaV11 = lazySchema(
  () =>
    hostCommunicationGraphPairPageRequestSchemaV21.safeExtend({
      environmentId: z.string().min(1).max(36),
    }),
);
export type EnvironmentCommunicationGraphPairPageRequestV11 = z.infer<
  typeof environmentCommunicationGraphPairPageRequestSchemaV11
>;

export const environmentCommunicationGraphReadPairPageV11 = defineRpcContract({
  method: "environment.communicationGraph.readPairPage",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: environmentCommunicationGraphPairPageRequestSchemaV11,
  responseSchema: hostCommunicationGraphPairPageResponseSchemaV21,
});

export const environmentCommunicationGraphReadPairPageUpgradeV10ToV11 =
  defineUpgradePath<
    typeof environmentCommunicationGraphReadPairPageV10,
    typeof environmentCommunicationGraphReadPairPageV11
  >({
    from: environmentCommunicationGraphReadPairPageV10.schemaVersion,
    to: environmentCommunicationGraphReadPairPageV11.schemaVersion,
    upgradeRequest: (request) => request,
    upgradeResponse: upgradePairPageResponse,
  });

/**
 * # `host.communicationGraph.readPage@1.0` - one page of a task's history
 *
 * One bounded page of the task's cloud feed, before or after a position, with
 * an entry for every chat its rows name: what a view that holds a stretch of
 * the history reads, instead of the whole feed.
 *
 * Read from cloud history, like `host.communicationGraph.subscribe`: a
 * computer relays the read on the caller's credential, and the pool answers
 * it itself. Every kind of row that stream carries is served but
 * `host_agent_verb`, which is left out like any kind this version cannot
 * represent.
 *
 * ## What a row leaves out
 *
 * A page's row has no `messageText`, `originKind`, `originChatId` or
 * `originRefId`. They are absent and never null, because null on a row of the
 * live feed says that the event has none. An absent one says only that it was
 * not read: a reader that needs it asks `host.communicationGraph.readDetails`
 * for the row's `eventId`. A live row still carries all four, so a reader that
 * holds a row from both keeps the live one's.
 *
 * A client hands on what a peer of its own version sent without parsing it, so
 * an older build's row could still hold these keys. A reader of this method or
 * of `readDetails` therefore parses the answer itself.
 *
 * ## Two orders
 *
 * A page goes by the time the feed stores for a row, `(capturedAt, eventId)`.
 * The live feed goes by when it arrived, `(ingestVersion, eventId)`. A computer
 * that was offline uploads old rows late, so a new arrival can belong anywhere
 * in a page's order. Ids are compared as strings.
 *
 * The stored time is the one the sending computer gave, or the time the row
 * reached the feed when that is earlier. "Reached" is by the feed's own clock:
 * the newest server time any upload of the feed ran at. A computer whose clock
 * is behind has its rows where its clock says. One whose clock is ahead has
 * them at the feed's clock, where many can share one millisecond. Rows stored
 * before there was this bound keep the time their computer gave.
 *
 * Build a row's position from the `capturedAt` a page or the live feed gave
 * for it, never from a time a computer claimed. The two can differ, and a read
 * at the claimed time can miss the row.
 *
 * ## Paging
 *
 * - A cursor is a position in the page's order. It need not name a stored row.
 * - `includeCursor` says whether the row with exactly the cursor's key belongs
 *   to the page: the last row of a `before` page or the first of an `after`
 *   page. It changes nothing when there is no such row, or none this read can
 *   give.
 * - To read by time, use a cursor with `capturedAt: T` and the lowest or the
 *   highest event id there is, `00000000-0000-7000-8000-000000000000` or
 *   `ffffffff-ffff-7fff-bfff-ffffffffffff`. A stored row can have either, so
 *   `includeCursor` matters:
 *   - from T on: `after` the lowest, `includeCursor: true`;
 *   - before T: `before` the lowest, `includeCursor: false`;
 *   - up to and including T: `before` the highest, `includeCursor: true`.
 * - Go by `next`, never by the number of rows. It is the position the page
 *   covered up to, counting the rows it served and those it withheld. Send it
 *   back with `includeCursor: false` to continue the same way. Null alone
 *   means that there is no further page in that direction for this reader.
 * - Reading on from `next` gives, once each, every row the feed held when the
 *   first page was read and the caller may still read, of the kinds this
 *   version can represent. A row uploaded later may fall in a stretch already
 *   read; only the live feed, read without a gap from the first page's
 *   `resumeCursor`, brings it. The same row can come from both, so go by
 *   `eventId`.
 * - A row that becomes readable only after a page has passed it is not given
 *   to a caller who goes on from there, by paging or on the live feed. A read
 *   or a stream from an earlier cursor can still give it.
 * - A read with `includeCursor: true` can return its own cursor as `next`: its
 *   page then ends at that row. A read with `includeCursor: false` never does.
 *   Its `next` is always further on, or null.
 * - `next` is a place to go on from, and not a row the caller holds or may
 *   fetch. It can name a row the caller could read in the page's snapshot,
 *   also one hidden since and not in the page; the edge of a millisecond,
 *   whether or not a row is there; or, where every row a read judged is of one
 *   millisecond, the last of them, readable or not. An id is all it tells of
 *   such a row.
 * - A page can be short, or empty, and still have a `next`. That says to
 *   continue, and nothing about why the page ended or what was left out.
 * - Of the rows a read judged, the first one in the asked direction that the
 *   caller may read is always in the page, whatever its size: no limit on
 *   rows, bytes or chats leaves it out. Only two things do: a `kind` this
 *   version cannot represent, and being hidden from the caller while the page
 *   is read.
 * - To find the nearest row from a position, such as the first one from T
 *   on, ask with `maxRows: 1` and follow `next` through empty pages until a
 *   page has a row or `next` is null.
 * - To read one row and its `chats` by its position, ask with its `capturedAt`
 *   and `eventId` as the cursor, `includeCursor: true` and `maxRows: 1`. That
 *   row is the first one judged, so one read answers. A page with that
 *   `eventId` is the row. A page with another row, or an empty one, even with a
 *   `next`, means that the caller cannot be given it: it is withheld, deleted,
 *   was never there or cannot be represented. Do not go on from `next` to look
 *   for it.
 * - It takes no idempotency key: a kept answer would hide the rows that arrived
 *   since. A peer refuses a call with one.
 * - What a page does not hold proves nothing. An empty page is not the end, a
 *   partial page is not a deletion, a missing entry is not a deleted chat,
 *   and `unknown` is not "no such agent".
 *
 * ## Matching a row's ends to `chats`
 *
 * An entry is found by `taskId` and `chatId` together, both compared exactly:
 * two tasks can hold a chat with the same id. The end `peerEnd` names is in
 * the row's `peerEpicId`, and every other end is in the answer's `taskId`.
 * That is the cloud's own spelling of the task id, and `epicId` can differ
 * from it in case, so never match on the id the read was asked with. A row
 * with a `peerEpicId` and a null `peerEnd` does not settle which end is where,
 * and both its entries have a null `taskId`.
 *
 * A card's parent is in the card's own task: look it up by the card's `taskId`
 * and its `parentChatId`, never by the answer's `taskId`.
 *
 * A message between two tasks that was stored before computers recorded the
 * other task names none, so it reads as a same-task row.
 *
 * ## Joining the live feed
 *
 * Every page returns `resumeCursor`, which is a position in the live feed's
 * order and never one to page from. It is of the snapshot in which the page's
 * rows were picked, not of the moment the answer is sent. Opening
 * `host.communicationGraph.subscribe` with it as `sinceCursor` delivers, each
 * once, exactly the rows ingested after that snapshot that the caller may read
 * and the stream's negotiated version can represent. A row ingested before it
 * is not delivered there, also when it was uploaded after the page was asked
 * for. The stream moves its cursor past any other row without a frame, and
 * does not go back to it. On a feed with no rows yet `resumeCursor` is a
 * position before the first one.
 *
 * - Open the stream with the first page's `resumeCursor`. A later page's is
 *   past rows that may have been uploaded into a stretch already read. A
 *   reader that begins with two pages side by side takes the one with the
 *   lower `ingestVersion`.
 * - A page is picked from one snapshot. A live row delivered after that
 *   snapshot and before the page returns may be missing from the page. A page
 *   asked for after the row was delivered brings it, when the page covers the
 *   row's position and the caller may still read it.
 * - Any number of rows can be uploaded between the page and the open. They
 *   come in the order they arrived, so a reader must hold a bounded number of
 *   them. One it lets go can still be read by its position. A reader that did
 *   not keep the positions drops what it holds and starts again from a new
 *   first page and its `resumeCursor`.
 * - Never open the stream with a null `sinceCursor` in its place: that
 *   delivers the whole history.
 * - A live row brings no entry for the chats it names. For one the reader does
 *   not hold, read that row by its position and use the page's `chats`.
 *
 * ## Refusals
 *
 * OPTIONAL (`degrade: unsupported`), with nothing to read in its place. A
 * peer without the method, a cloud without the read, and a cloud that answers
 * one of these are all the error `E_HOST_UNSUPPORTED`:
 *
 * - `unavailable/upgrade-required`: it does not speak the peer's wire version.
 * - `unavailable/index-missing`: the read's index is not deployed yet.
 *
 * A denial and a transient failure keep their usual errors, and a peer never
 * answers one of them as `E_HOST_UNSUPPORTED`.
 */

export const hostCommunicationGraphFeedPageRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string().min(1).max(191),
    direction: z.enum(["before", "after"]),
    /** Null starts from the newest row (`before`) or the oldest (`after`). */
    cursor: hostCommunicationGraphFeedPagePositionSchemaV10.nullable(),
    /** Whether the row at `cursor` is served too. No effect on a null cursor. */
    includeCursor: z.boolean(),
    maxRows: z.number().int().min(1).max(1_000),
    /** For the whole answer, `chats` included. The first row is returned
     * whatever its size. */
    maxBytes: z
      .number()
      .int()
      .min(1024)
      .max(4 * 1024 * 1024),
  }),
);

/** A feed row without its text and origin, which are absent and not null. */
export const hostCommunicationGraphFeedPageEventSchemaV10 = lazySchema(() =>
  hostCommunicationGraphCloudFeedEventSchema
    .omit({
      messageText: true,
      originKind: true,
      originChatId: true,
      originRefId: true,
    })
    .extend({
      kind: epicCommunicationGraphEventKindSchemaV10,
      /**
       * Which end is in the other task (`peerEpicId`), as the row's writer
       * recorded it, whatever this reader may see. Null on a same-task row, and
       * on one whose kind is not known to say.
       */
      peerEnd: z.enum(["sender", "receiver"]).nullable(),
    }),
);
export type HostCommunicationGraphFeedPageEventV10 = z.infer<
  typeof hostCommunicationGraphFeedPageEventSchemaV10
>;

/**
 * What the cloud can tell this reader about one chat of the page, keyed by
 * `taskId` and `chatId`: the same chat id in two tasks is two entries.
 *
 * `named` is true for a chat a row of the page names. The list also carries
 * the ancestors of those chats up to the first bot or thread, at most eight
 * levels and each in its child's task, with `named` false unless a row names
 * them too.
 */
export const hostCommunicationGraphFeedPageChatSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("result", [
    z.object({
      result: z.literal("card"),
      taskId: z.string().min(1),
      chatId: z.string().min(1),
      named: z.boolean(),
      title: z.string().nullable(),
      tenantKind: z.enum(["chat", "tui-agent"]),
      /** Null when the chat's computer never stated one, and for a stored kind
       * this version does not know, as in the task's chat list. Never a guess. */
      kind: chatKindSchema.nullable(),
      parentChatId: z.string().nullable(),
      ownerUserId: z.string().min(1),
      hostId: z.string().min(1),
      harnessId: z.string().nullable(),
      archived: z.boolean(),
      /** Null exactly when `archived` is false. The chat list's value, and not
       * always the moment of archiving: when another computer last archived or
       * unarchived the chat or, where none did, the chat's last metadata
       * update. */
      archivedAt: z.number().int().nullable(),
      createdAt: z.number().int(),
    }),
    /** No row for the chat, or one this reader may not see. */
    z.object({
      result: z.literal("unknown"),
      /** Null when a cross-task row does not settle which task the chat is in. */
      taskId: z.string().min(1).nullable(),
      chatId: z.string().min(1),
      named: z.boolean(),
    }),
  ]),
);
export type HostCommunicationGraphFeedPageChatV10 = z.infer<
  typeof hostCommunicationGraphFeedPageChatSchemaV10
>;

export const hostCommunicationGraphFeedPageResponseSchemaV10 = lazySchema(() =>
  z.object({
    /** The task's id as the cloud spells it, on every page: the `taskId` of
     * this task's own entries in `chats`. */
    taskId: z.string().min(1),
    /** Oldest first in both directions; at most the request's `maxRows`. */
    events: z.array(hostCommunicationGraphFeedPageEventSchemaV10).max(1_000),
    /** Where the read continues in the asked direction. Null when there is no
     * further page in that direction for this reader. */
    next: hostCommunicationGraphFeedPagePositionSchemaV10.nullable(),
    /** Where the live feed resumes: of the snapshot this page was read in. */
    resumeCursor: hostCommunicationGraphArrivalCursorSchemaV10,
    chats: z.array(hostCommunicationGraphFeedPageChatSchemaV10),
  }),
);
export type HostCommunicationGraphFeedPageResponseV10 = z.infer<
  typeof hostCommunicationGraphFeedPageResponseSchemaV10
>;

export const hostCommunicationGraphReadPageV10 = defineRpcContract({
  method: "host.communicationGraph.readPage",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostCommunicationGraphFeedPageRequestSchemaV10,
  responseSchema: hostCommunicationGraphFeedPageResponseSchemaV10,
});

/**
 * `environment.communicationGraph.readPage@1.0`: the same page of a team
 * environment's feed for the task, for a member of the environment. Only the
 * pool serves it, and its `resumeCursor` opens
 * `environment.communicationGraph.subscribe`. Rows the member may not read are
 * left out, as they are on that stream, and a chat they may not see is
 * `unknown`.
 */
export const environmentCommunicationGraphFeedPageRequestSchemaV10 = lazySchema(
  () =>
    hostCommunicationGraphFeedPageRequestSchemaV10.extend({
      environmentId: z.string().min(1).max(36),
    }),
);

export const environmentCommunicationGraphReadPageV10 = defineRpcContract({
  method: "environment.communicationGraph.readPage",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentCommunicationGraphFeedPageRequestSchemaV10,
  responseSchema: hostCommunicationGraphFeedPageResponseSchemaV10,
});

/**
 * # `host.communicationGraph.readDetails@1.0` - the text and origin of events
 *
 * What `host.communicationGraph.readPage` leaves out of its rows, for up to
 * 200 events of the task by their ids. Served from cloud history by the peer
 * that serves the page.
 *
 * - `settledCount` says how many of the asked ids this answer settles, counted
 *   from the first. It is at least 1, so asking again with the ids after them
 *   always comes to an end.
 * - `entries` has the events that can be given among the settled ids, in the
 *   asked order. A settled id without an entry cannot be given to this caller.
 *   The answer does not say why: the event may be hidden or deleted, or the
 *   task may never have had it.
 * - `maxBytes` bounds the answer as it is sent, JSON escapes included. The
 *   first entry comes whatever its size, so an answer of one entry can be
 *   larger. An answer of two or more never is.
 * - Reading is by the caller's rights at the time of the read. An event a page
 *   gave can be hidden since.
 * - It takes no idempotency key: a kept answer could give an event the caller
 *   may no longer read. A peer refuses a call with one.
 *
 * The response schema cannot see the request. Whoever takes an answer checks it
 * with `answersEventDetailsRequest` before using it: the peer that relays the
 * cloud's, and the client. One that fails is an unreadable answer, which may be
 * asked again.
 *
 * OPTIONAL (`degrade: unsupported`), with nothing to read in its place. A peer
 * without the method, a cloud without the read, and a cloud that answers
 * `unavailable/upgrade-required` are all the error `E_HOST_UNSUPPORTED`. A
 * denial and a transient failure keep their usual errors.
 */
export const hostCommunicationGraphEventDetailsRequestSchemaV10 = lazySchema(
  () =>
    z.object({
      epicId: z.string().min(1).max(191),
      eventIds: z
        .array(hostCommunicationGraphCursorEventIdSchemaV10)
        .min(1)
        .max(200)
        .refine(
          (ids) => new Set(ids).size === ids.length,
          "eventIds must not repeat an id",
        ),
      maxBytes: z
        .number()
        .int()
        .min(1024)
        .max(1024 * 1024),
    }),
);

export const hostCommunicationGraphEventDetailsSchemaV10 = lazySchema(() =>
  z
    .object({
      eventId: hostCommunicationGraphCursorEventIdSchemaV10,
      /** Null when the event has no text. */
      messageText: z.string().nullable(),
      /** Null when the event has no origin. For a kind of the cloud's that this
       * version does not know, the serving peer keeps the entry and clears all
       * three origin fields. */
      originKind: epicCommunicationGraphOriginKindSchemaV10.nullable(),
      originChatId: z.string().nullable(),
      originRefId: z.string().nullable(),
    })
    .refine(
      (entry) =>
        entry.originKind !== null ||
        (entry.originChatId === null && entry.originRefId === null),
      "an entry without an origin kind has no origin at all",
    ),
);
export type HostCommunicationGraphEventDetailsV10 = z.infer<
  typeof hostCommunicationGraphEventDetailsSchemaV10
>;

export const hostCommunicationGraphEventDetailsResponseSchemaV10 = lazySchema(
  () =>
    z.object({
      entries: z.array(hostCommunicationGraphEventDetailsSchemaV10).max(200),
      settledCount: z.number().int().min(1).max(200),
    }),
);
export type HostCommunicationGraphEventDetailsResponseV10 = z.infer<
  typeof hostCommunicationGraphEventDetailsResponseSchemaV10
>;

/**
 * Whether a details answer keeps to the ids it was asked for: it settles at
 * least one of them and no more than all, and its entries are of settled ids,
 * each once and in the asked order.
 */
export function answersEventDetailsRequest(
  answer: {
    readonly entries: readonly { readonly eventId: string }[];
    readonly settledCount: number;
  },
  eventIds: readonly string[],
): boolean {
  const { entries, settledCount } = answer;
  if (settledCount < 1 || settledCount > eventIds.length) return false;
  const settled = eventIds.slice(0, settledCount);
  let from = 0;
  for (const { eventId } of entries) {
    const at = settled.indexOf(eventId, from);
    if (at === -1) return false;
    from = at + 1;
  }
  return true;
}

export const hostCommunicationGraphReadDetailsV10 = defineRpcContract({
  method: "host.communicationGraph.readDetails",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: hostCommunicationGraphEventDetailsRequestSchemaV10,
  responseSchema: hostCommunicationGraphEventDetailsResponseSchemaV10,
});

/**
 * `environment.communicationGraph.readDetails@1.0`: the same read of a team
 * environment's events, for a member of the environment. Only the pool serves
 * it, as it does the environment's pages.
 */
export const environmentCommunicationGraphEventDetailsRequestSchemaV10 =
  lazySchema(() =>
    hostCommunicationGraphEventDetailsRequestSchemaV10.extend({
      environmentId: z.string().min(1).max(36),
    }),
  );

export const environmentCommunicationGraphReadDetailsV10 = defineRpcContract({
  method: "environment.communicationGraph.readDetails",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: environmentCommunicationGraphEventDetailsRequestSchemaV10,
  responseSchema: hostCommunicationGraphEventDetailsResponseSchemaV10,
});
