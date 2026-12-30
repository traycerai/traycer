import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, useState, type ReactNode } from "react";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { resetHostConnectionRegistryForTest } from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  TerminalSubscribeClientFrameV17,
  TerminalSubscribeViewer,
} from "@traycer/protocol/host/terminal/subscribe";
import type { TerminalStreamCallbacks } from "@traycer-clients/shared/host-transport/terminal-stream-client";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { setWebApp } from "@/lib/mobile-app";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";

// `useTerminalSessionHandle`'s own module state (the process-wide registry) is
// exercised for real below - only its collaborators are mocked, so the
// rotation drives the REAL `remoteAwareOwnerIdentityKey` computation, not a
// test-seam override (`__setTerminalStreamClientFactoryForTests` collapses
// BOTH `transportKey` and `ownerIdentityKey` to one hardcoded string,
// structurally unable to prove this discriminator).
const hostEntryRef = vi.hoisted((): { value: HostDirectoryEntry | null } => ({
  value: null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => hostEntryRef.value,
}));

const globalClientRef = vi.hoisted(
  (): { value: HostClient<HostRpcRegistry> | null } => ({ value: null }),
);
vi.mock("@/lib/host", () => ({
  useHostClient: () => {
    if (globalClientRef.value === null) {
      throw new Error("test: globalClientRef not configured");
    }
    return globalClientRef.value;
  },
}));

// The real `useDurableStreamTransportFactory` returns a referentially-STABLE
// opener (a `useCallback` with an empty dep array) - the acquire effect below
// depends on it, so a mock returning a FRESH closure on every render would
// re-run that effect every commit and loop forever. `stableOpenTransport` is
// defined once, here, and indirects through the mutable ref so tests can still
// swap behavior per-case.
const openTransportRef = vi.hoisted(
  (): { fn: ((hostId: string) => DurableStreamTransport) | null } => ({
    fn: null,
  }),
);
const stableOpenTransport = vi.hoisted(() => {
  return (hostId: string) => {
    if (openTransportRef.fn === null) {
      throw new Error("test: openTransportRef not configured");
    }
    return openTransportRef.fn(hostId);
  };
});
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => stableOpenTransport,
}));

import { installHostRow } from "@/hooks/host/__tests__/installed-host-row";
import { useTerminalSessionHandle } from "@/lib/registries/terminal-session-registry";
import {
  __getTerminalSessionRegistryForTests,
  __setTerminalStreamClientFactoryForTests,
  disposeAllTerminalSessions,
} from "@/lib/registries/terminal-session-registry";

/** Matches `createRequestContextFixture`'s default identity. */
const FIXTURE_USER_ID = "user-fixture-1";
const RELAY_URL = "wss://relay.test/attach";
const REMOTE_HOST_ID = "terminal-registry-remote-host";

function remoteTarget(publicKey: string): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId: REMOTE_HOST_ID,
    label: REMOTE_HOST_ID,
    kind: "remote",
    // Every remote host shares one fixed relay attach URL - a rotation is a
    // same-URL event by construction, so this stays identical across A/B.
    websocketUrl: RELAY_URL,
    version: "1.0.0",
    transportDialability: "dialable",
    publicKey,
    owner: null,
    relayFuseGrace: false,
    sandbox: null,
    remoteStatus: {
      connectivity: "connectable",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: null,
      lastSeenAt: null,
    },
  };
}

function buildGlobalClient(): HostClient<HostRpcRegistry> {
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {},
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-1",
    }),
  );
  return client;
}

function fakeStreamSession(): IStreamSession {
  return {
    sendClientFrame: () => undefined,
    onServerFrame: () => undefined,
    onStatusChange: () => undefined,
    // Never negotiates: this fake exercises no version-dependent path.
    getNegotiatedSchemaVersion: () => null,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
  };
}

function fakeWsStreamClient(): IHostStreamClient<HostStreamRpcRegistry> {
  return {
    subscribe: () => fakeStreamSession(),
    // `TerminalStreamClient` opens through the provider form, so the fake has
    // to answer it for the real client to be constructible.
    subscribeWithParamsProvider: () => fakeStreamSession(),
    close: () => undefined,
    isClosed: () => false,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    isReady: () => true,
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => undefined,
    getClosedReason: () => null,
    onClosed: () => () => undefined,
    instanceId: "fake-stream-client",
  };
}

interface TrackedTransportRecord {
  readonly hostId: string;
  closeCount: number;
}

function createTrackedOpenTransport(): {
  readonly openTransport: (hostId: string) => DurableStreamTransport;
  readonly records: () => ReadonlyArray<TrackedTransportRecord>;
} {
  const records: TrackedTransportRecord[] = [];
  const openTransport = (hostId: string): DurableStreamTransport => {
    const record: TrackedTransportRecord = { hostId, closeCount: 0 };
    records.push(record);
    return {
      wsStreamClient: fakeWsStreamClient(),
      close: () => {
        record.closeCount += 1;
      },
    };
  };
  return { openTransport, records: () => records };
}

interface RecordedTerminalStream {
  readonly sessionId: string;
  readonly cols: number;
  readonly rows: number;
  readonly viewer: TerminalSubscribeViewer;
  /** Every client frame the store handed this stream, in order. */
  readonly frames: TerminalSubscribeClientFrameV17[];
  closeCount: number;
  readonly callbacks: TerminalStreamCallbacks;
}

/**
 * Installs a recording stream-client factory: every stream the store opens is
 * kept (with the viewer it was opened for), records the client frames it was
 * given through `sendAction`, and counts its own `close()`.
 */
function installRecordingStreamFactory(): {
  readonly streams: () => ReadonlyArray<RecordedTerminalStream>;
} {
  const streams: RecordedTerminalStream[] = [];
  __setTerminalStreamClientFactoryForTests((args) => {
    const record: RecordedTerminalStream = {
      sessionId: args.sessionId,
      cols: args.cols,
      rows: args.rows,
      viewer: args.viewer,
      frames: [],
      closeCount: 0,
      callbacks: args.callbacks,
    };
    streams.push(record);
    return {
      supportsViewerFrames: () => true,
      sendAction: (frame) => {
        record.frames.push(frame);
      },
      close: () => {
        record.closeCount += 1;
      },
    };
  });
  return { streams: () => streams };
}

/** Where the tile under test is: a change is seen on the next render. */
const tile = { selected: true, paneVisible: true };

function Wrapper(props: { readonly children: ReactNode }): ReactNode {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <PaneVisibilityContext.Provider value={tile.paneVisible}>
        <TabBodySelectedContext.Provider value={tile.selected}>
          {props.children}
        </TabBodySelectedContext.Provider>
      </PaneVisibilityContext.Provider>
    </QueryClientProvider>
  );
}

describe("useTerminalSessionHandle owner identity (R-1)", () => {
  afterEach(() => {
    cleanup();
    disposeAllTerminalSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
  });

  it("forces a release + reacquire on a same-host remote public-key rotation, isolated from every other field", async () => {
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    const globalClient = buildGlobalClient();
    expect(globalClient.getRequestContextUserId()).toBe(FIXTURE_USER_ID);
    globalClientRef.value = globalClient;
    hostEntryRef.value = remoteTarget("pubkey-a");

    const { result, rerender } = renderHook(
      () =>
        useTerminalSessionHandle({
          hostId: REMOTE_HOST_ID,
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "terminal-1",
          instanceId: "inst-1",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled: true,
          viewer: "presentation",
        }),
      { wrapper: Wrapper },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const firstHandle = result.current;
    if (firstHandle === null) {
      throw new Error("expected initial handle");
    }
    expect(tracked.records()).toHaveLength(1);
    expect(tracked.records()[0].closeCount).toBe(0);

    // Same hostId/epicId/sessionId/instanceId, same signed-in user, same
    // websocketUrl/version/status - ONLY the remote host's public key rotates
    // (re-enrollment / corruption recovery). `args.hostId` never changes here
    // (a terminal tab is bound for life), so a pass proves `ownerIdentityKey`
    // alone forces the `forceRelease` + reacquire.
    hostEntryRef.value = remoteTarget("pubkey-b");
    rerender();

    await waitFor(() => {
      expect(result.current).not.toBe(firstHandle);
    });

    // Effect cleanup releases the lease first (keep-warm retags cache and
    // reopens subscribe — a new transport), then the remounted effect sees
    // the owner-identity mismatch, force-releases, and acquires a fresh
    // presentation stream.
    expect(tracked.records()).toHaveLength(3);
    expect(tracked.records()[0].closeCount).toBe(1);
    expect(tracked.records()[1].closeCount).toBe(1);
    expect(tracked.records()[2].closeCount).toBe(0);
  });
});

describe("useTerminalSessionHandle acquire-time defunct guard", () => {
  afterEach(() => {
    cleanup();
    disposeAllTerminalSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    __setTerminalStreamClientFactoryForTests(null);
    resetHostConnectionRegistryForTest();
  });

  it("replaces a warm handle a reacquire finds already 'lost'", async () => {
    globalClientRef.value = buildGlobalClient();
    __setTerminalStreamClientFactoryForTests(() => ({
      supportsViewerFrames: () => false,
      sendAction: () => undefined,
      close: () => undefined,
    }));

    const { result, rerender } = renderHook(
      (enabled: boolean) =>
        useTerminalSessionHandle({
          hostId: "host-1",
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "terminal-1",
          instanceId: "inst-lost",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled,
          viewer: "presentation",
        }),
      { wrapper: Wrapper, initialProps: true },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const firstHandle = result.current;
    if (firstHandle === null) throw new Error("expected initial handle");

    // A transient transport drop (not a definitive TERMINAL_NOT_FOUND) maps
    // to the recoverable "lost" status. A live session's lease-free entry
    // stays warm through it.
    act(() => {
      firstHandle.store.setState({ status: "lost" });
    });

    // The tile disables (e.g. its tab hides) - releasing the lease leaves the
    // lost-but-warm entry registered, lease-free, under the same instance id.
    rerender(false);
    await waitFor(() => {
      expect(result.current).toBeNull();
    });

    // Re-enabling re-runs the acquire effect against that SAME instance id.
    // Without the acquire-time guard this would silently resurrect the dead
    // "lost" handle instead of building a fresh one.
    rerender(true);
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    expect(result.current).not.toBe(firstHandle);
    expect(result.current?.store.getState().status).not.toBe("lost");
  });

  it.each([
    { status: "lost", kept: false },
    { status: "reaped", kept: false },
    { status: "running", kept: true },
  ] as const)(
    "a host that reports another version: a $status terminal is kept: $kept",
    async ({ status, kept }) => {
      const tracked = createTrackedOpenTransport();
      openTransportRef.fn = tracked.openTransport;
      globalClientRef.value = buildGlobalClient();
      hostEntryRef.value = remoteTarget("pubkey-a");
      const host = installHostRow(hostEntryRef.value);
      const { result, rerender } = renderHook(
        () =>
          useTerminalSessionHandle({
            hostId: REMOTE_HOST_ID,
            scope: { kind: "epic", epicId: "epic-1" },
            sessionId: "terminal-1",
            instanceId: "inst-host-update",
            cols: 80,
            rows: 24,
            reattachMode: "fresh",
            enabled: true,
            viewer: "presentation",
          }),
        { wrapper: Wrapper },
      );
      await waitFor(() => {
        expect(result.current).not.toBeNull();
      });
      const firstHandle = result.current;
      act(() => {
        firstHandle?.store.setState({ status });
      });

      const updated = { ...remoteTarget("pubkey-a"), version: "2.0.0" };
      hostEntryRef.value = updated;
      act(() => host.report(updated));
      rerender();

      expect(result.current === firstHandle).toBe(kept);
      expect(tracked.records()).toHaveLength(kept ? 1 : 2);
      expect(tracked.records()[0].closeCount).toBe(kept ? 0 : 1);
      expect(tracked.records().at(-1)?.closeCount).toBe(0);
    },
  );

  it("replaces an existing handle a second acquisition finds already 'reaped'", async () => {
    globalClientRef.value = buildGlobalClient();
    __setTerminalStreamClientFactoryForTests(() => ({
      supportsViewerFrames: () => false,
      sendAction: () => undefined,
      close: () => undefined,
    }));

    const sharedArgs = {
      hostId: "host-1",
      scope: { kind: "epic" as const, epicId: "epic-1" },
      sessionId: "terminal-1",
      instanceId: "inst-reaped",
      cols: 80,
      rows: 24,
      reattachMode: "fresh" as const,
      enabled: true,
      viewer: "presentation" as const,
    };

    const first = renderHook(() => useTerminalSessionHandle(sharedArgs), {
      wrapper: Wrapper,
    });
    await waitFor(() => {
      expect(first.result.current).not.toBeNull();
    });
    const firstHandle = first.result.current;
    if (firstHandle === null) throw new Error("expected initial handle");

    // The host confirms via TERMINAL_NOT_FOUND that the PTY addressed by this
    // handle is gone, while the first consumer is still mounted/leased -
    // the registry entry itself is untouched until that consumer's own
    // recovery effect gets around to releasing it.
    act(() => {
      firstHandle.store.setState({ status: "reaped" });
    });

    // A second acquisition of the SAME instance id (its owner racing a
    // remount against the still-mounted first consumer) must not adopt the
    // confirmed-dead handle - it force-releases and builds fresh instead.
    const second = renderHook(() => useTerminalSessionHandle(sharedArgs), {
      wrapper: Wrapper,
    });
    await waitFor(() => {
      expect(second.result.current).not.toBeNull();
    });

    expect(second.result.current).not.toBe(firstHandle);
    expect(second.result.current?.store.getState().status).not.toBe("reaped");
  });

  it("reuses a healthy warm handle across a disable/re-enable cycle", async () => {
    globalClientRef.value = buildGlobalClient();
    __setTerminalStreamClientFactoryForTests(() => ({
      supportsViewerFrames: () => false,
      sendAction: () => undefined,
      close: () => undefined,
    }));

    const { result, rerender } = renderHook(
      (enabled: boolean) =>
        useTerminalSessionHandle({
          hostId: "host-1",
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "terminal-1",
          instanceId: "inst-healthy",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled,
          viewer: "presentation",
        }),
      { wrapper: Wrapper, initialProps: true },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const firstHandle = result.current;
    if (firstHandle === null) throw new Error("expected initial handle");
    expect(firstHandle.store.getState().status).not.toBe("lost");
    expect(firstHandle.store.getState().status).not.toBe("reaped");

    rerender(false);
    await waitFor(() => {
      expect(result.current).toBeNull();
    });

    // No status transition happened while lease-free - the guard must leave
    // a healthy warm handle alone and simply reuse it.
    rerender(true);
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    expect(result.current).toBe(firstHandle);
  });
});

describe("useTerminalSessionHandle transport-loss release", () => {
  afterEach(() => {
    cleanup();
    disposeAllTerminalSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
  });

  function strictWrapper(props: { readonly children: ReactNode }): ReactNode {
    return (
      <StrictMode>
        <Wrapper {...props} />
      </StrictMode>
    );
  }

  function throwingWhenHostGoneOpenTransport(): {
    readonly records: () => ReadonlyArray<TrackedTransportRecord>;
  } {
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = (hostId) => {
      if (hostEntryRef.value === null) {
        throw new Error(`No directory entry for host ${hostId}`);
      }
      return tracked.openTransport(hostId);
    };
    return tracked;
  }

  it("does not throw from effect cleanup when the host leaves the directory; disposes instead of retagging cache", async () => {
    const tracked = throwingWhenHostGoneOpenTransport();
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = remoteTarget("pubkey-a");

    const { result, rerender } = renderHook(
      () =>
        useTerminalSessionHandle({
          hostId: REMOTE_HOST_ID,
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "terminal-1",
          instanceId: "inst-transport-loss",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled: true,
          viewer: "presentation",
        }),
      { wrapper: strictWrapper },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const recordsBeforeLoss = tracked.records().length;
    expect(recordsBeforeLoss).toBeGreaterThan(0);

    hostEntryRef.value = null;
    expect(() => {
      rerender();
    }).not.toThrow();

    await waitFor(() => {
      expect(result.current).toBeNull();
    });
    expect(tracked.records()).toHaveLength(recordsBeforeLoss);
    expect(
      __getTerminalSessionRegistryForTests().get("inst-transport-loss"),
    ).toBeNull();
  });

  it("still retags cache on a live keep-warm release", async () => {
    const tracked = throwingWhenHostGoneOpenTransport();
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value = remoteTarget("pubkey-a");

    const { result, rerender } = renderHook(
      (enabled: boolean) =>
        useTerminalSessionHandle({
          hostId: REMOTE_HOST_ID,
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "terminal-1",
          instanceId: "inst-keep-warm",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled,
          viewer: "presentation",
        }),
      { wrapper: strictWrapper, initialProps: true },
    );

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const firstHandle = result.current;
    if (firstHandle === null) {
      throw new Error("expected initial handle");
    }
    const recordsBeforeRelease = tracked.records().length;

    rerender(false);
    await waitFor(() => {
      expect(result.current).toBeNull();
    });

    expect(tracked.records().length).toBeGreaterThan(recordsBeforeRelease);
    expect(__getTerminalSessionRegistryForTests().get("inst-keep-warm")).toBe(
      firstHandle,
    );
    expect(firstHandle.store.getState().viewer).toBe("cache");
  });
});

describe("useTerminalSessionHandle viewer intent", () => {
  afterEach(() => {
    cleanup();
    disposeAllTerminalSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    __setTerminalStreamClientFactoryForTests(null);
    setWebApp(false);
    __setBrowserDocumentHiddenForTests(false);
    tile.selected = true;
    tile.paneVisible = true;
  });

  function openStreams(
    streams: ReadonlyArray<RecordedTerminalStream>,
  ): ReadonlyArray<RecordedTerminalStream> {
    return streams.filter((stream) => stream.closeCount === 0);
  }

  function lastStream(
    streams: ReadonlyArray<RecordedTerminalStream>,
  ): RecordedTerminalStream {
    const last = streams.at(-1);
    if (last === undefined) throw new Error("expected at least one stream");
    return last;
  }

  function renderViewerHook(initialViewer: TerminalSubscribeViewer) {
    return renderHook(
      (viewer: TerminalSubscribeViewer) =>
        useTerminalSessionHandle({
          hostId: "host-1",
          scope: { kind: "independent" },
          sessionId: "terminal-viewer-1",
          instanceId: "inst-viewer",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled: true,
          viewer,
        }),
      { wrapper: Wrapper, initialProps: initialViewer },
    );
  }

  function viewerFrame(
    viewer: TerminalSubscribeViewer,
  ): TerminalSubscribeClientFrameV17 {
    return {
      kind: "viewer",
      hasBinaryPayload: false,
      sessionId: "terminal-viewer-1",
      viewer,
    };
  }

  it("a tile that asks for a cache attachment opens exactly one stream, as cache, and never closes it", async () => {
    globalClientRef.value = buildGlobalClient();
    const recorded = installRecordingStreamFactory();

    const { result } = renderViewerHook("cache");

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });

    // The store is created with the tile's intent, so no `presentation`
    // stream ever exists to be closed and replaced.
    const streams = recorded.streams();
    expect(streams).toHaveLength(1);
    expect(streams[0].viewer).toBe("cache");
    expect(streams[0].closeCount).toBe(0);
    // Mounting states no intent change: nothing is restated on the stream.
    expect(streams[0].frames).toEqual([]);
    expect(result.current?.store.getState().viewer).toBe("cache");
  });

  it("flipping the tile's intent restates it on the one live stream, without reopening", async () => {
    globalClientRef.value = buildGlobalClient();
    const recorded = installRecordingStreamFactory();

    const { result, rerender } = renderViewerHook("cache");

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const handle = result.current;
    if (handle === null) throw new Error("expected initial handle");
    expect(recorded.streams()).toHaveLength(1);
    const stream = lastStream(recorded.streams());
    expect(stream.viewer).toBe("cache");

    rerender("presentation");

    expect(stream.frames).toEqual([viewerFrame("presentation")]);
    expect(handle.store.getState().viewer).toBe("presentation");
    expect(recorded.streams()).toHaveLength(1);
    expect(stream.closeCount).toBe(0);

    rerender("cache");

    expect(stream.frames).toEqual([
      viewerFrame("presentation"),
      viewerFrame("cache"),
    ]);
    expect(handle.store.getState().viewer).toBe("cache");
    // Still the one stream the tile opened with: no reopen in either
    // direction, and the same handle throughout.
    expect(recorded.streams()).toHaveLength(1);
    expect(openStreams(recorded.streams())).toEqual([stream]);
    expect(stream.closeCount).toBe(0);
    expect(result.current).toBe(handle);

    // A re-render with an unchanged intent restates nothing.
    rerender("cache");
    expect(stream.frames).toHaveLength(2);
  });

  it("a presentation tile opens exactly one stream and sends no viewer frame", async () => {
    globalClientRef.value = buildGlobalClient();
    const recorded = installRecordingStreamFactory();

    const { result } = renderViewerHook("presentation");

    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });

    const streams = recorded.streams();
    expect(streams).toHaveLength(1);
    expect(streams[0].viewer).toBe("presentation");
    expect(streams[0].closeCount).toBe(0);
    expect(streams[0].frames).toEqual([]);
    expect(result.current?.store.getState().viewer).toBe("presentation");
  });

  function hidePage(hidden: boolean): void {
    act(() => {
      __setBrowserDocumentHiddenForTests(hidden);
    });
  }

  async function openedViewerStream(initialViewer: TerminalSubscribeViewer) {
    globalClientRef.value = buildGlobalClient();
    const recorded = installRecordingStreamFactory();
    const { result, rerender } = renderViewerHook(initialViewer);
    await waitFor(() => {
      expect(result.current).not.toBeNull();
    });
    const handle = result.current;
    if (handle === null) throw new Error("expected initial handle");
    const stream = lastStream(recorded.streams());
    act(() => {
      stream.callbacks.onConnectionStatus("open", null, null, null);
      stream.callbacks.onSnapshot(
        {
          kind: "snapshot",
          hasBinaryPayload: false,
          sessionId: "terminal-viewer-1",
          session: {
            sessionId: "terminal-viewer-1",
            epicId: "epic-1",
            sessionKind: "terminal",
            cwd: "/repo",
            shellCommand: "zsh",
            shellArgs: [],
            cols: 80,
            rows: 24,
            status: "running",
            exitCode: null,
            createdAt: 1,
            title: null,
          },
          scrollback: "",
        },
        "",
      );
    });
    const redraw = (): void => {
      rerender(initialViewer);
    };
    return { recorded, handle, stream, redraw };
  }

  it("on the web, a hidden page counts as cache until it is shown, on the same stream", async () => {
    setWebApp(true);
    const { recorded, stream } = await openedViewerStream("presentation");

    hidePage(true);
    expect(stream.frames).toEqual([viewerFrame("cache")]);

    hidePage(false);
    expect(stream.frames).toEqual([
      viewerFrame("cache"),
      viewerFrame("presentation"),
    ]);
    expect(recorded.streams()).toEqual([stream]);
    expect(stream.closeCount).toBe(0);
  });

  it("on the web, sends the size measured while hidden before counting as a viewer again", async () => {
    setWebApp(true);
    const { handle, stream } = await openedViewerStream("presentation");
    hidePage(true);
    act(() => {
      handle.store.getState().requestResize(120, 40);
    });
    expect(stream.frames).toEqual([
      viewerFrame("cache"),
      expect.objectContaining({ kind: "resize", cols: 120, rows: 40 }),
    ]);
    const beforeShow = stream.frames.length;

    hidePage(false);

    expect(stream.frames.slice(beforeShow)).toEqual([
      expect.objectContaining({ kind: "resize", cols: 120, rows: 40 }),
      viewerFrame("presentation"),
    ]);
  });

  it("on the web, a terminal first opened in a hidden page subscribes as cache", async () => {
    setWebApp(true);
    hidePage(true);
    const { recorded, stream } = await openedViewerStream("presentation");
    expect(stream.viewer).toBe("cache");
    expect(stream.frames).toEqual([]);

    hidePage(false);

    expect(stream.frames).toEqual([viewerFrame("presentation")]);
    expect(recorded.streams()).toEqual([stream]);
  });

  it("on the web, an off-screen terminal stays cache when the page is shown", async () => {
    setWebApp(true);
    const { stream } = await openedViewerStream("cache");

    hidePage(true);
    hidePage(false);

    expect(stream.frames).toEqual([]);
  });

  it("on the web, a terminal behind another tile stays cache and resends its size before presentation", async () => {
    setWebApp(true);
    tile.selected = false;
    const { recorded, handle, stream, redraw } =
      await openedViewerStream("presentation");
    expect(stream.viewer).toBe("cache");
    act(() => {
      handle.store.getState().requestResize(120, 40);
    });
    expect(stream.frames).toEqual([
      expect.objectContaining({ kind: "resize", cols: 120, rows: 40 }),
    ]);
    const beforeFront = stream.frames.length;

    tile.selected = true;
    redraw();

    expect(stream.frames.slice(beforeFront)).toEqual([
      expect.objectContaining({ kind: "resize", cols: 120, rows: 40 }),
      viewerFrame("presentation"),
    ]);
    expect(recorded.streams()).toEqual([stream]);
  });

  it("on the web, a terminal whose task goes behind another page counts as cache", async () => {
    setWebApp(true);
    const { recorded, stream, redraw } =
      await openedViewerStream("presentation");

    tile.paneVisible = false;
    redraw();

    expect(stream.frames).toEqual([viewerFrame("cache")]);
    expect(recorded.streams()).toEqual([stream]);
  });

  it("outside the web app, concealing the terminal sends nothing", async () => {
    const { stream, redraw } = await openedViewerStream("presentation");

    tile.selected = false;
    redraw();
    tile.paneVisible = false;
    redraw();

    expect(stream.frames).toEqual([]);
  });

  it("outside the web app, hiding the page sends nothing", async () => {
    const { stream } = await openedViewerStream("presentation");

    hidePage(true);

    expect(stream.frames).toEqual([]);
  });
});
