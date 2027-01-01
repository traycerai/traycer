/**
 * Typed wrapper over the records lane, `epic.state.subscribe@1.0`.
 *
 * Same shape and same division of labour as every other stream wrapper here:
 * it opens one session, parses inbound envelopes against the contract's Zod
 * schema, and routes the narrowed frames to typed callbacks. The reconnect
 * loop, its backoff, the ping/pong heartbeat and per-method version
 * negotiation all live in the session `subscribeWithParamsProvider(...)` hands
 * back, so nothing here re-implements a redial.
 *
 * ## Why `subscribeWithParamsProvider` and not `subscribe`
 *
 * The resume cursor is worth something at exactly one moment - the re-declare
 * after a physical reconnect - and freezing params at construction would send
 * the cursor the client held when the tab opened. On the first subscribe that
 * is `null`, so every later reconnect would re-request a full snapshot: the
 * precise behaviour the cursor exists to remove, and the same reason
 * `EpicStreamClient` reads its seed offer through a provider.
 *
 * The provider must stay a pure synchronous read (the seam contract on
 * `IStreamClient.subscribeWithParamsProvider` and on `LaneAdapter.resumeOffer`
 * alike): it may report applied client state, but it must not create transport
 * or application state as a side effect.
 *
 * ## `resume` is always written, `null` included
 *
 * The open request types `resume` as REQUIRED and NULLABLE, so "start from the
 * beginning" and "I forgot to send a cursor" are different requests on the
 * wire. Omitting the key when there is nothing to offer would collapse them
 * back into one, so the key is always present and `null` is the offer.
 *
 * ## Text-only, enforced here
 *
 * Every frame on this lane declares `hasBinaryPayload: false`. A binary
 * payload arriving alongside one is a host bug or a crossed frame, and it is
 * dropped rather than merged - this lane exists because the monolith shipped a
 * whole-epic Y.Doc at open, and the one place a byte could sneak back in is a
 * consumer that ignores the marker.
 */
import {
  epicStateSubscribeServerFrameSchemaV10,
  epicStateSubscribeServerFrameSchemaV11,
  epicStateSubscribeServerFrameSchemaV12,
  epicStateSubscribeServerFrameSchemaV13,
  epicStateSubscribeServerFrameSchemaV14,
  epicStateSubscribeServerFrameSchemaV15,
  epicStateSubscribeServerFrameSchemaV16,
  epicStateSubscribeServerFrameSchemaV17,
  epicStateSubscribeServerFrameSchemaV18,
  epicStateSubscribeServerFrameSchemaV19,
  epicStateSubscribeServerFrameSchemaV110,
  epicStateSubscribeServerFrameSchemaV111,
  epicStateSubscribeServerFrameSchemaV20,
  epicStateSubscribeServerFrameSchemaV21,
  epicStateSubscribeServerFrameSchemaV22,
  epicStateSubscribeV10,
  epicStateSubscribeV20,
  epicStateSubscribeV21,
  type EpicStateLaneCursorV20,
  type EpicStateSubscribeServerFrameV21,
  type EpicStateSubscribeServerFrameV22,
} from "@traycer/protocol/host/epic/state-subscribe";
import type { EpicArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import type { EpicLaneCursor } from "@traycer/protocol/host/epic/lane-cursor";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IStreamClient, StreamParamsProvider } from "./i-stream-client";
import { STATE_STREAM_VERSION_UNAVAILABLE } from "@traycer/protocol/host-transport/remote/stream-codec";
import type { z } from "zod";

export const EPIC_STATE_SUBSCRIBE_METHOD = "epic.state.subscribe";
export type EpicStateResume = EpicLaneCursor | EpicStateLaneCursorV20;
export interface EpicStateTaskSelection {
  readonly pair: EpicArtifactPair;
  readonly authorityEpoch: string;
}
/** The pair a stream opened before the task's status asks for: the newest. */
export const EPIC_STATE_PAIR_AHEAD_OF_STATUS: EpicArtifactPair = "state2Read1";

const STATE_V2_FRAMES_BY_MINOR = [
  epicStateSubscribeServerFrameSchemaV20,
  epicStateSubscribeServerFrameSchemaV21,
  epicStateSubscribeServerFrameSchemaV22,
] as const;

const STATE_V1_FRAMES_BY_MINOR = [
  epicStateSubscribeServerFrameSchemaV10,
  epicStateSubscribeServerFrameSchemaV11,
  epicStateSubscribeServerFrameSchemaV12,
  epicStateSubscribeServerFrameSchemaV13,
  epicStateSubscribeServerFrameSchemaV14,
  epicStateSubscribeServerFrameSchemaV15,
  epicStateSubscribeServerFrameSchemaV16,
  epicStateSubscribeServerFrameSchemaV17,
  epicStateSubscribeServerFrameSchemaV18,
  epicStateSubscribeServerFrameSchemaV19,
  epicStateSubscribeServerFrameSchemaV110,
  epicStateSubscribeServerFrameSchemaV111,
] as const;

export type EpicStateServerFrame = z.infer<
  (typeof STATE_V1_FRAMES_BY_MINOR)[number]
>;

type StateServerFrame<Kind extends EpicStateServerFrame["kind"]> = Extract<
  EpicStateServerFrame,
  { readonly kind: Kind }
>;

export type EpicStateSnapshotFrame = StateServerFrame<"snapshot">;
export type EpicStateResumedFrame = StateServerFrame<"resumed">;
export type EpicStateDeltaFrame = StateServerFrame<"delta">;
export type EpicStateTrustChangedFrame = StateServerFrame<"trustChanged">;

export interface EpicStateStreamCallbacks {
  /**
   * One of the two possible LEAD frames, and also the frame a mid-stream
   * authority replacement arrives as. A consumer must treat it as a COMPLETE
   * REPLACEMENT of its row set rather than a merge - the host re-sends this
   * in-band whenever the replica is replaced under a live subscription.
   */
  readonly onSnapshot: (frame: EpicStateSnapshotFrame) => void;
  /**
   * The other lead frame: the offered cursor was accepted. No rows travel
   * here; the deltas above `position` follow.
   */
  readonly onResumed: (frame: EpicStateResumedFrame) => void;
  /** One commit, with every row and tombstone it touched. */
  readonly onDelta: (frame: EpicStateDeltaFrame) => void;
  /**
   * The seed-trust marker flipped, with no row having changed. Neither of the
   * other two frames can carry this: a delta envelope refuses to be empty, and
   * a snapshot would have to claim a `basis` that is not true.
   */
  readonly onTrustChanged: (frame: EpicStateTrustChangedFrame) => void;
  readonly onV2Frame?: (
    frame: EpicStateSubscribeServerFrameV21 | EpicStateSubscribeServerFrameV22,
  ) => void;
  readonly onNegotiatedMajor?: (major: number | null) => void;
  readonly onRedeclare?: () => void;
  readonly onConnectionStatus: StatusChangeHandler;
}

export interface EpicStateStreamClientOptions {
  readonly wsStreamClient: IStreamClient<HostStreamRpcRegistry>;
  readonly epicId: string;
  /**
   * The furthest point on this lane the client has already APPLIED, or `null`
   * for a cold open. Re-read immediately before every wire subscribe.
   */
  readonly resumeProvider: () => EpicStateResume | null;
  /** Without an epoch for a stream opened before the status named one. */
  readonly taskSelection?:
    | (Omit<EpicStateTaskSelection, "authorityEpoch"> & {
        readonly authorityEpoch: string | null;
      })
    | undefined;
  readonly callbacks: EpicStateStreamCallbacks;
}

/** Internal worker proxy sessions can distinguish re-declare from link status. */
export interface EpicStateDeclarationSession extends IStreamSession {
  onStateRedeclare(handler: () => void): void;
}

function reportsStateRedeclaration(
  session: IStreamSession,
): session is EpicStateDeclarationSession {
  return (
    "onStateRedeclare" in session &&
    typeof session.onStateRedeclare === "function"
  );
}

export class EpicStateStreamClient {
  private readonly session: IStreamSession | undefined;
  private readonly callbacks: EpicStateStreamCallbacks;
  private readonly requiredVersion:
    | { major: number; minor: number }
    | undefined;
  private closed = false;

  constructor(options: EpicStateStreamClientOptions) {
    this.callbacks = options.callbacks;
    const { epicId, taskSelection, wsStreamClient } = options;
    const required =
      taskSelection === undefined
        ? undefined
        : taskSelection.pair === "state1"
          ? epicStateSubscribeV10.schemaVersion
          : taskSelection.pair === "state2Read1"
            ? epicStateSubscribeV21.schemaVersion
            : epicStateSubscribeV20.schemaVersion;
    this.requiredVersion = required;
    const readParams: StreamParamsProvider<
      HostStreamRpcRegistry,
      typeof EPIC_STATE_SUBSCRIBE_METHOD
    > = (version) => {
      const resume = options.resumeProvider();
      if (
        taskSelection !== undefined &&
        resume?.authorityEpoch !== taskSelection.authorityEpoch
      )
        return { epicId, resume: null };
      if (resume !== null && "major" in resume) {
        return { epicId, resume: version?.major === 2 ? resume : null };
      }
      return { epicId, resume: version?.major === 1 ? resume : null };
    };
    const session =
      required === undefined
        ? wsStreamClient.subscribeWithParamsProvider(
            EPIC_STATE_SUBSCRIBE_METHOD,
            readParams,
          )
        : wsStreamClient.subscribeWithParamsProviderAtVersion?.(
            EPIC_STATE_SUBSCRIBE_METHOD,
            required,
            readParams,
          );
    this.session = session;
    if (session === undefined) {
      queueMicrotask(() => {
        if (this.closed) return;
        this.callbacks.onConnectionStatus(
          "closed",
          {
            kind: "fatalError",
            details: {
              code: STATE_STREAM_VERSION_UNAVAILABLE,
              reason:
                "The stream transport cannot declare the task's selected state line",
              incompatibleMethods: null,
              upgradeGuidance: null,
            },
            signInVerdict: null,
          },
          null,
          null,
        );
      });
      return;
    }
    if (reportsStateRedeclaration(session)) {
      session.onStateRedeclare(() => {
        if (!this.closed) this.callbacks.onRedeclare?.();
      });
    }
    session.onServerFrame((envelope, binaryPayload) => {
      this.handleServerFrame(envelope, binaryPayload);
    });
    session.onStatusChange((status, reason, retryCause, continuity) => {
      if (status === "open") {
        this.callbacks.onNegotiatedMajor?.(
          session.getNegotiatedSchemaVersion()?.major ?? null,
        );
      }
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
    });
  }

  /** Tears down the underlying session. Idempotent. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.session?.close();
  }

  private handleServerFrame(
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ): void {
    if (this.closed) return;
    // Text-only by contract; see the module doc.
    if (binaryPayload !== null) return;
    const version = this.session?.getNegotiatedSchemaVersion();
    if (
      this.requiredVersion !== undefined &&
      (version?.major !== this.requiredVersion.major ||
        version.minor < this.requiredVersion.minor)
    )
      return;
    if (version?.major === 2) {
      const schema = STATE_V2_FRAMES_BY_MINOR[version.minor];
      const parsed = schema?.safeParse(envelope);
      if (parsed?.success) this.callbacks.onV2Frame?.(parsed.data);
      return;
    }
    if (version?.major !== 1) return;
    // Only legacy parsing tries the newest schema first. Older schemas
    // can reject cancelled status or strip markdown metadata and anchors.
    const parsed =
      this.requiredVersion === undefined
        ? parseLegacyStateFrame(envelope)
        : STATE_V1_FRAMES_BY_MINOR[version.minor]?.safeParse(envelope);
    // A frame this build cannot parse is dropped rather than guessed at. The
    // snapshot `basis` enum is CLOSED for the same reason, so a widened basis
    // from a newer host arrives as an unparseable frame instead of as a
    // silently mis-handled cold open.
    if (!parsed?.success) return;
    const frame: EpicStateServerFrame = parsed.data;
    switch (frame.kind) {
      case "snapshot":
        this.callbacks.onSnapshot(frame);
        return;
      case "resumed":
        this.callbacks.onResumed(frame);
        return;
      case "delta":
        this.callbacks.onDelta(frame);
        return;
      case "trustChanged":
        this.callbacks.onTrustChanged(frame);
        return;
      case "pong":
        // The transport owns the heartbeat: it sends the `ping` client frame
        // on its own interval and does the pong bookkeeping before this
        // handler runs.
        return;
    }
  }
}

function parseLegacyStateFrame(envelope: StreamFrameEnvelope) {
  const latest = epicStateSubscribeServerFrameSchemaV111.safeParse(envelope);
  return latest.success
    ? latest
    : epicStateSubscribeServerFrameSchemaV11.safeParse(envelope);
}
