import {
  hostChatRecordsSubscribeServerFrameSchemaV112,
  hostChatRecordsSubscribeServerFrameSchemaV113,
  hostChatRecordsSubscribeServerFrameSchemaV114,
  hostChatRecordsSubscribeServerFrameSchemaV115,
  hostChatRecordsSubscribeServerFrameSchemaV116,
  type ChatRecordRemovalReasonV112,
  type ChatRecordSummaryStreamV114,
  type ChatRecordSummaryStreamV116,
  type ChatRecordWatermark,
  type HostChatRecordsSubscribeServerFrameV114,
  type HostChatRecordsSubscribeServerFrameV115,
  type HostChatRecordsSubscribeServerFrameV116,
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
       * The parent kind comes from `@1.15`; on an older stream it is absent,
       * and an absent parent kind reads as `unconfirmed`. `evicted` comes from
       * `@1.16`; absent, the last list answer's value stands.
       */
      readonly record: ChatRecordSummaryStreamV114 &
        Partial<Pick<ChatRecordSummaryStreamV116, "parentKind" | "evicted">>;
    }
  | {
      readonly kind: "remove";
      readonly epicId: string;
      /** With `ownerUserId` and `originHostId`, the chat the removal ends. */
      readonly chatId: string;
      readonly ownerUserId: string;
      readonly originHostId: string;
      /** The watermark the removed chat was served under. */
      readonly ownerEpoch: ChatRecordWatermark;
      readonly reason: ChatRecordRemovalReasonV112;
    };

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
        | HostChatRecordsSubscribeServerFrameV114
        | HostChatRecordsSubscribeServerFrameV115
        | HostChatRecordsSubscribeServerFrameV116;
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
export const CHAT_RECORDS_STREAM_PARSED_MINOR_CEILING = 16;

function parseNegotiatedFrame(
  negotiated: SchemaVersion | null,
  envelope: StreamFrameEnvelope,
): ParsedFrame {
  // The minors this build applies, each by its own arm. Below `@1.12` a frame
  // names no chat's origin or watermark, so the table could not tell which
  // chat it ends or whether it is older than one already applied, and a host
  // that old gets the older-Traycer notice instead (`hostRunsOlderTraycer`).
  // `@1.12` is `@1.13` without `firstMessageAt`, which its rows leave absent:
  // read as written. `@1.14` is `@1.15` without `parentKind`, which reads as
  // `unconfirmed`. `@1.15` is `@1.16` without `evicted` and the stamp of the
  // list without agents. Above the ceiling, every schema here is a plain
  // (non-strict) object, so a newer frame parsed with an older arm would
  // SUCCEED with the new minor's fields stripped - the failure mode that has
  // no symptom. An unsettled handshake (`null`) states no minor at all. A drop
  // has a symptom (the poll carries the table meanwhile, per this class's
  // degrade contract), and the pin on the constant above means a build whose
  // protocol and client moved together never drops a frame of its own minor.
  if (negotiated === null || negotiated.major !== 1) {
    return { success: false };
  }
  if (negotiated.minor === CHAT_RECORDS_STREAM_PARSED_MINOR_CEILING) {
    return hostChatRecordsSubscribeServerFrameSchemaV116.safeParse(envelope);
  }
  if (negotiated.minor === 15) {
    return hostChatRecordsSubscribeServerFrameSchemaV115.safeParse(envelope);
  }
  if (negotiated.minor === 14) {
    return hostChatRecordsSubscribeServerFrameSchemaV114.safeParse(envelope);
  }
  if (negotiated.minor === 13) {
    return hostChatRecordsSubscribeServerFrameSchemaV113.safeParse(envelope);
  }
  if (negotiated.minor === 12) {
    return hostChatRecordsSubscribeServerFrameSchemaV112.safeParse(envelope);
  }
  return { success: false };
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
    switch (frame.kind) {
      case "upsert": {
        this.callbacks.onDelta(
          {
            kind: "upsert",
            epicId: frame.epicId,
            record: frame.record,
          },
          frame.listRevision,
        );
        return;
      }
      case "remove": {
        this.callbacks.onDelta(
          {
            kind: "remove",
            epicId: frame.epicId,
            chatId: frame.chatId,
            ownerUserId: frame.ownerUserId,
            originHostId: frame.originHostId,
            ownerEpoch: frame.ownerEpoch,
            reason: frame.reason,
          },
          frame.listRevision,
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
