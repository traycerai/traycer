/**
 * Typed wrapper over the doc lane, `artifact.subscribe@1` - one artifact
 * body, bidirectionally synced, opened per open tile and closed with it.
 *
 * The only lane that carries binary payloads. Three server frames arrive with
 * bytes (`doc`, `docUpdate`, `awareness`) and three without (`docAck`,
 * `unavailable`, and `@1.1`'s `bodySync`); the contract declares which per
 * frame, and a payload that contradicts the declaration is dropped rather than
 * reinterpreted.
 *
 * Parse with the negotiated minor so a field outside that minor has no effect
 * on the document. `@1.3` adds `readOnly` to the `doc` frame.
 *
 * ## The attach is bound to ONE authority epoch, for life
 *
 * `authorityEpoch` is a required, non-null OPEN REQUEST field and it is
 * captured at construction rather than re-read per subscribe. That is the
 * contract, not an optimisation: an attach names the epic replica generation it
 * was made under, and an attach whose epoch the host is no longer serving is
 * refused with a terminal `unavailable / staleAuthorityEpoch`. Re-reading the
 * epoch on reconnect would silently convert that refusal into a successful
 * attach against a different replica - which is the history splice the epoch
 * exists to prevent. A new epoch means a NEW client, not a re-parameterised one.
 *
 * The seed offer IS re-read per subscribe, because it is the one thing whose
 * value changes with what this client has applied: a reattach that offers the
 * body it already holds is answered with a delta instead of the whole document.
 *
 * ## `seedOffer` is omitted, never sent as `undefined`
 *
 * The field is `.optional()` and never `.default()`, and absence is the wire
 * encoding of "no offer". Writing the key with an undefined value would
 * materialise a param the caller never wrote and split a subscription cache
 * between the params passed and the params parsed, for what is logically one
 * attach.
 */
import {
  ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR,
  ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR,
  ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR,
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV11,
  artifactSubscribeServerFrameSchemaV12,
  artifactSubscribeServerFrameSchemaV13,
  artifactSubscribeServerFrameSchemaV14,
  artifactSubscribeServerFrameSchemaV15,
  artifactSubscribeServerFrameSchemaV17,
  artifactSubscribeServerFrameSchemaV18,
  artifactSubscribeServerFrameSchemaV19,
  artifactSubscribeServerFrameSchemaV110,
  type ArtifactPlacing,
  type ArtifactSubscribeClientFrameV10,
  type ArtifactSubscribeClientFrameV16,
  type ArtifactSubscribeClientFrameV18,
  type ArtifactSubscribeSeedOffer,
  type ArtifactSubscribeServerFrameV18,
  type ArtifactSubscribeServerFrameV110,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamFrameEnvelope,
} from "./i-stream-session";
import type { IStreamClient } from "./i-stream-client";

export const ARTIFACT_SUBSCRIBE_METHOD = "artifact.subscribe";

const ARTIFACT_SERVER_FRAME_SCHEMAS = [
  artifactSubscribeServerFrameSchemaV10,
  artifactSubscribeServerFrameSchemaV11,
  artifactSubscribeServerFrameSchemaV12,
  artifactSubscribeServerFrameSchemaV13,
  artifactSubscribeServerFrameSchemaV14,
  artifactSubscribeServerFrameSchemaV15,
  // `@1.6` added a client frame only.
  artifactSubscribeServerFrameSchemaV15,
  artifactSubscribeServerFrameSchemaV17,
  artifactSubscribeServerFrameSchemaV18,
  artifactSubscribeServerFrameSchemaV19,
  artifactSubscribeServerFrameSchemaV110,
];

type ArtifactServerFrame<Kind extends ArtifactSubscribeServerFrameV18["kind"]> =
  Extract<ArtifactSubscribeServerFrameV18, { readonly kind: Kind }>;

export type ArtifactDocFrame = ArtifactServerFrame<"doc"> & {
  /**
   * The minor this stream had agreed on when the seed arrived. Not on the
   * wire: below `@1.2` a server serves a document from its old room, whatever
   * the document's body has become since, and the seed itself cannot say so.
   */
  readonly servedMinor?: number;
};
export type ArtifactDocUpdateFrame = ArtifactServerFrame<"docUpdate">;
export type ArtifactDocAckFrame = ArtifactServerFrame<"docAck">;
export type ArtifactAwarenessFrame = ArtifactServerFrame<"awareness">;
export type ArtifactUnavailableFrame = ArtifactServerFrame<"unavailable">;
export type ArtifactBodySyncFrame = ArtifactServerFrame<"bodySync">;
export type ArtifactSessionRecordsFrame = Extract<
  ArtifactSubscribeServerFrameV110,
  { readonly kind: "sessionRecords" }
>;
export type ArtifactPlacedRefusedFrame = ArtifactServerFrame<"placedRefused">;

export interface ArtifactStreamCallbacks {
  /**
   * The body seed. `frame.seededFromOffer === true` means `bytes` is a DELTA
   * against the offer this client sent and MUST be merged into the very
   * replica that produced that offer; absence means a full, self-sufficient
   * seed. Both apply through the same CRDT merge, so the distinction forbids
   * the swap-in-a-fresh-doc path rather than selecting an apply function.
   */
  readonly onDoc: (frame: ArtifactDocFrame, bytes: Uint8Array) => void;
  readonly onDocUpdate: (
    frame: ArtifactDocUpdateFrame,
    bytes: Uint8Array,
  ) => void;
  /** Coverage for updates this client pushed. Carries no bytes. */
  readonly onDocAck: (frame: ArtifactDocAckFrame) => void;
  readonly onAwareness: (
    frame: ArtifactAwarenessFrame,
    bytes: Uint8Array,
  ) => void;
  readonly onUnavailable: (frame: ArtifactUnavailableFrame) => void;
  /**
   * Where the served body stands against the cloud (`@1.1`). Describes the
   * body the latest `onDoc` seeded, and is forgotten with it: a consumer
   * clears it on every `onDoc` and `onUnavailable`, and the host re-sends it
   * after the next `doc`. Never delivered by a host on `@1.0`.
   */
  readonly onBodySync: (frame: ArtifactBodySyncFrame) => void;
  /** The answer to a `needSessionRecords` this client sent. */
  readonly onSessionRecords: (frame: ArtifactSessionRecordsFrame) => void;
  /**
   * The host took in nothing of a placing this client sent, nor of anything
   * sent after it, and takes in nothing more on this subscription.
   */
  readonly onPlacedRefused: (frame: ArtifactPlacedRefusedFrame) => void;
  readonly onConnectionStatus: StatusChangeHandler;
}

export interface ArtifactStreamClientOptions {
  readonly wsStreamClient: IStreamClient<HostStreamRpcRegistry>;
  readonly epicId: string;
  readonly artifactId: string;
  /** The epic replica generation this attach is made under. Fixed for life. */
  readonly authorityEpoch: string;
  /**
   * The body state this client already holds, re-read immediately before every
   * wire subscribe including the re-declare after a reconnect. Pure and
   * synchronous by contract.
   */
  readonly seedOfferProvider: () => ArtifactSubscribeSeedOffer | null;
  readonly callbacks: ArtifactStreamCallbacks;
}

/** A proxy must check the opening and deadline once more at the socket. */
export interface ArtifactWriteSession extends IStreamSession {
  sendPlacedFrame?(
    envelope: StreamFrameEnvelope,
    bytes: Uint8Array,
    expires: number,
  ): void;
}

export class ArtifactStreamClient {
  private readonly session: ArtifactWriteSession;
  private readonly artifactId: string;
  private readonly callbacks: ArtifactStreamCallbacks;
  private closed = false;
  private streamOpen = false;
  private writableDocGuid: string | null = null;

  constructor(options: ArtifactStreamClientOptions) {
    this.artifactId = options.artifactId;
    this.callbacks = options.callbacks;
    this.session = options.wsStreamClient.subscribeWithParamsProvider(
      ARTIFACT_SUBSCRIBE_METHOD,
      () => {
        const seedOffer = options.seedOfferProvider();
        // A tile's open is unguarded. The key is sent anyway: from `@1.7` it
        // is required, and a peer below that drops it.
        const base = {
          epicId: options.epicId,
          artifactId: options.artifactId,
          authorityEpoch: options.authorityEpoch,
          identityGuard: null,
        };
        return seedOffer === null ? base : { ...base, seedOffer };
      },
    );
    this.session.onServerFrame((envelope, binaryPayload) => {
      this.handleServerFrame(envelope, binaryPayload);
    });
    this.session.onStatusChange((status, reason, retryCause, continuity) => {
      this.streamOpen = status === "open";
      if (!this.streamOpen && continuity !== "held") {
        this.writableDocGuid = null;
      }
      this.callbacks.onConnectionStatus(status, reason, retryCause, continuity);
    });
  }

  /**
   * Pushes a local body edit. `docGuid` is the generation guard on the WRITE
   * path: a host that has reseeded this body drops an update naming the old
   * guid rather than merging it, so a stale replica cannot resurrect content a
   * reseed deliberately replaced.
   *
   * `placed`: what the edit placed again of earlier documents, or null. A host
   * that does not know the field reads the edit without it.
   */
  applyUpdate(
    docGuid: string,
    updateBytes: Uint8Array,
    placed: ArtifactPlacing | null,
    expires: number | null,
  ): void | false {
    if (this.closed) return false;
    const version = this.session.getNegotiatedSchemaVersion();
    const states =
      placed !== null &&
      version?.major === 1 &&
      version.minor >= ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR;
    if (
      expires !== null &&
      (!states || !this.streamOpen || this.writableDocGuid !== docGuid)
    )
      return false;
    const frame: ArtifactSubscribeClientFrameV18 = {
      kind: "applyUpdate",
      artifactId: this.artifactId,
      docGuid,
      ...(states ? { placed } : {}),
      hasBinaryPayload: true,
    };
    if (expires !== null && this.session.sendPlacedFrame)
      this.session.sendPlacedFrame(frame, updateBytes, expires);
    else this.session.sendClientFrame(frame, updateBytes);
  }

  /** States a read need on the current writable subscription. */
  needPublishedSeq(docGuid: string, minPublishedSeq: number): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    if (
      this.closed ||
      !this.streamOpen ||
      this.writableDocGuid !== docGuid ||
      !Number.isSafeInteger(minPublishedSeq) ||
      minPublishedSeq <= 0 ||
      version?.major !== 1 ||
      version.minor < ARTIFACT_SUBSCRIBE_MIN_PUBLISHED_SEQ_MINOR
    ) {
      return false;
    }
    const frame: ArtifactSubscribeClientFrameV16 = {
      kind: "needPublishedSeq",
      artifactId: this.artifactId,
      docGuid,
      minPublishedSeq,
      hasBinaryPayload: false,
    };
    this.session.sendClientFrame(frame, null);
    return true;
  }

  /**
   * Asks what saved revisions hold of the documents in `sessions`. False when
   * this connection cannot be asked, so no answer comes. A host that does not
   * know `heldSince` is asked without it.
   */
  needSessionRecords(
    docGuid: string,
    requestId: string,
    sessions: readonly string[],
    heldSince: number | undefined,
  ): boolean {
    const version = this.session.getNegotiatedSchemaVersion();
    if (
      this.closed ||
      !this.streamOpen ||
      version?.major !== 1 ||
      version.minor < ARTIFACT_SUBSCRIBE_SESSION_RECORDS_MINOR
    )
      return false;
    const states =
      heldSince !== undefined &&
      version.minor >= ARTIFACT_SUBSCRIBE_PLACED_EDITS_MINOR;
    const frame: ArtifactSubscribeClientFrameV18 = {
      kind: "needSessionRecords",
      artifactId: this.artifactId,
      docGuid,
      requestId,
      sessions: [...sessions],
      ...(states ? { heldSince } : {}),
      hasBinaryPayload: false,
    };
    this.session.sendClientFrame(frame, null);
    return true;
  }

  /** Presence for this body. Ephemeral: loss is correct, replay is wrong. */
  awareness(awarenessBytes: Uint8Array): void {
    if (this.closed) return;
    const frame: ArtifactSubscribeClientFrameV10 = {
      kind: "awareness",
      artifactId: this.artifactId,
      hasBinaryPayload: true,
    };
    this.session.sendClientFrame(frame, awarenessBytes);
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
    const version = this.session.getNegotiatedSchemaVersion();
    const schema =
      (version === null
        ? undefined
        : ARTIFACT_SERVER_FRAME_SCHEMAS[version.minor]) ??
      artifactSubscribeServerFrameSchemaV110;
    const parsed = schema.safeParse(envelope);
    if (!parsed.success) return;
    const frame: ArtifactSubscribeServerFrameV110 = parsed.data;
    // The address invariant the contract STATES but cannot enforce: every
    // non-`pong` frame names the artifact it belongs to, and it must be this
    // stream's. Bodies share one multiplexed connection with every other open
    // tile's lane, and the adapter above relabels each frame with its own
    // captured id rather than the wire's - so a misrouted `doc` would install
    // another artifact's bytes into this replica, and a stray `docAck` would
    // retire coverage this body never sent. Both are silent corruptions of a
    // document, which is why this is a drop and not a relabel: the schema
    // calls a mismatch a host bug, "not a routing instruction", so the one
    // thing the client must not do is honour it as an address.
    if (frame.kind !== "pong" && frame.artifactId !== this.artifactId) return;
    switch (frame.kind) {
      case "doc": {
        // A binary-declaring frame that arrived without its payload is a
        // crossed or truncated pair, not an empty document. Installing a
        // zero-byte "seed" over a live replica is unrecoverable, so the frame
        // is dropped and the host's next emission is what recovers it.
        if (binaryPayload === null) return;
        this.writableDocGuid = frame.readOnly === true ? null : frame.docGuid;
        this.callbacks.onDoc(
          version === null ? frame : { ...frame, servedMinor: version.minor },
          binaryPayload,
        );
        return;
      }
      case "docUpdate": {
        if (binaryPayload === null) return;
        this.callbacks.onDocUpdate(frame, binaryPayload);
        return;
      }
      case "awareness": {
        if (binaryPayload === null) return;
        this.callbacks.onAwareness(frame, binaryPayload);
        return;
      }
      case "docAck": {
        if (binaryPayload !== null) return;
        this.callbacks.onDocAck(frame);
        return;
      }
      case "unavailable": {
        if (binaryPayload !== null) return;
        if (frame.code === "identityChanged") return;
        this.writableDocGuid = null;
        this.callbacks.onUnavailable({ ...frame, code: frame.code });
        return;
      }
      case "bodySync": {
        if (binaryPayload !== null) return;
        this.callbacks.onBodySync(frame);
        return;
      }
      case "sessionRecords": {
        if (binaryPayload !== null) return;
        this.callbacks.onSessionRecords(frame);
        return;
      }
      case "placedRefused": {
        if (binaryPayload !== null) return;
        this.writableDocGuid = null;
        this.callbacks.onPlacedRefused(frame);
        return;
      }
      case "pong":
        return;
    }
  }
}
