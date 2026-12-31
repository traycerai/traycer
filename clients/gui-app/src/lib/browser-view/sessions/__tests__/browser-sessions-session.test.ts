import { describe, expect, it } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamContinuity,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  BrowserSessionsLifecycle,
  BrowserSessionsStreamKey,
  BrowserViewNativeTabCapability,
} from "@traycer-clients/shared/platform/browser-view";
import type { BrowserSessionsUxServerFrame } from "@traycer/protocol/host/browser/contracts";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import {
  openBrowserSessionsSession,
  type BrowserSessionsStatus,
} from "@/lib/browser-view/sessions/browser-sessions-session";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE } from "@traycer-clients/shared/platform/browser-view";
import { epicScope } from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";

const KEY: BrowserSessionsStreamKey = {
  scope: epicScope("epic-1"),
  hostId: "host-1",
  identityKey: "local\u0000host-1\u0000user-1",
};

function recordingCallbacks(): {
  readonly statuses: Array<{
    readonly lifecycle: BrowserSessionsLifecycle;
    readonly errorMessage: string | null;
    readonly continuity: StreamContinuity;
    readonly remoteDesktopPlacementPending: boolean;
  }>;
  readonly frames: BrowserSessionsUxServerFrame[];
  readonly bound: BrowserViewNativeTabCapability[];
  readonly released: BrowserViewNativeTabCapability[];
  readonly callbacks: {
    readonly onStatus: (status: BrowserSessionsStatus) => void;
    readonly onFrame: (frame: BrowserSessionsUxServerFrame) => void;
    readonly onTabBound: (capability: BrowserViewNativeTabCapability) => void;
    readonly onTabReleased: (
      capability: BrowserViewNativeTabCapability,
    ) => void;
    readonly onPlaceFreed: () => void;
  };
  readonly placesFreed: { count: number };
} {
  const statuses: Array<{
    lifecycle: BrowserSessionsLifecycle;
    errorMessage: string | null;
    continuity: StreamContinuity;
    remoteDesktopPlacementPending: boolean;
  }> = [];
  const frames: BrowserSessionsUxServerFrame[] = [];
  const bound: BrowserViewNativeTabCapability[] = [];
  const released: BrowserViewNativeTabCapability[] = [];
  const placesFreed = { count: 0 };
  return {
    placesFreed,
    statuses,
    frames,
    bound,
    released,
    callbacks: {
      onStatus: (status) => {
        statuses.push({
          lifecycle: status.lifecycle,
          errorMessage: status.errorMessage,
          continuity: status.continuity,
          remoteDesktopPlacementPending: status.remoteDesktopPlacementPending,
        });
      },
      onFrame: (frame) => {
        frames.push(frame);
      },
      onTabBound: (capability) => {
        bound.push(capability);
      },
      onTabReleased: (capability) => {
        released.push(capability);
      },
      onPlaceFreed: () => {
        placesFreed.count += 1;
      },
    },
  };
}

const SNAPSHOT_FRAME: BrowserSessionsUxServerFrame = {
  kind: "snapshot",
  hasBinaryPayload: false,
  sessions: [],
};

describe("openBrowserSessionsSession on a desktop shell (browserView present)", () => {
  it("opens through IPC and relays only UX frames the bridge forwards", () => {
    const bridge = new FakeBrowserViewBridge({});
    const { statuses, frames, callbacks } = recordingCallbacks();
    const session = openBrowserSessionsSession({
      key: KEY,
      userId: "user-1",
      browserView: bridge,
      isOwnHost: true,
      openTransport: () => {
        throw new Error("the IPC path must never open its own transport");
      },
      callbacks,
    });

    // The key and nothing else: main reads the signed-in user itself, so a
    // renderer cannot name one (H10 ruling 1).
    expect(bridge.openSessionsStreamCalls).toEqual([KEY]);

    // A frame on some OTHER stream's key must not reach this session.
    bridge.emitSessionsStreamEvent({
      key: { ...KEY, scope: epicScope("other-epic") },
      event: {
        kind: "status",
        lifecycle: "live",
        errorMessage: null,
        continuity: null,
        remoteDesktopPlacementPending: false,
        supportsReopenTabHere: false,
      },
    });
    expect(statuses).toEqual([]);

    bridge.emitSessionsStreamEvent({
      key: KEY,
      event: {
        kind: "status",
        lifecycle: "live",
        errorMessage: null,
        continuity: null,
        remoteDesktopPlacementPending: true,
        supportsReopenTabHere: false,
      },
    });
    bridge.emitSessionsStreamEvent({
      key: KEY,
      event: { kind: "frame", frame: SNAPSHOT_FRAME },
    });
    expect(statuses).toEqual([
      {
        lifecycle: "live",
        errorMessage: null,
        continuity: null,
        remoteDesktopPlacementPending: true,
      },
    ]);
    expect(frames).toEqual([SNAPSHOT_FRAME]);

    session.send({
      kind: "closeTab",
      hasBinaryPayload: false,
      requestId: "req-1",
      sessionId: "sess-1",
      tabId: "tab-1",
    });
    expect(bridge.sendSessionsFrameCalls).toEqual([
      {
        key: KEY,
        frame: {
          kind: "closeTab",
          hasBinaryPayload: false,
          requestId: "req-1",
          sessionId: "sess-1",
          tabId: "tab-1",
        },
      },
    ]);

    session.close();
    expect(bridge.closeSessionsStreamCalls).toEqual([KEY]);

    // Disposed: an event that arrives after close must not be delivered.
    bridge.emitSessionsStreamEvent({
      key: KEY,
      event: { kind: "frame", frame: SNAPSHOT_FRAME },
    });
    expect(frames).toEqual([SNAPSHOT_FRAME]);
  });

  it("relays the continuity a status event carries, held and continued included", () => {
    const bridge = new FakeBrowserViewBridge({});
    const { statuses, callbacks } = recordingCallbacks();
    openBrowserSessionsSession({
      key: KEY,
      userId: "user-1",
      browserView: bridge,
      isOwnHost: true,
      openTransport: () => {
        throw new Error("unused on the IPC path");
      },
      callbacks,
    });

    bridge.emitSessionsStreamEvent({
      key: KEY,
      event: {
        kind: "status",
        lifecycle: "reconnecting",
        errorMessage: null,
        continuity: "held",
        remoteDesktopPlacementPending: false,
        supportsReopenTabHere: false,
      },
    });
    bridge.emitSessionsStreamEvent({
      key: KEY,
      event: {
        kind: "status",
        lifecycle: "live",
        errorMessage: null,
        continuity: "continued",
        remoteDesktopPlacementPending: false,
        supportsReopenTabHere: false,
      },
    });

    expect(statuses).toEqual([
      {
        lifecycle: "reconnecting",
        errorMessage: null,
        continuity: "held",
        remoteDesktopPlacementPending: false,
      },
      {
        lifecycle: "live",
        errorMessage: null,
        continuity: "continued",
        remoteDesktopPlacementPending: false,
      },
    ]);
  });

  it("relays tabBound and tabReleased by identity only", () => {
    const bridge = new FakeBrowserViewBridge({});
    const { bound, released, callbacks } = recordingCallbacks();
    openBrowserSessionsSession({
      key: KEY,
      userId: "user-1",
      browserView: bridge,
      isOwnHost: true,
      openTransport: () => {
        throw new Error("unused on the IPC path");
      },
      callbacks,
    });

    const capability: BrowserViewNativeTabCapability = {
      hostId: "host-1",
      sessionId: "sess-1",
      tabId: "tab-1",
      registrationId: "native:tab-1",
    };
    bridge.emitSessionsStreamEvent({
      key: KEY,
      event: { kind: "tabBound", capability },
    });
    bridge.emitSessionsStreamEvent({
      key: KEY,
      event: { kind: "tabReleased", capability },
    });
    expect(bound).toEqual([capability]);
    expect(released).toEqual([capability]);
  });
});

/** A minimal, fully-typed, drivable fake for the direct (no-bridge) path. */
function fakeHostStreamClient(): {
  readonly client: IHostStreamClient<HostStreamRpcRegistry>;
  readonly emit: (
    envelope: StreamFrameEnvelope,
    binaryPayload: Uint8Array | null,
  ) => void;
  readonly emitStatus: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
    continuity: StreamContinuity,
  ) => void;
  closed: boolean;
} {
  let onServerFrame:
    | ((
        envelope: StreamFrameEnvelope,
        binaryPayload: Uint8Array | null,
      ) => void)
    | null = null;
  let onStatusChange: StatusChangeHandler | null = null;
  const state = { closed: false };
  const session: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: (handler) => {
      onServerFrame = handler;
    },
    onStatusChange: (handler) => {
      onStatusChange = handler;
    },
    getNegotiatedSchemaVersion: () => null,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => {
      state.closed = true;
    },
  };
  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribe: () => session,
    subscribeWithParamsProvider: () => session,
    close: () => undefined,
    isClosed: () => false,
    isReady: () => true,
    getClosedReason: () => null,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    getMethodSupport: () => "unsupported",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    instanceId: "fake-ws-stream-client",
    subscribeAvailabilityRecovered: () => () => undefined,
    onClosed: () => () => undefined,
  };
  return {
    client,
    emit: (envelope, binaryPayload) => {
      onServerFrame?.(envelope, binaryPayload);
    },
    emitStatus: (status, reason, continuity) => {
      onStatusChange?.(status, reason, null, continuity);
    },
    get closed() {
      return state.closed;
    },
    set closed(value: boolean) {
      state.closed = value;
    },
  };
}

describe("openBrowserSessionsSession on a shell with no browserView bridge", () => {
  it("opens the stream itself and drops a jar frame instead of handing it to the callback", () => {
    const fake = fakeHostStreamClient();
    let transportClosed = false;
    const transport: DurableStreamTransport = {
      wsStreamClient: fake.client,
      close: () => {
        transportClosed = true;
      },
    };
    const { frames, callbacks } = recordingCallbacks();
    const session = openBrowserSessionsSession({
      key: KEY,
      userId: "user-1",
      browserView: null,
      isOwnHost: false,
      openTransport: () => transport,
      callbacks,
    });

    fake.emit(
      {
        kind: "snapshot",
        hasBinaryPayload: false,
        sessions: [],
      },
      null,
    );
    expect(frames).toEqual([SNAPSHOT_FRAME]);

    // This shell has no keystore to hold a jar, so a jar frame - the host
    // should never send one here, but if it somehow did - has to be dropped
    // rather than handed to the coordinator.
    fake.emit(
      {
        kind: "primaryProfileObserved",
        hasBinaryPayload: false,
        domain: "example.com",
        cookies: [],
      },
      null,
    );
    expect(frames).toEqual([SNAPSHOT_FRAME]);

    session.close();
    expect(transportClosed).toBe(true);
  });

  it("forwards the stream's continuity to the status callback", () => {
    const fake = fakeHostStreamClient();
    const transport: DurableStreamTransport = {
      wsStreamClient: fake.client,
      close: () => undefined,
    };
    const { statuses, callbacks } = recordingCallbacks();
    openBrowserSessionsSession({
      key: KEY,
      userId: "user-1",
      browserView: null,
      isOwnHost: false,
      openTransport: () => transport,
      callbacks,
    });

    fake.emitStatus("reconnecting", null, "held");
    fake.emitStatus("open", null, "continued");
    fake.emitStatus("reconnecting", null, null);

    expect(statuses.map((status) => status.continuity)).toEqual([
      "held",
      "continued",
      null,
    ]);
  });
});

describe("openBrowserSessionsSession reports the negotiated reopenTabHere capability", () => {
  function statusAfterHandshake(minor: number): BrowserSessionsStatus {
    const client = new FakeStreamClient(false);
    const statuses: BrowserSessionsStatus[] = [];
    const { callbacks } = recordingCallbacks();
    openBrowserSessionsSession({
      key: KEY,
      userId: "user-1",
      browserView: null,
      isOwnHost: false,
      openTransport: () => ({ wsStreamClient: client, close: () => undefined }),
      callbacks: { ...callbacks, onStatus: (status) => statuses.push(status) },
    });
    const stream = client.sessions.at(0);
    if (stream === undefined) throw new Error("expected a subscribed session");
    stream.negotiatedSchemaVersion = { major: 2, minor };
    stream.emitStatus("open");
    const status = statuses.at(-1);
    if (status === undefined) throw new Error("expected a status");
    return status;
  }

  it("is true on a connection that negotiated 2.5", () => {
    expect(statusAfterHandshake(5).supportsReopenTabHere).toBe(true);
  });

  it("is false on a connection that negotiated 2.4", () => {
    expect(statusAfterHandshake(4).supportsReopenTabHere).toBe(false);
  });
});

describe("openBrowserSessionsSession for another machine main turns away", () => {
  it("opens its own stream, asks main again, and hands over only once main is live", () => {
    const bridge = new FakeBrowserViewBridge({});
    const fake = fakeHostStreamClient();
    const directRemovals: (() => boolean)[] = [];
    let ownTransportClosed = false;
    const { statuses, callbacks, placesFreed } = recordingCallbacks();
    const session = openBrowserSessionsSession({
      key: KEY,
      userId: "user-1",
      browserView: bridge,
      isOwnHost: false,
      openTransport: () => ({
        registerLoginRemoval: (send) => {
          directRemovals.push(send);
          return { dispose: () => undefined };
        },
        wsStreamClient: fake.client,
        close: () => {
          ownTransportClosed = true;
        },
      }),
      callbacks,
    });
    const emitMain = (
      lifecycle: BrowserSessionsLifecycle,
      errorMessage: string | null,
    ): void => {
      bridge.emitSessionsStreamEvent({
        key: KEY,
        event: {
          kind: "status",
          lifecycle,
          errorMessage,
          continuity: null,
          remoteDesktopPlacementPending: false,
          supportsReopenTabHere: false,
        },
      });
    };

    emitMain("failed", BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE);
    // The refusal is main's own business: the tile does not hear it.
    expect(statuses).toEqual([]);
    expect(bridge.closeSessionsStreamCalls).toEqual([KEY]);
    // But the place it gave back is told.
    expect(placesFreed.count).toBe(1);

    fake.emitStatus("open", null, null);
    expect(statuses.map((status) => status.lifecycle)).toEqual(["live"]);
    expect(bridge.openSessionsStreamCalls).toEqual([KEY, KEY]);

    // Refused again when asked again: nothing more to tell.
    emitMain("failed", BROWSER_SESSIONS_UNKNOWN_HOST_MESSAGE);
    expect(placesFreed.count).toBe(1);
    session.askMainAgain();

    emitMain("connecting", null);
    expect(statuses.map((status) => status.lifecycle)).toEqual(["live"]);
    expect(ownTransportClosed).toBe(false);

    emitMain("live", null);
    expect(ownTransportClosed).toBe(true);
    expect(directRemovals).toHaveLength(1);
    expect(directRemovals[0]()).toBe(false);
    expect(statuses.map((status) => status.lifecycle)).toEqual([
      "live",
      "connecting",
      "live",
    ]);
    session.close();
  });
});
