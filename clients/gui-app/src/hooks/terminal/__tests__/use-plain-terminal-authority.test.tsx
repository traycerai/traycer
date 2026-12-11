import { createElement, type ReactNode } from "react";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { AvailabilityRecoveryKind } from "@traycer-clients/shared/host-transport/availability-recovery-kind";
import {
  WsStreamClient,
  type ParamsOf,
  type StreamMethodSupport,
} from "@traycer-clients/shared/host-transport/ws-stream-client";
import {
  LogicalStream,
  type LogicalStreamPort,
} from "@traycer-clients/shared/host-transport/remote/logical-stream";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
  type HostRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import type {
  TerminalPlainSubscribeListServerFrame,
  TerminalPlainSubscribeListServerFrameV10,
} from "@traycer/protocol/host/terminal/plain-subscribe-list";
import type { HostStreamClientBinding } from "@/hooks/host/use-host-stream-client-for";
import { useLandingTerminalDurableLifecycle } from "@/components/home/terminal-panel/landing-terminal-durable-bootstrap";
import { reconcileCapableLandingTerminals } from "@/components/home/terminal-panel/use-landing-terminal-reconciliation";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  PLAIN_TERMINAL_RPC_METHODS,
  getPlainTerminal,
  replacePlainTerminalSnapshot,
  upsertPlainTerminal,
  type PlainTerminalCollection,
} from "@/lib/terminals/plain-terminal-authority";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  landingTerminalTabs,
  useLandingPanelStore,
} from "@/stores/home/landing-panel-store";

vi.mock("@/hooks/host/use-host-capability-probe", () => ({
  useHostCapabilityProbe: () => ({ data: undefined }),
}));

const directory = vi.hoisted((): { websocketUrl: string | null } => ({
  websocketUrl: null,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => ({ websocketUrl: directory.websocketUrl }),
}));

import { usePlainTerminalAuthority } from "@/hooks/terminal/use-plain-terminal-authority";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";

const HOST_ID = "host-authority";
const SCOPE = { kind: "epic", epicId: "epic-1" } as const;
const INDEPENDENT_SCOPE = { kind: "independent" } as const;

function stateFrame(
  terminals: readonly PlainTerminalProjection[],
): TerminalPlainSubscribeListServerFrame {
  return {
    kind: "state",
    hasBinaryPayload: false,
    state: {
      coverage: "complete-fleet",
      scope: SCOPE,
      terminals: [...terminals],
    },
  };
}

function scopedStateFrame(
  terminals: readonly PlainTerminalProjection[],
  coverage: "partial-serving-host" | "complete-local",
): TerminalPlainSubscribeListServerFrame {
  if (coverage === "complete-local") {
    return {
      kind: "state",
      hasBinaryPayload: false,
      state: {
        coverage,
        scope: INDEPENDENT_SCOPE,
        terminals: [...terminals],
      },
    };
  }
  return {
    kind: "state",
    hasBinaryPayload: false,
    state: {
      coverage,
      scope: SCOPE,
      servingHostId: HOST_ID,
      terminals: [...terminals],
    },
  };
}

function terminal(
  revision: number,
  manualTitle: string | null,
): PlainTerminalProjection {
  return {
    record: {
      terminalId: "terminal-1",
      hostId: HOST_ID,
      scope: SCOPE,
      launch: { cwd: "/work", shellCommand: "/bin/zsh", shellArgs: [] },
      manualTitle,
      revision,
      createdAt: "2026-08-16T10:00:00.000Z",
      updatedAt: "2026-08-16T10:00:00.000Z",
    },
    runtime: { status: "dormant" },
  };
}

function scopedTerminal(args: {
  readonly terminalId: string;
  readonly scope: typeof SCOPE | typeof INDEPENDENT_SCOPE;
  readonly revision: number;
}): PlainTerminalProjection {
  const projection = terminal(args.revision, null);
  return {
    ...projection,
    record: {
      ...projection.record,
      terminalId: args.terminalId,
      scope: args.scope,
    },
  };
}

class ControlledSession implements IStreamSession {
  private frameHandler: ServerFrameHandler | null = null;
  private statusHandler: StatusChangeHandler | null = null;
  closeCount = 0;

  constructor(private readonly negotiatedVersion: SchemaVersion) {}

  sendClientFrame(
    _envelope: StreamFrameEnvelope,
    _binaryPayload: Uint8Array | null,
  ): void {}

  onServerFrame(handler: ServerFrameHandler): void {
    this.frameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusHandler = handler;
  }

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {}

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.negotiatedVersion;
  }

  close(): void {
    this.closeCount += 1;
    this.statusHandler?.("closed", { kind: "caller" }, null, null);
  }

  emitStatus(
    status: StreamConnectionStatus,
    reason: StreamCloseReason | null,
  ): void {
    this.statusHandler?.(status, reason, null, null);
  }

  emitContinuity(
    status: StreamConnectionStatus,
    continuity: "held" | "continued" | null,
  ): void {
    this.statusHandler?.(status, null, null, continuity);
  }

  emitFrame(
    frame:
      | TerminalPlainSubscribeListServerFrame
      | TerminalPlainSubscribeListServerFrameV10,
  ): void {
    this.frameHandler?.(frame, null);
  }

  emitInitialized(): void {}
}

class ControlledStreamClient extends WsStreamClient<HostStreamRpcRegistry> {
  readonly sessions: ControlledSession[] = [];
  private negotiatedVersion: SchemaVersion = { major: 2, minor: 1 };
  private readonly supportListeners = new Set<() => void>();
  private readonly recoveredListeners = new Set<
    (kind: AvailabilityRecoveryKind) => void
  >();
  subscribeCount = 0;

  constructor(private support: StreamMethodSupport) {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      webSocketFactory: {
        create: () => {
          throw new Error("controlled stream must not dial");
        },
      },
      // Evidence became a construction input when transports began reporting
      // dial outcomes to the selection authority; this fixture never dials.
      evidence: NO_TRANSPORT_EVIDENCE,
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
  }

  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
    _params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    this.subscribeCount += 1;
    const session = new ControlledSession(this.negotiatedVersion);
    this.sessions.push(session);
    return session;
  }

  override getMethodSupport<
    Method extends keyof HostStreamRpcRegistry & string,
  >(_method: Method): StreamMethodSupport {
    return this.support;
  }

  override getMethodSchemaVersion<
    Method extends keyof HostStreamRpcRegistry & string,
  >(_method: Method): SchemaVersion | null {
    return this.support === "supported" ? this.negotiatedVersion : null;
  }

  override subscribeMethodSupport(listener: () => void): () => void {
    this.supportListeners.add(listener);
    return () => this.supportListeners.delete(listener);
  }

  override subscribeAvailabilityRecovered(
    listener: (kind: AvailabilityRecoveryKind) => void,
  ): () => void {
    this.recoveredListeners.add(listener);
    return () => this.recoveredListeners.delete(listener);
  }

  /** The session reaches its ready boundary again. */
  fireAvailabilityRecovered(): void {
    for (const listener of [...this.recoveredListeners]) listener("reconnect");
  }

  setSupport(support: StreamMethodSupport): void {
    this.support = support;
    for (const listener of this.supportListeners) listener();
  }

  setNegotiatedVersion(version: SchemaVersion): void {
    this.negotiatedVersion = version;
  }

  get session(): ControlledSession {
    const session = this.sessions.at(-1);
    if (session === undefined) throw new Error("stream was not subscribed");
    return session;
  }
}

const logicalStreamPort: LogicalStreamPort = {
  sendStreamFrame: () => undefined,
  closeStream: () => undefined,
  requestSessionReconnect: () => undefined,
  streamOutboundDebtBytes: () => 0,
};

/** Uses the production remote per-stream implementation, which opens on its first frame. */
class LogicalOrderingStreamClient extends WsStreamClient<HostStreamRpcRegistry> {
  readonly sessions: LogicalStream[] = [];
  private readonly negotiatedVersion: SchemaVersion = { major: 2, minor: 1 };

  constructor() {
    super({
      clientIdentity: TEST_CLIENT_IDENTITY,
      registry: hostStreamRpcRegistry,
      // This endpoint resolves no host, so there is none to name.
      hostId: null,
      endpoint: () => null,
      bearer: () => null,
      userId: AUTHENTICATED_USER_FIXTURE_ID,
      auth: null,
      clock: null,
      hostCredentialMint: null,
      onHostCredentialState: null,
      webSocketFactory: {
        create: () => {
          throw new Error("logical stream fixture must not dial");
        },
      },
      // Evidence became a construction input when transports began reporting
      // dial outcomes to the selection authority; this fixture never dials.
      evidence: NO_TRANSPORT_EVIDENCE,
      dialTimeoutMs: 1_000,
      openAckTimeoutMs: 1_000,
      pingIntervalMs: 25_000,
      pongTimeoutMs: 50_000,
      initialBackoffMs: 10,
      maxBackoffMs: 1_000,
    });
  }

  override subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
    _params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    const session = new LogicalStream({
      streamId: this.sessions.length + 1,
      method: "terminal.plain.subscribeList",
      paramsProvider: () => ({ scope: SCOPE }),
      schemaVersion: { major: 2, minor: 1 },
      requiredSchemaVersion: null,
      qos: 1,
      port: logicalStreamPort,
    });
    this.sessions.push(session);
    return session;
  }

  override getMethodSupport<
    Method extends keyof HostStreamRpcRegistry & string,
  >(_method: Method): StreamMethodSupport {
    return "supported";
  }

  override getMethodSchemaVersion<
    Method extends keyof HostStreamRpcRegistry & string,
  >(_method: Method): SchemaVersion | null {
    return this.negotiatedVersion;
  }

  get session(): LogicalStream {
    const session = this.sessions.at(-1);
    if (session === undefined) throw new Error("stream was not subscribed");
    return session;
  }
}

interface AuthorityFixture {
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  readonly messenger: MockHostMessenger<HostRpcRegistry>;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

function fixture(list: readonly PlainTerminalProjection[]): AuthorityFixture {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {
      "terminal.plain.list": (params) =>
        params.scope.kind === "independent"
          ? {
              coverage: "complete-local" as const,
              scope: params.scope,
              terminals: [...list],
            }
          : {
              coverage: "complete-fleet" as const,
              scope: params.scope,
              terminals: [...list],
            },
    },
  });
  // `bind()` was removed with the runtime slot (redesign P4.2); a requester
  // for a named host is now built from a spine with `findHostById` plus
  // `createRequesterForHostId`, so the context is set on the spine first.
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    messenger,
    findHostById: (hostId) =>
      hostId === HOST_ID ? { ...mockLocalHostEntry, hostId: HOST_ID } : null,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "token",
    }),
  );
  const client = spine.createRequesterForHostId(HOST_ID);
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, { client: queryClient }, props.children);
  return { queryClient, client, messenger, Wrapper };
}

function renderVersioned(
  test: AuthorityFixture,
  streamClient: ControlledStreamClient,
  capabilityIncarnation: string,
) {
  return renderHook(
    (props: { readonly capabilityIncarnation: string }) =>
      usePlainTerminalAuthority({
        hostId: HOST_ID,
        scope: SCOPE,
        client: test.client,
        streamClient,
        capabilityIncarnation: props.capabilityIncarnation,
      }),
    { initialProps: { capabilityIncarnation }, wrapper: test.Wrapper },
  );
}

function recordCapableManifest(): void {
  const manifest: Record<string, SchemaVersion> = {
    "host.status": { major: 1, minor: 0 },
  };
  for (const method of PLAIN_TERMINAL_RPC_METHODS) {
    manifest[method] = { major: 2, minor: 1 };
  }
  recordNegotiatedHostManifest(HOST_ID, manifest);
}

function recordLocalCapableManifest(): void {
  const manifest: Record<string, SchemaVersion> = {
    "host.status": { major: 1, minor: 0 },
  };
  for (const method of PLAIN_TERMINAL_RPC_METHODS) {
    manifest[method] = { major: 1, minor: 0 };
  }
  recordNegotiatedHostManifest(HOST_ID, manifest);
}

function seedPresentationRefs(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.setState({
    tabsById: {
      "tab-1": { tabId: "tab-1", epicId: "epic-1", name: "Epic" },
    },
    canvasByTabId: {
      "tab-1": {
        root: {
          kind: "pane",
          id: "pane-1",
          tabInstanceIds: ["epic-ref-1", "epic-ref-2"],
          activeTabId: "epic-ref-1",
          previewTabId: null,
          activationHistory: ["epic-ref-1", "epic-ref-2"],
        },
        activePaneId: "pane-1",
        tilesByInstanceId: {
          "epic-ref-1": {
            id: "terminal-1",
            instanceId: "epic-ref-1",
            type: "terminal",
            name: "Terminal",
            hostId: HOST_ID,
            authority: "host",
            legacyFallback: {
              name: "Terminal",
              titleSource: "manual",
              cwd: "/work",
            },
          },
          "epic-ref-2": {
            id: "terminal-1",
            instanceId: "epic-ref-2",
            type: "terminal",
            name: "Terminal duplicate",
            hostId: HOST_ID,
            authority: "host",
            legacyFallback: {
              name: "Terminal duplicate",
              titleSource: "manual",
              cwd: "/work",
            },
          },
        },
        sizesByGroupId: {},
      },
    },
  });
  useLandingPanelStore.getState().resetForTests();
  useLandingPanelStore.getState().addTab({
    kind: "terminal",
    instanceId: "landing-ref",
    sessionId: "terminal-1",
    hostId: HOST_ID,
    cwd: "/work",
    name: "Landing terminal",
    titleSource: "manual",
    hostAuthorityAcknowledged: true,
  });
}

function presentationRefsRemain(): boolean {
  const epicRefs = Object.values(
    useEpicCanvasStore.getState().canvasByTabId["tab-1"]?.tilesByInstanceId ??
      {},
  ).filter((ref) => ref?.id === "terminal-1");
  const landingRefs = useLandingPanelStore
    .getState()
    .tabs.filter((tab) => tab.sessionId === "terminal-1");
  return epicRefs.length === 2 && landingRefs.length === 1;
}

function seedDeferredDeletionRefs(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab("epic-1", "Epic");
  store.openTileInTab(tabId, {
    id: "terminal-1",
    instanceId: "epic-legacy-live",
    type: "terminal",
    name: "Legacy live",
    hostId: HOST_ID,
    titleSource: "manual",
    cwd: "/legacy",
  });
  useEpicCanvasStore.setState((state) => ({
    closedTilePayloadsByTabId: {
      ...state.closedTilePayloadsByTabId,
      [tabId]: {
        "epic-legacy-closed": {
          node: {
            id: "terminal-1",
            instanceId: "epic-legacy-closed",
            type: "terminal",
            name: "Legacy closed",
            hostId: HOST_ID,
            titleSource: "manual",
            cwd: "/legacy",
          },
          pendingCreate: false,
        },
      },
    },
  }));
  useLandingPanelStore.getState().resetForTests();
  useLandingPanelStore.getState().addTab({
    kind: "terminal",
    instanceId: "landing-legacy",
    sessionId: "terminal-1",
    hostId: HOST_ID,
    cwd: "/legacy",
    name: "Legacy",
    titleSource: "manual",
    hostAuthorityAcknowledged: false,
  });
  // One landing tab, deliberately: `addTab` dedupes on `landingTabRefKey`
  // (kind, host, session), so a second ref for `terminal-1` seeds nothing.
}

function deferredDeletionRefsRemain(): boolean {
  return (
    epicTerminalIds().has("terminal-1") &&
    useLandingPanelStore
      .getState()
      .tabs.some((tab) => tab.sessionId === "terminal-1")
  );
}

function seedEpicOmissionEligibilityRefs(): void {
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab("epic-1", "Epic");
  store.openTileInTab(tabId, {
    id: "acknowledged-live",
    instanceId: "acknowledged-live-instance",
    type: "terminal",
    name: "Acknowledged",
    hostId: HOST_ID,
    authority: "host",
    legacyFallback: {
      name: "Acknowledged",
      titleSource: "manual",
      cwd: "/work",
    },
  });
  store.openTileInTab(tabId, {
    id: "legacy-live",
    instanceId: "legacy-live-instance",
    type: "terminal",
    name: "Legacy evidence",
    hostId: HOST_ID,
    titleSource: "manual",
    cwd: "/legacy",
  });
  useEpicCanvasStore.setState((state) => ({
    closedTilePayloadsByTabId: {
      ...state.closedTilePayloadsByTabId,
      [tabId]: {
        "acknowledged-closed-instance": {
          node: {
            id: "acknowledged-closed",
            instanceId: "acknowledged-closed-instance",
            type: "terminal",
            name: "Acknowledged closed",
            hostId: HOST_ID,
            authority: "host",
            legacyFallback: {
              name: "Acknowledged closed",
              titleSource: "manual",
              cwd: "/work",
            },
          },
          pendingCreate: false,
        },
        "legacy-closed-instance": {
          node: {
            id: "legacy-closed",
            instanceId: "legacy-closed-instance",
            type: "terminal",
            name: "Legacy closed",
            hostId: HOST_ID,
            titleSource: "manual",
            cwd: "/legacy",
          },
          pendingCreate: false,
        },
      },
    },
  }));
}

function epicTerminalIds(): ReadonlySet<string> {
  const state = useEpicCanvasStore.getState();
  return new Set([
    ...Object.values(state.canvasByTabId).flatMap((canvas) =>
      Object.values(canvas?.tilesByInstanceId ?? {}).flatMap((ref) =>
        ref?.type === "terminal" ? [ref.id] : [],
      ),
    ),
    ...Object.values(state.closedTilePayloadsByTabId).flatMap((forTab) =>
      Object.values(forTab ?? {}).flatMap((payload) =>
        payload?.node.type === "terminal" ? [payload.node.id] : [],
      ),
    ),
  ]);
}

describe("usePlainTerminalAuthority integration", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    resetNegotiatedManifests();
    directory.websocketUrl = null;
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useLandingPanelStore.getState().resetForTests();
  });

  it("settles each production LogicalStream replacement after its open transition", async () => {
    recordCapableManifest();
    seedPresentationRefs();
    const test = fixture([terminal(1, null)]);
    const stream = new LogicalOrderingStreamClient();
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "logical-stream-first-frame",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.query.isSuccess).toBe(true),
    );

    act(() => {
      expect(stream.session.deliverServerFrame(stateFrame([]), null)).toBe(
        true,
      );
    });
    expect(
      test.queryClient.getQueryData<PlainTerminalCollection>(
        hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
      )?.streamStatus,
    ).toBe("open");
    expect(rendered.result.current.canMutate).toBe(false);
    expect(presentationRefsRemain()).toBe(false);

    act(() => {
      stream.session.deliverServerFrame(
        stateFrame([terminal(2, "buffered initial winner")]),
        null,
      );
      stream.session.deliverServerFrame(
        { kind: "initialized", hasBinaryPayload: false },
        null,
      );
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));
    expect(presentationRefsRemain()).toBe(false);

    act(() => {
      stream.session.notifyStatus("reconnecting", null, null);
      stream.session.deliverServerFrame(stateFrame([]), null);
      stream.session.deliverServerFrame(
        { kind: "initialized", hasBinaryPayload: false },
        null,
      );
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));
    expect(rendered.result.current.terminals).toEqual([]);
    expect(presentationRefsRemain()).toBe(false);
  });

  it("carries an accepted deferred deletion through stream replacement and fans out once", async () => {
    recordCapableManifest();
    seedDeferredDeletionRefs();
    const epicRemove = vi.spyOn(
      useEpicCanvasStore.getState(),
      "removeHostTerminalRefs",
    );
    const landingRemove = vi.spyOn(
      useLandingPanelStore.getState(),
      "removeHostTerminal",
    );
    epicRemove.mockClear();
    landingRemove.mockClear();
    const test = fixture([terminal(1, null)]);
    const first = new ControlledStreamClient("supported");
    const second = new ControlledStreamClient("supported");
    const rendered = renderHook(
      ({ streamClient }) =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient,
          capabilityIncarnation: "deferred-delete-replacement",
        }),
      { initialProps: { streamClient: first }, wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.query.isSuccess).toBe(true),
    );

    act(() => {
      first.session.emitStatus("open", null);
      first.session.emitFrame(stateFrame([terminal(1, null)]));
      first.session.emitFrame(stateFrame([]));
    });
    expect(deferredDeletionRefsRemain()).toBe(true);
    expect(
      getPlainTerminal(
        test.queryClient.getQueryData<PlainTerminalCollection>(
          hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
        ),
        HOST_ID,
        "terminal-1",
      ),
    ).toBeUndefined();
    rendered.rerender({ streamClient: second });
    await waitFor(() => expect(second.subscribeCount).toBe(1));
    act(() => {
      first.session.emitStatus("open", null);
      first.session.emitFrame(
        stateFrame([terminal(99, "late old generation")]),
      );
      first.session.emitInitialized();
      second.session.emitStatus("open", null);
      second.session.emitFrame(stateFrame([]));
      second.session.emitInitialized();
      first.session.emitStatus("closed", { kind: "caller" });
    });

    expect(deferredDeletionRefsRemain()).toBe(true);
    expect(epicRemove).not.toHaveBeenCalled();
    expect(landingRemove).not.toHaveBeenCalled();
    expect(
      getPlainTerminal(
        rendered.result.current.collection,
        HOST_ID,
        "terminal-1",
      ),
    ).toBeUndefined();
  });

  it("cancels a deferred deletion only for a genuinely higher accepted upsert", async () => {
    recordCapableManifest();
    seedDeferredDeletionRefs();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "deferred-delete-upsert-cancellation",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.query.isSuccess).toBe(true),
    );

    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([terminal(1, null)]));
      stream.session.emitStatus("reconnecting", null);
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([]));
      stream.session.emitFrame(stateFrame([terminal(2, "restored")]));
    });
    expect(deferredDeletionRefsRemain()).toBe(true);
    expect(
      getPlainTerminal(
        test.queryClient.getQueryData<PlainTerminalCollection>(
          hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
        ),
        HOST_ID,
        "terminal-1",
      )?.record.manualTitle,
    ).toBe("restored");

    act(() => {
      stream.session.emitFrame(stateFrame([terminal(3, "new lifecycle")]));
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));
    expect(
      getPlainTerminal(
        rendered.result.current.collection,
        HOST_ID,
        "terminal-1",
      )?.record.manualTitle,
    ).toBe("new lifecycle");
    expect(deferredDeletionRefsRemain()).toBe(true);
  });

  it("commits an omission from each settled replacement before a later upsert", async () => {
    recordCapableManifest();
    seedPresentationRefs();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "snapshot-buffered-upsert",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.terminals).toHaveLength(1),
    );

    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([]));
    });
    expect(presentationRefsRemain()).toBe(false);
    expect(rendered.result.current.canMutate).toBe(false);

    act(() => {
      stream.session.emitFrame(stateFrame([terminal(2, "buffered winner")]));
      stream.session.emitInitialized();
    });
    await waitFor(() => {
      expect(rendered.result.current.canMutate).toBe(true);
      expect(
        getPlainTerminal(
          rendered.result.current.collection,
          HOST_ID,
          "terminal-1",
        )?.record.manualTitle,
      ).toBe("buffered winner");
    });
    expect(presentationRefsRemain()).toBe(false);
  });

  it("sweeps only acknowledged epic pointers on initial omission settlement", async () => {
    recordCapableManifest();
    seedEpicOmissionEligibilityRefs();
    const test = fixture([]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "acknowledged-initial-omission",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.query.isSuccess).toBe(true),
    );

    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([]));
      stream.session.emitInitialized();
    });

    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));
    expect(epicTerminalIds()).toEqual(
      new Set(["legacy-live", "legacy-closed"]),
    );
  });

  it("preserves unacknowledged and pending landing refs on reconnect omission but explicit deletes sweep them", async () => {
    recordCapableManifest();
    const test = fixture([]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: INDEPENDENT_SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "landing-reconnect-eligibility",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.query.isSuccess).toBe(true),
    );
    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(scopedStateFrame([], "complete-local"));
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));

    useLandingPanelStore.getState().addTab({
      kind: "terminal",
      instanceId: "landing-acknowledged",
      sessionId: "landing-acknowledged",
      hostId: HOST_ID,
      cwd: "/work",
      name: "Acknowledged",
      titleSource: "manual",
      hostAuthorityAcknowledged: true,
    });
    useLandingPanelStore.getState().addTab({
      kind: "terminal",
      instanceId: "landing-legacy",
      sessionId: "landing-legacy",
      hostId: HOST_ID,
      cwd: "/legacy",
      name: "Legacy",
      titleSource: "manual",
      hostAuthorityAcknowledged: false,
    });
    useLandingPanelStore.getState().addTab({
      kind: "terminal",
      instanceId: "landing-pending",
      sessionId: "landing-pending",
      hostId: HOST_ID,
      cwd: "/pending",
      name: "Pending",
      titleSource: "default",
      hostAuthorityAcknowledged: false,
      pendingCreate: true,
    });

    act(() => {
      stream.session.emitStatus("reconnecting", null);
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(scopedStateFrame([], "complete-local"));
      stream.session.emitInitialized();
    });
    await waitFor(() =>
      expect(
        useLandingPanelStore.getState().tabs.map((tab) => tab.sessionId),
      ).toEqual(["landing-legacy", "landing-pending"]),
    );

    const legacyWinner = scopedTerminal({
      terminalId: "landing-legacy",
      scope: INDEPENDENT_SCOPE,
      revision: 1,
    });
    const importLegacy = vi.fn(() => {
      test.queryClient.setQueryData<PlainTerminalCollection>(
        hostQueryKeys.plainTerminals(HOST_ID, INDEPENDENT_SCOPE),
        (current) => upsertPlainTerminal(current, legacyWinner),
      );
      return Promise.resolve({
        status: "existing" as const,
        terminal: legacyWinner,
      });
    });
    await act(() =>
      reconcileCapableLandingTerminals({
        activeHostId: HOST_ID,
        capability: {
          status: "capable",
          schemaVersion: { major: 2, minor: 1 },
        },
        canMutate: true,
        closeTerminal: () => Promise.resolve(),
        importLegacyTerminal: importLegacy,
        providerLoginProviderFor: () => null,
        queryClient: test.queryClient,
      }),
    );
    expect(importLegacy).toHaveBeenCalledTimes(1);

    const pendingWinner = scopedTerminal({
      terminalId: "landing-pending",
      scope: INDEPENDENT_SCOPE,
      revision: 1,
    });
    const createPending = vi.fn(() => {
      test.queryClient.setQueryData<PlainTerminalCollection>(
        hostQueryKeys.plainTerminals(HOST_ID, INDEPENDENT_SCOPE),
        (current) => upsertPlainTerminal(current, pendingWinner),
      );
      return Promise.resolve(pendingWinner);
    });
    const bootstrap = renderHook(() => {
      const pending = useLandingPanelStore((state) =>
        landingTerminalTabs(state.tabs).find(
          (tab) => tab.instanceId === "landing-pending",
        ),
      );
      return useLandingTerminalDurableLifecycle({
        projectionStatus: "missing",
        pendingCreate: pending?.pendingCreate === true,
        active: true,
        canMutate: true,
        gridReady: true,
        dispatch: createPending,
        adopt: (winner) =>
          useLandingPanelStore
            .getState()
            .adoptHostTerminal("landing-pending", winner),
      });
    });
    await waitFor(() => expect(createPending).toHaveBeenCalledTimes(1));
    expect(
      useLandingPanelStore
        .getState()
        .tabs.find((tab) => tab.instanceId === "landing-pending"),
    ).toMatchObject({
      hostAuthorityAcknowledged: true,
      pendingCreate: false,
    });
    bootstrap.unmount();

    act(() => {
      stream.session.emitFrame(scopedStateFrame([], "complete-local"));
    });
    expect(
      useLandingPanelStore.getState().tabs.map((tab) => tab.sessionId),
    ).toEqual([]);
  });

  it("accepts initialization only for the current open episode's pending snapshot", async () => {
    recordCapableManifest();
    seedPresentationRefs();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "episode-marker-validation",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.query.isSuccess).toBe(true),
    );

    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(false));
    expect(presentationRefsRemain()).toBe(true);

    act(() => {
      stream.session.emitFrame(stateFrame([terminal(1, null)]));
      test.queryClient.setQueryData<PlainTerminalCollection>(
        hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
        (current) =>
          replacePlainTerminalSnapshot(current, [terminal(2, "newer epoch")]),
      );
      stream.session.emitInitialized();
    });
    expect(rendered.result.current.canMutate).toBe(false);

    act(() => {
      stream.session.emitFrame(stateFrame([terminal(3, null)]));
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));
    const settled = test.queryClient.getQueryData(
      hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
    );
    act(() => stream.session.emitInitialized());
    expect(
      test.queryClient.getQueryData(
        hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
      ),
    ).toBe(settled);

    act(() => {
      stream.session.emitStatus("reconnecting", null);
      stream.session.emitStatus("open", null);
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(false));
    expect(presentationRefsRemain()).toBe(true);

    act(() => {
      stream.session.emitFrame(stateFrame([terminal(2, null)]));
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));

    act(() => {
      stream.session.emitStatus("closed", { kind: "caller" });
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(false));
  });

  it.each(["true omission", "buffered delete"] as const)(
    "sweeps both surfaces once after a settled %s",
    async (scenario) => {
      recordCapableManifest();
      seedPresentationRefs();
      const epicRemove = vi.spyOn(
        useEpicCanvasStore.getState(),
        "removeHostTerminalRefs",
      );
      const landingRemove = vi.spyOn(
        useLandingPanelStore.getState(),
        "removeHostTerminal",
      );
      epicRemove.mockClear();
      landingRemove.mockClear();
      const test = fixture([terminal(1, null)]);
      const stream = new ControlledStreamClient("supported");
      const rendered = renderHook(
        () =>
          usePlainTerminalAuthority({
            hostId: HOST_ID,
            scope: SCOPE,
            client: test.client,
            streamClient: stream,
            capabilityIncarnation: scenario,
          }),
        { wrapper: test.Wrapper },
      );
      await waitFor(() =>
        expect(rendered.result.current.terminals).toHaveLength(1),
      );

      act(() => {
        stream.session.emitStatus("open", null);
        stream.session.emitFrame(
          stateFrame(scenario === "buffered delete" ? [terminal(1, null)] : []),
        );
        if (scenario === "buffered delete") {
          stream.session.emitFrame(stateFrame([]));
        }
        stream.session.emitInitialized();
      });
      await waitFor(() =>
        expect(rendered.result.current.terminals).toHaveLength(0),
      );
      expect(presentationRefsRemain()).toBe(false);
      expect(epicRemove).toHaveBeenCalledTimes(1);
      expect(landingRemove).toHaveBeenCalledTimes(1);
    },
  );

  it("seeds by list and converges snapshot/upsert/deleted frames across reconnect", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "1.0.0",
        }),
      { wrapper: test.Wrapper },
    );

    await waitFor(() => {
      expect(rendered.result.current.terminals).toHaveLength(1);
    });
    expect(rendered.result.current.canMutate).toBe(false);
    expect(stream.subscribeCount).toBe(1);

    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([terminal(1, null)]));
      stream.session.emitInitialized();
    });
    await waitFor(() => {
      expect(rendered.result.current.canMutate).toBe(true);
    });

    act(() => {
      stream.session.emitFrame(stateFrame([terminal(2, "updated")]));
    });
    await waitFor(() => {
      expect(rendered.result.current.terminals[0]?.record.manualTitle).toBe(
        "updated",
      );
    });

    act(() => {
      stream.session.emitStatus("reconnecting", null);
      stream.session.emitFrame(stateFrame([terminal(3, "buffered")]));
    });
    await waitFor(() => {
      expect(rendered.result.current.canMutate).toBe(false);
    });

    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([]));
      stream.session.emitInitialized();
    });
    await waitFor(() => {
      expect(rendered.result.current.terminals).toHaveLength(0);
    });
    expect(rendered.result.current.canMutate).toBe(true);
  });

  it("reads a held stream as reconnecting and a continued open as live without a new snapshot, but a null reconnect needs one", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "1.0.0",
        }),
      { wrapper: test.Wrapper },
    );
    const streamStatus = ():
      | PlainTerminalCollection["streamStatus"]
      | undefined =>
      test.queryClient.getQueryData<PlainTerminalCollection>(
        hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
      )?.streamStatus;
    await waitFor(() => {
      expect(rendered.result.current.terminals).toHaveLength(1);
    });
    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([terminal(1, null)]));
      stream.session.emitInitialized();
    });
    await waitFor(() => {
      expect(rendered.result.current.canMutate).toBe(true);
    });

    act(() => {
      stream.session.emitContinuity("reconnecting", "held");
    });
    expect(streamStatus()).toBe("reconnecting");
    await waitFor(() => {
      expect(rendered.result.current.canMutate).toBe(false);
    });
    expect(rendered.result.current.terminals).toHaveLength(1);

    act(() => {
      stream.session.emitContinuity("open", "continued");
    });
    expect(streamStatus()).toBe("open");
    await waitFor(() => {
      expect(rendered.result.current.canMutate).toBe(true);
    });

    // The hold ending is an ordinary reconnect: a fresh snapshot is owed.
    act(() => {
      stream.session.emitContinuity("reconnecting", "held");
      stream.session.emitContinuity("reconnecting", null);
      stream.session.emitContinuity("open", null);
    });
    await waitFor(() => {
      expect(rendered.result.current.canMutate).toBe(false);
    });
    act(() => {
      stream.session.emitFrame(stateFrame([]));
      stream.session.emitInitialized();
    });
    await waitFor(() => {
      expect(rendered.result.current.canMutate).toBe(true);
    });
  });

  it("keeps a fresh snapshot mutable across an availability-triggered list refetch", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "availability-refetch",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(
        test.messenger.calls.filter(
          (call) => call.method === "terminal.plain.list",
        ),
      ).toHaveLength(1),
    );
    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([terminal(1, null)]));
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));

    // Renamed to take the host explicitly once the no-arg form (which read
    // the runtime slot) was removed with it (redesign P4.2).
    act(() =>
      test.client.notifyHostAvailabilityRecovered(HOST_ID, "reconnect"),
    );
    await waitFor(() => {
      expect(
        test.messenger.calls.filter(
          (call) => call.method === "terminal.plain.list",
        ),
      ).toHaveLength(2);
      expect(rendered.result.current.collection?.streamSnapshotFresh).toBe(
        true,
      );
      expect(rendered.result.current.canMutate).toBe(true);
    });
  });

  it("keeps a new client on legacy authority when the old host lacks the family", () => {
    recordNegotiatedHostManifest(HOST_ID, {
      "host.status": { major: 1, minor: 0 },
    });
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "old",
        }),
      { wrapper: test.Wrapper },
    );
    expect(rendered.result.current.capability).toEqual({ status: "legacy" });
    expect(rendered.result.current.query.fetchStatus).toBe("idle");
    expect(stream.subscribeCount).toBe(0);
  });

  it("uses the frozen local authority when a new client connects to an RC host", async () => {
    recordLocalCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    stream.setNegotiatedVersion({ major: 1, minor: 0 });
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "rc-host",
        }),
      { wrapper: test.Wrapper },
    );

    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        terminals: [
          {
            ...terminal(1, null),
            runtime: { status: "dormant" },
          },
        ],
      });
      stream.session.emitFrame({
        kind: "initialized",
        hasBinaryPayload: false,
      });
    });

    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));
    expect(rendered.result.current.capability).toEqual({
      status: "capable",
      schemaVersion: { major: 1, minor: 0 },
    });
    expect(rendered.result.current.coverage).toBe("partial-serving-host");
    expect(rendered.result.current.terminals).toEqual([terminal(1, null)]);
  });

  it("starts when support becomes available without replacing the established session", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("unsupported");
    renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "support-transition",
        }),
      { wrapper: test.Wrapper },
    );
    expect(stream.subscribeCount).toBe(0);

    act(() => stream.setSupport("supported"));
    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    act(() => stream.setSupport("unknown"));
    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    expect(stream.session.closeCount).toBe(0);
  });

  it("preserves an established and reconnecting session across registry reset", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("unknown");
    renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "registry-reset",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() => expect(stream.subscribeCount).toBe(1));

    act(() => stream.setSupport("supported"));
    expect(stream.subscribeCount).toBe(1);
    act(() => {
      stream.session.emitStatus("reconnecting", null);
      stream.setSupport("unknown");
    });
    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    expect(stream.session.closeCount).toBe(0);
  });

  it("opens a new list stream on the ready edge when the first one was held before any frame and no resume continues it", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "held-before-first-frame",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    const held = stream.session;

    act(() => {
      held.emitContinuity("reconnecting", "held");
      stream.fireAvailabilityRecovered();
    });

    expect(held.closeCount).toBe(1);
    expect(stream.subscribeCount).toBe(2);
    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([terminal(1, null)]));
      stream.session.emitInitialized();
    });
    await waitFor(() =>
      expect(rendered.result.current.collection).toMatchObject({
        streamStatus: "open",
        streamSnapshotFresh: true,
      }),
    );
  });

  it("retries a fatal incompatibility only for a newer capability incarnation", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      ({ capabilityIncarnation }) =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation,
        }),
      {
        initialProps: { capabilityIncarnation: "host-v1" },
        wrapper: test.Wrapper,
      },
    );
    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    const incompatibleSession = stream.session;
    act(() => {
      incompatibleSession.emitStatus("closed", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "INCOMPATIBLE",
          reason: "old host lacks terminal.plain.subscribeList",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
      incompatibleSession.emitInitialized();
      stream.setSupport("unsupported");
      stream.setSupport("unknown");
    });
    await waitFor(() =>
      expect(rendered.result.current.capability.status).toBe("legacy"),
    );
    expect(stream.subscribeCount).toBe(1);
    expect(incompatibleSession.closeCount).toBe(0);

    rendered.rerender({ capabilityIncarnation: "host-v2" });
    await waitFor(() => expect(stream.subscribeCount).toBe(2));
    expect(incompatibleSession.closeCount).toBe(1);
    act(() => {
      stream.setSupport("supported");
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([terminal(2, "upgraded")]));
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));

    rendered.unmount();
    expect(stream.session.closeCount).toBe(1);
  });

  it.each(["open", "reconnecting"] as const)(
    "keeps a stream that is %s when only the host's version moved",
    async (status) => {
      recordCapableManifest();
      const test = fixture([terminal(1, null)]);
      const stream = new ControlledStreamClient("supported");
      const rendered = renderVersioned(test, stream, "host-v1");
      await waitFor(() => expect(stream.subscribeCount).toBe(1));
      act(() => {
        stream.session.emitStatus("open", null);
        stream.session.emitFrame(stateFrame([terminal(1, "kept")]));
        stream.session.emitStatus(status, null);
      });

      rendered.rerender({ capabilityIncarnation: "host-v2" });
      expect(stream.subscribeCount).toBe(1);
      expect(stream.session.closeCount).toBe(0);
      expect(rendered.result.current.terminals[0]?.record.manualTitle).toBe(
        "kept",
      );

      rendered.unmount();
      expect(stream.session.closeCount).toBe(1);
    },
  );

  it("replaces an open stream when the host moved to another address", async () => {
    recordCapableManifest();
    directory.websocketUrl = "ws://127.0.0.1:4001/stream";
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderVersioned(test, stream, "host-v1");
    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    const before = stream.session;
    act(() => before.emitStatus("open", null));

    directory.websocketUrl = "ws://127.0.0.1:4002/stream";
    rendered.rerender({ capabilityIncarnation: "host-v1" });
    expect(stream.subscribeCount).toBe(2);
    expect(before.closeCount).toBe(1);
    expect(stream.session.closeCount).toBe(0);

    rendered.unmount();
    expect(stream.session.closeCount).toBe(1);
  });

  it("leaves two surfaces on the one open stream as each learns of the new version", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const sidebar = renderVersioned(test, stream, "host-v1");
    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    const tab = renderVersioned(test, stream, "host-v1");
    await waitFor(() => expect(tab.result.current.query.isSuccess).toBe(true));
    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([terminal(1, "shared")]));
    });

    tab.rerender({ capabilityIncarnation: "host-v2" });
    expect(stream.subscribeCount).toBe(1);
    sidebar.rerender({ capabilityIncarnation: "host-v2" });
    expect(stream.subscribeCount).toBe(1);
    expect(stream.session.closeCount).toBe(0);

    sidebar.unmount();
    expect(stream.session.closeCount).toBe(0);
    expect(tab.result.current.canMutate).toBe(true);
    tab.unmount();
    expect(stream.session.closeCount).toBe(1);
  });

  it("replaces a refused stream two surfaces share once, not once for each", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const stream = new ControlledStreamClient("supported");
    const sidebar = renderVersioned(test, stream, "host-v1");
    await waitFor(() => expect(stream.subscribeCount).toBe(1));
    const tab = renderVersioned(test, stream, "host-v1");
    await waitFor(() => expect(tab.result.current.query.isSuccess).toBe(true));
    act(() =>
      stream.session.emitStatus("closed", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "INCOMPATIBLE",
          reason: "old host lacks terminal.plain.subscribeList",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      }),
    );

    tab.rerender({ capabilityIncarnation: "host-v2" });
    expect(stream.subscribeCount).toBe(2);
    act(() => stream.session.emitStatus("open", null));
    sidebar.rerender({ capabilityIncarnation: "host-v2" });
    expect(stream.subscribeCount).toBe(2);
    expect(stream.session.closeCount).toBe(0);
  });

  it("replaces only an actual client generation and closes it on unmount", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const first = new ControlledStreamClient("supported");
    const second = new ControlledStreamClient("supported");
    const rendered = renderHook(
      ({ streamClient }) =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient,
          capabilityIncarnation: "client-generation",
        }),
      { initialProps: { streamClient: first }, wrapper: test.Wrapper },
    );
    await waitFor(() => expect(first.subscribeCount).toBe(1));
    act(() => {
      first.session.emitStatus("open", null);
      first.session.emitFrame(stateFrame([terminal(1, null)]));
    });

    rendered.rerender({ streamClient: second });
    await waitFor(() => expect(second.subscribeCount).toBe(1));
    expect(first.session.closeCount).toBe(1);
    act(() => {
      second.session.emitStatus("open", null);
      second.session.emitInitialized();
      first.session.emitInitialized();
    });
    expect(rendered.result.current.canMutate).toBe(false);
    act(() => {
      second.session.emitFrame(stateFrame([terminal(2, "new generation")]));
      second.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));

    rendered.unmount();
    expect(second.session.closeCount).toBe(1);
  });

  it("shares one stream until the final owner unmounts", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const firstStream = new ControlledStreamClient("supported");
    const secondStream = new ControlledStreamClient("supported");
    const renderOwner = (streamClient: ControlledStreamClient) =>
      renderHook(
        () =>
          usePlainTerminalAuthority({
            hostId: HOST_ID,
            scope: SCOPE,
            client: test.client,
            streamClient,
            capabilityIncarnation: "shared-owner",
          }),
        { wrapper: test.Wrapper },
      );
    const first = renderOwner(firstStream);
    const second = renderOwner(secondStream);

    await waitFor(() => expect(firstStream.subscribeCount).toBe(1));
    expect(secondStream.subscribeCount).toBe(0);
    act(() => {
      firstStream.session.emitStatus("open", null);
      firstStream.session.emitFrame(stateFrame([terminal(1, null)]));
      firstStream.session.emitInitialized();
    });
    await waitFor(() => {
      expect(first.result.current.canMutate).toBe(true);
      expect(second.result.current.canMutate).toBe(true);
    });

    first.unmount();
    expect(firstStream.session.closeCount).toBe(0);
    expect(second.result.current.canMutate).toBe(true);

    act(() => firstStream.session.emitStatus("reconnecting", null));
    await waitFor(() => expect(second.result.current.canMutate).toBe(false));
    act(() => {
      firstStream.session.emitStatus("open", null);
      firstStream.session.emitFrame(stateFrame([terminal(2, "reconnected")]));
      firstStream.session.emitInitialized();
    });
    await waitFor(() => expect(second.result.current.canMutate).toBe(true));
    expect(firstStream.subscribeCount).toBe(1);
    expect(secondStream.subscribeCount).toBe(0);

    second.unmount();
    expect(firstStream.session.closeCount).toBe(1);
    expect(
      test.queryClient.getQueryData<{
        readonly streamStatus: StreamConnectionStatus | null;
        readonly streamSnapshotFresh: boolean;
      }>(hostQueryKeys.plainTerminals(HOST_ID, SCOPE)),
    ).toMatchObject({ streamStatus: "closed", streamSnapshotFresh: false });
  });

  it.each(["panel-first", "bridge-first"] as const)(
    "hands a staggered transport generation across two consumers with %s final unmount",
    async (unmountOrder) => {
      recordCapableManifest();
      const test = fixture([terminal(1, null)]);
      const oldPanelStream = new ControlledStreamClient("supported");
      const oldBridgeStream = new ControlledStreamClient("supported");
      const newPanelStream = new ControlledStreamClient("supported");
      const newBridgeStream = new ControlledStreamClient("supported");
      const oldPanelBinding = {
        client: oldPanelStream,
        transportKey: "transport-old",
        pin: vi.fn(),
        unpin: vi.fn(),
      } satisfies HostStreamClientBinding;
      const oldBridgeBinding = {
        client: oldBridgeStream,
        transportKey: "transport-old",
        pin: vi.fn(),
        unpin: vi.fn(),
      } satisfies HostStreamClientBinding;
      const newPanelBinding = {
        client: newPanelStream,
        transportKey: "transport-new",
        pin: vi.fn(),
        unpin: vi.fn(),
      } satisfies HostStreamClientBinding;
      const newBridgeBinding = {
        client: newBridgeStream,
        transportKey: "transport-new",
        pin: vi.fn(),
        unpin: vi.fn(),
      } satisfies HostStreamClientBinding;
      const renderOwner = (initialBinding: HostStreamClientBinding) =>
        renderHook(
          ({ binding }: { readonly binding: HostStreamClientBinding }) =>
            usePlainTerminalAuthority({
              hostId: HOST_ID,
              scope: SCOPE,
              client: test.client,
              streamClient: binding.client,
              streamBinding: binding,
              capabilityIncarnation: "stable-capability",
            }),
          {
            initialProps: { binding: initialBinding },
            wrapper: test.Wrapper,
          },
        );

      const panel = renderOwner(oldPanelBinding);
      await waitFor(() => expect(oldPanelStream.subscribeCount).toBe(1));
      const bridge = renderOwner(oldBridgeBinding);
      await waitFor(() =>
        expect(bridge.result.current.query.isSuccess).toBe(true),
      );
      expect(oldPanelBinding.pin).toHaveBeenCalledTimes(1);
      expect(oldBridgeBinding.pin).not.toHaveBeenCalled();
      expect(oldBridgeStream.subscribeCount).toBe(0);
      const initialListRequestCount = test.messenger.calls.filter(
        (call) => call.method === "terminal.plain.list",
      ).length;

      act(() => {
        oldPanelStream.session.emitStatus("open", null);
        oldPanelStream.session.emitFrame(
          stateFrame([terminal(1, "old-generation")]),
        );
        oldPanelStream.session.emitInitialized();
      });
      await waitFor(() => {
        expect(panel.result.current.canMutate).toBe(true);
        expect(bridge.result.current.canMutate).toBe(true);
      });

      panel.rerender({ binding: newPanelBinding });
      await waitFor(() => expect(newPanelStream.subscribeCount).toBe(1));
      expect(oldPanelStream.session.closeCount).toBe(1);
      expect(oldPanelBinding.unpin).toHaveBeenCalledTimes(1);
      expect(newPanelBinding.pin).toHaveBeenCalledTimes(1);
      expect(oldBridgeStream.subscribeCount).toBe(0);

      bridge.rerender({ binding: newBridgeBinding });
      await waitFor(() => expect(newBridgeBinding.pin).not.toHaveBeenCalled());
      expect(newBridgeStream.subscribeCount).toBe(0);
      expect(newPanelStream.subscribeCount).toBe(1);
      expect(oldPanelStream.session.closeCount).toBe(1);
      expect(oldBridgeBinding.unpin).not.toHaveBeenCalled();

      act(() => {
        newPanelStream.session.emitStatus("open", null);
        newPanelStream.session.emitFrame(
          stateFrame([terminal(2, "new-generation")]),
        );
        newPanelStream.session.emitInitialized();
      });
      await waitFor(() => {
        expect(panel.result.current.canMutate).toBe(true);
        expect(bridge.result.current.canMutate).toBe(true);
        expect(bridge.result.current.terminals[0]?.record.manualTitle).toBe(
          "new-generation",
        );
      });

      act(() => newPanelStream.session.emitStatus("reconnecting", null));
      await waitFor(() => {
        expect(panel.result.current.canMutate).toBe(false);
        expect(bridge.result.current.canMutate).toBe(false);
      });
      act(() => {
        newPanelStream.session.emitStatus("open", null);
        newPanelStream.session.emitFrame(
          stateFrame([terminal(3, "fresh-again")]),
        );
        newPanelStream.session.emitInitialized();
      });
      await waitFor(() => {
        expect(panel.result.current.canMutate).toBe(true);
        expect(bridge.result.current.canMutate).toBe(true);
      });

      const firstUnmount = unmountOrder === "panel-first" ? panel : bridge;
      const finalUnmount = unmountOrder === "panel-first" ? bridge : panel;
      firstUnmount.unmount();
      expect(newPanelStream.session.closeCount).toBe(0);
      expect(newPanelBinding.unpin).not.toHaveBeenCalled();
      finalUnmount.unmount();
      expect(newPanelStream.session.closeCount).toBe(1);
      expect(newPanelBinding.unpin).toHaveBeenCalledTimes(1);
      expect(newPanelStream.subscribeCount).toBe(1);
      expect(newBridgeStream.subscribeCount).toBe(0);
      expect(oldPanelBinding.unpin).toHaveBeenCalledTimes(1);
      expect(
        test.messenger.calls.filter(
          (call) => call.method === "terminal.plain.list",
        ),
      ).toHaveLength(initialListRequestCount);
    },
  );

  it("prunes a late closed-only epic ref from a retained tombstone without a unary response", async () => {
    recordCapableManifest();
    const test = fixture([]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "closed-only-retained-tombstone",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.query.isSuccess).toBe(true),
    );

    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([]));
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));

    act(() => {
      stream.session.emitFrame(stateFrame([]));
    });
    expect(
      getPlainTerminal(
        test.queryClient.getQueryData<PlainTerminalCollection>(
          hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
        ),
        HOST_ID,
        "terminal-1",
      ),
    ).toBeUndefined();

    act(() => {
      stream.session.emitStatus("reconnecting", null);
    });
    expect(
      test.queryClient.getQueryData<PlainTerminalCollection>(
        hostQueryKeys.plainTerminals(HOST_ID, SCOPE),
      )?.streamStatus,
    ).toBe("reconnecting");
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(false));

    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab("epic-1", "Epic");
    act(() => {
      store.openTileInTab(tabId, {
        id: "terminal-1",
        instanceId: "late-legacy-live",
        type: "terminal",
        name: "Late legacy",
        hostId: HOST_ID,
        titleSource: "manual",
        cwd: "/legacy",
      });
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (canvas === undefined) throw new Error("expected canvas");
      useEpicCanvasStore.setState((state) => ({
        canvasByTabId: {
          ...state.canvasByTabId,
          [tabId]: {
            ...canvas,
            root: {
              kind: "pane",
              id: "pane-late",
              tabInstanceIds: [
                "late-future",
                "late-agent",
                "late-other-host",
                "late-other-id",
              ],
              activeTabId: "late-future",
              previewTabId: null,
              activationHistory: [
                "late-future",
                "late-agent",
                "late-other-host",
                "late-other-id",
              ],
            },
            activePaneId: "pane-late",
            tilesByInstanceId: {
              "late-future": {
                id: "terminal-1",
                instanceId: "late-future",
                type: "terminal",
                name: "Future authority",
                hostId: HOST_ID,
                authority: "unsupported",
                rawAuthority: "future-v2",
                legacyFallback: {
                  name: "Future authority",
                  titleSource: "manual",
                  cwd: "/repo",
                },
              },
              "late-agent": {
                id: "terminal-1",
                instanceId: "late-agent",
                type: "chat",
                name: "Agent",
                hostId: HOST_ID,
              },
              "late-other-host": {
                id: "terminal-1",
                instanceId: "late-other-host",
                type: "terminal",
                name: "Other host",
                hostId: "other-host",
                titleSource: "manual",
                cwd: "/other-host",
              },
              "late-other-id": {
                id: "terminal-other",
                instanceId: "late-other-id",
                type: "terminal",
                name: "Other terminal",
                hostId: HOST_ID,
                titleSource: "manual",
                cwd: "/other",
              },
            },
          },
        },
        closedTilePayloadsByTabId: {
          ...state.closedTilePayloadsByTabId,
          [tabId]: {
            "late-legacy-live": {
              node: {
                id: "terminal-1",
                instanceId: "late-legacy-live",
                type: "terminal",
                name: "Late legacy",
                hostId: HOST_ID,
                titleSource: "manual",
                cwd: "/legacy",
              },
              pendingCreate: false,
            },
          },
        },
      }));
    });

    expect(
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        "late-legacy-live"
      ],
    ).toBeDefined();

    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([]));
      stream.session.emitInitialized();
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));

    expect(
      test.messenger.calls.filter(
        (call) =>
          call.method === "terminal.plain.importLegacy" ||
          call.method === "terminal.plain.close",
      ),
    ).toEqual([]);
    expect(epicTerminalIds()).toEqual(
      new Set(["terminal-1", "terminal-other"]),
    );
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        "late-future"
      ],
    ).toBeDefined();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        "late-agent"
      ],
    ).toBeDefined();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        "late-other-host"
      ],
    ).toBeDefined();
    expect(
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        "late-other-id"
      ],
    ).toBeDefined();
  });

  it("keeps the same terminalId on two hosts distinct and exposes coverage", async () => {
    recordCapableManifest();
    const local = terminal(1, "local");
    const remote = {
      ...terminal(1, "remote"),
      record: { ...terminal(1, "remote").record, hostId: "host-b" },
    };
    const test = fixture([local, remote]);
    const stream = new ControlledStreamClient("supported");
    const rendered = renderHook(
      () =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient: stream,
          capabilityIncarnation: "fleet-identity",
        }),
      { wrapper: test.Wrapper },
    );
    await waitFor(() =>
      expect(rendered.result.current.terminals).toHaveLength(2),
    );
    act(() => {
      stream.session.emitStatus("open", null);
      stream.session.emitFrame(stateFrame([local, remote]));
    });
    await waitFor(() => expect(rendered.result.current.canMutate).toBe(true));
    expect(rendered.result.current.coverage).toBe("complete-fleet");
    expect(
      getPlainTerminal(
        rendered.result.current.collection,
        HOST_ID,
        "terminal-1",
      )?.record.manualTitle,
    ).toBe("local");
    expect(
      getPlainTerminal(
        rendered.result.current.collection,
        "host-b",
        "terminal-1",
      )?.record.manualTitle,
    ).toBe("remote");

    act(() => {
      stream.session.emitFrame(
        scopedStateFrame([local], "partial-serving-host"),
      );
    });
    await waitFor(() =>
      expect(rendered.result.current.coverage).toBe("partial-serving-host"),
    );
    expect(rendered.result.current.servingHostId).toBe(HOST_ID);
    expect(
      getPlainTerminal(
        rendered.result.current.collection,
        "host-b",
        "terminal-1",
      ),
    ).toBeUndefined();

    act(() => {
      stream.session.emitFrame(stateFrame([remote]));
    });
    await waitFor(() =>
      expect(rendered.result.current.coverage).toBe("complete-fleet"),
    );
    expect(
      getPlainTerminal(
        rendered.result.current.collection,
        HOST_ID,
        "terminal-1",
      ),
    ).toBeUndefined();
    expect(
      getPlainTerminal(
        rendered.result.current.collection,
        "host-b",
        "terminal-1",
      )?.record.manualTitle,
    ).toBe("remote");
  });

  it("rejects stale frames from a closed session after replacement", async () => {
    recordCapableManifest();
    const test = fixture([terminal(1, null)]);
    const first = new ControlledStreamClient("supported");
    const second = new ControlledStreamClient("supported");
    const rendered = renderHook(
      ({ streamClient }) =>
        usePlainTerminalAuthority({
          hostId: HOST_ID,
          scope: SCOPE,
          client: test.client,
          streamClient,
          capabilityIncarnation: "stale-session",
        }),
      { initialProps: { streamClient: first }, wrapper: test.Wrapper },
    );
    await waitFor(() => expect(first.subscribeCount).toBe(1));
    act(() => {
      first.session.emitStatus("open", null);
      first.session.emitFrame(stateFrame([terminal(1, "old")]));
    });
    rendered.rerender({ streamClient: second });
    await waitFor(() => expect(second.subscribeCount).toBe(1));
    act(() => {
      second.session.emitStatus("open", null);
      second.session.emitFrame(stateFrame([terminal(2, "new")]));
      first.session.emitFrame(stateFrame([terminal(99, "stale")]));
    });
    await waitFor(() =>
      expect(
        getPlainTerminal(
          rendered.result.current.collection,
          HOST_ID,
          "terminal-1",
        )?.record.manualTitle,
      ).toBe("new"),
    );
  });
});
