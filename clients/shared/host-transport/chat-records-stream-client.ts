import {
  hostChatRecordsSubscribeServerFrameSchemaV16,
  hostChatRecordsSubscribeServerFrameSchemaV17,
  hostChatRecordsSubscribeServerFrameSchemaV19,
  hostChatRecordsSubscribeServerFrameSchemaV110,
  hostChatRecordsSubscribeServerFrameSchemaV111,
  hostChatRecordsSubscribeServerFrameSchemaV112,
  CHAT_RECORDS_STREAM_ANCHOR_REMOVED_MINOR,
  type ChatRecordRemovalReason,
  type ChatRecordSummaryStreamV16,
  type ChatRecordSummaryStreamV112,
  type HostChatRecordsSubscribeServerFrameV16,
  type HostChatRecordsSubscribeServerFrameV17,
  type HostChatRecordsSubscribeServerFrameV19,
  type HostChatRecordsSubscribeServerFrameV110,
  type HostChatRecordsSubscribeServerFrameV111,
  type HostChatRecordsSubscribeServerFrameV112,
} from "@traycer/protocol/host/epic/chat-records";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { RecordListRevision } from "@traycer/protocol/host/epic/record-list-revision";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IHostStreamClient } from "./host-stream-client";

/**
 * One chat-record delta, in the two-op grammar the cloud feed, the host's
 * inbox and this stream all speak (`upsert` / `remove`).
 *
 * Modelled as a discriminated union rather than two callbacks with positional
 * arguments because the consumer's own reducer is a switch on exactly this
 * discriminant - the store applies it, the tests build it, and a shape both
 * sides agree on by type is one fewer seam where a chatId and an epicId can be
 * passed in the wrong order.
 */
export type ChatRecordDelta =
  | {
      readonly kind: "upsert";
      readonly epicId: string;
      /**
       * The row, complete. Its own `revision` is the METADATA ordering fact -
       * the frame envelope repeats it, and the contract's invariant is that
       * the two are equal, so carrying only one of them here removes the
       * possibility of a consumer guarding on the copy the host did not mean.
       *
       * The STREAM row, not the list row: the list row also carries
       * `docResident`, which a delta may not state (see
       * `chatRecordSummaryStreamV13Schema`). The consumer seeds that field from
       * what it already holds.
       *
       * A terminal agent the host is still converting arrives here as a chat
       * row with `pendingMove: true`; the upsert that completes the conversion
       * carries the same id with `false`.
       *
       * `publicId` is required on the `@1.7` wire and absent below it, so the
       * key's presence says the frame stated it. The bot facts come from
       * `@1.9`, the description from `@1.10`, a thread's
       * `anchorRemovedAt` from `@1.11` and `lastReplyAt` from `@1.12`; on an
       * older stream they are absent. `lastReplyAt` only moves forward, so its
       * absence never withdraws a held value.
       * Whether this frame's minor could state `anchorRemovedAt` at all is the
       * callback's {@link ChatRecordsStreamCapability}: a row without the key
       * withdraws a held value only when it could have stated it.
       */
      readonly record: ChatRecordSummaryStreamV16 &
        Partial<
          Pick<
            ChatRecordSummaryStreamV112,
            | "publicId"
            | "appearance"
            | "threadOf"
            | "anchorMessageId"
            | "anchorAt"
            | "chatKind"
            | "oldHistory"
            | "description"
            | "anchorRemovedAt"
            | "lastReplyAt"
          >
        >;
    }
  | {
      readonly kind: "remove";
      readonly epicId: string;
      readonly chatId: string;
      readonly reason: ChatRecordRemovalReason;
    };

/**
 * What the frame a delta came from could state, from the minor the session
 * that parsed it had negotiated. Carried beside the delta because an absent
 * key means two different things: "not stated by an older line" and, on a line
 * that states it, "not known to be removed". Only the second may withdraw a
 * value the consumer holds, and only for the chat's own row from its own host;
 * nothing here may clear a confirmed value.
 */
export interface ChatRecordsStreamCapability {
  /** The frame's minor is `host.chatRecords.subscribe@1.11` or newer. */
  readonly statesAnchorRemoved: boolean;
}

export interface ChatRecordsStreamCallbacks {
  /**
   * A record delta, already parsed and narrowed. Frames name their epic
   * (the subscription is HOST-scoped, covering every epic that host has open
   * plus its own-row changes), so per-epic routing is the consumer's.
   *
   * `listRevision` is the LIST stamp the write that produced this delta left
   * behind. A second argument rather than a member of the delta, because it is
   * a fact about the ENVELOPE and not about the record: the delta is what the
   * record tables apply (across the runtime worker's command bridge, in the
   * GUI's case) and the stamp is what the polling client compares its own held
   * revision against. Folding it into the union would ship it to a consumer
   * that has no use for it and invite a reducer to treat a list-level counter
   * as a row fact - the same confusion `recordListRevisionSchema`'s own note
   * warns about.
   */
  readonly onDelta: (
    delta: ChatRecordDelta,
    listRevision: RecordListRevision,
    capability: ChatRecordsStreamCapability,
  ) => void;
  readonly onConnectionStatus: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ) => void;
}

export interface ChatRecordsStreamClientOptions {
  // `IHostStreamClient`, not the concrete `WsStreamClient`: this client only
  // calls `.subscribe()`, and every sibling stream client here takes the
  // interface so a remote host can supply its own transport.
  readonly wsStreamClient: IHostStreamClient<HostStreamRpcRegistry>;
  readonly callbacks: ChatRecordsStreamCallbacks;
}

type ParsedFrame =
  | {
      readonly success: true;
      readonly data:
        | HostChatRecordsSubscribeServerFrameV16
        | HostChatRecordsSubscribeServerFrameV17
        | HostChatRecordsSubscribeServerFrameV19
        | HostChatRecordsSubscribeServerFrameV110
        | HostChatRecordsSubscribeServerFrameV111
        | HostChatRecordsSubscribeServerFrameV112;
    }
  | { readonly success: false };

/**
 * The newest `host.chatRecords.subscribe` minor this client has a parse arm
 * for.
 *
 * Exported for ONE purpose: the test pins it against
 * `hostStreamRpcRegistry["host.chatRecords.subscribe"][1].latestMinor`, so
 * registering a minor without adding an arm here fails loudly. That pin is the
 * only thing that can catch it. Registering a minor is an edit in another
 * package, and `prepareStreamSubscribeRequest` declares `min(mine, theirs)` off
 * the registry with no reference to this file.
 */
export const CHAT_RECORDS_STREAM_PARSED_MINOR_CEILING = 12;

function parseNegotiatedFrame(
  negotiated: SchemaVersion | null,
  envelope: StreamFrameEnvelope,
): ParsedFrame {
  // A minor with no arm of its own is DROPPED rather than parsed with the
  // newest arm this build has: every schema here is a plain (non-strict)
  // object, so a newer frame parsed with an older arm SUCCEEDS with the new
  // minor's fields stripped - the failure mode that has no symptom. A drop has
  // one (the poll carries the table meanwhile, per this class's degrade
  // contract), and the pin on the constant above means a build whose protocol
  // and client moved together never reaches it.
  if (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor > CHAT_RECORDS_STREAM_PARSED_MINOR_CEILING
  ) {
    return { success: false };
  }
  // EXACT minors, never `>=`. An unsettled handshake (`null`) parses at
  // `@1.6`, the floor, which states no public id and no bot facts. `@1.9`
  // adds the bot facts to the chat row, `@1.10` the description, `@1.11`
  // a thread's `anchorRemovedAt` and `@1.12` `lastReplyAt`.
  if (negotiated !== null && negotiated.minor === 12) {
    return hostChatRecordsSubscribeServerFrameSchemaV112.safeParse(envelope);
  }
  if (negotiated !== null && negotiated.minor === 11) {
    return hostChatRecordsSubscribeServerFrameSchemaV111.safeParse(envelope);
  }
  if (negotiated !== null && negotiated.minor === 10) {
    return hostChatRecordsSubscribeServerFrameSchemaV110.safeParse(envelope);
  }
  if (negotiated !== null && negotiated.minor === 9) {
    return hostChatRecordsSubscribeServerFrameSchemaV19.safeParse(envelope);
  }
  if (
    negotiated !== null &&
    (negotiated.minor === 7 || negotiated.minor === 8)
  ) {
    return hostChatRecordsSubscribeServerFrameSchemaV17.safeParse(envelope);
  }
  return hostChatRecordsSubscribeServerFrameSchemaV16.safeParse(envelope);
}

/**
 * Typed client for `host.chatRecords.subscribe` - the record-change PUSH
 * stream that makes `epic.listChatRecords` fresh instead of merely eventual.
 *
 * ## What this owns, and what it deliberately does not
 *
 * It owns exactly one thing: turning wire envelopes into typed deltas. The
 * reconnect loop, its backoff, the ping/pong heartbeat and the per-method
 * version negotiation all live in the session `WsStreamClient.subscribe(...)`
 * hands back - the same arrangement `AgentActivityStreamClient` and
 * `WorktreeChangedStreamClient` have, and the reason none of them re-implements
 * a redial. The session re-declares this method on every reconnect, so a
 * consumer never re-subscribes by hand.
 *
 * ## Degrade is the CALLER's decision, not this class's
 *
 * A host that predates the method never advertises it and the client-wide
 * support flag resolves to `"unsupported"`. This class does not inspect that:
 * the honest place to gate is the mount, which simply does not construct the
 * client (`useStreamMethodSupport(...) === "unsupported"`), leaving the 20s
 * `epic.listChatRecords` poll as the record table's only refresh. That is the
 * whole degrade contract - latency, never missing rows - and folding it in here
 * would mean this object had a silent do-nothing mode that looked identical to
 * a healthy one.
 *
 * ## No resume, by contract
 *
 * The stream carries deltas only; `epic.listChatRecords` IS the snapshot and
 * the consumer already polls it. So a reconnect means "re-read the list, then
 * apply what arrives", and a delta missed while disconnected converges on the
 * next poll rather than on a replay no host retains a log to serve.
 */
export class ChatRecordsStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: ChatRecordsStreamCallbacks;
  private closed = false;

  constructor(options: ChatRecordsStreamClientOptions) {
    this.callbacks = options.callbacks;
    this.session = options.wsStreamClient.subscribe(
      "host.chatRecords.subscribe",
      {},
    );
    this.session.onServerFrame((envelope) => {
      this.handleServerFrame(envelope);
    });
    this.session.onStatusChange((status, reason) => {
      this.callbacks.onConnectionStatus(status, reason);
    });
  }

  /** Tears down the underlying session. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session.close();
  }

  private handleServerFrame(envelope: StreamFrameEnvelope): void {
    // Parsed against THE NEGOTIATED MINOR, never against a schema the
    // handshake did not agree on: a plain object schema strips the keys of a
    // newer minor without failing.
    const negotiated = this.session.getNegotiatedSchemaVersion();
    const parsed = parseNegotiatedFrame(negotiated, envelope);
    // A frame this build cannot parse is dropped rather than guessed at. The
    // removal-reason enum is CLOSED for exactly this reason: a widened reason
    // arrives as an unparseable frame, and the poll - which still sees the row
    // leave the host's list - is what keeps the table correct meanwhile.
    if (!parsed.success) return;
    const frame = parsed.data;
    const capability: ChatRecordsStreamCapability = {
      statesAnchorRemoved:
        negotiated !== null &&
        negotiated.major === 1 &&
        negotiated.minor >= CHAT_RECORDS_STREAM_ANCHOR_REMOVED_MINOR,
    };
    switch (frame.kind) {
      case "upsert": {
        this.callbacks.onDelta(
          {
            kind: "upsert",
            epicId: frame.epicId,
            record: frame.record,
          },
          frame.listRevision,
          capability,
        );
        return;
      }
      case "remove": {
        this.callbacks.onDelta(
          {
            kind: "remove",
            epicId: frame.epicId,
            chatId: frame.chatId,
            reason: frame.reason,
          },
          frame.listRevision,
          capability,
        );
        return;
      }
      case "pong": {
        // The transport owns the heartbeat: it sends the `ping` client frame
        // on its own interval and does the pong bookkeeping before this
        // handler ever runs.
        return;
      }
    }
  }
}
