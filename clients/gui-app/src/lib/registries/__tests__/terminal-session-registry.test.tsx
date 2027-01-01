import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { StrictMode, type ReactNode } from "react";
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
import {
  terminalSubscribeClientFrameSchema,
  type TerminalSubscribeClientFrame,
  type TerminalSubscribeClientFrameV17,
  type TerminalSubscribeServerFrame,
  type TerminalSubscribeViewer,
} from "@traycer/protocol/host/terminal/subscribe";
import type {
  StreamCloseReason,
  StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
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
const accessRef = vi.hoisted((): { value: number | null } => ({ value: null }));
const movedOnRef = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    getHostBindingSnapshot: () => ({
      directory: {
        accessOf: () => accessRef.value,
        findById: () => hostEntryRef.value,
        hasMovedOn: () => movedOnRef.value,
      },
    }),
  };
});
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
    };
    streams.push(record);
    return {
      supportsViewerFrames: () => false,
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

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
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

  it("keeps an open tab while the listing is withheld", async () => {
    const tracked = createTrackedOpenTransport();
    openTransportRef.fn = tracked.openTransport;
    const globalClient = buildGlobalClient();
    expect(globalClient.getRequestContextUserId()).toBe(FIXTURE_USER_ID);
    globalClientRef.value = globalClient;
    const first = { ...remoteTarget("pubkey-a"), registrationRevision: "7" };
    hostEntryRef.value = first;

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
      { wrapper },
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

    hostEntryRef.value = {
      hostId: first.hostId,
      label: first.label,
      owner: first.owner,
      kind: "remote",
      withheld: true,
      websocketUrl: null,
      version: null,
      transportDialability: "not-dialable",
    };
    rerender();
    expect.soft(tracked.records()[0].closeCount).toBe(0);
    expect(result.current === firstHandle).toBe(true);
  });

  it.each(["public key", "registration"])(
    "opens an open tab's stream again on a same-host change of $0",
    async (field) => {
      const tracked = createTrackedOpenTransport();
      openTransportRef.fn = tracked.openTransport;
      const globalClient = buildGlobalClient();
      expect(globalClient.getRequestContextUserId()).toBe(FIXTURE_USER_ID);
      globalClientRef.value = globalClient;
      const first = { ...remoteTarget("pubkey-a"), registrationRevision: "7" };
      hostEntryRef.value = first;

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
        { wrapper },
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

      const replacement =
        field === "registration"
          ? { ...first, registrationRevision: "12" }
          : { ...first, publicKey: "pubkey-b" };
      hostEntryRef.value = replacement;
      rerender();

      await waitFor(() => {
        expect(tracked.records()).toHaveLength(2);
      });
      expect(result.current).toBe(firstHandle);
      expect(tracked.records()[0].closeCount).toBe(1);
      expect(tracked.records()[1].closeCount).toBe(0);
    },
  );
});

interface WireTerminal {
  readonly frames: TerminalSubscribeClientFrame[];
  readonly emit: (frame: TerminalSubscribeServerFrame) => void;
  readonly status: (
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ) => void;
  closed: boolean;
}

describe("useTerminalSessionHandle across a change of its computer", () => {
  const LISTED: RemoteHostDirectoryEntry = {
    ...remoteTarget("pubkey-a"),
    registrationRevision: "7",
    owner: { kind: "user", id: "first-person" },
  };

  afterEach(() => {
    cleanup();
    disposeAllTerminalSessions();
    hostEntryRef.value = null;
    globalClientRef.value = null;
    openTransportRef.fn = null;
    movedOnRef.value = false;
    accessRef.value = null;
  });

  function snapshot(scrollback: string): TerminalSubscribeServerFrame {
    return {
      kind: "snapshot",
      hasBinaryPayload: false,
      sessionId: "terminal-1",
      session: {
        sessionId: "terminal-1",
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
      scrollback,
    };
  }

  const writes = (wire: WireTerminal) =>
    wire.frames.filter((frame) => frame.kind === "write");

  /** A terminal showing output, with one typed line not acknowledged yet. */
  async function openWithWaitingInput() {
    const wires: WireTerminal[] = [];
    openTransportRef.fn = () => {
      let onFrame: Parameters<IStreamSession["onServerFrame"]>[0] | null = null;
      let onStatus: Parameters<IStreamSession["onStatusChange"]>[0] | null =
        null;
      const wire: WireTerminal = {
        frames: [],
        closed: false,
        emit: (frame) => act(() => onFrame?.(frame, null)),
        status: (status, reason) =>
          act(() => onStatus?.(status, reason, null, null)),
      };
      wires.push(wire);
      return {
        wsStreamClient: {
          ...fakeWsStreamClient(),
          subscribeWithParamsProvider: () => ({
            ...fakeStreamSession(),
            sendClientFrame: (frame) => {
              wire.frames.push(terminalSubscribeClientFrameSchema.parse(frame));
            },
            onServerFrame: (handler) => {
              onFrame = handler;
            },
            onStatusChange: (handler) => {
              onStatus = handler;
            },
          }),
        },
        close: () => {
          wire.closed = true;
        },
      };
    };
    globalClientRef.value = buildGlobalClient();
    hostEntryRef.value =
      accessRef.value === null
        ? LISTED
        : { ...LISTED, access: accessRef.value };
    const { result, rerender } = renderHook(
      () =>
        useTerminalSessionHandle({
          hostId: REMOTE_HOST_ID,
          scope: { kind: "epic", epicId: "epic-1" },
          sessionId: "terminal-1",
          instanceId: "inst-wire",
          cols: 80,
          rows: 24,
          reattachMode: "fresh",
          enabled: true,
          viewer: "presentation",
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current).not.toBeNull());
    const handle = result.current;
    if (handle === null) throw new Error("expected an open terminal");
    const shown: string[] = [];
    handle.store.getState().setWriter(({ chunk }) => {
      shown.push(
        typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk),
      );
    });
    wires[0].status("open", null);
    wires[0].emit(snapshot("first screen"));
    act(() => {
      handle.store.getState().writeInput("waiting line");
    });
    expect(writes(wires[0])).toHaveLength(1);
    const list = (row: RemoteHostDirectoryEntry, access: number | null) => {
      hostEntryRef.value = access === null ? row : { ...row, access };
      accessRef.value = access;
      rerender();
    };
    return { wires, result, handle, shown, list };
  }

  it("keeps the terminal and its screen across a new registration, and repeats unanswered input under the same id", async () => {
    const { wires, result, handle, shown, list } = await openWithWaitingInput();

    list({ ...LISTED, registrationRevision: "12" }, null);
    await waitFor(() => expect(wires).toHaveLength(2));
    expect(result.current).toBe(handle);
    expect(wires[0].closed).toBe(true);
    expect(shown).toEqual(["first screen"]);
    expect(handle.store.getState().status).toBe("running");

    wires[1].status("open", null);
    expect(writes(wires[1])).toEqual(writes(wires[0]));
    wires[1].emit(snapshot("same screen"));
    expect(shown).toEqual(["first screen", "same screen"]);
    expect(wires).toHaveLength(2);
  });

  it("waits with its input when the old connection closes before the new registration is listed", async () => {
    accessRef.value = 1;
    const { wires, result, handle, shown, list } = await openWithWaitingInput();
    // The app knows of a later registration. The row on screen is still the old.
    movedOnRef.value = true;
    wires[0].status("closed", { kind: "caller" });
    expect(handle.store.getState()).toMatchObject({
      status: "running",
      connectionStatus: "reconnecting",
    });
    expect(wires).toHaveLength(1);

    list({ ...LISTED, registrationRevision: "12" }, 1);
    await waitFor(() => expect(wires).toHaveLength(2));
    expect(result.current).toBe(handle);
    wires[1].status("open", null);
    expect(writes(wires[1])).toEqual(writes(wires[0]));
    wires[1].emit(snapshot("same screen"));
    expect(shown).toEqual(["first screen", "same screen"]);
  });

  it.each([
    { name: "nothing newer is known", movedOn: false, access: 1 },
    { name: "the access ended", movedOn: true, access: 2 },
  ])("reads as lost when the connection closes and $name", async (given) => {
    accessRef.value = 1;
    const { wires, handle } = await openWithWaitingInput();
    movedOnRef.value = given.movedOn;
    accessRef.value = given.access;
    wires[0].status("closed", { kind: "caller" });
    expect(handle.store.getState().status).toBe("lost");
  });

  it("ends the tab when the computer registered again without the terminal", async () => {
    const { wires, handle, list } = await openWithWaitingInput();
    list({ ...LISTED, registrationRevision: "12" }, null);
    await waitFor(() => expect(wires).toHaveLength(2));
    wires[1].status("closed", {
      kind: "fatalError",
      signInVerdict: null,
      details: {
        code: "TERMINAL_NOT_FOUND",
        reason: "TERMINAL_NOT_FOUND: gone",
        incompatibleMethods: null,
        upgradeGuidance: null,
      },
    });
    expect(handle.store.getState().status).toBe("reaped");
  });

  it("leaves the open stream alone at the first post-quantum key, and takes it when it next opens", async () => {
    const { wires, result, handle, list } = await openWithWaitingInput();
    list({ ...LISTED, pqPublicKey: pqKeyWire("terminal-first") }, null);
    expect(wires).toHaveLength(1);
    expect(wires[0].closed).toBe(false);

    wires[0].status("reconnecting", null);
    await waitFor(() => expect(wires).toHaveLength(2));
    expect(result.current).toBe(handle);
  });

  it.each([
    {
      name: "the computer goes to another person",
      access: 1,
      next: {
        ...LISTED,
        owner: { kind: "user" as const, id: "another-person" },
      },
    },
    {
      name: "the computer goes to a team",
      access: 1,
      next: {
        ...LISTED,
        owner: { kind: "team" as const, id: "team-1", name: "Team" },
      },
    },
    {
      name: "the same listing returns after the access ended",
      access: 2,
      next: LISTED,
    },
  ])("never repeats unanswered input when $name", async ({ next, access }) => {
    accessRef.value = 1;
    const { wires, result, handle, list } = await openWithWaitingInput();
    list(LISTED, 1);
    expect(result.current).toBe(handle);

    list(next, access);
    await waitFor(() => expect(result.current).not.toBe(handle));
    const last = wires.at(-1);
    if (last === undefined) throw new Error("expected a new stream");
    last.status("open", null);
    last.emit(snapshot("new screen"));
    for (const wire of wires.slice(1)) expect(writes(wire)).toEqual([]);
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
      { wrapper, initialProps: true },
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
        { wrapper },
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
      wrapper,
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
      wrapper,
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
      { wrapper, initialProps: true },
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
    return <StrictMode>{wrapper(props)}</StrictMode>;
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
      { wrapper, initialProps: initialViewer },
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
    expect(recorded.streams()).toHaveLength(1);
    expect(openStreams(recorded.streams())).toEqual([stream]);
    expect(stream.closeCount).toBe(0);
    expect(result.current).toBe(handle);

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
});
