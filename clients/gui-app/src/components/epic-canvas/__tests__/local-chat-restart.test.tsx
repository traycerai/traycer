import { registerHostPickerDirectory } from "@/hooks/host/use-host-picker-list";
import { uiQueryKeys } from "@/lib/query-keys";
import { setAppLogLevel } from "@/lib/logger";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  initLogger,
  log,
} from "../../../../../desktop/src/electron-main/app/logger";
import { readChatLease } from "@/lib/host/renderer-selection-kernel";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  MOCK_HOST_ENTRY,
  placeFreshPoolTile,
  chatHarness,
  advanceElapsedTimeWithListClock,
  cloudChatListTestState,
  installChatTileSuiteHooks,
  installCompletePoolTaskWorker,
  poolChatRoutingTestState,
  poolComposerActionsTestState,
  poolTaskStateSnapshot,
  poolTaskStatusSnapshot,
  poolWindowedSnapshot,
  publishPoolDirectoryChange,
  chatTileTestTree,
} from "./chat-tile-test-support";
import { __resetChatOpenExpectationsForTests } from "@/lib/chats/chat-open-expectations";
import {
  tagRecordedChatTile,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import * as transcript from "@/lib/chats/transcript-index-to-open";
import { SelectionAuthorityChannels } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import {
  localAttachmentEligible,
  primaryHistory,
  useLocalChatAttachmentLog,
} from "../renderers/use-local-chat-attachment-log";
import { act, render, renderHook } from "@testing-library/react";
import { useContext, useEffect, type ContextType } from "react";
import { QueryClient } from "@tanstack/react-query";
import { onTestFinished } from "vitest";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { ChatServingWitnessProvider } from "@/providers/chat-serving-witness-provider";
import { HostStreamProvider } from "@/lib/host/stream-runtime";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import * as runtime from "@/lib/host/runtime";
import { useHostBinding as useFixtureBinding } from "@/lib/host";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { type DesktopLocalHostOutageSignalOptions } from "../../../../../desktop/src/electron-main/selection/desktop-selection-ports";
vi.mock(
  "../../../../../desktop/src/electron-main/host/local-host-identity",
  () => ({}),
);
vi.mock(
  "../../../../../desktop/src/electron-main/host/registered-host-list",
  () => ({}),
);
import { describe, expect, it, vi, afterEach } from "vitest";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import * as registry from "@/lib/registries/chat-session-registry";
import { holdChatSession } from "@/stores/chats/test-support/held-chat-session";
import {
  NegotiatingChatClient,
  type WireOpen,
} from "@/lib/registries/__tests__/negotiating-chat-wire";
import { dialableHostEndpoint } from "@/lib/host/transport-key";
import {
  type DurableStreamTransport,
  openDurableStreamTransport,
} from "@/lib/host/durable-stream-transport";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import {
  FakeNativeWebSocket,
  liveBearer,
  newProvider,
  openAckFrame,
  signIn,
} from "@traycer-clients/shared/test-fixtures/dial-gate-harness";
import { STRUCTURED_LOG_PREFIX } from "@traycer-clients/shared/platform/console-breadcrumb";
import type { AppLogFields } from "@/lib/logger";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { forgetLocalDiscovery } from "@traycer-clients/shared/host-transport/remote/local-fallback-stream-client";
import {
  ChunkReassembler,
  encodeMuxMessageBody,
} from "@traycer/protocol/host-transport/chunking";
import {
  decodeMuxFrame,
  encodeMuxFrame,
  MuxFrameType,
  QosClass,
  SESSION_CONTROL_STREAM_ID,
  type MuxFrameTypeValue,
} from "@traycer/protocol/host-transport/mux";
import { CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR } from "@traycer/protocol/host/agent/gui/subscribe";

import { acquireRendererSelectionKernel } from "@/lib/host/renderer-selection-kernel";
import { mountSelectionAuthorityBridge } from "@/lib/host/selection-authority-bridge";
import { transportEvidenceRelay as relay } from "@/lib/host/transport-evidence";
import { useNotificationsServingHost } from "@/hooks/host/use-notifications-serving-host-entry";
import { useHostStreamClientBindingWithDemand } from "@/hooks/host/use-host-stream-client-for";
import { openAgentActivityStream } from "@/stores/agent-activity-store";
import { openHostNotificationsStream } from "@/stores/notifications/host-notifications-store";
import { acquireHostConnection } from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  InMemoryAuthorityIdentitySource,
  InMemoryHostFleetSource,
} from "@traycer-clients/shared/host-selection/in-process-selection-authority";
import type {
  HostFleetEntry,
  SelectionAuthoritySnapshot,
} from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { SelectionAuthorityEngineImpl } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { registerSelectionAuthorityIpc } from "../../../../../desktop/src/electron-main/ipc/selection-authority-ipc";
import { buildSelectionAuthorityBridge } from "../../../../../desktop/src/electron-preload/selection-authority-bridge";
import { EventEmitter } from "node:events";

// Only the channel, external services and Electron application are doubles.
// Use the production parsers, attachment, window attribution, report, fanout
// and renderer store bridge. No fixture publishes snapshots for these cases.
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined)
    throw new Error("Missing IPC registration");
  return value;
}
type Handler = (event: unknown, ...args: unknown[]) => unknown;
const wire = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  events: null as EventEmitter | null,
  fleet: null as InMemoryHostFleetSource | null,
  hosts: [] as HostFleetEntry[],
  dropLease: false,
  detach: null as null | (() => void),
  deliveries: [] as number[],
  revisions: [] as number[],
  ensureReady: () => Promise.resolve({ ok: true as const }),
}));
vi.mock("../../../../../desktop/node_modules/electron/index.js", () => ({
  app: { getPath: () => ".", on() {}, off() {}, getVersion: () => "2.0.0" },
  ipcRenderer: {
    on: (name: string, cb: Handler) => required(wire.events).on(name, cb),
    removeListener: (name: string, cb: Handler) =>
      required(wire.events).off(name, cb),
    sendSync: (name: string) => required(wire.handlers.get(name))({}),
    invoke: async (name: string, ...args: unknown[]) => {
      await Promise.resolve();
      return required(wire.handlers.get(name))({}, ...structuredClone(args));
    },
  },
}));
vi.mock("../../../../../desktop/src/config", () => ({
  isDevBuild: false,
  config: { poolBaseUrl: "https://pool.example.com" },
}));
vi.mock(
  "../../../../../desktop/src/electron-main/app/desktop-log-level",
  () => ({
    readDesktopLogLevelSync: () => "info",
    applyDesktopLogLevel: () => {},
  }),
);
vi.mock(
  "../../../../../desktop/src/electron-main/ipc/registered-hosts-broadcast",
  () => ({
    createRegisteredHostsPublisher: () => () => {},
    registerRegisteredHostsBroadcast() {},
  }),
);
vi.mock(
  "../../../../../desktop/src/electron-main/ipc/host-controller-status-broadcast",
  () => ({
    hasMutationStatus: (c: object) => "onMutationStatus" in c,
  }),
);
vi.mock(
  "../../../../../desktop/src/electron-main/selection/local-host-inventory-subscription",
  () => ({
    createLocalHostInventoryStreamClient: () => () => {},
    startLocalHostInventorySubscription: () => ({ dispose() {} }),
  }),
);
vi.mock(
  "../../../../../desktop/src/electron-main/selection/desktop-selection-ports",
  async (original) => ({
    ...(await original<
      typeof import("../../../../../desktop/src/electron-main/selection/desktop-selection-ports")
    >()),
    DesktopAuthorityIdentitySource: class {
      constructor() {
        return Object.assign(new InMemoryAuthorityIdentitySource(owner), {
          dispose() {},
        });
      }
    },
    DesktopHostFleetSource: class {
      constructor() {
        const fleet = new InMemoryHostFleetSource({
          revision: 0,
          identityGeneration: 0,
          localHostId: HOST_ID,
          hosts: wire.hosts,
        });
        wire.fleet = fleet;
        return Object.assign(fleet, {
          refresh: () => fleet.publish(0, HOST_ID, wire.hosts),
          dispose() {},
        });
      }
    },
    createDesktopLocalHostEnsurePort: () => ({ ensureReady: wire.ensureReady }),
  }),
);
async function desktopAuthority(
  hosts: typeof wire.hosts,
  ensureReady: typeof wire.ensureReady,
  setMutation: (emit: (status: { mutation: unknown }) => void) => void,
) {
  wire.events = new EventEmitter();
  wire.handlers.clear();
  const scans = vi.spyOn(
    SelectionAuthorityEngineImpl.prototype,
    "visitLocalSessions",
  );
  wire.hosts = hosts;
  wire.ensureReady = ensureReady;
  const register = (channel: string, fn: Handler) => {
    wire.handlers.set(channel, fn);
  };
  const bridge = {
    authSession: new EventEmitter(),
    disposeFns: [] as (() => void)[],
    options: {
      hostController: {
        onMutationStatus(fn: (value: unknown) => void) {
          setMutation(({ mutation }) => fn(mutation));
          return () => {};
        },
        getStatus: () => new Promise(() => {}),
      },
    },
    windowRegistry: Object.assign(new EventEmitter(), {
      records: () => [{ windowId: "test-window" }],
    }),
    handleSync: register,
    handleInvoke: register,
    resolveSenderWindowId: () => "test-window",
    fanOut: (channel: string, data: unknown) => {
      if (
        wire.dropLease &&
        channel === SelectionAuthorityChannels.event.leasesChanged
      )
        return;
      required(wire.events).emit(channel, {}, structuredClone(data));
      if (channel !== SelectionAuthorityChannels.event.leasesChanged) return;
      wire.deliveries.push(Date.now());
      wire.revisions.push((data as { revision: number }).revision);
      const detach = wire.detach;
      if (!detach) return;
      wire.detach = null;
      bridge.windowRegistry.records = () => [];
      bridge.windowRegistry.emit("change");
      detach();
    },
    selectionSnapshot: undefined as
      | undefined
      | (() => SelectionAuthoritySnapshot),
  };
  const ipc: { selectionSnapshot?: () => SelectionAuthoritySnapshot } = bridge;
  registerSelectionAuthorityIpc(
    ipc as Parameters<typeof registerSelectionAuthorityIpc>[0],
  );
  const client = buildSelectionAuthorityBridge();
  // The real renderer lives for the page. Release its module-wide binding
  // between cases, before another renderer attaches.
  const bind = vi.spyOn(relay, "bind");
  const kernel = acquireRendererSelectionKernel(client);
  const binding = bind.mock.results.at(-1);
  if (binding?.type !== "return") throw new Error("No renderer relay");
  const unbind = binding.value;
  bind.mockRestore();
  // Retain just the bridge's subscription so a lost delivery can be tested
  // after the kernel advances, without writing to the store.
  const listen = vi.spyOn(kernel, "onChange");
  const store = mountSelectionAuthorityBridge({ client, kernel });
  const subscription = listen.mock.results.at(-1);
  if (subscription?.type !== "return") throw new Error("No store bridge");
  const storeUpdates = subscription.value;
  listen.mockRestore();
  onTestFinished(() => {
    relay.sessionLost(other, "fixture-other", "remote-relay");
    relay.sessionLost(POOL_HOST_ID, "fixture-pool", "pool-direct");
    unbind();
    store.dispose();
    kernel.dispose();
    for (const dispose of bridge.disposeFns) dispose();
  });
  await advanceLegendListTime(0);
  expect(kernel.snapshot().attached).toBe(true);
  return {
    scans,
    storeUpdates,
    disposeMain() {
      for (const dispose of bridge.disposeFns.splice(0)) dispose();
    },
    snapshot: () => required(bridge.selectionSnapshot)(),
    fleetComputers: () => hosts,
    hasLiveTransport: (id: string) => !!relay.currentSessionIdFor(id),
  };
}

// Mount the real local notification readers on the local directory entry.
// Supply signed-in, settled personal mode, without desktop toast chrome.
function LocalReaders() {
  const { entry } = useNotificationsServingHost();
  const binding = useHostStreamClientBindingWithDemand(entry, null, undefined);
  const client = binding?.client;
  useEffect(() => {
    if (!entry || !client) return;
    const hostId = entry.hostId;
    const lease = acquireHostConnection(hostId);
    const activity = openAgentActivityStream({
      hostId,
      reconnectEngine: lease.reconnect,
      wsStreamClient: client,
      onAuthError: null,
      plane: null,
    });
    const feed = openHostNotificationsStream(lease.reconnect, client, null, {
      role: { kind: "notificationHost", hostId },
      windowId: "test-window",
      now: Date.now,
      displayChannelEmission() {},
      onFeedFrame() {},
      onPresenceChanged() {},
      onStreamOpened() {},
      cloudLane: null,
    });
    return () => {
      feed();
      activity();
      lease.release();
    };
  }, [client, entry]);
  return null;
}

const owner = "owner-1";
const key = "traycer:disable-local-stream-mux";
const other = "other-computer";
let pid = 0;
function frame(
  type: MuxFrameTypeValue,
  streamId: number,
  body: Record<string, unknown> | null,
) {
  return encodeMuxFrame({
    type,
    streamId,
    seq: 0,
    qos: QosClass.INTERACTIVE,
    chunked: false,
    chunkFirst: false,
    chunkLast: false,
    compressed: false,
    json: null,
    binary: encodeMuxMessageBody(body, null),
  });
}

function scenarioFlags(scenario: string) {
  const twin = scenario === "twin";
  const untagged = ["untagged", "delayed"].includes(scenario);
  const replacing = ["swap", "restart", "pid"].includes(scenario);
  const missing = scenario === "missing",
    booting = scenario === "booting",
    stalled = [
      "stalled",
      "twin",
      "window",
      "unmount",
      "signout",
      "late-signout",
    ].includes(scenario);
  const idle =
    missing ||
    booting ||
    ["idle", "mismatch", "flap", "store", "throw", "scan"].includes(scenario);
  return {
    missing,
    booting,
    idle,
    stalled,
    concurrent: scenario === "concurrent",
    eviction:
      idle ||
      scenario === "evicted" ||
      ["prewarmed", "unanswered", "mux-swap", "mux-stall"].includes(scenario),
    waiting: idle || stalled,
    twin,
    reader: twin ? HOST_ID : POOL_HOST_ID,
    untagged,
    replacing,
    slow: untagged || ["slow", "log-toggle"].includes(scenario) || replacing,
  };
}

describe("open local chat through a host replacement", () => {
  installChatTileSuiteHooks();
  afterEach(() => {
    wire.dropLease = false;
    wire.detach = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.removeItem(key);
    forgetLocalDiscovery();
    FakeNativeWebSocket.instances.length = 0;
  });
  it.each([
    ["legacy", "stalled-quiet"],
    ["legacy", "twin-quiet"],
    ["legacy", "window-quiet"],
    ["mux", "idle-quiet"],
    ["mux", "idle-url"],
    ["mux", "idle-exhausted"],
    ["legacy", "log-toggle"],
    ["legacy", "pid-hook"],
    ["legacy", "sleep"],
    ["legacy", "no-work"],
    ["legacy", "same-turn"],
    ["legacy", "throwing-write"],
    ["legacy", "scope-change"],
    ["legacy", "live-owner"],
    ["legacy", "reenter"],
    ["legacy", "reenter-clear"],
    ["legacy", "reenter-throw"],
    ["mux", "retained"],
    ["legacy", "retained"],
    ["mux", "concurrent"],
    ["legacy", "stalled"],
    ["legacy", "twin"],
    ["legacy", "window"],
    ["legacy", "healthy"],
    ["legacy", "unmount"],
    ["legacy", "mismatch"],
    ["mux", "prewarmed"],
    ["mux", "unanswered"],
    ["mux", "unanswered-twice"],
    ["legacy", "history-owner"],
    ["legacy", "history-release"],
    ["legacy", "history-bound"],
    ["legacy", "history-unbound"],
    ["legacy", "history-proven"],
    ["legacy", "history-between"],
    ["legacy", "history-two-waits"],
    ["legacy", "history-two-waits-filtered"],
    ["legacy", "evicted"],
    ["mux", "idle"],
    ["legacy", "missing"],
    ["legacy", "booting"],
    ["legacy", "slow"],
    ["legacy", "untagged"],
    ["legacy", "delayed"],
    ["legacy", "signout"],
    ["legacy", "early-clear"],
    ["legacy", "cancel"],
    ["legacy", "flap"],
    ["legacy", "store"],
    ["legacy", "throw"],
    ["legacy", "scan"],
    ["legacy", "identity"],
    ["legacy", "moved"],
    ["legacy", "dispose"],
    ["legacy", "restart"],
    ["legacy", "pid"],
    ["legacy", "dropped"],
    ["legacy", "swap"],
    ["mux", "mux-swap"],
    ["mux", "mux-stall"],
    ["legacy", "warm"],
    ["legacy", "late-signout"],
  ] as const)("%s, %s", async (lane, label) => {
    advanceElapsedTimeWithListClock();
    const scenario = label.replace(/-(quiet|url|exhausted|twice)$/, "");
    const cachedList = /-(quiet|url|exhausted)$/.test(label);
    const {
      missing,
      booting,
      idle,
      stalled,
      concurrent,
      eviction,
      waiting,
      twin,
      reader,
      untagged,
      replacing,
      slow,
    } = scenarioFlags(scenario);
    let emitMutation!: Parameters<
      DesktopLocalHostOutageSignalOptions["subscribe"]
    >[0];
    // Inspect exactly what the desktop receives after the GUI logger has
    // redacted and bounded its fields. Match against the decoded socket below.
    const output = vi.spyOn(console, "warn");
    const messages = (name: string) =>
      output.mock.calls.flatMap(([line]) => {
        if (
          typeof line !== "string" ||
          !line.startsWith(STRUCTURED_LOG_PREFIX + " ") ||
          !line.includes('"message":"[stream] local chat ')
        )
          return [];
        const record = JSON.parse(line.slice(STRUCTURED_LOG_PREFIX.length)) as {
          level: string;
          message: string;
          fields: AppLogFields;
        };
        expect(record.level).toBe("info");
        return record.message === "[stream] local chat " + name
          ? [record.fields]
          : [];
      });
    const waits = () => messages("not attached");
    const baselines = () => messages("baseline");
    // Exercise the production sanitizer and real electron-log pipeline.
    // Keep file output disabled and collect the console transport in memory.
    const sink = vi.spyOn(log.transports.console, "writeFn");
    const fileLevel = log.transports.file.level;
    const consoleLevel = log.transports.console.level;
    const pathFn = log.transports.file.resolvePathFn;
    log.transports.file.level = false;
    const format = log.transports.console.format;
    log.transports.console.format = "{text}";
    const hooks = log.hooks.length;
    onTestFinished(() => {
      log.hooks.splice(hooks);
      log.transports.file.level = fileLevel;
      log.transports.console.level = consoleLevel;
      log.transports.file.resolvePathFn = pathFn;
      log.transports.console.format = format;
    });
    initLogger();
    const main = (event: string) =>
      sink.mock.calls.flatMap(([{ message }]) =>
        message.level === "info" &&
        message.data[0] === "[selection-authority] local " + event
          ? [message.data[1] as AppLogFields]
          : [],
      );
    const binding = vi.spyOn(registry, "useChatTileSessionBinding");
    let row: HostDirectoryEntry = {
      ...MOCK_HOST_ENTRY,
      version: "2.0.0",
      owner: null,
    };
    Object.assign(poolChatRoutingTestState, {
      enabled: true,
      directoryEnabled: true,
      directoryConcluded: true,
      namedHostClientsEnabled: true,
      directoryEntryHostId: HOST_ID,
    });
    poolComposerActionsTestState.directoryEntry = row;
    const access = vi.spyOn(
      SelectionAuthorityEngineImpl.prototype,
      "emittedLocalLease",
      "get",
    );
    onTestFinished(() =>
      relay.sessionLost("extra1", "remote-sibling", "remote-relay"),
    );
    const extendedFleet = ["healthy", "identity", "moved", "dispose"].includes(
      scenario,
    );
    function fixtureHosts() {
      return extendedFleet
        ? [
            fleetHost(other, "remote"),
            ...Array.from({ length: 30 }, (_, i) =>
              fleetHost("extra" + i, "remote"),
            ),
            fleetHost(HOST_ID, "local"),
          ]
        : [fleetHost(HOST_ID, "local"), fleetHost(other, "remote")];
    }
    const hosts = fixtureHosts();
    let losing = false;
    const ensure = Promise.withResolvers<{ ok: true }>();
    const ensureReady = vi.fn(() =>
      losing || extendedFleet
        ? ensure.promise
        : Promise.resolve({ ok: true } as const),
    );
    const authority = await desktopAuthority(hosts, ensureReady, (emit) => {
      emitMutation = emit;
    });
    poolChatRoutingTestState.authority = authority;
    chatHarness.teardown();
    cloudChatListTestState.knownChatIds.add(CHAT_ARTIFACT.id);
    if (lane === "legacy") localStorage.setItem(key, "");
    else localStorage.removeItem(key);
    processReleasedHosts.observeInstance(HOST_ID, String(++pid));
    const provider = newProvider();
    signIn(provider, owner, "test");
    const runnerHost = new MockRunnerHost({
      signInUrl: "https://example.com",
      authnBaseUrl: "https://auth.example.com",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const snapshot = {
      hostId: HOST_ID,
      version: "2.0.0",
      websocketUrl: MOCK_HOST_ENTRY.websocketUrl,
      pid,
      availability: "available" as const,
      displayName: "local",
      systemHostName: "local",
    };
    const entries = [remoteEntry(other, null)];
    if (twin) entries.push(remoteEntry(HOST_ID, null));
    const directory = new HostDirectoryService({
      runnerHost,
      authContextId: null,
      credentialGeneration: null,
      localHostIdSeeder: null,
      onRegistryPollTick: null,
      remoteFetcher: () =>
        Promise.resolve({
          kind: "hosts",
          entries: [...entries],
        }),
    });
    onTestFinished(() => directory.dispose());
    runnerHost.setLocalHost(snapshot);
    await directory.start();
    await advanceLegendListTime(0);
    vi.spyOn(runtime, "getHostBindingSnapshot").mockReturnValue({
      directory,
    } as ContextType<typeof runtime.HostRuntimeContext>);
    const localReader: { getLocalEntry: () => HostDirectoryEntry | null } =
      MOCK_HOST_DIRECTORY;
    vi.spyOn(localReader, "getLocalEntry").mockImplementation(() =>
      directory.getLocalEntry(),
    );
    const find = MOCK_HOST_DIRECTORY.findById;
    vi.spyOn(MOCK_HOST_DIRECTORY, "findById").mockImplementation((id) =>
      id === HOST_ID ? directory.findById(id) : find(id),
    );

    let pauseTileDirectory = false;
    directory.onChange(() => {
      if (pauseTileDirectory) return;
      const current = directory.findById(HOST_ID);
      if (current) row = current;
      poolComposerActionsTestState.directoryEntry = current;
      publishPoolDirectoryChange();
    });
    const tokens = runnerHost.hostTokens;
    await tokens.adopt(
      owner,
      HOST_ID,
      { token: "test", expiresAtMs: Date.now() + 3600000 },
      tokens.era(owner),
      () => true,
    );
    const openLocal = (primary: boolean) =>
      openDurableStreamTransport({
        target: row,
        endpoint: () => {
          const ep = dialableHostEndpoint(
            MOCK_HOST_DIRECTORY.findById(HOST_ID),
          );
          // A separate fake port lets only the primary writer stall before OPEN.
          return ep && primary && returned && stalled
            ? { ...ep, websocketUrl: "ws://127.0.0.1:3/rpc" }
            : ep;
        },
        hostVersion: () => row.version,
        userId: owner,
        bearer: liveBearer(provider),
        auth: {
          revalidateForReconnect: () =>
            Promise.reject(new Error("unexpected revalidation")),
        },
        runnerHost,
        subscribeBearerRotation: () => () => {},
        subscribeCloudVerdictChange: () => () => {},
        notifyRecoveredForNamedHost: () => {},
        subscribeEndpointChange: (listener) =>
          MOCK_HOST_DIRECTORY.onChange(listener).dispose,
      });
    let delayOpen = false;
    let beforePrimaryWrite = true;
    let closePrimary: (() => void) | undefined;
    const poolOpens: WireOpen[] = [];
    poolComposerActionsTestState.openTransport.mockImplementation((hostId) => {
      if (hostId === HOST_ID) {
        const local = openLocal(beforePrimaryWrite);
        return local;
      }
      const client = new NegotiatingChatClient(
        hostId,
        () => CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR,
        poolOpens,
      );
      const close = () => client.close();
      return { wsStreamClient: client, close, closeWithReason: close };
    });
    let start = Date.now();
    let returned = false;
    const writes: { lane: string; at: number }[] = [];
    vi.stubGlobal(
      "WebSocket",
      class extends FakeNativeWebSocket {
        constructor(url: string) {
          super(url);
          const reader = new ChunkReassembler(undefined);
          const subscribed = (
            method: unknown,
            params: unknown,
            id: number | null,
          ) => {
            if (method !== "chat.subscribe") return;
            expect(params).toMatchObject({
              epicId: EPIC_ID,
              chatId: CHAT_ARTIFACT.id,
            });
            writes.push({
              lane: id === null ? "legacy" : "mux",
              at: Date.now() - start,
            });
            if (beforePrimaryWrite)
              closePrimary = () => this.fireClose(1006, "test");
            beforePrimaryWrite = false;
            if (scenario === "window" && !returned && writes.length > 1) return;
            const base = poolWindowedSnapshot({ canAct: true });
            const snapshot = {
              ...base,
              snapshot: {
                ...base.snapshot,
                recordIndexRevision: 1,
                turns: [],
                liveTurnIds: [],
                rowCount: 0,
                tail: {
                  fromOrdinal: 0,
                  messages: [],
                  events: [],
                  recordTags: { messages: {}, events: {} },
                },
              },
            };
            const answer = () =>
              this.fireMessage(
                id === null
                  ? JSON.stringify(snapshot)
                  : frame(MuxFrameType.STREAM_FRAME, id, snapshot),
              );
            answerSubscription(answer);
          };
          const answerSubscription = (answer: () => void) => {
            if (
              returned &&
              (scenario === "unanswered" ||
                scenario === "mux-stall" ||
                (scenario === "mux-swap" && writes.length === 1))
            )
              return;
            if (scenario === "restart") {
              if (writes.length > 1) setTimeout(answer, 50);
              return;
            }
            if (scenario === "swap" && writes.length > 1) {
              queueMicrotask(answer);
              return;
            }
            if (slow) setTimeout(answer, 6100);
            else if (returned) setTimeout(answer, 1500);
            else queueMicrotask(answer);
          };
          const sendAck = (ack: () => void) => {
            if (delayOpen) setTimeout(ack, 5400);
            else if (returned && Date.now() - start < 1330)
              setTimeout(ack, 300);
            else queueMicrotask(ack);
          };
          this.onTextSend = (data) => {
            const m = JSON.parse(data) as {
              kind: string;
              method?: unknown;
              params?: unknown;
            };
            if (m.kind === "open")
              sendAck(() =>
                this.fireMessage(openAckFrame(["stream.mux.v1"], "active")),
              );
            if (m.kind === "subscribe") subscribed(m.method, m.params, null);
            if (m.kind === "ping")
              queueMicrotask(() =>
                this.fireMessage(
                  JSON.stringify({ kind: "pong", hasBinaryPayload: false }),
                ),
              );
          };
          this.onBinarySend = (data) => {
            const m = reader.accept(decodeMuxFrame(data));
            if (!m) return;
            if (m.type === MuxFrameType.LOCAL_PING)
              queueMicrotask(() =>
                this.fireMessage(
                  frame(
                    MuxFrameType.LOCAL_PONG,
                    SESSION_CONTROL_STREAM_ID,
                    null,
                  ),
                ),
              );
            if (m.type === MuxFrameType.SUBSCRIBE)
              subscribed(m.json?.method, m.json?.params, m.streamId);
          };
          queueMicrotask(() => {
            if (!losing || (returned && !url.includes(":3/"))) this.fireOpen();
          });
        }
      },
    );
    async function seedSessions() {
      // Prime discovery on a sibling. Simultaneous notification demand may
      // still send the chat over legacy even when mux is enabled.
      if (lane === "mux" && !idle) {
        let sibling: DurableStreamTransport | undefined;
        const sub = MOCK_HOST_DIRECTORY.onChange(() => {
          if (!returned || sibling) return;
          sibling = openLocal(false);
          sibling.wsStreamClient.subscribe("epic.subscribe", {
            epicId: "sibling",
          });
        });
        onTestFinished(() => {
          sub.dispose();
          sibling?.close();
        });
      }
      const seed = openLocal(false);
      seed.wsStreamClient.subscribe("epic.subscribe", { epicId: "seed" });
      await advanceLegendListTime(0);
      expect(relay.currentSessionIdFor(HOST_ID)).toBeTruthy();
      relay.sessionEstablished(other, "fixture-other", "remote-relay", null);
      relay.sessionEstablished(
        POOL_HOST_ID,
        "fixture-pool",
        "pool-direct",
        undefined,
      );
      await advanceLegendListTime(0);
      if (lane === "mux") {
        const discovery = openLocal(false);
        discovery.wsStreamClient.subscribe("epic.subscribe", {
          epicId: "discovery",
        });
        await advanceLegendListTime(0);
        discovery.close();
      }
      return seed;
    }
    function beginEnsure() {
      act(() =>
        emitMutation({
          mutation: {
            kind: "ensure",
            startedAt: new Date().toISOString(),
            progress: null,
          },
        }),
      );
    }
    function clearEnsure() {
      act(() => emitMutation({ mutation: null }));
    }
    if (scenario === "early-clear") {
      beginEnsure();
      await advanceLegendListTime(0);
      expect(main("lease").at(-1)).toMatchObject({
        busy: true,
        mutation: "ensure",
      });
      clearEnsure();
      await advanceLegendListTime(0);
      expect(main("mutation cleared").at(-1)).toMatchObject({
        busy: false,
        lease: authority.snapshot().leases.find((l) => l.hostId === HOST_ID)
          ?.status,
      });
      return;
    }
    async function reenter() {
      const order: string[] = [];
      const info = log.info.bind(log);
      const writes = vi
        .spyOn(log, "info")
        .mockImplementation((message: unknown, ...args: unknown[]) => {
          if (
            typeof message === "string" &&
            message.startsWith("[selection-authority] local ")
          ) {
            order.push(message);
            vi.setSystemTime(Date.now() + 250);
            if (scenario === "reenter-throw" && order.length === 1)
              throw new Error("slow sink");
          }
          info(message, ...args);
        });
      wire.deliveries.length = 0;
      wire.revisions.length = 0;
      wire.detach = () => {
        if (scenario === "reenter-clear") {
          beginEnsure();
          clearEnsure();
        }
      };
      const first = await seedSessions();
      onTestFinished(() => first.close());
      writes.mockRestore();
      const revisions = scenario === "reenter-clear" ? [3, 5, 6, 7] : [3, 5];
      expect(wire.revisions).toEqual(revisions);
      expect(new Set(wire.deliveries).size).toBe(1);
      const lease = "[selection-authority] local lease";
      const clear = "[selection-authority] local mutation cleared";
      expect(order).toEqual(
        scenario === "reenter-clear"
          ? [clear, lease, lease, lease, lease]
          : [lease, lease],
      );
      const expected = {
        lease: "ready",
        emittedRevision: 3,
        live: "unknown",
        rpc: "unknown",
        legacy: "unknown",
        mux: "unknown",
        other: "unknown",
        capturedAtMs: wire.deliveries[0],
      };
      if (scenario === "reenter-clear")
        expect(main("mutation cleared")).toMatchObject([expected]);
      if (scenario !== "reenter-throw")
        expect(main("lease")[0]).toMatchObject(expected);
      expect(main("lease").at(-1)).toMatchObject({
        lease: "connecting",
        live: 0,
        capturedAtMs: wire.deliveries[0],
      });
    }
    if (scenario.startsWith("reenter")) return reenter();
    const seed = await seedSessions();
    onTestFinished(() => seed.close());
    type AppStream = ContextType<typeof StreamRuntimeContext>;
    const appStreams: NonNullable<AppStream>[] = [];
    // The tile suite normally stubs useHostBinding to null. Restore the
    // runtime context for the real HostStreamProvider and supply its spine.
    vi.spyOn(runtime, "useHostBinding").mockImplementation(() =>
      useContext(runtime.HostRuntimeContext),
    );
    function ObserveAppStream() {
      const stream = useContext(StreamRuntimeContext);
      useEffect(() => {
        if (!stream) return;
        appStreams.push(stream);
        if (stream.hostId !== HOST_ID) return;
        const session = stream.wsStreamClient.subscribe("epic.subscribe", {
          epicId: "app",
        });
        return () => session.close();
      }, [stream]);
      return null;
    }
    async function prepareTree() {
      // Ask for the other transcript index beside the primary. Its initial
      // answer is held so the second writer survives the outage.
      if (scenario === "window")
        vi.spyOn(transcript, "transcriptIndexToOpen").mockReturnValue(
          "detailed",
        );
      if (scenario === "log-toggle") {
        setAppLogLevel("warn");
        onTestFinished(() => setAppLogLevel("debug"));
      }
      const query = new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: cachedList ? 30000 : 0 },
        },
      });
      if (cachedList) {
        const pickerDirectory = Object.assign(MOCK_HOST_DIRECTORY, {
          list: () => directory.list(),
        });
        onTestFinished(() => {
          Reflect.deleteProperty(MOCK_HOST_DIRECTORY, "list");
        });
        const listKey = uiQueryKeys.hostPicker(
          registerHostPickerDirectory(pickerDirectory),
        );
        query.setQueryData(listKey, await directory.list());
        poolChatRoutingTestState.authority = null;
      }
      const tree = chatTileTestTree(
        query,
        true,
        untagged ? CHAT_ARTIFACT : { ...CHAT_ARTIFACT, ownerUserId: owner },
      );
      poolChatRoutingTestState.authority = authority;
      return tree;
    }
    const realTree = await prepareTree();
    const lines = { waits, baselines };
    function checkWaitHook() {
      if (scenario === "pid-hook")
        return checkCadence(lines, {
          update: () => runnerHost.setLocalHost({ ...snapshot, pid: ++pid }),
          replay: () => runnerHost.setLocalHost({ ...snapshot, pid }),
          lose: () => runnerHost.setLocalHost(null),
          move: () => runnerHost.setLocalHost({ ...snapshot, hostId: other }),
        });
      if (scenario === "no-work") {
        checkNoWork(directory);
        return Promise.resolve();
      }
      if (scenario === "sleep") return checkSleep(lines);
      if (scenario === "same-turn" || scenario === "throwing-write")
        return checkFifo(lines, scenario === "throwing-write");
      return null;
    }
    const probe = checkWaitHook();
    if (probe) return probe;
    function WithAppStream() {
      const base = useFixtureBinding();
      if (!base) throw new Error("missing host binding");
      const hostClient: typeof base.hostClient = Object.create(
        base.hostClient,
      ) as typeof base.hostClient;
      const extended = {
        ...base,
        hostClient: Object.assign(hostClient, {
          getRequestContext: () => provider.current(),
          getRequestContextUserId: () => owner,
          onChange: () => () => {},
          onBearerRotated: () => () => {},
          onCloudVerdictChanged: () => () => {},
          notifyHostAvailabilityRecovered: () => {},
        }),
      };
      return (
        <RunnerHostProvider runnerHost={runnerHost}>
          <runtime.HostRuntimeContext.Provider value={extended}>
            <HostStreamProvider>
              <ObserveAppStream />
              {(!waiting || twin) && (lane === "legacy" || concurrent) ? (
                <LocalReaders />
              ) : null}
              <ChatServingWitnessProvider>
                {realTree}
              </ChatServingWitnessProvider>
            </HostStreamProvider>
          </runtime.HostRuntimeContext.Provider>
        </RunnerHostProvider>
      );
    }
    delayOpen = scenario === "delayed";
    const mounted = render(<WithAppStream />);
    await advanceLegendListTime(0);
    const lastSocket = FakeNativeWebSocket.instances[0];
    await advanceLegendListTime(0);
    function loseReaders() {
      losing = true;
      act(() => {
        for (const socket of FakeNativeWebSocket.instances)
          if (socket !== lastSocket && !socket.closed)
            socket.fireClose(1006, "test");
      });
    }
    function swapEndpoint() {
      act(() =>
        runnerHost.setLocalHost({
          ...snapshot,
          pid: ["restart", "pid"].includes(scenario) ? ++pid : pid,
          websocketUrl:
            scenario === "pid" ? snapshot.websocketUrl : "ws://127.0.0.1:4/rpc",
        }),
      );
    }
    async function checkReplacement() {
      swapEndpoint();
      await advanceLegendListTime(2000);
      if (scenario === "pid") {
        await advanceLegendListTime(3000);
        expect(waits()[1]).toMatchObject({
          tile: waits()[0]?.tile,
          wait: waits()[0]?.wait,
          elapsedMs: 10000,
          endpointSeq: Number(waits()[0]?.endpointSeq) + 1,
          endpointAgeMs: 4800,
        });
        expect(baselines()).toEqual([]);
        return;
      }
      expect(writes).toHaveLength(2);
      expect(waits()).toHaveLength(1);
      expect(baselines()).toMatchObject([
        { tile: waits()[0]?.tile, wait: waits()[0]?.wait },
      ]);
      return;
    }
    async function checkFirstOpen() {
      await advanceLegendListTime(5200);
      if (scenario === "log-toggle") {
        setAppLogLevel("info");
        await advanceLegendListTime(2000);
        expect(waits()).toEqual([]);
        expect(baselines()).toEqual([]);

        return;
      }
      expect(waits()).toMatchObject([
        {
          elapsedMs: 5000,
          tileVerdict: "unproven",
          registryBaseline: false,
          baselineSeenThisMount: false,
          present: true,
          ...(untagged ? { routed: "legacy" } : {}),
        },
      ]);
      expect(baselines()).toEqual([]);
      if (replacing) return checkReplacement();
      if (delayOpen) {
        expect(writes).toHaveLength(0);
        expect(waits()[0]?.sendAgoMs).toBe("never");
        await advanceLegendListTime(1200);
      }
      const state = registry
        .__getChatSessionRegistryForTests()
        .peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID)
        ?.store.getState();
      expect(state).toMatchObject({
        connectionStatus: "open",
        snapshotLoaded: false,
      });
      expect(writes).toHaveLength(1);
      expect(baselines()).toEqual([]);
      await advanceLegendListTime(6100);
      expect(baselines()).toMatchObject([
        {
          tile: waits()[0]?.tile,
          elapsedMs: delayOpen ? 11500 : 6100,
          wait: waits()[0]?.wait,
          committedGeneration: waits()[0]?.committedGeneration,
        },
      ]);

      // Keep this mount and endpoint. A later disconnect is distinguishable
      // from its slow initial open, even on the untagged route.
      loseReaders();
      await advanceLegendListTime(5100);
      expect(waits().at(-1)).toMatchObject({
        tile: waits()[0]?.tile,
        wait: Number(waits()[0]?.wait) + 1,
        baselineSeenThisMount: true,
        elapsedMs: 5000,
      });
      expect(baselines()).toHaveLength(1);
    }
    if (slow) return checkFirstOpen();
    const controller = getEpicSessionController();
    const task = () =>
      controller.readTabSnapshot(EPIC_ID, EPIC_ID).sessionHostId;
    const local = () =>
      registry
        .__getChatSessionRegistryForTests()
        .peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID)
        ?.store.getState();
    const sessions = installCompletePoolTaskWorker();
    const observe = () => {
      const a = authority.snapshot();
      const acquisition = binding.mock.calls.at(-1)?.[2];
      const input = typeof acquisition === "object" ? acquisition : undefined;
      const result = binding.mock.results.at(-1);
      const peer = a.servingPeer;
      return {
        lease: a.leases.find((l) => l.hostId === HOST_ID)?.status,
        departed: a.departedHostIds?.includes(HOST_ID) ?? false,
        selected: peer?.kind === "computer" ? peer.hostId : peer?.kind,
        task: task(),
        probe: input?.ownerProbeReady,

        reader: result?.type === "return" ? result.value.servingHostId : null,
      };
    };
    expect(observe()).toMatchObject({
      lease: "ready",
      task: HOST_ID,
      reader: HOST_ID,
    });
    expect(local()).toMatchObject({
      connectionStatus: "open",
      snapshotLoaded: true,
      access: { ownerUserId: owner },
    });
    expect(writes).toHaveLength(scenario === "window" ? 2 : 1);
    expect(waits()).toEqual([]);
    const handle = registry
      .__getChatSessionRegistryForTests()
      .peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID);

    function checkBoundHook() {
      if (scenario === "cancel") return checkCancellations(lines);
      if (scenario.startsWith("history-")) {
        mounted.unmount();
        if (scenario === "history-release")
          return checkShownRelease(lines, required(handle));
        return checkPrimaryHistory(lines, required(handle), scenario, () => {
          delayOpen =
            scenario !== "history-proven" &&
            !scenario.startsWith("history-two-waits");
          return render(<WithAppStream />);
        });
      }
      if (scenario !== "live-owner" && scenario !== "scope-change") return null;
      mounted.unmount();
      return scenario === "live-owner"
        ? checkIdentity(lines, required(handle))
        : checkScope(lines, required(handle));
    }
    const boundProbe = checkBoundHook();
    if (boundProbe) return boundProbe;
    if (scenario === "dropped") {
      // Live ownership overrides a dropped listing until the stream closes.
      losing = true;
      act(required(closePrimary));
      const task = required(__getOpenEpicRegistryForTests().peek(EPIC_ID));
      act(() =>
        task.store
          .getState()
          .applyChatRecordEvictions([
            { chatId: CHAT_ARTIFACT.id, evicted: true },
          ]),
      );
      await advanceLegendListTime(5500);
      expect(observe()).toMatchObject({
        reader: POOL_HOST_ID,
        probe: false,
        lease: "ready",
      });
      await advanceLegendListTime(55500);
      expect(waits()).toEqual([]);
      expect(baselines()).toEqual([]);
      return;
    }
    if (scenario === "identity") {
      const fleet = required(wire.fleet);
      const remote = hosts.map((h) =>
        h.hostId === HOST_ID ? fleetHost(HOST_ID, "remote") : h,
      );
      act(() => fleet.publish(0, null, remote));
      await advanceLegendListTime(0);
      act(() =>
        relay.sessionEstablished(
          "extra1",
          "remote-sibling",
          "remote-relay",
          null,
        ),
      );
      await advanceLegendListTime(0);
      beginEnsure();
      clearEnsure();
      await advanceLegendListTime(0);
      expect(main("mutation cleared").at(-1)).toMatchObject({
        lease: "unknown",
        ready: "unknown",
        emittedRevision: "unknown",
      });
      act(() => fleet.publish(0, HOST_ID, hosts));
      await advanceLegendListTime(0);
      beginEnsure();
      await advanceLegendListTime(100);
      clearEnsure();
      await advanceLegendListTime(0);
      expect(observe().lease).toBe("ready");
      expect(main("mutation cleared").at(-1)).toMatchObject({
        lease: "ready",
        ready: true,
        live: 5,
      });
      return;
    }
    async function checkHealthy() {
      // Keep the local entry last. A change to another lease publishes one
      // local projection without a fleet search or a live-session walk.
      const before = access.mock.calls.length;
      const prior = main("lease").length;
      const scans = authority.scans.mock.calls.length;
      const tasks = vi.spyOn(globalThis, "queueMicrotask");
      act(() =>
        relay.sessionEstablished(
          "extra1",
          "remote-sibling",
          "remote-relay",
          null,
        ),
      );
      await advanceLegendListTime(0);
      expect(access.mock.calls.length - before).toBe(1);
      expect(authority.scans).toHaveBeenCalledTimes(scans);
      expect(
        tasks.mock.calls.some(([fn]) => fn.name === "flushLocalLeaseLines"),
      ).toBe(false);
      tasks.mockRestore();
      // A live local lease stays ready through the authority's own ensure.
      expect(ensureReady).toHaveBeenCalledTimes(1);
      if (scenario === "moved") {
        ensureReady.mockImplementation(() => new Promise(() => {}));
        ensure.resolve({ ok: true });
        await advanceLegendListTime(0);
        const old = authority.snapshot().leases;
        act(() =>
          required(wire.fleet).publish(
            0,
            "extra2",
            hosts.map((h) =>
              fleetHost(h.hostId, h.hostId === "extra2" ? "local" : "remote"),
            ),
          ),
        );
        await advanceLegendListTime(0);
        beginEnsure();
        await advanceLegendListTime(100);
        clearEnsure();
        await advanceLegendListTime(0);
        expect(authority.snapshot().leases).toEqual(old);
        expect(old.find((l) => l.hostId === "extra2")?.status).toBe(
          "connecting",
        );
        expect(main("lease")).toHaveLength(prior);
        expect(main("mutation cleared").at(-1)).toMatchObject({
          lease: "connecting",
          ready: false,
          live: 0,
        });
        return;
      }
      beginEnsure();
      await advanceLegendListTime(100);
      clearEnsure();
      await advanceLegendListTime(0);
      expect(main("lease")).toHaveLength(prior);
      expect(main("mutation cleared")).toMatchObject([
        {
          mutation: "ensure",
          busy: false,
          busyMs: 100,
          ready: true,
          lease: "ready",
        },
      ]);
      expect(authority.scans).toHaveBeenCalledTimes(scans + 1);
      for (let i = 0; i < 24; i++) {
        beginEnsure();
        clearEnsure();
      }
      expect(main("mutation cleared")).toHaveLength(1);
      if (scenario !== "dispose") await advanceLegendListTime(0);
      expect(main("mutation cleared")).toHaveLength(
        scenario === "dispose" ? 1 : 12,
      );
      expect(authority.scans).toHaveBeenCalledTimes(scans + 12);
      if (scenario === "dispose") {
        vi.spyOn(log, "info").mockImplementationOnce(() => {
          throw new Error("summary unavailable");
        });
        expect(() => authority.disposeMain()).not.toThrow();
        expect(main("lease log failed")).toMatchObject([{ failures: 1 }]);
        expect(main("mutation cleared")).toHaveLength(11);
        return;
      }
      ensure.resolve({ ok: true });
      await advanceLegendListTime(65000);
      expect(main("mutation cleared suppressed")).toMatchObject([
        { busy: false, suppressed: 13 },
      ]);
      expect(waits()).toEqual([]);
      expect(baselines()).toEqual([]);
      access.mockImplementation(() => {
        throw new Error("getter unavailable");
      });
      for (let n = 2; n < 6; n++) {
        act(() =>
          relay.sessionEstablished(
            "extra" + n,
            "new" + n,
            "remote-relay",
            null,
          ),
        );
        await advanceLegendListTime(100);
      }
      expect(main("lease log failed")).toHaveLength(0);
      await advanceLegendListTime(60000);
      expect(main("lease log failed")).toMatchObject([{ failures: 4 }]);
      access.mockRestore();
      for (let n = 2; n < 6; n++)
        relay.sessionLost("extra" + n, "new" + n, "remote-relay");
    }
    if (["healthy", "moved", "dispose"].includes(scenario))
      return checkHealthy();
    losing = true;
    await advanceLegendListTime(5800);
    loseReaders();

    let served = 0,
      answered = 0;
    async function step(ms: number) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
      await advanceLegendListTime(0);
      // Answer the task only after observing creation of its new worker.

      while (sessions.length > served) {
        const s = sessions[served];
        if (!s.status || !s.state) break;
        const epoch = "epoch-" + ++served;
        const { status, state } = s;
        act(() => {
          status.onConnectionStatus("open", null, null, null);
          state.onConnectionStatus("open", null, null, null);
          status.onSnapshot(poolTaskStatusSnapshot(epoch), true);
          state.onSnapshot(poolTaskStateSnapshot(epoch));
        });
        await advanceLegendListTime(0);
      }
      while (poolOpens.length > answered) {
        const open = poolOpens[answered++];
        act(() => open.session.emit(poolWindowedSnapshot(undefined), null));
        await advanceLegendListTime(0);
      }
    }
    await step(0);
    const elapsed = () => Date.now() - start;
    const firstApp = appStreams[0];
    const reg = registry.__getChatSessionRegistryForTests();
    const demand = () => {
      let result: number | null = null;
      reg.hasSessionWhere(EPIC_ID, (_id, _host, entry, n) => {
        if (entry !== handle) return false;
        result = n;
        return true;
      });
      return result;
    };
    const original = () =>
      reg.peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID) === handle;
    expect(firstApp.hostId).toBe(HOST_ID);
    expect(demand()).toBeGreaterThan(0);
    await step(6400 - elapsed());
    act(() => runnerHost.setLocalHost(null));
    await step(0);
    seed.close();
    await step(0);
    expect(directory.getLocalEntry()).toBeNull();
    function checkReader() {
      const missingRow = directory.findById(HOST_ID);
      if (twin)
        expect(missingRow).toMatchObject({ kind: "local", websocketUrl: null });
      else expect(missingRow).toBeNull();

      expect(observe()).toMatchObject({ task: HOST_ID, reader });
      expect(original()).toBe(true);
      if (twin) expect(demand()).toBeGreaterThan(0);
      else expect(demand()).toBe(0);
    }
    checkReader();
    for (const at of [7000, 8000, 9200]) {
      await step(at - elapsed());
      act(() =>
        relay.reportDialIndeterminate(HOST_ID, "attempt-" + at, "local-ws"),
      );
    }
    async function moveAway() {
      await step(12999 - elapsed());
      expect(observe()).toMatchObject({
        lease: "connecting",
        task: HOST_ID,
        departed: false,
      });
      expect(firstApp.wsStreamClient.isClosed()).toBe(false);
      await step(1);
      // This is the controller's mutation notification. No new request from
      // the authority itself after the initial boot request.
      act(() =>
        emitMutation({
          mutation: {
            kind: "ensure",
            startedAt: new Date().toISOString(),
            progress: null,
          },
        }),
      );
      await step(0);
      expect(ensureReady).toHaveBeenCalledTimes(1);
      expect(firstApp.wsStreamClient.getClosedReason()).toBe(
        "app-stream-provider-teardown",
      );
      expect(appStreams.at(-1)?.hostId).toBe(other);
      expect(authority.snapshot().effectiveHostId).toBe(HOST_ID);
      expect(observe()).toMatchObject({
        task: other,
        selected: other,
        reader,
        departed: false,
        lease: "restarting-expected",
        probe: false,
      });
      expect(original()).toBe(true);
      if (eviction) {
        // This mount first saw the disconnected owner through the registry alone.
        expect(waits()[0]).toMatchObject({
          committedGeneration: "unknown",
          registryGeneration: handle?.sessionGeneration,
          tileVerdict: "unbound",
        });
        expect(
          registry.ownerStreamVerdict(required(handle).store.getState(), owner),
        ).toBe("unproven");
        // Simulate byte pressure. A missing row left this idle chat warm.
        // Drive the real byte eviction operation to test true reacquisition.
        act(() => {
          expect(reg.evictOldestEligibleForByteBudget()).toBe(true);
        });
        await step(0);
        expect(local()).toBeUndefined();
        expect(handle?.primarySend?.disposal).toBe("warm-overflow");
      }
      await step(9000);
      expect(elapsed()).toBe(22000);
      expect(original()).toBe(!eviction);
      expect(relay.currentSessionIdFor(HOST_ID)).toBeNull();
    }
    await moveAway();
    wire.dropLease = scenario === "warm";
    let atFault: number | string | undefined;
    let beforeCancel = 0;
    returned = true;
    writes.length = 0;
    start = Date.now();
    async function replaceWhileQuiet() {
      const old = required(waits().at(-1));
      const before = binding.mock.calls.length;

      const url = label === "idle-url";
      // A changed URL normally invalidates the React row too. Hold that
      // projection back to exercise sampling without a new commit.
      pauseTileDirectory = url;
      act(() =>
        runnerHost.setLocalHost({
          ...snapshot,
          websocketUrl: url ? "ws://127.0.0.1:4/rpc" : "ws://127.0.0.1:2/rpc",
          pid: url ? pid : ++pid,
        }),
      );
      await advanceLegendListTime(0);
      expect(binding.mock.calls.length - before).toBe(0);
      const count = waits().length;
      const changedAt = Date.now();
      await step(61000);
      const next = required(waits()[count]);
      expect(next).toMatchObject({
        tile: old.tile,
        wait: old.wait,
        endpointSeq: Number(old.endpointSeq) + 1,
        endpointAgeMs: Number(next.capturedAtMs) - changedAt,
      });
      expect(next.elapsedMs).toBe(
        label === "idle-exhausted" ? 120000 : Number(old.elapsedMs) + 5000,
      );
      mounted.unmount();
    }
    async function secondEviction() {
      const second = required(reg.peek(EPIC_ID, CHAT_ARTIFACT.id, HOST_ID));
      expect(second).not.toBe(handle);
      const before = required(waits().at(-1));
      expect(before).toMatchObject({
        reader: "pool",
        registryGeneration: second.sessionGeneration,
        committedGeneration: second.sessionGeneration,
        lane: "mux",
      });
      act(() => runnerHost.setLocalHost(null));
      await step(0);
      expect(registry.readChatOwnerEntry(host.servingKey)?.demand).toBe(0);
      evictWarmOwner();
      await step(10100);
      expect(waits().at(-1)).toMatchObject({
        tile: before.tile,
        wait: before.wait,
        present: false,
        historySource: "sample",
        historyProof: "binding",
        priorGeneration: second.sessionGeneration,
        disposal: "warm-overflow",
      });
    }
    async function restoreDirectory() {
      if (booting) {
        // A registry twin without the process snapshot projects a local row
        // that still has no URL. No dial should be counted as a chat write.
        entries.push(remoteEntry(HOST_ID, null));
        await act(async () => {
          await directory.refresh();
        });
        expect(directory.findById(HOST_ID)).toMatchObject({
          kind: "local",
          websocketUrl: null,
        });
      } else if (!missing)
        act(() =>
          runnerHost.setLocalHost({
            ...snapshot,
            pid: ++pid,
            websocketUrl: "ws://127.0.0.1:2/rpc",
          }),
        );
      await step(0);
    }
    async function returnEndpoint() {
      await restoreDirectory();
      for (const at of [
        300, 600, 1000, 1329, 1330, 2830, 6330, 21330, 61330, 121330, 126330,
      ]) {
        if (at < elapsed()) continue;
        await step(at - elapsed());
        if (
          at === 600 &&
          ["prewarmed", "unanswered", "mux-swap", "mux-stall"].includes(
            scenario,
          )
        ) {
          const extra = openLocal(false);
          onTestFinished(() => extra.close());
          extra.wsStreamClient.subscribe("epic.subscribe", {
            epicId: "prewarm",
          });
          await step(0);
        }
        if (
          at === 2830 &&
          ["mismatch", "store", "throw", "scan"].includes(scenario)
        ) {
          wire.dropLease = scenario === "mismatch";
          if (scenario === "store") authority.storeUpdates.dispose();
          if (scenario === "throw")
            vi.spyOn(log, "info").mockImplementationOnce(() => {
              atFault = readChatLease(HOST_ID).kernelRevision;
              throw new Error("sink unavailable");
            });
          if (scenario === "scan")
            authority.scans.mockImplementationOnce(() => {
              atFault = readChatLease(HOST_ID).kernelRevision;
              throw new Error("scan unavailable");
            });
          const sibling = openLocal(false);
          onTestFinished(() => sibling.close());
          sibling.wsStreamClient.subscribe("epic.subscribe", {
            epicId: "late-reader",
          });
          await step(0);
        }
        if (label === "unanswered-twice" && at === 21330)
          return secondEviction();
        if (cachedList && at === (label === "idle-exhausted" ? 61330 : 6330))
          return replaceWhileQuiet();
        if (at === 1330) {
          await afterClear();
        }
      }
    }
    async function afterClear() {
      clearEnsure();
      await step(0);
      if (scenario === "mux-swap" || scenario === "mux-stall") {
        await step(65000 - elapsed());
        swapEndpoint();
        await step(0);
        return;
      }
      if (scenario === "late-signout") await step(6330 - elapsed());
      beforeCancel = waits().length;
      if (scenario === "unmount") mounted.unmount();
      if (scenario === "signout" || scenario === "late-signout")
        act(() => {
          useAuthStore.setState({
            status: "signed-out",
            profile: null,
            contextMetadata: null,
          });
          registry.disposeAllChatSessions();
        });
      if (scenario === "flap") {
        // Keep the first ready lease from reopening the chat and
        // supplying a permanent second session during this sequence.
        wire.dropLease = true;
        for (let n = 0; n < 18; n++) {
          act(() =>
            relay.sessionEstablished(
              HOST_ID,
              "local-stream:flap" + n,
              "local-ws",
              null,
            ),
          );
          await step(0);
          act(() =>
            relay.sessionLost(HOST_ID, "local-stream:flap" + n, "local-ws"),
          );
          await step(0);
        }
        expect(main("lease")).toHaveLength(12);
      }
    }
    await returnEndpoint();
    if (!cachedList) checkResults();
    function checkResults() {
      const lines = waits();
      const last = required(lines.at(-1));
      const clear = required(main("mutation cleared").at(-1));
      expect(clear).toMatchObject({ mutation: "ensure", busyMs: 10330 });
      expect(lines[0]).toMatchObject({
        elapsedMs: 5000,
      });
      expect(last.tile).toMatch(/^[a-f0-9]{8}$/);
      for (const line of lines) {
        expect(line.tile).toMatch(/^[a-f0-9]{8}$/);
        expect(JSON.stringify(line)).not.toContain("127.0.0.1");
        expect(JSON.stringify(line)).not.toContain(HOST_ID);
        expect(JSON.stringify(line)).not.toContain(CHAT_ARTIFACT.id);
      }
      if (["unmount", "signout", "late-signout"].includes(scenario)) {
        expect(lines).toHaveLength(beforeCancel);

        expect(baselines()).toEqual([]);
        return;
      }
      if (scenario === "warm") {
        const st = required(local());
        expect(st.snapshotLoaded).toBe(true);
        expect(st.transcriptBaselineEpoch).toEqual(st.connectionEpoch);
        expect(last).toMatchObject({
          tileVerdict: "unbound",
          registryBaseline: "unknown",
          status: "open",
          present: true,
          demand: 0,
        });
        return;
      }
      if (scenario === "mux-swap" || scenario === "mux-stall") {
        expect(writes).toHaveLength(2);
        expect(baselines()).toHaveLength(scenario === "mux-stall" ? 0 : 1);
        if (scenario === "mux-stall") {
          expect(last).toMatchObject({
            tile: lines[0]?.tile,
            wait: lines[0]?.wait,
            elapsedMs: 120000,
          });
          expect(Number(last.endpointSeq)).toBeGreaterThan(
            Number(lines[0]?.endpointSeq),
          );
        }
        return;
      }
      checkAuthority();
      function checkAuthority() {
        if (scenario === "throw" || scenario === "scan") {
          expect(atFault).toBe(10);
          expect(readChatLease(HOST_ID)).toMatchObject({
            kernelRevision: 10,
            kernelLease: "ready",
            storeLease: "ready",
          });
          expect(main("lease log failed")).toMatchObject([{ failures: 1 }]);
          return;
        }
        if (scenario === "store") {
          expect(last).toMatchObject({
            kernelLease: "ready",
            kernelRevision: main("lease").at(-1)?.emittedRevision,
            storeLease: "connecting",
          });
          return;
        }
        if (scenario === "flap") {
          expect(main("lease suppressed")).toMatchObject([
            {
              busy: false,
              suppressed: 28,
              readySuppressed: 14,
            },
          ]);
          // The silent-loss transition belongs to the next minute.
          expect(main("lease").slice(12)).toMatchObject([{ lease: "dead" }]);
          expect(authority.scans.mock.calls.length).toBe(
            main("lease").length + main("mutation cleared").length,
          );
          return;
        }
        function checkDelivery() {
          const ready = required(main("lease").at(-1));
          expect(ready).toMatchObject({
            lease: "ready",
            ready: true,
            legacy: 1,
            busy: false,
            mutation: "ensure",
          });
          expect(Number(ready.emittedRevision)).toBeGreaterThan(
            Number(last.kernelRevision),
          );
          expect(last.kernelLease).not.toBe("ready");
          expect(writes).toHaveLength(0);
        }
        if (scenario === "mismatch") return checkDelivery();
        function checkIdle() {
          expect(lines.map((l) => l.elapsedMs)).toEqual([
            ...Array.from({ length: 12 }, (_, i) => (i + 1) * 5000),
            120000,
          ]);
          expect(clear).toMatchObject({ live: 0, ready: false });
          expect(last).toMatchObject({
            present: false,
            ...unknownHistory,
          });
          expect(last.kernelLease).not.toBe("ready");
          expect(baselines()).toEqual([]);
          if (missing)
            expect(last).toMatchObject({
              row: false,
              process: "missing",
              urlPresent: false,
            });
          if (booting)
            expect(last).toMatchObject({
              row: true,
              booting: true,
              twin: "connectable",
              urlPresent: false,
            });
        }
        if (idle) return checkIdle();
        function checkUnanswered() {
          expect(writes).toEqual([{ lane: "mux", at: 1330 }]);
          const firstSend = required(lines.find((line) => line.lane === "mux"));
          expect(firstSend).toMatchObject({
            lane: "mux",
            present: true,
            sendAgoMs: Number(firstSend.capturedAtMs) - start - 1330,
            ...unknownHistory,
            ownerProbeReady: true,
            ownerState: "ready",
            deferRelay: false,
          });
          if (label !== "unanswered-twice")
            expect(Number(last.sendAgoMs)).toBeLessThan(120000);
          expect(baselines()).toEqual([]);
          return;
        }
        if (scenario === "unanswered") return checkUnanswered();
        function checkStalled() {
          expect(baselines()).toEqual([]);
          expect(last.registryGeneration).toBe(handle?.sessionGeneration);
          if (twin)
            expect(Number(last.sendAgoMs)).toBeGreaterThanOrEqual(60000);
          else
            expect(last).toMatchObject({
              committedGeneration: "unknown",
              sendAgoMs: "unknown",
              lane: "unknown",
              registryBaseline: "unknown",
            });
          if (scenario === "stalled")
            expect(lines).toContainEqual(
              expect.objectContaining({ present: true, demand: 0 }),
            );
          if (scenario === "window") expect(writes).toHaveLength(1);
          return;
        }
        if (stalled) return checkStalled();
        expect(writes).toHaveLength(1);
        expect(baselines()).toMatchObject([
          { tile: last.tile, wait: last.wait },
        ]);
        // The fixture remounts the tile when the last local reader leaves.
        // The new mount has never seen the original baseline.
        expect(last.baselineSeenThisMount).toBe(false);
      }
    }
  });
});

interface Lines {
  waits: () => AppLogFields[];
  baselines: () => AppLogFields[];
}
const host = {
  servingKey: { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hostId: HOST_ID },
  viewer: owner,
};
const waitingView = {
  tileVerdict: "unbound",
  shown: undefined,
  routed: "ready",
  enabled: true,
  sessionAllowed: true,
  scope: true,
  ownerProbeReady: true,
  ownerState: "ready",
  deferRelay: false,
} as const;

function checkNoWork(directory: HostDirectoryService) {
  const timer = vi.spyOn(window, "setTimeout");
  const token = vi.spyOn(crypto, "randomUUID");
  const lookup = vi.spyOn(registry, "readChatOwnerEntry");
  const scan = vi.spyOn(directory, "localChatFacts");
  const instance = vi.spyOn(processReleasedHosts, "subscribeInstanceChange");
  const listener = vi.spyOn(directory, "onChange");
  const writes = vi.spyOn(globalThis, "queueMicrotask");
  const hook = renderHook(() =>
    useLocalChatAttachmentLog(host, owner, null, "baseline"),
  );
  hook.rerender();
  hook.unmount();
  for (const call of [timer, token, lookup, scan, instance, listener])
    expect(call).not.toHaveBeenCalled();
  expect(
    writes.mock.calls.filter(([fn]) => fn.name === "writeChatSample"),
  ).toHaveLength(0);
}

async function checkCadence(
  { waits, baselines }: Lines,
  live: {
    update: () => void;
    lose: () => void;
    replay: () => void;
    move: () => void;
  },
) {
  let renders = 0;
  const sub = vi.spyOn(runtime, "subscribeHostBindingSnapshot");
  const hook = renderHook(() => {
    renders++;
    useLocalChatAttachmentLog(host, owner, null, waitingView);
  });
  await advanceLegendListTime(5200);
  const first = required(waits()[0]);
  const seq = Number(first.endpointSeq);
  live.update();
  await advanceLegendListTime(4800);
  expect(waits()[1]).toMatchObject({
    tile: first.tile,
    wait: first.wait,
    endpointSeq: seq + 1,
    endpointAgeMs: 4800,
  });
  live.replay();
  await advanceLegendListTime(5000);
  expect(waits()[2]).toMatchObject({
    endpointSeq: seq + 1,
    endpointAgeMs: 9800,
  });
  live.lose();
  await advanceLegendListTime(5000);
  expect(waits()[3]).toMatchObject({
    endpointSeq: seq + 2,
    row: false,
    endpointAgeMs: 5000,
  });
  live.update();
  await advanceLegendListTime(5000);
  expect(waits()[4]).toMatchObject({
    endpointSeq: seq + 3,
    row: true,
    endpointAgeMs: 5000,
  });
  live.move();
  await advanceLegendListTime(275000);
  expect(waits().at(-1)).toMatchObject({
    row: "unknown",
    kernelLease: "unknown",
    endpointSeq: "unknown",
    present: "unknown",
  });
  live.update();
  await advanceLegendListTime(301000);
  expect(waits().map((l) => l.elapsedMs)).toEqual([
    ...Array.from({ length: 12 }, (_, i) => (i + 1) * 5000),
    120000,
    300000,
  ]);
  expect(renders).toBe(1);
  expect(sub).not.toHaveBeenCalled();
  hook.unmount();
  expect(baselines()).toEqual([]);
}

async function checkSleep({ waits }: Lines) {
  const hook = renderHook(() =>
    useLocalChatAttachmentLog(host, owner, null, waitingView),
  );
  vi.setSystemTime(Date.now() + 37400);
  await advanceLegendListTime(5000);
  expect(waits().map((l) => l.elapsedMs)).toEqual([42400]);
  await advanceLegendListTime(2600);
  expect(waits().map((l) => l.elapsedMs)).toEqual([42400, 45000]);
  hook.unmount();
}

async function checkFifo({ waits, baselines }: Lines, fail: boolean) {
  const hook = renderHook(
    (baseline: boolean) =>
      useLocalChatAttachmentLog(
        host,
        owner,
        null,
        baseline ? "baseline" : waitingView,
      ),
    { initialProps: false },
  );
  if (fail)
    vi.mocked(console.warn).mockImplementationOnce(() => {
      throw new Error("sink unavailable");
    });
  const start = Date.now();
  if (!fail)
    vi.mocked(console.warn).mockImplementationOnce(() =>
      vi.setSystemTime(Date.now() + 100),
    );
  act(() => {
    vi.advanceTimersByTime(5000);
  });
  hook.rerender(true);
  expect(Date.now() - start).toBe(5000);
  expect(waits()).toHaveLength(0);
  expect(baselines()).toHaveLength(0);
  hook.rerender(false);
  hook.rerender(true);
  await Promise.resolve();
  expect(Date.now() - start).toBe(fail ? 5000 : 5100);
  expect(baselines()).toHaveLength(fail ? 0 : 1);
  if (!fail)
    expect(baselines()[0]).toEqual({
      tile: waits()[0]?.tile,
      wait: 1,
      elapsedMs: 5000,
      committedGeneration: "unknown",
      capturedAtMs: waits()[0]?.capturedAtMs,
    });
  hook.unmount();
}

async function checkCancellations({ waits, baselines }: Lines) {
  const initial = {
    parked: false,
    refused: false,
    dropped: false,
    baseline: false,
  };
  for (const change of [
    { parked: true },
    { refused: true },
    { dropped: true },
    null,
  ]) {
    const count = waits().length;
    const hook = renderHook(
      (input) => {
        const eligible = localAttachmentEligible(
          host,
          input.parked,
          input.refused,
          input.dropped,
        );
        const value = input.baseline ? "baseline" : waitingView;
        useLocalChatAttachmentLog(host, owner, null, eligible ? value : null);
      },
      { initialProps: initial },
    );
    await advanceLegendListTime(5100);
    if (change) hook.rerender({ ...initial, ...change, baseline: true });
    else hook.unmount();
    await advanceLegendListTime(61000);
    expect(waits()).toHaveLength(count + 1);
    expect(baselines()).toEqual([]);
    if (change) hook.unmount();
  }
}

async function checkScope({ waits }: Lines, handle: ChatSessionStoreHandle) {
  const hook = renderHook(
    (input) =>
      useLocalChatAttachmentLog(input.host, input.owner, null, waitingView),
    { initialProps: { host, owner } },
  );
  await advanceLegendListTime(5000);
  evictWarmOwner();
  hook.rerender({ host, owner: "another" });
  await advanceLegendListTime(5000);
  hook.rerender({ host: { ...host, viewer: "another" }, owner });
  await advanceLegendListTime(5000);
  hook.rerender({
    host: { ...host, servingKey: { ...host.servingKey, chatId: "another" } },
    owner,
  });
  await advanceLegendListTime(5000);
  expect(waits()[0]).toMatchObject({
    present: true,
    registryGeneration: handle.sessionGeneration,
    sendAgoMs: "unknown",
    lane: "unknown",
    registryBaseline: "unknown",
  });
  for (const line of waits().slice(1))
    expect(line).toMatchObject({
      wait: 1,
      ...unknownHistory,
    });
  hook.unmount();
}

async function checkIdentity(
  { waits, baselines }: Lines,
  handle: ChatSessionStoreHandle,
) {
  const viewTabId = "attachment";
  const { address, node } = placeFreshPoolTile(viewTabId, owner);
  const instanceId = node.instanceId;
  __resetChatOpenExpectationsForTests();
  const hook = renderHook(
    (input) =>
      useLocalChatAttachmentLog(
        { servingKey: address, viewer: owner },
        input.owner,
        handle,
        input.baseline ? "baseline" : waitingView,
      ),
    {
      initialProps: { owner: undefined as string | undefined, baseline: false },
    },
  );
  await advanceLegendListTime(5000);
  const first = required(waits()[0]);
  const calls: number[] = [];
  const start = Date.now();
  const sink = vi.mocked(console.warn);
  sink.mockImplementation((line: unknown) => {
    if (typeof line === "string" && line.includes("[stream] local chat "))
      vi.setSystemTime(Date.now() + 100);
  });
  const off = useEpicCanvasStore.subscribe(() => calls.push(Date.now()));
  act(() => {
    expect(
      tagRecordedChatTile({ address, instanceId, ownerUserId: "replacement" }),
    ).toBe(true);
  });
  off();
  expect(calls[0]).toBe(start);
  expect(waits()).toHaveLength(1);
  expect(baselines()).toHaveLength(0);
  sink.mockImplementation(() => {});
  expect(registry.ownerStreamVerdict(handle.store.getState(), owner)).toBe(
    "snapshot",
  );
  // Replace the actual registry entry while the hook still holds A's commit.
  // The held-session helper omits the serving peer on its synthetic handle.
  const next = holdChatSession({
    ...address,
    connectionStatus: "connecting",
    pendingApprovals: [],
  });
  Object.assign(next, { servingHostId: address.hostId });
  expect(next.sessionGeneration).not.toBe(handle.sessionGeneration);
  expect(registry.readChatOwnerEntry(address)?.session).toBe(next);
  await advanceLegendListTime(5000);
  expect(waits()[1]).toMatchObject({
    tile: first.tile,
    wait: first.wait,
    committedGeneration: handle.sessionGeneration,
    registryGeneration: next.sessionGeneration,
    registryBaseline: "unknown",
    sendAgoMs: "unknown",
    lane: "unknown",
  });
  hook.rerender({ owner: "replacement", baseline: false });
  await advanceLegendListTime(5000);
  expect(waits()[2]).toMatchObject({
    tile: first.tile,
    wait: first.wait,
    elapsedMs: 15000,
  });
  hook.rerender({ owner, baseline: true });
  await Promise.resolve();
  expect(baselines()).toEqual([
    {
      tile: first.tile,
      wait: first.wait,
      elapsedMs: 15000,
      committedGeneration: handle.sessionGeneration,
      capturedAtMs: Date.now(),
    },
  ]);
  hook.unmount();
}

function evictWarmOwner() {
  act(() => {
    expect(
      registry
        .__getChatSessionRegistryForTests()
        .evictOldestEligibleForByteBudget(),
    ).toBe(true);
  });
  expect(registry.readChatOwnerEntry(host.servingKey)).toBeNull();
}

const unknownHistory = {
  historySource: "unknown",
  historyProof: "unknown",
  priorGeneration: "unknown",
  disposal: "unknown",
};

async function checkShownRelease(
  { waits }: Lines,
  handle: ChatSessionStoreHandle,
) {
  const hook = renderHook(
    (shown) =>
      useLocalChatAttachmentLog(
        host,
        owner,
        shown ? handle : null,
        shown ? "baseline" : waitingView,
      ),
    { initialProps: true },
  );
  primaryHistory(hook.result.current, host, owner, {
    source: "shown-release",
    session: handle,
    bound: handle,
  }).remember();
  evictWarmOwner();
  hook.rerender(false);
  await advanceLegendListTime(5000);
  expect(waits()[0]).toMatchObject({
    historySource: "shown-release",
    historyProof: "binding",
    priorGeneration: handle.sessionGeneration,
    disposal: "warm-overflow",
  });
  hook.unmount();
}

async function checkPrimaryHistory(
  { waits, baselines }: Lines,
  first: ChatSessionStoreHandle,
  scenario: string,
  mount: () => { unmount(): void },
) {
  const mismatch = scenario === "history-owner";
  const twice = scenario.startsWith("history-two-waits");
  const hook = renderHook(
    (bound: ChatSessionStoreHandle | null) => {
      const baseline =
        (mismatch && bound === first) || (twice && bound !== null);
      return useLocalChatAttachmentLog(
        host,
        mismatch && !baseline ? "different-owner" : owner,
        bound,
        baseline
          ? "baseline"
          : {
              ...waitingView,
              shown: POOL_HOST_ID,
              tileVerdict: bound ? "unproven" : "unbound",
            },
      );
    },
    { initialProps: mismatch ? first : null },
  );
  if (mismatch) hook.rerender(null);
  await advanceLegendListTime(5000);
  const token = required(waits()[0]).tile;
  const last = () =>
    required(
      waits()
        .filter((line) => line.tile === token)
        .at(-1),
    );
  expect(last().registryGeneration).toBe(first.sessionGeneration);
  expect(registry.ownerStreamVerdict(first.store.getState(), owner)).toBe(
    "snapshot",
  );
  expect(
    registry.ownerStreamVerdict(first.store.getState(), "different-owner"),
  ).toBe("unproven");
  const releaseFirst = primaryHistory(hook.result.current, host, owner, {
    source: "shown-release",
    session: first,
    bound: first,
  }).remember;
  const bound = scenario === "history-bound";
  if (bound) evictWarmOwner();
  else
    act(() =>
      registry.__getChatSessionRegistryForTests().disposeForEpic(EPIC_ID),
    );
  const disposal = bound ? "warm-overflow" : "released";
  expect(first.primarySend?.disposal).toBe(disposal);
  if (mismatch) {
    await advanceLegendListTime(5000);
    expect(last()).toMatchObject(unknownHistory);
    hook.unmount();
    return;
  }
  const firstRecord = {
    historySource: "wait-start",
    historyProof: "verdict",
    priorGeneration: first.sessionGeneration,
    disposal,
  };
  const fresh = mount();
  await advanceLegendListTime(0);
  const second = required(registry.readChatOwnerEntry(host.servingKey)).session;
  expect(second.sessionGeneration).toBeGreaterThan(first.sessionGeneration);
  if (twice) return checkNextWait();
  async function checkNextWait() {
    expect(registry.ownerStreamVerdict(second.store.getState(), owner)).toBe(
      "snapshot",
    );
    // The owner commits its baseline while the displayed reader stays on the pool.
    const filtered = scenario === "history-two-waits-filtered";
    if (filtered) setAppLogLevel("warn");
    try {
      hook.rerender(second);
      await advanceLegendListTime(100);
    } finally {
      if (filtered) setAppLogLevel("debug");
    }
    expect(baselines().filter((line) => line.tile === token)).toMatchObject(
      filtered
        ? []
        : [{ wait: 1, committedGeneration: second.sessionGeneration }],
    );
    fresh.unmount();
    evictWarmOwner();
    expect(second.primarySend?.disposal).toBe("warm-overflow");
    hook.rerender(null);
    await advanceLegendListTime(5000);
    expect(last()).toMatchObject({ wait: 2, present: false });
    hook.unmount();
    expect(last()).toMatchObject(unknownHistory);
    return;
  }
  const missed = scenario === "history-between";
  if (bound) hook.rerender(second);
  if (!missed) await sampleReplacement();
  async function sampleReplacement() {
    await advanceLegendListTime(5000);
    expect(last()).toMatchObject({
      registryGeneration: second.sessionGeneration,
      committedGeneration: bound ? second.sessionGeneration : "unknown",
      sendAgoMs: bound ? "never" : "unknown",
    });
    expect(last()).toMatchObject(
      scenario === "history-unbound" ? unknownHistory : firstRecord,
    );
  }
  hook.rerender(null);
  fresh.unmount();
  evictWarmOwner();
  releaseFirst();
  await advanceLegendListTime(5000);
  expect(second.primarySend?.disposal).toBe("warm-overflow");
  expect(last().present).toBe(false);
  if (missed) expect(last()).toMatchObject(firstRecord);
  else if (scenario === "history-unbound")
    expect(last()).toMatchObject(unknownHistory);
  else
    expect(last()).toMatchObject({
      priorGeneration: second.sessionGeneration,
      disposal: "warm-overflow",
      historySource: "sample",
      historyProof: bound ? "binding" : "verdict",
    });
  hook.unmount();
}
