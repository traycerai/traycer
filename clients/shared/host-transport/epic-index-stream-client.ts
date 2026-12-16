/**
 * Typed wrapper over the artifact index lane, `epic.index.subscribe@1.0`.
 *
 * It opens one session, parses inbound envelopes against the contract's Zod
 * schema, routes the narrowed frames to one typed callback, and sends client
 * frames. The reconnect loop, its backoff, the heartbeat and version
 * negotiation live in the session `subscribeWithParamsProvider(...)` hands
 * back.
 *
 * Coverage (what the client watches and pins), generations and stale-frame
 * dropping are not decided here: the lane adapter
 * (`epic-lanes/epic-index-lane-adapter.ts`) owns them.
 *
 * ## The open request is re-read on every subscribe
 *
 * The read marks travel on the open request, and the marks the device holds
 * change while the lane is open (a read, a "mark all as read"). Freezing them
 * at construction would hand a reconnect the marks of the moment the task
 * opened, so the provider is read immediately before every wire subscribe. It
 * must stay a pure synchronous read.
 *
 * ## Text-only, enforced here
 *
 * Every frame on this lane declares `hasBinaryPayload: false`; a binary
 * payload beside one is dropped rather than merged.
 */
import {
  epicIndexSubscribeServerFrameSchemaV10,
  type EpicIndexReadMarks,
  type EpicIndexSubscribeClientFrameV10,
  type EpicIndexSubscribeServerFrameV10,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IStreamClient } from "./i-stream-client";

export const EPIC_INDEX_SUBSCRIBE_METHOD = "epic.index.subscribe";

/** A parsed server frame; the heartbeat's `pong` never reaches a consumer. */
export type EpicIndexServerFrame = Exclude<
  EpicIndexSubscribeServerFrameV10,
  { readonly kind: "pong" }
>;

/** A client frame as the lane adapter builds it; the text marker is added here. */
export type EpicIndexClientFrame = DistributiveOmit<
  EpicIndexSubscribeClientFrameV10,
  "hasBinaryPayload"
>;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export interface EpicIndexStreamCallbacks {
  readonly onFrame: (frame: EpicIndexServerFrame) => void;
  readonly onConnectionStatus: StatusChangeHandler;
}

export interface EpicIndexStreamClientOptions {
  readonly wsStreamClient: IStreamClient<HostStreamRpcRegistry>;
  readonly epicId: string;
  /**
   * The device's read marks for this task, or `null` when it holds none.
   * Re-read immediately before every wire subscribe.
   */
  readonly readMarksProvider: () => EpicIndexReadMarks | null;
  readonly callbacks: EpicIndexStreamCallbacks;
}

export class EpicIndexStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: EpicIndexStreamCallbacks;
  private closed = false;

  constructor(options: EpicIndexStreamClientOptions) {
    this.callbacks = options.callbacks;
    this.session = options.wsStreamClient.subscribeWithParamsProvider(
      EPIC_INDEX_SUBSCRIBE_METHOD,
      () => ({
        epicId: options.epicId,
        readMarks: options.readMarksProvider(),
      }),
    );
    this.session.onServerFrame((envelope, binaryPayload) => {
      this.handleServerFrame(envelope, binaryPayload);
    });
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
      if (this.closed) return;
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
    });
  }

  /**
   * Sends one client frame. A frame sent while the session is reconnecting is
   * dropped by the transport; the adapter re-declares its coverage when the
   * session opens again.
   */
  send(frame: EpicIndexClientFrame): void {
    if (this.closed) return;
    const envelope: StreamFrameEnvelope = { ...frame, hasBinaryPayload: false };
    this.session.sendClientFrame(envelope, null);
  }

  /** Drops the socket and subscribes again through the session's backoff. */
  requestReconnect(): void {
    if (this.closed) return;
    this.session.requestReconnect();
  }

  /** Tears down the underlying session. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session.close();
  }

  private handleServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    if (this.closed) return;
    if (binaryPayload !== null) return;
    const parsed = epicIndexSubscribeServerFrameSchemaV10.safeParse(envelope);
    // A frame this build cannot parse is dropped rather than guessed at.
    if (!parsed.success) return;
    const frame = parsed.data;
    // The transport owns the heartbeat.
    if (frame.kind === "pong") return;
    this.callbacks.onFrame(frame);
  }
}
