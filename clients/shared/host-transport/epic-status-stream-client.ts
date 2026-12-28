/**
 * Typed wrapper over the control lane, `epic.status.subscribe@1.0`.
 *
 * ## `subscribe`, not `subscribeWithParamsProvider`
 *
 * This lane has NO resume cursor at `@1.0` and its open request is `{epicId}`
 * and nothing else, so there is nothing a params provider could re-read. The
 * cursor-less model is honest only because the snapshot is COMPLETE: every
 * non-`snapshot` frame kind has a current-state projection on the snapshot, so
 * a client that missed transitions while disconnected converges by reading the
 * next snapshot rather than by replaying them.
 *
 * `authorityEpoch` still rides every frame and is NOT a cursor - it is how the
 * client learns the host's replica was replaced, so it can reconcile this lane
 * against `epic.state.subscribe`, which re-seeds on the same event.
 *
 * ## `migrationFailed` does not close the lane
 *
 * The one lifecycle fact worth restating at the transport seam, because it is
 * the opposite of what a reader expects: a failed migration is emitted INSTEAD
 * of a fatal close, and the lane stays open holding failure as a stable
 * snapshot condition. `epic.retryMigration` reuses this very session, so a
 * consumer that tore the session down on `migrationFailed` would wire the
 * Retry button to a channel that no longer exists.
 */
import {
  epicStatusSubscribeServerFrameSchemaV13,
  epicStatusSubscribeServerFrameSchemaV16,
  epicStatusSubscribeServerFrameSchemaV17,
  EPIC_STATUS_ARTIFACT_READ_PAIR_MINOR,
  EPIC_STATUS_ARTIFACT_PAIR_MINOR,
  EPIC_STATUS_CHAT_MIGRATION_MINOR,
  EPIC_STATUS_DURABILITY_LEGS_MINOR,
  type EpicStatusSubscribeServerFrameV13,
  type EpicStatusSubscribeServerFrameV14,
  type EpicStatusSubscribeServerFrameV15,
  type EpicStatusSubscribeServerFrameV16,
  type EpicStatusSubscribeServerFrameV17,
} from "@traycer/protocol/host/epic/status-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IStreamClient } from "./i-stream-client";

export const EPIC_STATUS_SUBSCRIBE_METHOD = "epic.status.subscribe";

export type EpicStatusServerFrame =
  | EpicStatusSubscribeServerFrameV13
  | EpicStatusSubscribeServerFrameV14
  | EpicStatusSubscribeServerFrameV15
  | EpicStatusSubscribeServerFrameV16
  | EpicStatusSubscribeServerFrameV17;

export type EpicStatusSnapshotFrame = Extract<
  EpicStatusServerFrame,
  { readonly kind: "snapshot" }
>;

/**
 * Every non-`snapshot`, non-`pong` frame, as one union.
 *
 * A single `onTransition` callback rather than one callback per kind: the
 * consumer's decode is a `switch` on exactly this discriminant, and eight
 * callbacks would be eight places to forget a kind when the contract grows a
 * minor. The snapshot keeps its own callback because it is not a transition -
 * it is the complete restatement every cycle opens with, and conflating the
 * two is what makes a cursor-less lane lossy.
 */
export type EpicStatusTransitionFrame = Exclude<
  EpicStatusServerFrame,
  { readonly kind: "snapshot" } | { readonly kind: "pong" }
>;

export interface EpicStatusStreamCallbacks {
  /**
   * The atomic control-lane snapshot. Exactly one per subscribe cycle and the
   * FIRST frame of that cycle - plus one more each time the authority epoch
   * changes under a live subscription.
   */
  /**
   * `peerServesDurabilityLegs` states whether the NEGOTIATED minor carries the
   * durability legs, and it is passed per frame because it is the one fact an
   * absent leg cannot supply. `@1.0` shipped in cli-v1.3.0 without them, so a
   * missing `durability` from such a host means "this peer predates the datum",
   * while the same absence at `@1.1` is the wire's stated UNKNOWN. Rendering
   * one as the other is precisely the silence-read-as-reassurance the legs
   * exist to end, in whichever direction it is confused.
   */
  readonly onSnapshot: (
    frame: EpicStatusSnapshotFrame,
    peerServesDurabilityLegs: boolean,
  ) => void;
  readonly onTransition: (
    frame: EpicStatusTransitionFrame,
    peerServesDurabilityLegs: boolean,
  ) => void;
  readonly onConnectionStatus: StatusChangeHandler;
  readonly onPairSupport?: (servesPair: boolean) => void;
  readonly onHandshake?: (supports: (method: string) => boolean | null) => void;
}

export interface EpicStatusStreamClientOptions {
  readonly wsStreamClient: IStreamClient<HostStreamRpcRegistry>;
  readonly epicId: string;
  readonly callbacks: EpicStatusStreamCallbacks;
}

export class EpicStatusStreamClient {
  private readonly session: IStreamSession;
  private readonly callbacks: EpicStatusStreamCallbacks;
  private closed = false;

  constructor(options: EpicStatusStreamClientOptions) {
    this.callbacks = options.callbacks;
    this.session = options.wsStreamClient.subscribe(
      EPIC_STATUS_SUBSCRIBE_METHOD,
      { epicId: options.epicId },
    );
    this.session.onServerFrame((envelope, binaryPayload) => {
      this.handleServerFrame(envelope, binaryPayload);
    });
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
      if (status === "open")
        this.callbacks.onHandshake?.(
          (method) => this.session.getHandshakeMethodSupport?.(method) ?? null,
        );
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
      if (status === "open" && continuity !== "continued")
        this.callbacks.onPairSupport?.(this.peerServesArtifactPair());
    });
  }

  /**
   * Whether this session's negotiated minor carries the durability legs.
   *
   * Read per frame rather than latched at construction: the negotiated version
   * is not known until the stream's open handshake completes, which is after
   * this constructor returns.
   */
  private peerServesDurabilityLegs(): boolean {
    const negotiated = this.session.getNegotiatedSchemaVersion();
    if (negotiated === null || negotiated === undefined) return false;
    return (
      negotiated.major === 1 &&
      negotiated.minor >= EPIC_STATUS_DURABILITY_LEGS_MINOR
    );
  }

  private peerServesArtifactPair(): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    return (
      version?.major === 1 && version.minor >= EPIC_STATUS_ARTIFACT_PAIR_MINOR
    );
  }

  /**
   * Whether this session's negotiated minor carries the chat migration's
   * generation and frames. Known once the open handshake has completed, so
   * from the first frame on.
   */
  servesChatMigration(): boolean {
    const negotiated = this.session.getNegotiatedSchemaVersion();
    if (negotiated === null || negotiated === undefined) return false;
    return (
      negotiated.major === 1 &&
      negotiated.minor >= EPIC_STATUS_CHAT_MIGRATION_MINOR
    );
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
    // Text-only by contract, exactly as on the records lane.
    if (binaryPayload !== null) return;
    const version = this.session.getNegotiatedSchemaVersion();
    const frame =
      version?.major === 1 &&
      version.minor === EPIC_STATUS_ARTIFACT_READ_PAIR_MINOR
        ? parseArtifactReadStatusFrame(envelope)
        : parseEpicStatusFrame(envelope, this.peerServesArtifactPair());
    if (frame === null || frame.kind === "pong") return;
    const servesLegs = this.peerServesDurabilityLegs();
    if (frame.kind === "snapshot") {
      this.callbacks.onSnapshot(frame, servesLegs);
      return;
    }
    this.callbacks.onTransition(frame, servesLegs);
  }
}

/** The legacy superset preserves optional fields that an older parser strips. */
export function parseEpicStatusFrame(
  envelope: StreamFrameEnvelope,
  servesArtifactPair: boolean,
): EpicStatusServerFrame | null {
  const schema = servesArtifactPair
    ? epicStatusSubscribeServerFrameSchemaV16
    : epicStatusSubscribeServerFrameSchemaV13;
  const parsed = schema.safeParse(envelope);
  return parsed.success ? parsed.data : null;
}

function parseArtifactReadStatusFrame(
  envelope: StreamFrameEnvelope,
): EpicStatusServerFrame | null {
  const parsed = epicStatusSubscribeServerFrameSchemaV17.safeParse(envelope);
  return parsed.success ? parsed.data : null;
}
