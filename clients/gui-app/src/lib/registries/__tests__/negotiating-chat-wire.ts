import {
  FakeStreamClient,
  type FakeStreamSession,
} from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { canonicalForMethodVersionLine } from "@traycer/protocol/framework/compat-helpers";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  notifySubscribeWritten,
  type SubscribeWriteObserver,
  prepareStreamSubscribeRequest,
  selectStreamSubscribeVersion,
} from "@traycer/protocol/host-transport/remote/stream-codec";

/**
 * A transport that puts `chat.subscribe` on its wire as the real one does: the
 * params provider is told the line the peer negotiates, and the payload goes
 * through that line's own open-request schema. A subscribe pinned to a minor
 * the peer's line is below is refused: the session closes fatally
 * `INCOMPATIBLE` and no payload is sent.
 */
export class NegotiatingChatClient extends FakeStreamClient {
  private readonly hostId: string;
  private readonly peerMinor: () => number;
  private readonly opened: WireOpen[];

  /** `peerMinor` is read at each open: a peer can come back on another line. */
  constructor(hostId: string, peerMinor: () => number, opened: WireOpen[]) {
    // Each session is opened by hand: a refused one never sends its request.
    super(false);
    this.hostId = hostId;
    this.peerMinor = peerMinor;
    this.opened = opened;
  }

  override subscribeWithParamsProvider(
    method: string,
    paramsProvider: (onWireVersion: SchemaVersion | null) => unknown,
  ): FakeStreamSession {
    return this.open(method, null, paramsProvider);
  }

  override subscribeWithParamsProviderAtVersion(
    method: string,
    schemaVersion: SchemaVersion,
    paramsProvider: (onWireVersion: SchemaVersion | null) => unknown,
  ): FakeStreamSession {
    return this.open(method, schemaVersion, paramsProvider);
  }

  private open(
    method: string,
    pinnedTo: SchemaVersion | null,
    paramsProvider: ((onWireVersion: SchemaVersion | null) => unknown) & {
      onSubscribeWritten?: SubscribeWriteObserver | undefined;
    },
  ): FakeStreamSession {
    const peer: SchemaVersion = { major: 1, minor: this.peerMinor() };
    if (pinnedTo !== null && peer.minor < pinnedTo.minor) {
      const refused = this.subscribe(method, null);
      // The session does not replay a close it emitted before a handler was
      // attached, so the refusal is delivered the moment the registry attaches
      // its own.
      const attachStatusHandler = refused.onStatusChange.bind(refused);
      let delivered = false;
      refused.onStatusChange = (handler) => {
        attachStatusHandler(handler);
        if (delivered) return;
        delivered = true;
        refused.emitFatalWithCode("INCOMPATIBLE", "the peer is below the pin");
      };
      this.opened.push({
        hostId: this.hostId,
        pinned: true,
        requested: pinnedTo,
        refused: true,
        version: null,
        params: null,
        session: refused,
        reopen: null,
      });
      return refused;
    }
    const canonical = canonicalForMethodVersionLine(
      hostStreamRpcRegistry["chat.subscribe"],
      "chat.subscribe",
    );
    const prepare = (version: SchemaVersion) =>
      prepareStreamSubscribeRequest(
        hostStreamRpcRegistry,
        method,
        canonical,
        version,
        paramsProvider(selectStreamSubscribeVersion(canonical, version)),
      );
    const first = prepare(peer);
    const session = this.subscribe(method, first.onWirePayload);
    session.emitStatus("open");
    const record = (prepared: typeof first): void => {
      session.negotiatedSchemaVersion = prepared.onWireVersion;
      this.opened.push({
        hostId: this.hostId,
        pinned: pinnedTo !== null,
        requested: pinnedTo,
        refused: false,
        version: prepared.onWireVersion,
        params: prepared.onWirePayload,
        session,
        reopen: () => {
          session.emitStatus("reconnecting");
          record(prepare({ major: 1, minor: this.peerMinor() }));
        },
      });
      notifySubscribeWritten(paramsProvider.onSubscribeWritten, "legacy");
    };
    record(first);
    return session;
  }
}

export interface WireOpen {
  readonly hostId: string;
  /** Whether the open was pinned to the expectation's minor. */
  readonly pinned: boolean;
  /** The `SchemaVersion` the open asked for; `null` for an unpinned open. */
  readonly requested: SchemaVersion | null;
  /** Whether the peer's line was below the pin, which closes the session. */
  readonly refused: boolean;
  readonly version: SchemaVersion | null;
  readonly params: unknown;
  readonly session: FakeStreamSession;
  readonly reopen: (() => void) | null;
}
