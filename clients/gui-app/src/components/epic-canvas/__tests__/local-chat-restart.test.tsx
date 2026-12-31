/**
 * A task can leave a computer while its open chat still has a durable
 * transport. Observe the outgoing wire separately from both display changes.
 * Fake time zero is the directory notification with a new PID and URL.
 * A residual socket drains after the directory row disappears. Only
 * indeterminate failures precede ensure. The task switches computers
 * while the tile reads the pool. Inspect actual writes on the new endpoint.
 * The replacement chat baseline deliberately trails SUBSCRIBE by 1500 ms.
 */
import {
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  MOCK_HOST_ENTRY,
  chatHarness,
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
import { useAuthStore } from "@/stores/auth/auth-store";
import * as transcript from "@/lib/chats/transcript-index-to-open";
import { SelectionAuthorityChannels } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import {
  localAttachmentMode,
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
  hosts: [] as HostFleetEntry[],
  dropLease: false,
  ensureReady: () => Promise.resolve({ ok: true as const }),
}));
vi.mock("../../../../../desktop/node_modules/electron/index.js", () => ({
  app: { on() {}, off() {}, getVersion: () => "2.0.0" },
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
  config: { poolBaseUrl: "https://pool.example.com" },
}));
vi.mock("../../../../../desktop/src/electron-main/app/logger", () => ({
  log: console,
}));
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
    },
    selectionSnapshot: undefined as
      undefined | (() => SelectionAuthoritySnapshot),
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
  const store = mountSelectionAuthorityBridge({ client, kernel });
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
  const missing = scenario === "missing",
    booting = scenario === "booting",
    stalled = ["stalled", "twin", "window", "unmount", "signout"].includes(
      scenario,
    );
  const idle =
    missing || booting || ["idle", "mismatch", "flap"].includes(scenario);
  return {
    missing,
    booting,
    idle,
    stalled,
    concurrent: scenario === "concurrent",
    eviction:
      idle ||
      scenario === "evicted" ||
      ["prewarmed", "unanswered"].includes(scenario),
    waiting: idle || stalled,
  };
}

describe("open local chat through a host replacement", () => {
  installChatTileSuiteHooks();
  afterEach(() => {
    wire.dropLease = false;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.removeItem(key);
    forgetLocalDiscovery();
    FakeNativeWebSocket.instances.length = 0;
  });
  it.each([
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
  ] as const)("%s, %s", async (lane, scenario) => {
    const { missing, booting, idle, stalled, concurrent, eviction, waiting } =
      scenarioFlags(scenario);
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
    const attached = () => messages("attached");
    const info = vi.spyOn(console, "info");
    const main = (event: string) =>
      info.mock.calls.flatMap(([message, fields]) =>
        message === "[selection-authority] local " + event
          ? [fields as AppLogFields]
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
    const hosts =
      scenario === "healthy"
        ? [
            fleetHost(other, "remote"),
            ...Array.from({ length: 30 }, (_, i) =>
              fleetHost("extra" + i, "remote"),
            ),
            fleetHost(HOST_ID, "local"),
          ]
        : [fleetHost(HOST_ID, "local"), fleetHost(other, "remote")];
    let losing = false;
    const ensure = Promise.withResolvers<{ ok: true }>();
    const ensureReady = vi.fn(() =>
      losing || scenario === "healthy"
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
    const twin = scenario === "twin";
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

    directory.onChange(() => {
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
    const untagged = ["untagged", "delayed"].includes(scenario);
    const slow = untagged || scenario === "slow";
    let beforePrimaryWrite = true;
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
            if (returned && scenario === "unanswered") return;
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
        // Prime discovery. With simultaneous notification demand the chat may
        // still use the legacy discovery socket in the mux-enabled configuration.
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
    const realTree = chatTileTestTree(
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      }),
      true,
      untagged ? CHAT_ARTIFACT : { ...CHAT_ARTIFACT, ownerUserId: owner },
    );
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
    // Ask for the other transcript index beside the primary. Its initial
    // answer is held so the second writer survives the outage.
    if (scenario === "window")
      vi.spyOn(transcript, "transcriptIndexToOpen").mockReturnValue("detailed");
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
    async function checkFirstOpen() {
      await advanceLegendListTime(5200);
      expect(waits()).toMatchObject([
        {
          elapsedMs: 5000,
          baseline: false,
          baselineSeenThisMount: false,
          present: true,
          ...(untagged ? { routed: "legacy" } : {}),
        },
      ]);
      expect(attached()).toEqual([]);
      if (delayOpen) {
        expect(writes).toHaveLength(0);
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
      expect(attached()).toEqual([]);
      await advanceLegendListTime(6100);
      expect(attached()).toMatchObject([
        {
          tile: waits()[0]?.tile,
          lane: "legacy",
          elapsedMs: delayOpen ? 11500 : 6100,
          baselineSeenThisMount: true,
        },
      ]);
      // Keep this mount and endpoint. A later disconnect is distinguishable
      // from its slow initial open, even on the untagged route.
      loseReaders();
      await advanceLegendListTime(5100);
      expect(waits()).toMatchObject([
        { baselineSeenThisMount: false },
        {
          tile: waits()[0]?.tile,
          baselineSeenThisMount: true,
          elapsedMs: 5000,
        },
      ]);
      expect(attached()).toHaveLength(1);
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
    if (scenario === "cancel") return checkCancellations(waits, attached);
    async function checkHealthy() {
      // Keep the local entry last. A change to another lease publishes one
      // local projection without a fleet search or a live-session walk.
      const before = access.mock.calls.length;
      const prior = main("lease").length;
      const scans = authority.scans.mock.calls.length;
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
      // A live local lease stays ready through the authority's own ensure.
      expect(ensureReady).toHaveBeenCalledTimes(1);
      beginEnsure();
      await advanceLegendListTime(100);
      clearEnsure();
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
      expect(main("mutation cleared")).toHaveLength(12);
      expect(authority.scans).toHaveBeenCalledTimes(scans + 12);
      ensure.resolve({ ok: true });
      await advanceLegendListTime(65000);
      expect(main("mutation cleared suppressed")).toMatchObject([
        { busy: false, suppressed: 13 },
      ]);
      expect(waits()).toEqual([]);
      expect(attached()).toEqual([]);
    }
    if (scenario === "healthy") return checkHealthy();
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
    const reader = twin ? HOST_ID : POOL_HOST_ID;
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
        // Simulate byte pressure. A missing row left this idle chat warm.
        // Drive the real byte eviction operation to test true reacquisition.
        act(() => {
          expect(reg.evictOldestEligibleForByteBudget()).toBe(true);
        });
        await step(0);
        expect(local()).toBeUndefined();
      }
      await step(9000);
      expect(elapsed()).toBe(22000);
      expect(original()).toBe(!eviction);
      expect(relay.currentSessionIdFor(HOST_ID)).toBeNull();
    }
    await moveAway();
    returned = true;
    writes.length = 0;
    start = Date.now();
    async function returnEndpoint() {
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

      for (const at of [
        300, 600, 1000, 1329, 1330, 2830, 6330, 21330, 61330, 121330,
      ]) {
        await step(at - elapsed());
        if (at === 600 && ["prewarmed", "unanswered"].includes(scenario)) {
          const extra = openLocal(false);
          onTestFinished(() => extra.close());
          extra.wsStreamClient.subscribe("epic.subscribe", {
            epicId: "prewarm",
          });
          await step(0);
        }
        if (at === 2830 && scenario === "mismatch") {
          wire.dropLease = true;
          const sibling = openLocal(false);
          onTestFinished(() => sibling.close());
          sibling.wsStreamClient.subscribe("epic.subscribe", {
            epicId: "late-reader",
          });
          await step(0);
        }
        if (at === 1330) {
          act(() => emitMutation({ mutation: null }));
          await step(0);
          if (scenario === "unmount") mounted.unmount();
          if (scenario === "signout")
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
      }
    }
    await returnEndpoint();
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
        expect(line.tile).toBe(last.tile);
        expect(JSON.stringify(line)).not.toContain(HOST_ID);
        expect(JSON.stringify(line)).not.toContain(CHAT_ARTIFACT.id);
      }
      if (["unmount", "signout"].includes(scenario)) {
        expect(lines.every((line) => Number(line.elapsedMs) < 20000)).toBe(
          true,
        );
        expect(attached()).toEqual([]);
        return;
      }
      if (scenario === "flap") {
        expect(main("lease suppressed")).toMatchObject([
          { busy: false, suppressed: 28 },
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
          Number(last.appliedRevision),
        );
        expect(last.lease).not.toBe("ready");
        expect(writes).toHaveLength(0);
      }
      if (scenario === "mismatch") return checkDelivery();
      function checkIdle() {
        expect(lines.map((l) => l.elapsedMs)).toEqual(
          missing || booting
            ? [5000, 20000, 60000]
            : [5000, 5000, 20000, 60000],
        );
        expect(clear).toMatchObject({ live: 0, ready: false });
        expect(last).toMatchObject({
          present: false,
          disposal: "warm-overflow",
          priorGeneration: handle?.sessionGeneration,
        });
        expect(last.lease).not.toBe("ready");
        expect(attached()).toEqual([]);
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
        expect(lines[1]).toMatchObject({
          elapsedMs: 5000,
          lane: "mux",
          present: true,
          sendAgoMs: 3670,
          priorGeneration: handle?.sessionGeneration,
          disposal: "warm-overflow",
          ownerProbeReady: true,
          ownerState: "ready",
          deferRelay: false,
        });
        expect(Number(last.sendAgoMs)).toBeLessThan(60000);
        expect(attached()).toEqual([]);
        return;
      }
      if (scenario === "unanswered") return checkUnanswered();
      function checkStalled() {
        expect(attached()).toEqual([]);
        expect(last.generation).toBe(handle?.sessionGeneration);
        expect(Number(last.sendAgoMs)).toBeGreaterThanOrEqual(60000);
        if (scenario === "stalled")
          expect(lines).toContainEqual(
            expect.objectContaining({ present: true, demand: 0 }),
          );
        if (scenario === "window") expect(writes).toHaveLength(1);
        return;
      }
      if (stalled) return checkStalled();
      expect(writes).toHaveLength(1);
      // The missing endpoint's wait cannot claim the replacement's fast baseline.
      expect(attached()).toEqual([]);
      // The fixture remounts the tile when the last local reader leaves.
      // The new mount has never seen the original baseline.
      expect(last.baselineSeenThisMount).toBe(false);
    }
    checkResults();
  });
});

async function checkCancellations(
  waits: () => AppLogFields[],
  attached: () => AppLogFields[],
) {
  const key = { epicId: EPIC_ID, chatId: CHAT_ARTIFACT.id, hostId: HOST_ID };
  const initial = {
    parked: false,
    refused: false,
    endpoint: true,
    baseline: false,
    owner: "first",
  };
  for (const change of [
    { parked: true },
    { refused: true },
    { owner: "second" },
    { endpoint: false },
  ]) {
    const count = waits().length;
    const hook = renderHook(
      (input) => {
        const mode = localAttachmentMode(
          HOST_ID,
          input.parked || input.refused,
          input.baseline,
          input.endpoint,
        );
        useLocalChatAttachmentLog(
          key,
          input.owner,
          null,
          mode === "waiting"
            ? {
                endpoint: input.endpoint,
                baseline: input.baseline,
                shown: undefined,
                routed: "ready",
                enabled: true,
                sessionAllowed: true,
                scope: true,
                ownerProbeReady: true,
                ownerState: "ready",
                deferRelay: false,
              }
            : mode,
        );
      },
      { initialProps: initial },
    );
    await advanceLegendListTime(5100);
    expect(waits()).toHaveLength(count + 1);
    if (change.endpoint === false) {
      hook.rerender({ ...initial, endpoint: false });
      await advanceLegendListTime(1000);
      hook.rerender({ ...initial, baseline: true });
    } else hook.rerender({ ...initial, ...change, baseline: true });
    await advanceLegendListTime(61000);
    expect(attached()).toEqual([]);
    expect(waits()).toHaveLength(count + 1);
    if (change.endpoint === false) {
      hook.rerender({ ...initial, endpoint: false });
      await advanceLegendListTime(61000);
      hook.rerender(initial);
      await advanceLegendListTime(61000);
      expect(
        waits()
          .slice(count + 1)
          .map((l) => l.elapsedMs),
      ).toEqual([5000, 20000, 60000, 5000, 20000, 60000]);
      hook.rerender({ ...initial, baseline: true });
      expect(attached()).toMatchObject([{ elapsedMs: 61000 }]);
    }
    hook.unmount();
  }
}
