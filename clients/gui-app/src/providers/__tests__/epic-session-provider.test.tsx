import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
import { use, useEffect } from "react";
import * as Y from "yjs";
import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
  queryOptions,
  type QueryKey,
} from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { appLogger } from "@/lib/logger";
import type {
  GetTaskContextsResponse,
  ListTasksResponse,
  TaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { EPIC_LANE_METHODS } from "@traycer-clients/shared/epic-lanes";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";

// A getter, so every case that does not raise the floor keeps the real "0.0.0".
const minimumHostVersion = vi.hoisted(() => ({ value: "0.0.0" }));
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return {
      ...actual,
      get MINIMUM_HOST_VERSION(): string {
        return minimumHostVersion.value;
      },
    };
  },
);

// `attached` is the authority's "has anyone answered yet" flag, and it is a
// SEPARATE axis from `id`: the pair (attached: false, id: null) is bootstrap,
// while (attached: true, id: null) is the real ∅. Defaults to attached so every
// pre-existing case here reads exactly as it did before that axis existed.
const hostState = vi.hoisted((): { id: string | null; attached: boolean } => ({
  id: "host-a",
  attached: true,
}));
const authServiceStub = vi.hoisted(() => ({
  revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
}));
const navigateMock = vi.hoisted(() => vi.fn());
// Real (non-null) `useHostBinding()` for the R-1 owner-identity rotation test
// below - every other test in this file relies on the default `null` (no
// `HostClient` needed to drive `sessionKey`, which is `activeHostId` +
// `sessionUserId` only), so this stays `null` until that test opts in.
const hostBindingRef = vi.hoisted(
  (): {
    value: { readonly hostClient: HostClient<HostRpcRegistry> } | null;
  } => ({
    value: null,
  }),
);
/**
 * The rows `useHostClientForHostId` resolves against, keyed by host id.
 *
 * The provider reads its owner-identity discriminator off THE SESSION'S client,
 * so a rotation is now expressed the way production expresses
 * it - the host's directory row changes - rather than by binding a new entry
 * into a slot that no longer exists.
 */
const sessionHostRows = vi.hoisted(
  (): { byHostId: Map<string, unknown>; userId: string | null } => ({
    byHostId: new Map(),
    userId: null,
  }),
);
interface StubSessionHostClient {
  readonly request: Mock;
  readonly getActiveHost: () => unknown;
  /**
   * The host this client addresses.
   *
   * Absent from this stub since the store gained a memory book keyed by host
   * (`store.ts` reads it at construction), which made every test in this file
   * throw `getActiveHostId is not a function` before the store was built. The
   * stub is already one object per host id, so the honest answer is the id it
   * was resolved for.
   */
  readonly getActiveHostId: () => string;
  readonly getRequestContextUserId: () => string | null;
}
const sessionHostClients = vi.hoisted(
  (): { byHostId: Map<string, StubSessionHostClient> } => ({
    byHostId: new Map(),
  }),
);
/**
 * One stable client object per host id - stable because a consumer-identity
 * assertion below ("shares one resolved host client") is about the resolver
 * handing every consumer the SAME object, and a fresh stub per call would
 * pass that test for the wrong reason.
 */
const resolveSessionHostClient = vi.hoisted(
  () =>
    (hostId: string | null): unknown => {
      if (hostId === null) return null;
      const existing = sessionHostClients.byHostId.get(hostId);
      if (existing !== undefined) return existing;
      const created = {
        request: vi.fn(),
        getActiveHost: () => sessionHostRows.byHostId.get(hostId) ?? null,
        getActiveHostId: () => hostId,
        getRequestContextUserId: () => sessionHostRows.userId,
      };
      sessionHostClients.byHostId.set(hostId, created);
      return created;
    },
);

// The provider opens its own durable transport through the REAL
// `useDurableStreamTransportFactory` and `openDurableStreamTransport`, so a row
// below the floor is refused by the opener exactly as in the app
// (`buildHostStreamClient`). The suite setup mocks this module for every file; naming it with its
// original puts the real opener back here.
vi.mock("@/lib/host/use-durable-stream-transport", (importOriginal) =>
  importOriginal<typeof import("@/lib/host/use-durable-stream-transport")>(),
);

vi.mock("@/providers/use-runner-host", async () => {
  const { MockRunnerHost } =
    await import("@traycer-clients/shared/host-client/mock/mock-runner-host");
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: null,
  });
  return {
    useRunnerHost: () => runnerHost,
    useRunnerHostOrNull: () => runnerHost,
  };
});

vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/index")
      >();
    const { fakeDurableStreamTransports } =
      await import("@/lib/host/test-support/fake-durable-stream-transport");
    return {
      ...actual,
      createRemoteHostTransport: (options: { readonly hostId: string }) => ({
        session: { start: () => undefined },
        streamClient: fakeDurableStreamTransports().opener(options.hostId)
          .wsStreamClient,
      }),
    };
  },
);

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => hostState.id,
  useDerivedEffectiveHostId: () => hostState.id,
}));

vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => hostState.attached,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    resolveSessionHostClient(hostId),
}));

const openerDirectory = vi.hoisted(() => ({
  findById: (_hostId: string): unknown => null,
  onChange: (_listener: () => void) => ({ dispose: () => undefined }),
}));
const openerRequestContext = vi.hoisted(() => ({
  getRequestContextUserId: (): string | null => null,
  getRequestContext: () => null,
  onBearerRotated: (_listener: () => void) => () => undefined,
  onCloudVerdictChanged: (_listener: () => void) => () => undefined,
  notifyHostAvailabilityRecovered: (_hostId: string, _kind: string) =>
    undefined,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => hostBindingRef.value,
  useAuthService: () => authServiceStub,
  useHostDirectory: () => openerDirectory,
  useHostClient: () => openerRequestContext,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

/**
 * A pass-through spy on `spawnEpicRuntimeWorker`, so a pin can reach the exact
 * `laneUnary` closure the provider hands each worker it spawns. The real spawn
 * still runs underneath - this only records the option object on the way
 * through. Order matches spawn order: index 0 is the first handle this
 * provider acquires, index 1 a re-point's candidate, and so on.
 */
const spawnedRuntimeOptions = vi.hoisted(
  (): {
    laneUnaries: Array<
      (request: { readonly kind: "workspace-context" }) => Promise<unknown>
    >;
  } => ({
    laneUnaries: [],
  }),
);
vi.mock(
  "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker")
      >();
    return {
      ...actual,
      spawnEpicRuntimeWorker: (
        options: Parameters<typeof actual.spawnEpicRuntimeWorker>[0],
      ) => {
        spawnedRuntimeOptions.laneUnaries.push(options.laneUnary);
        return actual.spawnEpicRuntimeWorker(options);
      },
    };
  },
);

import {
  closeTestEpicTab,
  openTestEpicTab,
  setTestEffectiveHost,
  setTestEpicSessionHostClientResolver,
  TEST_EPIC_TAB_NAME,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  clearSessionCreatedEpics,
  markEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionPresentationContext,
  getEpicSessionHandleHostId,
  handleHostClients,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import {
  SESSION_REBUILD_INITIAL_BACKOFF_MS,
  SESSION_REBUILD_MAX_BACKOFF_MS,
  type SessionRebuildBackoff,
} from "@/lib/host/session-rebuild-backoff";
import * as sessionRebuildBackoffModule from "@/lib/host/session-rebuild-backoff";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  createInProcessEpicRuntimeWorker,
  createProxiedInProcessEpicRuntimeWorker,
} from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import {
  RUNTIME_BRIDGE_PROTOCOL_VERSION,
  type WorkerToMainEvent,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/runtime/legacy-epic-stream-adapter";
import { createEpicSessionFixture } from "./epic-session-fixture";
import {
  __resetEpicParkingForTests,
  isEpicParked,
} from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { useEpicCommentThreadsForClient } from "@/hooks/comments/use-epic-comment-threads";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import {
  ArtifactAttachmentScopeContext,
  type ArtifactAttachmentScopeValue,
} from "@/lib/attachments/artifact-attachment-scope-context";
import { useEpicImageFetcher } from "@/lib/attachments/use-attachment-blob-src";
import { readHeldEpicAttachmentBytes } from "@/lib/epic-replica-reads";
import type { ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";

/**
 * The stub map answers `unknown` (it is handed to `vi.mock`, which is not
 * type-checked); the controller's environment is. Narrowed on the members the
 * controller reads rather than cast.
 */
function isStubHostClient(
  value: unknown,
): value is HostClient<HostRpcRegistry> {
  return (
    typeof value === "object" &&
    value !== null &&
    "getActiveHost" in value &&
    "getRequestContextUserId" in value
  );
}

/**
 * The jsdom setup file's coreless worker, captured before this suite can
 * replace it. A `null` override would fall through to the production Worker
 * constructor, which jsdom cannot run.
 */
const setupWorkerFactory = getEpicRuntimeWorkerFactoryOverride();

/** The worker override present at the start of the current test. */
let workerFactoryBeforeTest: (() => RuntimeWorkerLike) | null = null;

/**
 * What {@link installWorkerWithFatalOnFirstSpawn} hands back.
 *
 * `spawnCount` is the pin's real observable: "Retry rebuilt" and "Retry
 * re-presented the corpse" both end with a `ready` presentation, and only the
 * number of workers actually started tells them apart.
 */
interface FatalWorkerRig {
  /** Report a runtime fatal from the FIRST worker, as a live one would. */
  fatal(): void;
  spawnCount(): number;
}

/**
 * A worker that answers the handshake and then dies ON COMMAND, followed by
 * real in-process workers for every later spawn.
 *
 * The first worker is a fake rather than a real composition because a fatal has
 * no product trigger - it is what a crashed thread produces - and the second
 * onwards are real because the whole question is whether a REPLACEMENT gets
 * built and reaches `ready`. A rig that faked both halves could not tell a
 * rebuild from a re-presentation.
 */
function installWorkerWithFatalOnFirstSpawn(
  factory: EpicStreamClientFactory,
): FatalWorkerRig {
  let spawns = 0;
  let deliverFatal: (() => void) | null = null;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    spawns += 1;
    if (spawns > 1) {
      return createInProcessEpicRuntimeWorker({
        streamClientFactory: factory,
        laneSelection: null,
      }).createWorker();
    }
    const listeners = new Set<(event: BridgeMessageEventLike) => void>();
    const deliver = (event: WorkerToMainEvent): void => {
      for (const listener of [...listeners]) {
        listener({ data: { frame: "event", event } });
      }
    };
    let answeredHandshake = false;
    deliverFatal = (): void => {
      deliver({
        kind: "fatal",
        message: "the runtime worker died",
        stack: null,
      });
    };
    return {
      postMessage: (): void => {
        // The FIRST message only, which is the bootstrap. Answering every
        // message would re-settle `ready` on a `shutdown` too, which is not
        // something a worker does and not something this pin should rely on.
        if (answeredHandshake) return;
        answeredHandshake = true;
        deliver({
          kind: "ready",
          protocolVersion: RUNTIME_BRIDGE_PROTOCOL_VERSION,
        });
      },
      addEventListener: (
        _type: "message",
        listener: (event: BridgeMessageEventLike) => void,
      ): void => {
        listeners.add(listener);
      },
      removeEventListener: (
        _type: "message",
        listener: (event: BridgeMessageEventLike) => void,
      ): void => {
        listeners.delete(listener);
      },
      terminate: (): void => {},
      // This rig's whole subject is a worker that ANSWERS and then dies, so
      // the fault path - a worker whose module never ran at all - is not the
      // failure under test here. Its own pin lives in
      // `spawn-epic-runtime-worker.test.ts`.
      onWorkerFault: (): void => {},
    };
  });
  return {
    fatal: (): void => {
      if (deliverFatal === null) {
        throw new Error("the first worker was never spawned");
      }
      deliverFatal();
    },
    spawnCount: () => spawns,
  };
}

/**
 * A worker factory that THROWS, which is what a runtime with no Worker or a
 * Content-Security-Policy refusing the script URL produces - a synchronous
 * failure of the environment rather than of the transport, raised before any
 * bridge exists to report a `fatal` through.
 */
function installWorkerThatThrowsOnSpawn(): { spawnCount(): number } {
  let spawns = 0;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    spawns += 1;
    throw new Error("Worker construction blocked by CSP");
  });
  return { spawnCount: () => spawns };
}

/**
 * What {@link installWorkerWithTogglableConstruction} hands back.
 *
 * `spawnCount` counts every construction attempt, failed or not, so a test can
 * tell "a rebuild was attempted" from "nothing happened" whichever way the
 * attempt then went.
 */
interface TogglableWorkerRig {
  /** From now on a spawn builds a real in-process worker on the stream factory. */
  allowConstruction(): void;
  /** From now on a spawn throws, as {@link installWorkerThatThrowsOnSpawn} does. */
  blockConstruction(): void;
  spawnCount(): number;
}

/**
 * A worker factory that starts BLOCKED and can be switched either way mid-test.
 *
 * One test needs a session to fail to construct, then construct and run, then
 * fail to construct again, and the two fixed rigs above each do only one of
 * those. Blocked it throws the same CSP-style error; allowed it is the same
 * real in-process worker `installStreamFactory` builds.
 */
function installWorkerWithTogglableConstruction(
  factory: EpicStreamClientFactory,
): TogglableWorkerRig {
  let spawns = 0;
  let blocked = true;
  __setEpicRuntimeWorkerFactoryForTests(() => {
    spawns += 1;
    if (blocked) throw new Error("Worker construction blocked by CSP");
    return createInProcessEpicRuntimeWorker({
      streamClientFactory: factory,
      laneSelection: null,
    }).createWorker();
  });
  return {
    allowConstruction: (): void => {
      blocked = false;
    },
    blockConstruction: (): void => {
      blocked = true;
    },
    spawnCount: () => spawns,
  };
}

/**
 * Install this test's stream factory, one seam over.
 *
 * Every call site below used to read `installStreamFactory(fn)`
 * and passed the SAME `fn` unchanged; only the seam moved, because a factory
 * built on MAIN cannot cross `postMessage` to a runtime living in the worker.
 * Keeping one helper rather than inlining the composition twenty-two times is
 * what makes that a rename at each site instead of twenty-two chances to differ.
 *
 * A FRESH worker per spawn: one helper instance owns one bridge pair and one
 * composition, so a shared instance would hand two sessions the same runtime -
 * and this file re-points sessions across hosts, which acquires a second one.
 * The deleted stream override was called once per session too, so this matches
 * what these tests have always exercised.
 */
function installStreamFactory(factory: EpicStreamClientFactory): void {
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker({
      streamClientFactory: factory,
      laneSelection: null,
    }).createWorker(),
  );
}

function installManifestDerivedWorker(): void {
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createProxiedInProcessEpicRuntimeWorker().createWorker(),
  );
}

function ImageFetcherProbe(props: {
  onFetcher: (fetcher: ScopedImageBytesFetcher) => void;
}) {
  const { onFetcher } = props;
  const fetcher = useEpicImageFetcher();
  useEffect(() => {
    onFetcher(fetcher);
  }, [fetcher, onFetcher]);
  return null;
}
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { setDesktopEpicOwnershipBridge } from "@/lib/windows/desktop-epic-ownership";
import { useAuthStore } from "@/stores/auth/auth-store";
import { openEpicKey } from "@/lib/persist";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import {
  hostQueryKeys,
  taskListReadKey,
} from "@/lib/query-keys/host-query-keys";
import { cloudQueryKeys } from "@/lib/query-keys";
import { reconcileAuthoritativeEpicTitleInCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import type {
  DesktopOwnershipClaimResult,
  DesktopPerWindowStatePatch,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";

interface ControlledStream {
  closeCount: number;
}

interface ControlledEpicStream extends ControlledStream {
  readonly callbacks: EpicStreamCallbacks;
}

function snapshotMeta(roomId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "2.0.0",
    roomId,
    epicLight: null,
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

function deliverSnapshot(stream: ControlledEpicStream, roomId: string): void {
  // Open first, as a real stream does. A session is an authority for its
  // write-throughs only while LIVE (snapshot loaded, host transport open), so
  // a fixture that stops at the snapshot describes a session that writes
  // nothing.
  stream.callbacks.onConnectionStatus("open", null, false, null);
  stream.callbacks.onSnapshot(snapshotMeta(roomId), new Uint8Array([0, 0]));
}

type DesktopOwnershipClaimForTests =
  | DesktopOwnershipClaimResult
  | ((
      tabId: string,
      epicId: string,
      ownership: Map<string, string>,
    ) => Promise<DesktopOwnershipClaimResult>);

function resetAuth(
  status: "signed-out" | "signing-in" | "signed-in",
  email: string | null,
): void {
  if (status === "signed-in" && email !== null) {
    useAuthStore.setState({
      status,
      profile: { userId: email, userName: email, email },
      contextMetadata: { userId: email, username: email },
    });
    return;
  }
  useAuthStore.setState({
    status,
    profile: null,
    contextMetadata: null,
  });
}

function HandleProbe(props: {
  onHandle: (handle: OpenEpicStoreHandle) => void;
}) {
  const { onHandle } = props;
  const handle = useMaybeOpenEpicHandle();
  useEffect(() => {
    if (handle === null) return;
    onHandle(handle);
  }, [handle, onHandle]);
  return (
    <div
      data-testid="handle-probe"
      data-ready={handle === null ? "false" : "true"}
    />
  );
}

/**
 * Records the handle at every render commit, in the render body itself
 * rather than an effect. The pin needs this: an effect only
 * runs AFTER a commit, and a spy checked once after an `await` would miss a
 * handle that was published for exactly one render and then corrected -
 * which is precisely the shape of the bug it pins.
 */
function RenderCapturingHandleProbe(props: {
  onRender: (handle: OpenEpicStoreHandle | null) => void;
}) {
  const { onRender } = props;
  const handle = useMaybeOpenEpicHandle();
  onRender(handle);
  return (
    <div
      data-testid="handle-probe"
      data-ready={handle === null ? "false" : "true"}
    />
  );
}

function SessionHostClientProbe(props: {
  onClient: (client: unknown) => void;
}) {
  const { onClient } = props;
  const client = useEpicSessionHostClient();
  useEffect(() => {
    onClient(client);
  }, [client, onClient]);
  return null;
}

function PresentationProbe(props: {
  onPresentation: (presentation: EpicSessionPresentation | null) => void;
}) {
  const { onPresentation } = props;
  const presentation = use(EpicSessionPresentationContext);
  useEffect(() => {
    onPresentation(presentation);
  }, [onPresentation, presentation]);
  return null;
}

function createDesktopWindowsBridgeForTests(
  calls: {
    readonly claims: string[];
    readonly releases: string[];
    readonly focusRequests: string[];
    readonly perWindowUpdates: DesktopPerWindowStatePatch[];
  },
  claimForTests: DesktopOwnershipClaimForTests,
): DesktopWindowsBridge {
  const ownership = new Map<string, string>();
  return {
    windowId: "window-a",
    list: () => Promise.resolve([]),
    onChange: (_handler) => ({ dispose: () => undefined }),
    requestNew: () => Promise.resolve(),
    requestFocus: (windowId) => {
      calls.focusRequests.push(windowId);
      return Promise.resolve();
    },
    requestClose: () => Promise.resolve(),
    requestOpenEpicInNewWindow: () =>
      Promise.resolve({
        result: "moved" as const,
        windowId: "window-b",
      }),
    ownership: {
      snapshot: () =>
        Promise.resolve(
          Array.from(ownership.entries()).map(([tabId, epicId]) => ({
            tabId,
            epicId,
            windowId: "window-a",
          })),
        ),
      claim: (tabId, epicId) => {
        calls.claims.push(`${tabId}:${epicId}`);
        const claim =
          typeof claimForTests === "function"
            ? claimForTests(tabId, epicId, ownership)
            : Promise.resolve(claimForTests);
        return claim.then((result) => {
          if (result.ok) {
            ownership.set(tabId, epicId);
          }
          return result;
        });
      },
      release: (tabId) => {
        ownership.delete(tabId);
        calls.releases.push(tabId);
        return Promise.resolve();
      },
      onChange: (_handler) => ({ dispose: () => undefined }),
    },
    perWindowState: {
      get: () =>
        Promise.resolve({
          epicTabs: [],
          activeTabId: null,
          canvasByTabId: {},
          landingDrafts: [],
          activeLandingDraftId: null,
        }),
      update: (patch) => {
        calls.perWindowUpdates.push(patch);
        return Promise.resolve();
      },
      onChange: (_handler) => ({ dispose: () => undefined }),
    },
    authSession: {
      get: () =>
        Promise.resolve({
          status: "signed-out" as const,
          token: null,
          profile: null,
          credentialVersion: 0,
        }),
      set: () =>
        Promise.resolve({ outcome: "accepted" as const, credentialVersion: 0 }),
      onChange: (_handler) => ({ dispose: () => undefined }),
    },
  };
}

function resetCanvasStore(): void {
  useEpicCanvasStore.setState({
    tabsById: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
    artifactTreeByEpicId: {},
  });
}

function makeHistoryTask(
  id: string,
  title: string,
  createdBy: string,
): TaskLight {
  return {
    epic: {
      light: {
        id,
        title,
        initialUserPrompt: "Investigate the title update bug",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 1,
        updatedAt: 1,
        createdBy,
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
  };
}

/** Matches `createRequestContextFixture`'s default identity. */
const OWNER_IDENTITY_FIXTURE_USER_ID = "user-fixture-1";
const OWNER_IDENTITY_RELAY_URL = "wss://relay.test/attach";
const OWNER_IDENTITY_HOST_ID = "epic-session-test-remote-host";

function buildOwnerIdentityHostClient(): HostClient<HostRpcRegistry> {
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

// Every field but `publicKey` is held byte-identical across the two calls the
// rotation test makes with this - the isolation the R-1 discriminator depends
// on (a coincident URL/version/status move would mask the gap it closes).
function ownerIdentityRemoteTarget(
  publicKey: string,
): RemoteHostDirectoryEntry {
  return {
    ...keylessDirectoryPq,
    hostId: OWNER_IDENTITY_HOST_ID,
    label: OWNER_IDENTITY_HOST_ID,
    kind: "remote",
    websocketUrl: OWNER_IDENTITY_RELAY_URL,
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

openerDirectory.findById = (hostId) =>
  sessionHostRows.byHostId.get(hostId) ?? {
    ...ownerIdentityRemoteTarget("pubkey-default"),
    hostId,
  };
openerRequestContext.getRequestContextUserId = () =>
  sessionHostRows.userId ?? OWNER_IDENTITY_FIXTURE_USER_ID;

/**
 * Publishes `hostId`'s directory row and returns a rotate function.
 *
 * The connection registry is installed for real rather than mocked, because
 * the wake path is the subject: `useReactiveOwnerIdentityKey` subscribes to
 * `subscribeAnyHostRowChanged`, and a rotation that changed the row without
 * emitting would leave the projection reading a stale key and every assertion
 * below would pass for the wrong reason (or fail for an unrelated one). The
 * emit is what `bind()` used to do and what the registry does now.
 */
function installOwnerIdentityRows(): (
  hostId: string,
  publicKey: string | null,
) => void {
  const emitRowChanged = installOwnerIdentityRowSource();
  return (hostId, publicKey) => {
    // `null` removes the row - a deregistration, after which the owner
    // reading for that host is absent rather than rotated.
    if (publicKey === null) {
      sessionHostRows.byHostId.delete(hostId);
    } else {
      sessionHostRows.byHostId.set(hostId, {
        ...ownerIdentityRemoteTarget(publicKey),
        hostId,
        label: hostId,
      });
    }
    emitRowChanged();
  };
}

function installOwnerIdentityRowSource(): () => void {
  const listeners = new Set<() => void>();
  sessionHostRows.userId = OWNER_IDENTITY_FIXTURE_USER_ID;
  installHostConnectionRegistrySource({
    directory: {
      findById: (candidate) =>
        (sessionHostRows.byHostId.get(candidate) ?? null) as never,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return {
          dispose: () => {
            listeners.delete(listener);
          },
        };
      },
    },
    leases: null,
  });
  return () => {
    for (const listener of [...listeners]) {
      listener();
    }
  };
}

/**
 * Seed a LOCAL root edit without reaching for a `Y.Doc`.
 *
 * The handle a provider hands back no longer exposes one, and that is the
 * relocation rather than an omission: the replica lives on the worker thread
 * and a `Y.Doc` cannot cross a structured clone. `applyRootUpdate(update,
 * true)` is the production member that puts local bytes into the root
 * replica - the same one a session-to-session transfer uses - so these tests
 * now seed through the surface production actually has.
 */
async function seedLocalRootEdit(
  handle: { applyRootUpdate: (u: Uint8Array, l: boolean) => Promise<boolean> },
  key: string,
  value: string,
): Promise<void> {
  const donor = new Y.Doc();
  donor.getMap("epic").set(key, value);
  await handle.applyRootUpdate(Y.encodeStateAsUpdate(donor), true);
  donor.destroy();
}

/** Read one root-map key back through `encodeRootState`, the read twin. */
async function readRootEdit(
  handle: { encodeRootState: () => Promise<Uint8Array> } | undefined,
  key: string,
): Promise<unknown> {
  if (handle === undefined) return undefined;
  const scratch = new Y.Doc();
  Y.applyUpdate(scratch, await handle.encodeRootState());
  const value: unknown = scratch.getMap("epic").get(key);
  scratch.destroy();
  return value;
}

describe("<TestEpicSessionTab />", () => {
  beforeEach(() => {
    // Capture unconditionally: even a test that installs no worker factory is
    // followed by an `afterEach`, and restoring an uninitialised sentinel there
    // would erase the jsdom setup file's coreless worker for the next test.
    workerFactoryBeforeTest = getEpicRuntimeWorkerFactoryOverride();
    window.localStorage.clear();
    // The controller resolves a client for ANY host it re-points to, where
    // the provider called the (mocked) hook for one. Same stub map, one seam
    // over.
    setTestEpicSessionHostClientResolver((hostId) => {
      const client = resolveSessionHostClient(hostId);
      return isStubHostClient(client) ? client : null;
    });
    hostState.id = "host-a";
    hostState.attached = true;
    hostBindingRef.value = null;
    sessionHostRows.byHostId.clear();
    sessionHostRows.userId = null;
    sessionHostClients.byHostId.clear();
    resetHostConnectionRegistryForTest();
    navigateMock.mockClear();
    resetCanvasStore();
    __getOpenEpicRegistryForTests().disposeAll();
    resetFakeDurableStreamTransports();
    setDesktopEpicOwnershipBridge(null);
    clearSessionCreatedEpics();
    resetAuth("signed-in", "alice@example.com");
    spawnedRuntimeOptions.laneUnaries.length = 0;
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    // RESTORED, not nulled - see `workerFactoryBeforeTest`.
    __setEpicRuntimeWorkerFactoryForTests(workerFactoryBeforeTest);
    setDesktopEpicOwnershipBridge(null);
    resetCanvasStore();
    resetAuth("signed-out", null);
    hostBindingRef.value = null;
    resetHostConnectionRegistryForTest();
    clearSessionCreatedEpics();
  });

  it("builds method support for both the legacy and lane fixture arms", () => {
    const legacy = createEpicSessionFixture("legacy");
    const lanes = createEpicSessionFixture("lanes");
    try {
      // Fixture-construction guard only: no production edit is expected to
      // redden this assertion. Production manifest -> selection coverage lives
      // in the public-open pin below, whose worker derives its own factories.
      expect(legacy.arm).toBe("legacy");
      expect(lanes.arm).toBe("lanes");
      expect(
        legacy.manifest.find((entry) => entry.method === "epic.subscribe")
          ?.support,
      ).toBe("supported");
      for (const method of EPIC_LANE_METHODS) {
        expect(legacy.support(method)).toBe("unsupported");
      }

      for (const method of EPIC_LANE_METHODS) {
        expect(lanes.support(method)).toBe("supported");
      }
      expect(
        lanes.manifest.filter((entry) => entry.support === "supported"),
      ).toHaveLength(EPIC_LANE_METHODS.length + 1);
    } finally {
      lanes.dispose();
      legacy.dispose();
    }
  });

  it("preserves the setup worker after a fixture-only test installs nothing", () => {
    // This deliberately follows the fixture-construction guard above. That
    // test never installs a worker factory, but its `afterEach` still runs. The
    // setup override must survive; `null` would select the production Worker
    // constructor and make the next jsdom session crash.
    expect(setupWorkerFactory).not.toBeNull();
    expect(getEpicRuntimeWorkerFactoryOverride()).toBe(setupWorkerFactory);
  });

  it("opens a genuinely lane-backed session through the public provider", async () => {
    const fixture = createEpicSessionFixture("lanes");
    try {
      installManifestDerivedWorker();
      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(
        <TestEpicSessionTab epicId="fixture-epic" tabId="fixture-epic">
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
        </TestEpicSessionTab>,
      );
      try {
        await waitFor(() => {
          expect(fixture.opens.state).toBe(1);
          expect(fixture.opens.status).toBe(1);
        });
        expect(fixture.opens.legacy).toBe(0);
        for (const method of EPIC_LANE_METHODS) {
          expect(fixture.transportSupportReads).toContain(method);
        }
        fixture.openLaneStreams(0);
        fixture.deliverLaneSnapshots(0);
        await waitFor(() => {
          const handle = seenHandles.at(-1);
          expect(handle?.store.getState().installedArm).toBe("lanes");
          expect(handle?.store.getState().snapshotLoaded).toBe(true);
          expect(handle?.store.getState().hostTransportStatus).toBe("open");
        });
      } finally {
        view.unmount();
      }
    } finally {
      fixture.dispose();
    }
  });

  // ── Session rebuild backoff ladder: how the controller WIRES it ───────────
  // The ladder ITSELF - the 1m/2m/4m/8m/15m progression, `markHealthy`,
  // `cancel`, first-owner ordering - is pinned in isolation by
  // `lib/host/__tests__/session-rebuild-backoff.test.ts`. What that file cannot
  // see is whether the controller cancels a pending rung at the right
  // moments (a user's Retry, the tab's last close, and a change of target
  // host) and whether a session turning healthy resets the ladder. Each test
  // below arms a real rung through a worker that cannot be constructed (the
  // only thing that arms the ladder). The cancel tests spy on `.cancel()`
  // ITSELF, because the absence of a stale rebuild alone cannot tell a
  // cancelled rung from one that was never armed, and then check the clock too.
  function spyOnSessionRebuildBackoffCancel(): {
    readonly cancelSpy: () => MockInstance<
      SessionRebuildBackoff["cancel"]
    > | null;
    readonly restore: () => void;
  } {
    const realCreate = sessionRebuildBackoffModule.createSessionRebuildBackoff;
    let cancelSpy: MockInstance<SessionRebuildBackoff["cancel"]> | null = null;
    const createSpy = vi
      .spyOn(sessionRebuildBackoffModule, "createSessionRebuildBackoff")
      .mockImplementation(() => {
        const real = realCreate();
        cancelSpy = vi.spyOn(real, "cancel");
        return real;
      });
    return {
      cancelSpy: () => cancelSpy,
      restore: () => createSpy.mockRestore(),
    };
  }

  /** Moves the fake clock inside `act`, so a fired rung's re-render is flushed. */
  async function advanceFakeClock(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("Retry cancels a pending construction-failure rung, so the stale rung never rebuilds a session the user already retried", async () => {
    vi.useFakeTimers();
    const { cancelSpy, restore } = spyOnSessionRebuildBackoffCancel();
    try {
      const rig = installWorkerThatThrowsOnSpawn();
      const presentations: Array<EpicSessionPresentation | null> = [];
      const view = render(
        <TestEpicSessionTab
          epicId="epic-rebuild-backoff-retry-cancel"
          tabId="epic-rebuild-backoff-retry-cancel"
        >
          <PresentationProbe
            onPresentation={(presentation) => presentations.push(presentation)}
          />
        </TestEpicSessionTab>,
      );
      try {
        await act(() => Promise.resolve());
        // The failure armed a delayed rung; nothing has cancelled it yet.
        expect(presentations.at(-1)?.kind).toBe("failed");
        expect(cancelSpy()).not.toBeNull();
        expect(cancelSpy()).not.toHaveBeenCalled();
        expect(rig.spawnCount()).toBe(1);

        // The user presses Retry halfway to the delayed rung.
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS / 2);
        expect(rig.spawnCount()).toBe(1);
        act(() => {
          presentations.at(-1)?.retry();
        });
        await act(() => Promise.resolve());
        expect(cancelSpy()).toHaveBeenCalledTimes(1);
        // Retry's own attempt, which fails too: the worker still cannot be built.
        expect(rig.spawnCount()).toBe(2);

        // The stale rung's deadline passes without a rebuild. Retry's failure
        // armed a fresh ladder, so the next rebuild waits a full initial delay
        // from Retry, not from the first failure. A rung that survived the
        // Retry would have rebuilt at the old deadline instead.
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS / 2);
        expect(rig.spawnCount()).toBe(2);
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS / 2);
        expect(rig.spawnCount()).toBe(3);
      } finally {
        view.unmount();
      }
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it("closing the tab cancels a pending construction-failure rung exactly once; unmounting the provider alone does not, so the stale rung never rebuilds a session with nothing left mounted", async () => {
    vi.useFakeTimers();
    const { cancelSpy, restore } = spyOnSessionRebuildBackoffCancel();
    try {
      const rig = installWorkerThatThrowsOnSpawn();
      const view = render(
        <TestEpicSessionTab
          epicId="epic-rebuild-backoff-close-cancel"
          tabId="epic-rebuild-backoff-close-cancel"
        >
          <PresentationProbe onPresentation={() => undefined} />
        </TestEpicSessionTab>,
      );
      await act(() => Promise.resolve());
      expect(rig.spawnCount()).toBeGreaterThan(0);
      expect(cancelSpy()).not.toBeNull();
      expect(cancelSpy()).not.toHaveBeenCalled();

      // The tab stays open across the unmount - a backgrounded pane, not a
      // closed one - so the ladder is scoped to the tab's MEMBERSHIP, not the
      // provider's mount lifecycle. Unmounting the surface alone must not
      // cancel it.
      view.unmount();
      await act(() => Promise.resolve());
      expect(cancelSpy()).not.toHaveBeenCalled();

      // Closing the epic's last open tab is what cancels the ladder.
      act(() => {
        closeTestEpicTab("epic-rebuild-backoff-close-cancel");
      });
      expect(cancelSpy()).toHaveBeenCalledTimes(1);

      // Even waiting out the FULL max backoff, the cancelled rung never fires.
      const spawnsAfterClose = rig.spawnCount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SESSION_REBUILD_MAX_BACKOFF_MS);
      });
      expect(rig.spawnCount()).toBe(spawnsAfterClose);
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it("cancels a pending construction-failure rung when the provider re-points to a different target host, so the stale rung never rebuilds against the old scope", async () => {
    vi.useFakeTimers();
    const { cancelSpy, restore } = spyOnSessionRebuildBackoffCancel();
    try {
      const rig = installWorkerThatThrowsOnSpawn();
      const view = render(
        <TestEpicSessionTab
          epicId="epic-rebuild-backoff-repoint-cancel"
          tabId="epic-rebuild-backoff-repoint-cancel"
        >
          <PresentationProbe onPresentation={() => undefined} />
        </TestEpicSessionTab>,
      );
      try {
        await act(() => Promise.resolve());
        expect(cancelSpy()).not.toBeNull();
        expect(cancelSpy()).not.toHaveBeenCalled();
        expect(rig.spawnCount()).toBe(1);
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS / 2);
        expect(rig.spawnCount()).toBe(1);

        // The provider's TARGET HOST changes while still mounted - the scope
        // sync (keyed on `targetHostId` among others) cancels the ladder
        // before the acquire pass re-points, exactly the same shape as an
        // ownership or identity scope change would produce.
        act(() => {
          hostState.id = "host-rebuild-backoff-repoint";
          view.rerender(
            <TestEpicSessionTab
              epicId="epic-rebuild-backoff-repoint-cancel"
              tabId="epic-rebuild-backoff-repoint-cancel"
            >
              <PresentationProbe onPresentation={() => undefined} />
            </TestEpicSessionTab>,
          );
        });
        await act(() => Promise.resolve());

        expect(cancelSpy()).toHaveBeenCalledTimes(1);
        // The re-point's own attempt, which fails too: the worker still cannot
        // be built for the new host either.
        expect(rig.spawnCount()).toBe(2);

        // The old scope's rung never fires. The re-point's failure armed a
        // fresh ladder, so the next rebuild waits a full initial delay from
        // the re-point. A rung that survived it would have rebuilt at the old
        // deadline instead.
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS / 2);
        expect(rig.spawnCount()).toBe(2);
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS / 2);
        expect(rig.spawnCount()).toBe(3);
      } finally {
        view.unmount();
      }
    } finally {
      restore();
      vi.useRealTimers();
    }
  });

  it("keeps one ladder across successive construction failures and resets it only once a session is healthy, so a later failure waits the initial delay again", async () => {
    vi.useFakeTimers();
    try {
      const streams: ControlledEpicStream[] = [];
      const seenHandles: OpenEpicStoreHandle[] = [];
      const presentations: Array<EpicSessionPresentation | null> = [];
      const rig = installWorkerWithTogglableConstruction(
        (_epicId, callbacks) => {
          const stream: ControlledEpicStream = { closeCount: 0, callbacks };
          streams.push(stream);
          return {
            applyUpdate: () => undefined,
            awareness: () => undefined,
            applyArtifactRoomUpdate: () => undefined,
            artifactRoomAwareness: () => undefined,
            retryMigration: () => undefined,
            close: () => {
              stream.closeCount += 1;
            },
          };
        },
      );
      // The later failure comes from a same-host key rotation, the one forced
      // rebuild that does not touch the ladder itself. A Retry, a re-point and
      // a tab close all cancel it, which resets it whether or not a healthy
      // session ever did, so none of them could tell the two resets apart.
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");
      const view = render(
        <TestEpicSessionTab
          epicId="epic-rebuild-backoff-reset-on-health"
          tabId="epic-rebuild-backoff-reset-on-health"
        >
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
          <PresentationProbe
            onPresentation={(presentation) => presentations.push(presentation)}
          />
        </TestEpicSessionTab>,
      );
      try {
        // The first failure arms the initial rung: nothing rebuilds before it,
        // and one attempt happens at it.
        await act(() => Promise.resolve());
        expect(presentations.at(-1)?.kind).toBe("failed");
        expect(rig.spawnCount()).toBe(1);
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS - 1);
        expect(rig.spawnCount()).toBe(1);
        await advanceFakeClock(1);
        expect(rig.spawnCount()).toBe(2);

        // That attempt failed too, so the next rung is double. A fresh ladder
        // per failure would rebuild at the initial delay again, one ladder
        // doubles. The third attempt is allowed to construct.
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS);
        expect(rig.spawnCount()).toBe(2);
        rig.allowConstruction();
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS);
        expect(rig.spawnCount()).toBe(3);

        // Constructing is not healthy: the ladder resets only once the
        // session has a loaded snapshot on an open transport.
        expect(streams).toHaveLength(1);
        act(() => {
          deliverSnapshot(streams[0], "room-a");
        });
        await act(() => Promise.resolve());
        const healthy = seenHandles.at(-1)?.store.getState();
        expect(healthy?.snapshotLoaded).toBe(true);
        expect(healthy?.hostTransportStatus).toBe("open");
        expect(presentations.at(-1)?.kind).toBe("ready");

        // The live session is rebuilt by a key rotation and construction fails
        // again. The rung is back at the initial delay, not the next one up
        // (four times the initial delay, had the earlier failures kept counting).
        // The rotation's own rebuild is attempted more than once in the same
        // pass (discarding the session releases its demand unit, which moves
        // the run key), so the count right after it is not the subject. Only
        // growth after it is.
        rig.blockConstruction();
        act(() => {
          rotateRow("host-a", "pubkey-a1");
        });
        await act(() => Promise.resolve());
        expect(presentations.at(-1)?.kind).toBe("failed");
        const spawnsAfterRotation = rig.spawnCount();
        expect(spawnsAfterRotation).toBeGreaterThan(3);
        await advanceFakeClock(SESSION_REBUILD_INITIAL_BACKOFF_MS - 1);
        expect(rig.spawnCount()).toBe(spawnsAfterRotation);
        await advanceFakeClock(1);
        expect(rig.spawnCount()).toBe(spawnsAfterRotation + 1);
      } finally {
        view.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  // ── `handleHostClients` stamping ──────────────────────────────────────────
  // Oracle for the risk analysis's "`releaseMounted` on unmount;
  // `handleHostClients` stamping; imported-unseen `markSeen`" untested list.
  // The stamp is read by imperative callers OUTSIDE this subtree (the DnD
  // reparent commit); nothing in this suite reads it today.
  //
  // The controller stamps `handleHostClients` itself, SYNCHRONOUSLY, before it
  // publishes a handle (`restampHostClient` runs before `publishSnapshots`'s
  // `emit()`), so the stamp is already present in the very render that first
  // sees a non-null handle - there is no long-mounted provider effect that
  // has to catch up afterward.
  it("stamps handleHostClients before the render that first publishes the handle (present, not absent), and re-stamps it across a re-point", async () => {
    const EPIC_ID = "epic-host-client-stamp";
    markEpicCreatedThisSession(EPIC_ID, "host-create");
    const streams: ControlledEpicStream[] = [];
    installStreamFactory((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const renderedHandles: Array<OpenEpicStoreHandle | null> = [];
    let stampedAtFirstHandleRender: unknown = "not-observed-yet";
    const view = render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <RenderCapturingHandleProbe
          onRender={(handle) => {
            renderedHandles.push(handle);
            if (
              handle !== null &&
              stampedAtFirstHandleRender === "not-observed-yet"
            ) {
              // Read in the SAME render that first publishes this handle.
              // The controller stamps before it publishes, so this is
              // expected to be PRESENT already, not absent.
              stampedAtFirstHandleRender = handleHostClients.get(handle);
            }
          }}
        />
      </TestEpicSessionTab>,
    );
    try {
      await act(() => Promise.resolve());
      const firstHandle = renderedHandles.find(
        (handle): handle is OpenEpicStoreHandle => handle !== null,
      );
      if (firstHandle === undefined) {
        throw new Error("expected a published handle");
      }
      expect(stampedAtFirstHandleRender).toBe(
        resolveSessionHostClient("host-create"),
      );

      await act(() => Promise.resolve());
      expect(handleHostClients.get(firstHandle)).toBe(
        resolveSessionHostClient("host-create"),
      );

      act(() => {
        hostState.id = "host-b";
        view.rerender(
          <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
            <RenderCapturingHandleProbe
              onRender={(handle) => renderedHandles.push(handle)}
            />
          </TestEpicSessionTab>,
        );
      });
      expect(streams).toHaveLength(2);
      act(() => {
        deliverSnapshot(streams[1], "room-a");
      });
      await act(() => Promise.resolve());

      const mountedHandle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (mountedHandle === null) {
        throw new Error("expected a mounted handle");
      }
      expect(getEpicSessionHandleHostId(mountedHandle)).toBe("host-b");
      // Followed the re-point: the NEW handle is stamped with the NEW
      // host's client, not left holding the create host's.
      expect(handleHostClients.get(mountedHandle)).toBe(
        resolveSessionHostClient("host-b"),
      );
    } finally {
      view.unmount();
    }
  });

  it("reads lane attachments from the host unless bytes were pasted locally", async () => {
    const fixture = createEpicSessionFixture("lanes");
    const sourceHash = "c".repeat(64);
    const sourceTitle = "A2 source root";
    const sourceBytes = Uint8Array.from([1, 2, 3]);
    const pastedBytes = Uint8Array.from([9, 8, 7, 6]);
    fixture.sourceRoot.getMap("epic").set("title", sourceTitle);
    fixture.sourceRoot
      .getMap<Uint8Array>("attachments")
      .set(sourceHash, sourceBytes);
    expect(
      fixture.sourceRoot.getMap<Uint8Array>("attachments").get(sourceHash),
    ).toEqual(sourceBytes);
    const requests: Array<{
      readonly method: "epic.fetchArtifactAttachment";
      readonly params: {
        readonly epicId: string;
        readonly artifactId: string;
        readonly hash: string;
      };
      readonly signal: AbortSignal | undefined;
    }> = [];
    const requestWithSignal: NonNullable<
      ArtifactAttachmentScopeValue["client"]
    >["requestWithSignal"] = (method, params, signal) => {
      requests.push({ method, params, signal });
      return Promise.resolve({
        ok: true,
        bytesBase64: "AQIDBA==",
        mediaType: "image/png",
      });
    };
    const scope: ArtifactAttachmentScopeValue = {
      epicId: "fixture-epic",
      artifactId: "fixture-artifact",
      hostId: "host-a",
      hostVersion: "fixture-version",
      client: { requestWithSignal },
    };
    try {
      installManifestDerivedWorker();
      const seenHandles: OpenEpicStoreHandle[] = [];
      const seenFetchers: ScopedImageBytesFetcher[] = [];
      const view = render(
        <TestEpicSessionTab epicId="fixture-epic" tabId="fixture-epic">
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
          <ArtifactAttachmentScopeContext.Provider value={scope}>
            <ImageFetcherProbe
              onFetcher={(fetcher) => seenFetchers.push(fetcher)}
            />
          </ArtifactAttachmentScopeContext.Provider>
        </TestEpicSessionTab>,
      );
      try {
        await waitFor(() => expect(fixture.opens.state).toBe(1));
        fixture.openLaneStreams(0);
        fixture.deliverLaneSnapshots(0);
        await waitFor(() => {
          expect(seenHandles.at(-1)?.store.getState().installedArm).toBe(
            "lanes",
          );
          expect(seenHandles.at(-1)?.store.getState().snapshotLoaded).toBe(
            true,
          );
          // Positive boundary control: the projected title came from this
          // fixture's source root, so the attachment absence below is not a
          // fresh, unrelated replica that never consumed that source.
          expect(seenHandles.at(-1)?.store.getState().epic.title).toBe(
            sourceTitle,
          );
          expect(seenFetchers.length).toBeGreaterThan(0);
        });
        const handle = seenHandles.at(-1);
        const fetcher = seenFetchers.at(-1);
        if (handle === undefined || fetcher === undefined) {
          throw new Error("expected a loaded lane handle and image fetcher");
        }
        // The SOURCE root has the bytes, but lane state does not seed that
        // root map into the worker's local replica.
        await expect(
          readHeldEpicAttachmentBytes(handle, sourceHash),
        ).resolves.toBe(null);

        const donor = new Y.Doc();
        try {
          donor.getMap<Uint8Array>("attachments").set(sourceHash, pastedBytes);
          await handle.applyRootUpdate(Y.encodeStateAsUpdate(donor), true);
        } finally {
          donor.destroy();
        }
        const heldPastedBytes = await readHeldEpicAttachmentBytes(
          handle,
          sourceHash,
        );
        if (heldPastedBytes === null) {
          throw new Error("expected locally pasted attachment bytes");
        }
        // Bridge/Yjs reads can return an equivalent Uint8Array with a distinct
        // realm/prototype; numeric arrays pin the bytes without brittle realm
        // identity in Vitest's deep-equality matcher.
        expect(Array.from(heldPastedBytes)).toEqual(Array.from(pastedBytes));

        const resolved = await fetcher.fetch(
          sourceHash,
          new AbortController().signal,
        );
        // The fetcher's decoded bytes can cross the same realm boundary.
        expect(Array.from(resolved.bytes)).toEqual([1, 2, 3, 4]);
        expect(resolved.mediaType).toBe("image/png");
        expect(
          requests.map((request) => ({
            method: request.method,
            params: request.params,
          })),
        ).toEqual([
          {
            method: "epic.fetchArtifactAttachment",
            params: {
              epicId: "fixture-epic",
              artifactId: "fixture-artifact",
              hash: sourceHash,
            },
          },
        ]);
      } finally {
        view.unmount();
      }
    } finally {
      fixture.dispose();
    }
  });

  it("shares one resolved host client with every session consumer", async () => {
    const seenClients: unknown[] = [];
    installStreamFactory(() => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));

    render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <SessionHostClientProbe
          onClient={(client) => {
            seenClients.push(client);
          }}
        />
        <SessionHostClientProbe
          onClient={(client) => {
            seenClients.push(client);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      // The SAME object, not merely two truthy clients: the point of the
      // shared resolver is that every consumer addresses one client for one
      // host, so an identity compare is the only assertion that can fail when
      // the resolver starts minting per-consumer clients.
      const resolved = resolveSessionHostClient(hostState.id);
      expect(seenClients.filter((client) => client === resolved)).toHaveLength(
        2,
      );
    });
  });

  it("reacquires a fresh handle when the signed-in identity changes", async () => {
    const streams: ControlledStream[] = [];
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory((_epicId, _callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(seenHandles.at(-1)?.userId).toBe("alice@example.com");
    });

    const firstHandle = seenHandles.at(-1);
    if (firstHandle === undefined) {
      throw new Error("expected initial handle");
    }

    act(() => {
      resetAuth("signed-in", "bob@example.com");
    });

    await waitFor(() => {
      expect(seenHandles.at(-1)?.userId).toBe("bob@example.com");
    });

    const secondHandle = seenHandles.at(-1);
    if (secondHandle === undefined) {
      throw new Error("expected second handle");
    }

    expect(secondHandle).not.toBe(firstHandle);
    expect(streams).toHaveLength(2);
    expect(streams[0].closeCount).toBe(1);
    expect(__getOpenEpicRegistryForTests().size()).toBe(1);
  });

  it("keys the session identity on the canonical user id, so two accounts sharing an email do NOT share a session", async () => {
    // The arm above seeds `userId: email`, so it is green
    // whether the provider reads the id or the address - it cannot tell them
    // apart. This one seeds DIFFERENT canonical ids behind ONE address, which
    // is the real-world shape: keyed on the email the identity comparison saw
    // no change, the previous user's handle stayed mounted, and the incoming
    // account inherited the outgoing account's persisted focus state and
    // retained unsynced `Y.Doc`.
    const SHARED_EMAIL = "shared@example.com";
    const signInAs = (userId: string): void => {
      useAuthStore.setState({
        status: "signed-in",
        profile: { userId, userName: SHARED_EMAIL, email: SHARED_EMAIL },
        contextMetadata: { userId, username: SHARED_EMAIL },
      });
    };
    const streams: ControlledStream[] = [];
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory((_epicId, _callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });
    signInAs("user-alice");

    render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(seenHandles.at(-1)?.userId).toBe("user-alice");
    });
    const firstHandle = seenHandles.at(-1);
    if (firstHandle === undefined) {
      throw new Error("expected initial handle");
    }
    // The stamp is the id, not the address it signed in with.
    expect(firstHandle.userId).not.toBe(SHARED_EMAIL);

    // Same address, different account: the switch the email could not see.
    act(() => {
      signInAs("user-bob");
    });

    await waitFor(() => {
      expect(seenHandles.at(-1)?.userId).toBe("user-bob");
    });
    const secondHandle = seenHandles.at(-1);
    if (secondHandle === undefined) {
      throw new Error("expected second handle");
    }
    expect(secondHandle).not.toBe(firstHandle);
    expect(streams).toHaveLength(2);
    expect(streams[0].closeCount).toBe(1);
    expect(__getOpenEpicRegistryForTests().size()).toBe(1);
  });

  it("adopts a legacy email-keyed persisted blob onto the canonical userId key on first acquire", async () => {
    // Pins `adoptLegacyOpenEpicKey` (epic-session-provider.tsx), which has no
    // coverage of its own: it runs once, inside `createHandle()`, BEFORE the
    // per-Epic store is constructed - because `persist` reads its key at
    // construction time, moving a pre-userId-scoping bucket onto the new one
    // is silent by construction. A broken adoption looks exactly like a fresh
    // install (empty `lastFocusedArtifactId`), so the only way to catch a
    // regression here is to seed the legacy key and assert the NEW key ends
    // up holding it - a green "nothing there" tells you nothing.
    const EPIC_ID = "epic-session-test";
    const LEGACY_EMAIL = "shared@example.com";
    const CANONICAL_USER_ID = "user-alice";
    const legacyKey = openEpicKey(LEGACY_EMAIL, EPIC_ID);
    const canonicalKey = openEpicKey(CANONICAL_USER_ID, EPIC_ID);
    const persistedBlob = JSON.stringify({
      state: { lastFocusedArtifactId: "art-1", lastFocusedThreadId: null },
      version: 1,
    });
    window.localStorage.setItem(legacyKey, persistedBlob);

    installStreamFactory(() => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CANONICAL_USER_ID,
        userName: LEGACY_EMAIL,
        email: LEGACY_EMAIL,
      },
      contextMetadata: { userId: CANONICAL_USER_ID, username: LEGACY_EMAIL },
    });

    const seenHandles: OpenEpicStoreHandle[] = [];
    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(seenHandles.at(-1)?.userId).toBe(CANONICAL_USER_ID);
    });

    // The blob moved: it now lives under the canonical key...
    expect(window.localStorage.getItem(canonicalKey)).toBe(persistedBlob);
    // ...and the legacy key is gone, or a second sign-in sharing this email
    // would re-adopt the same stale blob into ITS OWN account.
    expect(window.localStorage.getItem(legacyKey)).toBeNull();
    // The VALUE actually rehydrated into the live store, not just the key -
    // a copy that never got read back by `persist` would pass the two
    // assertions above for the wrong reason.
    const handle = seenHandles.at(-1);
    if (handle === undefined) throw new Error("expected a handle");
    expect(handle.store.getState().lastFocusedArtifactId).toBe("art-1");
  });

  it("never overwrites an existing canonical-key blob with a legacy one", async () => {
    // The control for the arm above: adoption must be a one-shot claim, not a
    // standing sync. Two accounts can share the legacy email bucket - the
    // FIRST to sign in adopts it, and every later sign-in (this account's own
    // second launch, or a different account sharing the same address) must
    // see its own already-adopted state win rather than being clobbered back
    // to the shared legacy blob.
    const EPIC_ID = "epic-session-test";
    const LEGACY_EMAIL = "shared@example.com";
    const CANONICAL_USER_ID = "user-alice";
    const legacyKey = openEpicKey(LEGACY_EMAIL, EPIC_ID);
    const canonicalKey = openEpicKey(CANONICAL_USER_ID, EPIC_ID);
    const legacyBlob = JSON.stringify({
      state: { lastFocusedArtifactId: "legacy-art", lastFocusedThreadId: null },
      version: 1,
    });
    const canonicalBlob = JSON.stringify({
      state: { lastFocusedArtifactId: "own-art", lastFocusedThreadId: null },
      version: 1,
    });
    window.localStorage.setItem(legacyKey, legacyBlob);
    window.localStorage.setItem(canonicalKey, canonicalBlob);

    installStreamFactory(() => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: CANONICAL_USER_ID,
        userName: LEGACY_EMAIL,
        email: LEGACY_EMAIL,
      },
      contextMetadata: { userId: CANONICAL_USER_ID, username: LEGACY_EMAIL },
    });

    const seenHandles: OpenEpicStoreHandle[] = [];
    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(seenHandles.at(-1)?.userId).toBe(CANONICAL_USER_ID);
    });

    // This account's own blob is untouched...
    expect(window.localStorage.getItem(canonicalKey)).toBe(canonicalBlob);
    // ...and so, per `adoptLegacyPersistedKey`, is the legacy one: adoption
    // returned before ever reading or clearing it, so another account still
    // racing for the same shared bucket sees it exactly as it was.
    expect(window.localStorage.getItem(legacyKey)).toBe(legacyBlob);
    const handle = seenHandles.at(-1);
    if (handle === undefined) throw new Error("expected a handle");
    expect(handle.store.getState().lastFocusedArtifactId).toBe("own-art");
  });

  it("keeps the old handle mounted, then CRDT-merges it after an equal-room re-point", async () => {
    const streams: ControlledEpicStream[] = [];
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const view = render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });

    const firstHandle = seenHandles.at(-1);
    if (firstHandle === undefined) {
      throw new Error("expected initial handle");
    }
    await act(async () => {
      deliverSnapshot(streams[0], "room-a");
      await seedLocalRootEdit(firstHandle, "local-repoint-edit", "pending");
    });

    act(() => {
      hostState.id = "host-b";
      view.rerender(
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe
            onHandle={(handle) => {
              seenHandles.push(handle);
            }}
          />
        </TestEpicSessionTab>,
      );
    });

    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    expect(seenHandles.at(-1)).toBe(firstHandle);
    expect(streams[0].closeCount).toBe(0);

    act(() => {
      deliverSnapshot(streams[1], "room-a");
    });
    await waitFor(() => {
      expect(seenHandles.at(-1)).not.toBe(firstHandle);
    });

    expect(streams).toHaveLength(2);
    expect(streams[0].closeCount).toBe(1);
    expect(__getOpenEpicRegistryForTests().size()).toBe(1);
    expect(await readRootEdit(seenHandles.at(-1), "local-repoint-edit")).toBe(
      "pending",
    );
  });

  it("addresses a re-point candidate's lane unary to the host it was CONSTRUCTED against, not the still-mounted session's host", async () => {
    const fixture = createEpicSessionFixture("lanes");
    try {
      installManifestDerivedWorker();
      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(
        <TestEpicSessionTab epicId="fixture-epic" tabId="fixture-epic">
          <HandleProbe
            onHandle={(handle) => {
              seenHandles.push(handle);
            }}
          />
        </TestEpicSessionTab>,
      );
      try {
        await waitFor(() => expect(fixture.opens.state).toBe(1));
        fixture.openLaneStreams(0);
        fixture.deliverLaneSnapshots(0);
        await waitFor(() => {
          expect(seenHandles.at(-1)?.store.getState().installedArm).toBe(
            "lanes",
          );
          expect(seenHandles.at(-1)?.store.getState().snapshotLoaded).toBe(
            true,
          );
        });

        const hostAClient = sessionHostClients.byHostId.get("host-a");
        if (hostAClient === undefined) {
          throw new Error("expected a resolved host-a client");
        }
        hostAClient.request.mockResolvedValue({ context: null });
        resolveSessionHostClient("host-b");
        const hostBClient = sessionHostClients.byHostId.get("host-b");
        if (hostBClient === undefined) {
          throw new Error("expected a resolved host-b client");
        }
        hostBClient.request.mockResolvedValue({ context: null });

        act(() => {
          hostState.id = "host-b";
          view.rerender(
            <TestEpicSessionTab epicId="fixture-epic" tabId="fixture-epic">
              <HandleProbe
                onHandle={(handle) => {
                  seenHandles.push(handle);
                }}
              />
            </TestEpicSessionTab>,
          );
        });

        await waitFor(() => expect(fixture.opens.state).toBe(2));
        // The candidate must still be ESTABLISHING - its snapshot is
        // deliberately never delivered, because that is the window the
        // defect lives in: once the replacement commits, the bug is
        // unobservable.
        expect(fixture.stateStreams[1]?.closeCount()).toBe(0);
        expect(fixture.opens.legacy).toBe(0);
        expect(__getOpenEpicRegistryForTests().size()).toBe(1);
        if (spawnedRuntimeOptions.laneUnaries.length !== 2) {
          throw new Error(
            `expected exactly 2 spawned workers (the mounted handle and the re-point candidate), got ${spawnedRuntimeOptions.laneUnaries.length}`,
          );
        }

        // Lane installation performs its own workspace-context refresh. Clear
        // those legitimate initialization calls so the assertions below
        // describe only the two captured unaries invoked by this test.
        hostAClient.request.mockClear();
        hostBClient.request.mockClear();

        // THE REDDENING ONE - the candidate's unary must go to B.
        await spawnedRuntimeOptions.laneUnaries[1]({
          kind: "workspace-context",
        });
        expect(hostBClient.request).toHaveBeenCalledWith(
          "epic.getWorkspaceContext",
          { epicId: "fixture-epic" },
        );
        // ...and not to A - today it goes to A instead, since `getCommandRequester`
        // resolves from `session?.hostId ?? targetHostId`, and `session` is still
        // A while the candidate is establishing.
        expect(hostAClient.request).not.toHaveBeenCalledWith(
          "epic.getWorkspaceContext",
          { epicId: "fixture-epic" },
        );

        // CONTROL - must be green both before and after the fix. The naive fix
        // ("bind every handle to `targetHostId`") would make the still-mounted A
        // handle's own unary address B too, which this catches.
        hostAClient.request.mockClear();
        hostBClient.request.mockClear();
        await spawnedRuntimeOptions.laneUnaries[0]({
          kind: "workspace-context",
        });
        expect(hostAClient.request).toHaveBeenCalledWith(
          "epic.getWorkspaceContext",
          { epicId: "fixture-epic" },
        );
        expect(hostBClient.request).not.toHaveBeenCalledWith(
          "epic.getWorkspaceContext",
          { epicId: "fixture-epic" },
        );
      } finally {
        view.unmount();
      }
    } finally {
      fixture.dispose();
    }
  });

  it("uses a plain swap when the replacement reports a different room", async () => {
    const streams: ControlledEpicStream[] = [];
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });
    const view = render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
      </TestEpicSessionTab>,
    );

    await waitFor(() => expect(seenHandles).toHaveLength(1));
    const firstHandle = seenHandles[0];
    await act(async () => {
      deliverSnapshot(streams[0], "room-a");
      await seedLocalRootEdit(firstHandle, "local-repoint-edit", "pending");
      hostState.id = "host-b";
      view.rerender(
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
        </TestEpicSessionTab>,
      );
    });

    await waitFor(() => expect(streams).toHaveLength(2));
    act(() => {
      deliverSnapshot(streams[1], "room-b");
    });
    await waitFor(() => expect(seenHandles.at(-1)).not.toBe(firstHandle));
    // The flag's VALUE, observed through the retention it decides. A
    // different room means no transfer, so the outgoing dirty handle is the
    // only copy of its edits and MUST be retained; a flag stuck at `true`
    // would report those edits as already in the replacement and retire the
    // only thing holding them.
    //
    // This assertion exists because ablating the flag to a hard-coded `true`
    // left all 374 provider tests green: the transfer itself was covered four
    // times over, its DERIVATION not once.
    expect(__getOpenEpicRegistryForTests().getUnsyncedEdits()).toHaveLength(1);
    expect(
      await readRootEdit(seenHandles.at(-1), "local-repoint-edit"),
    ).toBeUndefined();
  });

  it("two mounted tabs of ONE epic re-point once: exactly one candidate is built, and both tabs land on the same replacement handle without either parking in establishing", async () => {
    // A duplicated tab mounts a second provider for the same epic, but one
    // entry per epic means there is exactly ONE controller run per epic: a
    // host change builds a SINGLE re-point candidate no matter how many
    // surfaces are attached, and every mounted tab observes that one entry's
    // published handle. There is no "winner" and no "loser" any more - the
    // old race (two candidates, one adopting the other's handle, the loser
    // briefly parking in `establishing` past its own deadline) cannot occur
    // because only one candidate is ever built.
    const streams: ControlledEpicStream[] = [];
    const handlesA: OpenEpicStoreHandle[] = [];
    const handlesB: OpenEpicStoreHandle[] = [];
    const presentationsA: Array<EpicSessionPresentation | null> = [];
    const presentationsB: Array<EpicSessionPresentation | null> = [];
    installStreamFactory((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });
    const body = (): React.JSX.Element => (
      <>
        <TestEpicSessionTab epicId="epic-session-test" tabId="tab-a">
          <HandleProbe onHandle={(handle) => handlesA.push(handle)} />
          <PresentationProbe onPresentation={(p) => presentationsA.push(p)} />
        </TestEpicSessionTab>
        <TestEpicSessionTab epicId="epic-session-test" tabId="tab-b">
          <HandleProbe onHandle={(handle) => handlesB.push(handle)} />
          <PresentationProbe onPresentation={(p) => presentationsB.push(p)} />
        </TestEpicSessionTab>
      </>
    );
    const view = render(body());
    await waitFor(() => {
      expect(handlesA).toHaveLength(1);
      expect(handlesB).toHaveLength(1);
    });
    // One shared handle, one stream, two mounted refs.
    expect(handlesB[0]).toBe(handlesA[0]);
    expect(streams).toHaveLength(1);
    act(() => {
      deliverSnapshot(streams[0], "room-a");
    });

    act(() => {
      hostState.id = "host-b";
      view.rerender(body());
    });
    // Exactly ONE candidate is built for the shared entry toward host-b -
    // two streams total, never three.
    await waitFor(() => expect(streams).toHaveLength(2));

    act(() => {
      deliverSnapshot(streams[1], "room-a");
    });
    await waitFor(() => {
      expect(handlesA.at(-1)).not.toBe(handlesA[0]);
      expect(handlesB.at(-1)).not.toBe(handlesB[0]);
    });
    // Both providers publish the SAME replacement, and the registry holds
    // exactly one entry.
    expect(handlesB.at(-1)).toBe(handlesA.at(-1));
    expect(__getOpenEpicRegistryForTests().size()).toBe(1);
    // Neither tab ever parks in `establishing` on the way to `ready`.
    await waitFor(() => {
      expect(presentationsA.at(-1)?.kind).toBe("ready");
      expect(presentationsB.at(-1)?.kind).toBe("ready");
    });
  });

  it("retryRepoint from EITHER tab's presentation reaches the one live session's stream client", async () => {
    // Base (before the fix): two mounted providers each built their own
    // candidate, `adoptWinner` disposed the loser's without ever writing the
    // loser provider's own ref, and Retry on the loser never reached the
    // client the session actually held. One entry per epic removes the
    // winner/loser distinction entirely: both tabs read the SAME entry, so
    // a retry issued from EITHER tab's presentation has to reach the one
    // client the entry holds after the re-point.
    // ONE FAKE PER OPEN, not one shared across the epic: this still pins that
    // the client reached is the SESSION's live client, not some incidental
    // shared default that would pass for the wrong reason.
    const fakes: FakeStreamClient[] = [];
    fakeDurableStreamTransports().opener = (_hostId) => {
      const client = new FakeStreamClient(true);
      fakes.push(client);
      return {
        wsStreamClient: client,
        close: () => {
          client.close();
        },
        closeWithReason: () => {
          client.close();
        },
      };
    };
    const streams: ControlledEpicStream[] = [];
    const handlesA: OpenEpicStoreHandle[] = [];
    const handlesB: OpenEpicStoreHandle[] = [];
    const presentationsA: Array<EpicSessionPresentation | null> = [];
    const presentationsB: Array<EpicSessionPresentation | null> = [];
    installStreamFactory((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });
    const body = (): React.JSX.Element => (
      <>
        <TestEpicSessionTab epicId="epic-retry-sibling-adopt" tabId="tab-a">
          <HandleProbe onHandle={(handle) => handlesA.push(handle)} />
          <PresentationProbe onPresentation={(p) => presentationsA.push(p)} />
        </TestEpicSessionTab>
        <TestEpicSessionTab epicId="epic-retry-sibling-adopt" tabId="tab-b">
          <HandleProbe onHandle={(handle) => handlesB.push(handle)} />
          <PresentationProbe onPresentation={(p) => presentationsB.push(p)} />
        </TestEpicSessionTab>
      </>
    );
    const view = render(body());
    await waitFor(() => {
      expect(handlesA).toHaveLength(1);
      expect(handlesB).toHaveLength(1);
    });
    expect(handlesB[0]).toBe(handlesA[0]);
    expect(streams).toHaveLength(1);
    act(() => {
      deliverSnapshot(streams[0], "room-a");
    });

    act(() => {
      hostState.id = "host-b";
      view.rerender(body());
    });
    // One entry, one candidate: two streams total, never three.
    await waitFor(() => expect(streams).toHaveLength(2));

    act(() => {
      deliverSnapshot(streams[1], "room-a");
    });
    await waitFor(() => {
      expect(handlesA.at(-1)).not.toBe(handlesA[0]);
      expect(handlesB.at(-1)).not.toBe(handlesB[0]);
    });
    expect(handlesB.at(-1)).toBe(handlesA.at(-1));
    await waitFor(() => {
      expect(presentationsA.at(-1)?.kind).toBe("ready");
      expect(presentationsB.at(-1)?.kind).toBe("ready");
    });

    // Opens happen inside `createHandle`, in the same order as the stream
    // factory calls above: [0] the original shared handle, [1] the entry's
    // one re-point candidate - now the session's only live client.
    expect(fakes).toHaveLength(2);
    const liveClient = fakes[1];
    expect(liveClient.isClosed()).toBe(false);
    const liveReconnect = vi.spyOn(liveClient, "reconnectAll");

    // Retry from tab-b's presentation reaches the live client when it
    // reports silent.
    liveClient.silentFor = true;
    act(() => {
      presentationsB.at(-1)?.retry();
    });
    expect(liveReconnect).toHaveBeenCalledTimes(1);
    expect(liveReconnect).toHaveBeenCalledWith("epic-retry", {
      probeFirst: false,
      wakeProbe: null,
    });

    // Retry from tab-a's presentation reaches the SAME live client, and does
    // not force a reconnect once it no longer reports silent.
    liveReconnect.mockClear();
    liveClient.silentFor = false;
    act(() => {
      presentationsA.at(-1)?.retry();
    });
    expect(liveReconnect).not.toHaveBeenCalled();
  });

  /**
   * A worker that cannot be CONSTRUCTED must present `failed`, not crash the
   * Epic.
   *
   * `createHandle` builds the worker synchronously inside
   * `registry.acquireMounted`, so a runtime with no `Worker` - or a CSP that
   * refuses the script URL - throws there. That throw used to escape the effect
   * body, and an effect that throws goes to the component error boundary, which
   * replaces the Epic wholesale and takes the Retry control down with it. Retry
   * is the only affordance that could recover a session whose worker never
   * started, so the boundary removed the recovery for the one failure that
   * needed it most.
   *
   * The rollback already ran `closeSessionTransport()` before rethrowing, which
   * is why this reads as a clean failure rather than a leak - the missing half
   * was purely the PRESENTATION.
   */
  it("presents failed - not an error boundary - when the runtime worker cannot be constructed", async () => {
    const presentations: Array<EpicSessionPresentation | null> = [];
    const rig = installWorkerThatThrowsOnSpawn();

    // No error boundary is installed here deliberately: under the bug the
    // throw propagates out of `render` and this call itself rejects, so the
    // pin fails at the render rather than on an assertion about the fallback.
    render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <PresentationProbe
          onPresentation={(presentation) => presentations.push(presentation)}
        />
      </TestEpicSessionTab>,
    );
    await act(() => Promise.resolve());

    expect(rig.spawnCount()).toBeGreaterThan(0);
    const last = presentations.at(-1);
    expect(last?.kind).toBe("failed");
    // The session itself is not handed out - a handle was never built - so
    // consumers gated on it stay gated rather than reading a corpse.
    expect(presentations.some((p) => p?.kind === "ready")).toBe(false);
  });

  it("fails a re-point that never snapshots at its deadline, keeps the slow candidate trying, and returns to the original host", async () => {
    vi.useFakeTimers();
    try {
      const streams: ControlledEpicStream[] = [];
      const presentations: Array<EpicSessionPresentation | null> = [];
      installStreamFactory((_epicId, callbacks) => {
        const stream: ControlledEpicStream = { closeCount: 0, callbacks };
        streams.push(stream);
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => {
            stream.closeCount += 1;
          },
        };
      });
      const view = render(
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <PresentationProbe
            onPresentation={(presentation) => presentations.push(presentation)}
          />
        </TestEpicSessionTab>,
      );

      await act(() => Promise.resolve());
      expect(streams).toHaveLength(1);
      act(() => {
        hostState.id = "host-b";
        view.rerender(
          <TestEpicSessionTab
            epicId="epic-session-test"
            tabId="epic-session-test"
          >
            <PresentationProbe
              onPresentation={(presentation) =>
                presentations.push(presentation)
              }
            />
          </TestEpicSessionTab>,
        );
      });
      expect(streams).toHaveLength(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      const failed = presentations.at(-1);
      if (failed?.kind !== "failed")
        throw new Error("expected a failed re-point");
      expect(failed.targetHostId).toBe("host-b");
      expect(failed.originalHostId).toBe("host-a");
      // Only slow, not refused: the candidate keeps trying behind the failure.
      expect(failed.successorPending).toBe(true);
      expect(streams[0].closeCount).toBe(0);
      expect(streams[1].closeCount).toBe(0);

      act(() => {
        failed.openOnOriginalHost();
      });
      expect(presentations.at(-1)?.kind).toBe("ready");
      expect(streams[0].closeCount).toBe(0);
      expect(streams[1].closeCount).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("(R-1, PINNED) keys owner identity on the SESSION's host, not the effective one", async () => {
    // THE DISCRIMINATOR for reading `ownerIdentityKey` off
    // `resolvedSessionHostClient` instead of the app-wide client.
    // Every other R-1 case leaves the session UNPINNED, where the two
    // hosts coincide and both readings pass - so this is the only case that
    // can tell them apart, and without it the change would be uncovered.
    //
    // Both directions are asserted, because the old reading was wrong in both:
    // a rotation on the session's own host was invisible (the one thing this
    // discriminator exists to catch), and a rotation on an unrelated effective
    // host tore a live session down.
    vi.useFakeTimers();
    try {
      const streams: ControlledEpicStream[] = [];
      const seenHandles: OpenEpicStoreHandle[] = [];
      const presentations: Array<EpicSessionPresentation | null> = [];
      installStreamFactory((_epicId, callbacks) => {
        const stream: ControlledEpicStream = { closeCount: 0, callbacks };
        streams.push(stream);
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => {
            stream.closeCount += 1;
          },
        };
      });
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");
      rotateRow("host-b", "pubkey-b0");

      const body = () => (
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
          <PresentationProbe
            onPresentation={(presentation) => presentations.push(presentation)}
          />
        </TestEpicSessionTab>
      );
      const view = render(body());
      await act(() => Promise.resolve());
      expect(streams).toHaveLength(1);

      // PIN the session to host-a while the effective host moves to host-b:
      // the re-point never snapshots, fails at the deadline, and
      // `openOnOriginalHost()` sets `requestedHostId` back to host-a.
      act(() => {
        hostState.id = "host-b";
        view.rerender(body());
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      const failed = presentations.at(-1);
      expect(failed?.kind).toBe("failed");
      act(() => {
        failed?.openOnOriginalHost();
      });
      // Synchronous, NOT `waitFor`: this block runs under fake timers, and
      // `waitFor` polls on a real timer that never advances here - it hangs to
      // its timeout instead of failing, which reports as nothing at all.
      expect(presentations.at(-1)?.kind).toBe("ready");
      await act(() => Promise.resolve());
      const pinnedHandle = seenHandles.at(-1);
      expect(pinnedHandle).toBeDefined();
      const streamsWhilePinned = streams.length;

      // DIRECTION 1: the EFFECTIVE host rotates. It is not this session's
      // host, so nothing may be torn down. Under the old reading this
      // discarded a live stream.
      act(() => {
        rotateRow("host-b", "pubkey-b1");
      });
      await act(() => Promise.resolve());
      expect(seenHandles.at(-1)).toBe(pinnedHandle);
      expect(streams).toHaveLength(streamsWhilePinned);

      // DIRECTION 2: the SESSION's own host rotates. Same hostId, same user -
      // only the key moved, which is exactly the re-enrollment this
      // discriminator exists for. Under the old reading this was invisible.
      act(() => {
        rotateRow("host-a", "pubkey-a1");
      });
      await act(() => Promise.resolve());
      expect(seenHandles.at(-1)).not.toBe(pinnedHandle);
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("absorbs a churning effect dependency instead of re-presenting", async () => {
    const presentations: Array<EpicSessionPresentation | null> = [];
    installStreamFactory(() => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));
    // STABLE callback: `PresentationProbe` re-fires when EITHER its callback or
    // the presentation changes, so an inline arrow would record a churn of its
    // own making. A FRESH element per render, though - `rerender` with an
    // identical element reference lets React bail out of the subtree, and the
    // provider would never re-read the churned dependency at all. Both mistakes
    // were made writing this pin; the mutation probe caught the first.
    const record = (presentation: EpicSessionPresentation | null): void => {
      presentations.push(presentation);
    };
    const tree = () => (
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <PresentationProbe onPresentation={record} />
      </TestEpicSessionTab>
    );
    const view = render(tree());

    await act(() => Promise.resolve());
    const settled = presentations.length;

    // The REAL transport hook returns a referentially stable opener, and the
    // acquire effect depends on it. Nothing enforces that stability, so the
    // provider must absorb a churning identity rather than store a fresh
    // presentation per commit: an unconditional write here re-renders, which
    // churns the dependency again, which writes again - an infinite render
    // loop, not a wasted render. `epic-surface-isolation` hung on exactly this.
    act(() => {
      // Still a THROW, and still correct after the deletion: the pin is that
      // the provider does NOT re-acquire, so the churned opener must never be
      // reached. What changed is only where the mutable slot lives.
      fakeDurableStreamTransports().opener = () => {
        throw new Error("openTransport must not be called after the churn");
      };
      view.rerender(tree());
    });

    expect(presentations).toHaveLength(settled);
    expect(presentations.at(-1)?.kind).toBe("ready");
  });

  it("holds a null host in establishing while the selection authority has not attached", async () => {
    vi.useFakeTimers();
    try {
      const presentations: Array<EpicSessionPresentation | null> = [];
      hostState.id = null;
      hostState.attached = false;
      render(
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <PresentationProbe
            onPresentation={(presentation) => presentations.push(presentation)}
          />
        </TestEpicSessionTab>,
      );

      await act(() => Promise.resolve());
      expect(presentations.at(-1)?.kind).toBe("establishing");
      // Short of the deadline it must STILL be establishing. A window whose
      // kernel has not published yet has not been told anything about hosts,
      // and "couldn't load this task" is a claim about hosts.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(14_000);
      });
      expect(presentations.at(-1)?.kind).toBe("establishing");
      expect(presentations.some((entry) => entry?.kind === "failed")).toBe(
        false,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("presents the selection gap at once when the authority IS attached and names no host", async () => {
    const presentations: Array<EpicSessionPresentation | null> = [];
    hostState.id = null;
    hostState.attached = true;
    render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <PresentationProbe
          onPresentation={(presentation) => presentations.push(presentation)}
        />
      </TestEpicSessionTab>,
    );

    // No timer advance anywhere in this case: the authority has spoken, so the
    // gap is a fact, not something to wait out.
    await waitFor(() => {
      expect(presentations.at(-1)?.kind).toBe("failed");
    });
    expect(presentations.at(-1)?.targetHostId).toBeNull();
    expect(__getOpenEpicRegistryForTests().size()).toBe(0);
  });

  it("bounds an authority that never attaches at the establishing deadline", async () => {
    vi.useFakeTimers();
    try {
      const presentations: Array<EpicSessionPresentation | null> = [];
      hostState.id = null;
      hostState.attached = false;
      render(
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <PresentationProbe
            onPresentation={(presentation) => presentations.push(presentation)}
          />
        </TestEpicSessionTab>,
      );

      await act(() => Promise.resolve());
      // Invariant 6 does not exempt a bridge that never attaches: an unbounded
      // hold here is the infinite skeleton this guards against.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      const failed = presentations.at(-1);
      expect(failed?.kind).toBe("failed");
      expect(failed?.targetHostId).toBeNull();
      expect(__getOpenEpicRegistryForTests().size()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("(R-1) reacquires a fresh handle on a same-host remote public-key rotation, isolated from every other field", async () => {
    const streams: ControlledStream[] = [];
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory((_epicId, _callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const hostClient = buildOwnerIdentityHostClient();
    expect(hostClient.getRequestContextUserId()).toBe(
      OWNER_IDENTITY_FIXTURE_USER_ID,
    );
    hostBindingRef.value = { hostClient };
    hostState.id = OWNER_IDENTITY_HOST_ID;
    const rotateRow = installOwnerIdentityRows();
    rotateRow(OWNER_IDENTITY_HOST_ID, "pubkey-a");

    render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    const firstHandle = seenHandles.at(-1);
    if (firstHandle === undefined) {
      throw new Error("expected initial handle");
    }

    // Same hostId (`activeHostId` never changes), same signed-in user, same
    // websocketUrl/version/status - ONLY the remote host's public key rotates
    // (re-enrollment / corruption recovery). `sessionKey` is unaffected by
    // this, so a pass here proves `ownerIdentityKey` alone drives the
    // release+reacquire, not a coincident `sessionKey`/hostId churn.
    const info = vi.spyOn(appLogger, "info");
    try {
      act(() => {
        rotateRow(OWNER_IDENTITY_HOST_ID, "pubkey-b");
      });

      await waitFor(() => {
        expect(seenHandles.at(-1)).not.toBe(firstHandle);
      });

      expect(streams).toHaveLength(2);
      expect(streams[0].closeCount).toBe(1);
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);
      expect(info).toHaveBeenCalledWith(
        "[epic-session] session discarded for an identity change",
        { epicId: "epic-session-test", cause: "owner-identity-rotated" },
      );
    } finally {
      info.mockRestore();
    }
  });

  describe("a host whose row is below the minimum version", () => {
    interface FloorSession {
      readonly streams: ControlledStream[];
      readonly publishRow: (appVersion: string | null) => void;
      readonly handle: () => OpenEpicStoreHandle | undefined;
    }

    async function mountSessionAtFloor(): Promise<FloorSession> {
      minimumHostVersion.value = "2.0.0";
      const streams: ControlledStream[] = [];
      installStreamFactory((_epicId, _callbacks) => {
        const stream: ControlledStream = { closeCount: 0 };
        streams.push(stream);
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => {
            stream.closeCount += 1;
          },
        };
      });
      hostBindingRef.value = { hostClient: buildOwnerIdentityHostClient() };
      hostState.id = OWNER_IDENTITY_HOST_ID;
      const emitRowChanged = installOwnerIdentityRowSource();
      const target = ownerIdentityRemoteTarget("pubkey-a");
      const publishRow = (appVersion: string | null): void => {
        if (appVersion === null) {
          sessionHostRows.byHostId.delete(OWNER_IDENTITY_HOST_ID);
        } else {
          sessionHostRows.byHostId.set(OWNER_IDENTITY_HOST_ID, {
            ...target,
            remoteStatus: { ...target.remoteStatus, appVersion },
          });
        }
        emitRowChanged();
      };
      publishRow("2.0.0");
      let handle: OpenEpicStoreHandle | undefined;
      render(
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe
            onHandle={(mounted) => {
              handle = mounted;
            }}
          />
        </TestEpicSessionTab>,
      );
      await waitFor(() => {
        expect(streams).toHaveLength(1);
      });
      return {
        streams,
        publishRow,
        handle: () => handle,
      };
    }

    afterEach(() => {
      minimumHostVersion.value = "0.0.0";
    });

    it("releases the mounted session's durable stream when its row falls below the floor", async () => {
      const { streams, publishRow } = await mountSessionAtFloor();
      const info = vi.spyOn(appLogger, "info");
      try {
        act(() => {
          publishRow("1.5.4");
        });

        await waitFor(() => {
          expect(streams[0].closeCount).toBe(1);
        });
        expect(info).toHaveBeenCalledWith(
          "[epic-session] session discarded for an identity change",
          { epicId: "epic-session-test", cause: "below-version-floor" },
        );
      } finally {
        info.mockRestore();
      }
      // The worker's own stream attach is not a session build, so transports are counted.
      const transports = fakeDurableStreamTransports().records;
      expect(transports).toHaveLength(1);
      act(() => {
        publishRow("2.0.0");
      });
      await waitFor(() => {
        expect(transports).toHaveLength(2);
      });
      expect(streams[0].closeCount).toBe(1);
    });

    it("keeps the stream when its row is removed", async () => {
      const { streams, publishRow, handle } = await mountSessionAtFloor();

      act(() => {
        publishRow(null);
      });
      // A round trip over the worker's bridge answers after any close the removal sent.
      const mounted = handle();
      if (mounted === undefined) throw new Error("expected a mounted session");
      await mounted.encodeRootState();
      expect(streams[0].closeCount).toBe(0);
    });
  });

  it("defers acquisition without crashing while the active host is null, then acquires when it binds", async () => {
    const streams: ControlledStream[] = [];
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory((_epicId, _callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    // The directory has not bound a default host yet: the factory would throw
    // "without an active host id" - escaping the acquire effect to the root
    // error boundary - if the effect did not gate on a non-null host. Mounting
    // must NOT crash and must NOT create a session.
    hostState.id = null;
    const view = render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("handle-probe").dataset.ready).toBe("false");
    });
    expect(seenHandles).toEqual([]);
    expect(streams).toHaveLength(0);
    expect(__getOpenEpicRegistryForTests().size()).toBe(0);

    // The host binds: the effect re-runs (activeHostId is a dependency) and the
    // real session is acquired - no provider-driven retry needed.
    act(() => {
      hostState.id = "host-a";
      view.rerender(
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe
            onHandle={(handle) => {
              seenHandles.push(handle);
            }}
          />
        </TestEpicSessionTab>,
      );
    });

    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    expect(streams).toHaveLength(1);
    expect(__getOpenEpicRegistryForTests().size()).toBe(1);
  });

  it("spares only a complete disjoint context batch on a live home change", async () => {
    // Through `epic.subscribe@1.5` the durability enum has no `cloud`
    // member: a host that just finished promoting an epic reports the new
    // home by OMITTING the key. Reading that omission as silence left the
    // History row `home: "local"` (Pin withheld) until a manual refresh. A
    // `@1.6` peer says `cloud` positively, so ITS omission is unknown and
    // must not touch the cache - the two arms below pin both halves.
    const queryClient = new QueryClient();
    const cloudTasksUserId = "cloud-user-1";
    useAuthStore.setState({
      contextMetadata: { userId: cloudTasksUserId, username: "alice" },
    });
    const queryKey = cloudEpicTasksQueryKey(
      "host-a",
      cloudTasksUserId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    // A second host's History cache and pin batch: the session below lives
    // on the tab's host, but History and the tab strip's `getTaskContexts`
    // batch key under the app-wide EFFECTIVE host, which can be another one.
    // The fact is the epic's, so the patch and the invalidation must reach
    // every host's caches for the user.
    const otherHostQueryKey = cloudEpicTasksQueryKey(
      "host-b",
      cloudTasksUserId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const epicId = "epic-session-test";
    const foundContexts = (
      ids: ReadonlyArray<string>,
      title: string,
    ): GetTaskContextsResponse => ({
      tasks: Object.fromEntries(
        ids.map((id) => [
          id,
          {
            status: "found" as const,
            task: makeHistoryTask(id, title, cloudTasksUserId),
          },
        ]),
      ),
      localHomedTaskIds: [],
    });
    const contextKey = (hostId: string, taskIds: string[]) =>
      hostQueryKeys.epicTaskContexts(hostId, cloudTasksUserId, taskIds);
    type MembershipCase = {
      readonly label: string;
      readonly key: QueryKey;
      readonly answer: GetTaskContextsResponse;
    };
    const disjointRows = foundContexts(["other-a", "other-b"], "Task");
    const disjointCompleteAnswer: GetTaskContextsResponse = {
      ...disjointRows,
      tasks: {
        ...disjointRows.tasks,
        "other-a": {
          status: "found",
          task: {
            ...makeHistoryTask("other-a", "Task", cloudTasksUserId),
            phase: null,
          },
        },
      },
      recentAtByTaskId: { "other-a": 1, "other-b": 2 },
      taskKindByTaskId: {
        "other-a": { kind: "task" },
        "other-b": { kind: "task" },
      },
    };
    const phaseDetails = {
      light: {
        id: "phase-only",
        title: "Phase",
        userQuery: "Do phase work",
        phaseLength: 1,
        status: "active",
        createdAt: 1,
        updatedAt: 1,
        createdBy: cloudTasksUserId,
        version: "1",
      },
      permission: null,
      repos: [],
      workspaces: [],
      roomInfo: null,
    } satisfies NonNullable<TaskLight["phase"]>;
    const mismatchedContexts = foundContexts(
      ["requested-a", "requested-b"],
      "Task",
    );
    const malformedIdentityAnswer: GetTaskContextsResponse = {
      tasks: {
        "missing-identity": { status: "found", task: {} },
        "identity-neighbor": {
          status: "found",
          task: makeHistoryTask("identity-neighbor", "Task", cloudTasksUserId),
        },
      },
      localHomedTaskIds: [],
    };
    const membershipCases: ReadonlyArray<MembershipCase> = [
      {
        label: "a direct hit with a disjoint id in the same request",
        key: contextKey("host-l", [epicId, "direct-neighbor"]),
        answer: foundContexts([epicId, "direct-neighbor"], "Task"),
      },
      {
        label: "a blank request id",
        key: contextKey("host-m", [" ", "blank-neighbor"]),
        answer: foundContexts([" ", "blank-neighbor"], "Task"),
      },
      {
        label: "duplicate requested ids with two found rows",
        key: contextKey("host-n", ["duplicate-id", "duplicate-id"]),
        answer: foundContexts(["duplicate-id", "duplicate-extra"], "Task"),
      },
      {
        label: "a found row whose identity mismatches its requested key",
        key: contextKey("host-o", ["requested-a", "requested-b"]),
        answer: {
          ...mismatchedContexts,
          tasks: {
            ...mismatchedContexts.tasks,
            "requested-b": {
              status: "found",
              task: makeHistoryTask(
                "different-identity",
                "Task",
                cloudTasksUserId,
              ),
            },
          },
        },
      },
      {
        label: "an extra response row",
        key: contextKey("host-p", ["extra-a", "extra-b"]),
        answer: foundContexts(["extra-a", "extra-b", "extra-row"], "Task"),
      },
      {
        label: "a found row without an epic identity",
        key: contextKey("host-q", ["missing-identity", "identity-neighbor"]),
        answer: malformedIdentityAnswer,
      },
      {
        label: "a local-home sibling outside the request",
        key: contextKey("host-r", ["home-a", "home-b"]),
        answer: {
          ...foundContexts(["home-a", "home-b"], "Task"),
          localHomedTaskIds: ["outside-home"],
        },
      },
      {
        label: "a recency sibling outside the request",
        key: contextKey("host-s", ["recent-a", "recent-b"]),
        answer: {
          ...foundContexts(["recent-a", "recent-b"], "Task"),
          recentAtByTaskId: { "outside-recent": 1 },
        },
      },
      {
        label: "a kind sibling outside the request",
        key: contextKey("host-t", ["kind-a", "kind-b"]),
        answer: {
          ...foundContexts(["kind-a", "kind-b"], "Task"),
          taskKindByTaskId: { "outside-kind": { kind: "task" } },
        },
      },
      {
        label: "a matching epic row that also has a phase",
        key: contextKey("host-u", ["epic-and-phase"]),
        answer: {
          tasks: {
            "epic-and-phase": {
              status: "found",
              task: {
                ...makeHistoryTask("epic-and-phase", "Task", cloudTasksUserId),
                phase: {
                  ...phaseDetails,
                  light: { ...phaseDetails.light, id: "epic-and-phase" },
                },
              },
            },
          },
          localHomedTaskIds: [],
        },
      },
    ];
    const directHostAKey = contextKey("host-a", [epicId]);
    const otherHostContextsKey = contextKey("host-b", [epicId]);
    const disjointCompleteKey = contextKey("host-c", ["other-a", "other-b"]);
    const missingKey = contextKey("host-d", ["omitted-result"]);
    const phaseKey = contextKey("host-e", ["phase-only"]);
    const unknownKey = contextKey("host-f", ["unknown-only"]);
    const failedKey = contextKey("host-k", ["failed-result"]);
    const malformedParamsKey = [
      ...hostQueryKeys.methodScope("host-g", "epic.getTaskContexts"),
      { taskIds: "not-an-id-list" },
      cloudTasksUserId,
    ] as const;
    const malformedDataKey = contextKey("host-h", ["malformed-data"]);
    const untrackedListKey = taskListReadKey("host-i", cloudTasksUserId);
    const inFlightKey = contextKey("host-j", [epicId]);
    queryClient.setQueryData(directHostAKey, foundContexts([epicId], "Task"));
    queryClient.setQueryData(
      otherHostContextsKey,
      foundContexts([epicId], "Task"),
    );
    queryClient.setQueryData(disjointCompleteKey, disjointCompleteAnswer);
    for (const { key, answer } of membershipCases) {
      queryClient.setQueryData(key, answer);
    }
    queryClient.setQueryData<GetTaskContextsResponse>(missingKey, {
      tasks: {},
    });
    queryClient.setQueryData<GetTaskContextsResponse>(phaseKey, {
      tasks: {
        "phase-only": {
          status: "found",
          task: { phase: phaseDetails },
        },
      },
      localHomedTaskIds: [],
    });
    queryClient.setQueryData<GetTaskContextsResponse>(unknownKey, {
      tasks: { "unknown-only": { status: "unknown", reason: "transport" } },
    });
    queryClient.setQueryData(
      failedKey,
      foundContexts(["failed-result"], "Task"),
    );
    await queryClient
      .fetchQuery(
        queryOptions<GetTaskContextsResponse>({
          queryKey: failedKey,
          queryFn: () => Promise.reject(new Error("background refresh failed")),
          retry: false,
        }),
      )
      .catch(() => undefined);
    expect(queryClient.getQueryState(failedKey)?.status).toBe("error");
    const failedRead = Promise.withResolvers<GetTaskContextsResponse>();
    const failedReadStarted = Promise.withResolvers<void>();
    let failedReadCount = 0;
    const failedObserver = new QueryObserver<GetTaskContextsResponse>(
      queryClient,
      {
        queryKey: failedKey,
        refetchOnMount: false,
        staleTime: Infinity,
        queryFn: () => {
          failedReadCount += 1;
          failedReadStarted.resolve();
          return failedRead.promise;
        },
      },
    );
    const stopFailedObserver = failedObserver.subscribe(() => undefined);
    expect(failedReadCount).toBe(0);
    queryClient.setQueryData(malformedParamsKey, { tasks: {} });
    // A cache entry whose response cannot establish complete membership must
    // be treated conservatively by the home invalidator.
    queryClient.setQueryData(malformedDataKey, { tasks: null });
    queryClient.setQueryData(
      untrackedListKey,
      foundContexts(["other-list-task"], "Task"),
    );

    const disjointRead = Promise.withResolvers<GetTaskContextsResponse>();
    const disjointReadStarted = Promise.withResolvers<void>();
    let disjointSignalAborted = false;
    const disjointObserver = new QueryObserver<GetTaskContextsResponse>(
      queryClient,
      {
        queryKey: disjointCompleteKey,
        staleTime: Infinity,
        queryFn: ({ signal }) => {
          signal.addEventListener(
            "abort",
            () => {
              disjointSignalAborted = true;
            },
            { once: true },
          );
          disjointReadStarted.resolve();
          return disjointRead.promise;
        },
      },
    );
    const stopDisjointObserver = disjointObserver.subscribe(() => undefined);
    const disjointRefresh = disjointObserver.refetch();
    await disjointReadStarted.promise;

    const firstRead = Promise.withResolvers<GetTaskContextsResponse>();
    const nextRead = Promise.withResolvers<GetTaskContextsResponse>();
    const firstReadStarted = Promise.withResolvers<void>();
    const laterReadStarted = Promise.withResolvers<void>();
    let readNumber = 0;
    let firstSignalAborted = false;
    const observer = new QueryObserver<GetTaskContextsResponse>(queryClient, {
      queryKey: inFlightKey,
      staleTime: Infinity,
      queryFn: ({ signal }) => {
        readNumber += 1;
        if (readNumber === 1) {
          signal.addEventListener(
            "abort",
            () => {
              firstSignalAborted = true;
            },
            { once: true },
          );
          firstReadStarted.resolve();
          return firstRead.promise;
        }
        laterReadStarted.resolve();
        return nextRead.promise;
      },
    });
    const stopObserver = observer.subscribe(() => undefined);
    await firstReadStarted.promise;
    for (const key of [queryKey, otherHostQueryKey]) {
      queryClient.setQueryData<ListTasksResponse>(key, {
        tasks: [
          {
            ...makeHistoryTask(
              "epic-session-test",
              "Local epic",
              cloudTasksUserId,
            ),
            home: "local",
          },
        ],
        hasMore: false,
      });
    }
    const cachedHome = (): "local" | "cloud" | undefined =>
      queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0]?.home;
    const otherHostCachedHome = (): "local" | "cloud" | undefined =>
      queryClient.getQueryData<ListTasksResponse>(otherHostQueryKey)?.tasks[0]
        ?.home;
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory(() => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));

    render(
      <QueryClientProvider client={queryClient}>
        <TestEpicSessionTab epicId={epicId} tabId={epicId}>
          <HandleProbe
            onHandle={(handle) => {
              seenHandles.push(handle);
            }}
          />
        </TestEpicSessionTab>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    const store = seenHandles[0].store;

    // A `@1.6` peer's omission is unknown: the cached local home survives.
    act(() => {
      store.setState({
        // Live: the home write-through speaks only for a session whose
        // snapshot has loaded on an open host transport.
        snapshotLoaded: true,
        hostTransportStatus: "open",
        hasFreshCloudSyncStatus: true,
        durabilityStatusNegotiated: true,
        durabilityLegsNegotiated: true,
        durabilityStatus: null,
      });
    });
    expect(cachedHome()).toBe("local");
    expect(otherHostCachedHome()).toBe("local");
    expect(queryClient.getQueryState(otherHostContextsKey)?.isInvalidated).toBe(
      false,
    );
    expect(failedReadCount).toBe(0);

    // A `@1.4`/`@1.5` peer's omission is the cloud answer: the key is
    // dropped, which is the shape a normal cloud-backed row carries - on
    // EVERY host's cache, and the other host's pin batch is invalidated.
    act(() => {
      store.setState({ durabilityLegsNegotiated: false });
    });
    await failedReadStarted.promise;
    expect(failedReadCount).toBe(1);
    failedRead.resolve(foundContexts(["failed-result"], "Task"));
    await waitFor(() => {
      expect(queryClient.getQueryState(failedKey)?.status).toBe("success");
    });
    stopFailedObserver();
    expect(cachedHome()).toBeUndefined();
    expect(otherHostCachedHome()).toBeUndefined();
    for (const key of [
      directHostAKey,
      otherHostContextsKey,
      missingKey,
      phaseKey,
      unknownKey,
      malformedParamsKey,
      malformedDataKey,
      untrackedListKey,
      inFlightKey,
    ]) {
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
    for (const { key, label } of membershipCases) {
      expect(queryClient.getQueryState(key)?.isInvalidated, label).toBe(true);
    }
    expect(queryClient.getQueryState(inFlightKey)?.fetchStatus).toBe(
      "fetching",
    );
    expect(firstSignalAborted).toBe(false);

    // The old answer is disjoint, but its refresh is still running.
    // Invalidation replaces a background fetch when data already exists.
    expect(disjointSignalAborted).toBe(true);
    disjointRead.resolve(disjointCompleteAnswer);
    await disjointRefresh;
    await waitFor(() => {
      expect(queryClient.getQueryState(disjointCompleteKey)?.fetchStatus).toBe(
        "idle",
      );
    });
    stopDisjointObserver();

    // Let the already-running request settle. The query remains an ordinary
    // observer entry and a later real home transition still refreshes it.
    firstRead.resolve(foundContexts([epicId], "Old local row"));
    await waitFor(() => {
      expect(queryClient.getQueryState(inFlightKey)?.fetchStatus).toBe("idle");
    });
    act(() => {
      store.setState({
        durabilityStatus: "local",
        durabilityLegsNegotiated: true,
      });
    });
    await laterReadStarted.promise;
    nextRead.resolve({
      ...foundContexts([epicId], "Row after later home change"),
      localHomedTaskIds: [epicId],
    });
    await waitFor(() => {
      expect(
        queryClient.getQueryData<GetTaskContextsResponse>(inFlightKey)?.tasks[
          epicId
        ],
      ).toMatchObject({
        status: "found",
        task: {
          epic: { light: { title: "Row after later home change" } },
        },
      });
      expect(
        queryClient.getQueryData<GetTaskContextsResponse>(inFlightKey)
          ?.localHomedTaskIds,
      ).toEqual([epicId]);
    });
    stopObserver();
    // The second transition saw a complete, settled answer for other epics.
    expect(queryClient.getQueryState(disjointCompleteKey)?.isInvalidated).toBe(
      false,
    );
  });

  it("patches cached history titles when a generated epic title lands", async () => {
    const queryClient = new QueryClient();
    const sessionUserId = "alice@example.com";
    const cloudTasksUserId = "cloud-user-1";
    useAuthStore.setState({
      contextMetadata: { userId: cloudTasksUserId, username: sessionUserId },
    });
    const queryKey = cloudEpicTasksQueryKey(
      "host-a",
      cloudTasksUserId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    queryClient.setQueryData<ListTasksResponse>(queryKey, {
      tasks: [makeHistoryTask("epic-session-test", "", cloudTasksUserId)],
      hasMore: false,
    });
    const seenHandles: OpenEpicStoreHandle[] = [];
    // The stream is CAPTURED, where it used to be discarded. The assertion
    // below begins an epic-title write command, and
    // `beginEpicTitleMutationWithId` refuses one outright unless
    // `session.writeGateRole()` is writable - a role that arrives only with a
    // snapshot. A session that never received one has `permissionRole: null`,
    // so the mutation returned `null`, stamped no overlay, and the title this
    // test reads through the cache stayed "". That gate is not new; what was
    // new is the caller. This test used to drive `setEpicTitle`, which had no
    // permission gate, and the write-command conversion swapped it for a gated
    // one without giving the session a role to pass the gate with.
    const streams: ControlledEpicStream[] = [];
    installStreamFactory((_epicId, callbacks) => {
      streams.push({ callbacks, closeCount: 0 });
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      };
    });

    render(
      <QueryClientProvider client={queryClient}>
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe
            onHandle={(handle) => {
              seenHandles.push(handle);
            }}
          />
        </TestEpicSessionTab>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    expect(seenHandles[0].userId).toBe(sessionUserId);

    // The role, before the write. `snapshotMeta` carries `"editor"`, which is
    // what makes the gate above passable. Synchronous `act`: `deliverSnapshot`
    // is a plain callback invocation, and an `async` wrapper with nothing to
    // await is what `require-await` rejects.
    act(() => {
      deliverSnapshot(streams[0], "room-history");
    });

    await act(async () => {
      // `setEpicTitle` is gone: the epic title is a WRITE COMMAND now, and its
      // optimistic half is the overlay stamp the projector folds - the same
      // observable this assertion reads.
      await seenHandles[0].store
        .getState()
        .beginEpicTitleMutation("Generated history title");
    });

    await waitFor(() => {
      expect(
        queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0]?.epic
          ?.light?.title,
      ).toBe("Generated history title");
    });
  });

  it("patches a stale history response inserted after a generated epic title lands", async () => {
    const queryClient = new QueryClient();
    const sessionUserId = "alice@example.com";
    const cloudTasksUserId = "cloud-user-1";
    useAuthStore.setState({
      contextMetadata: { userId: cloudTasksUserId, username: sessionUserId },
    });
    const queryKey = cloudEpicTasksQueryKey(
      "host-a",
      cloudTasksUserId,
      LIST_CLOUD_TASKS_REQUEST,
    );
    const seenHandles: OpenEpicStoreHandle[] = [];
    // Same translation as the test above, and for the same reason: the epic
    // title is a WRITE COMMAND on this branch, and
    // `beginEpicTitleMutationWithId` refuses one unless
    // `session.writeGateRole()` is writable - a role that arrives only with a
    // snapshot. So the stream is captured rather than discarded, and a
    // snapshot is delivered before the write.
    const streams: ControlledEpicStream[] = [];
    installStreamFactory((_epicId, callbacks) => {
      streams.push({ callbacks, closeCount: 0 });
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      };
    });

    render(
      <QueryClientProvider client={queryClient}>
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe
            onHandle={(handle) => {
              seenHandles.push(handle);
            }}
          />
        </TestEpicSessionTab>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    expect(
      queryClient.getQueryData<ListTasksResponse>(queryKey),
    ).toBeUndefined();

    act(() => {
      deliverSnapshot(streams[0], "room-history");
    });

    await act(async () => {
      // `setEpicTitle` is gone; the overlay stamp `beginEpicTitleMutation`
      // leaves is the same observable the cache patch below reads.
      await seenHandles[0].store
        .getState()
        .beginEpicTitleMutation("Generated history title");
    });

    act(() => {
      queryClient.setQueryData<ListTasksResponse>(queryKey, {
        tasks: [makeHistoryTask("epic-session-test", "", cloudTasksUserId)],
        hasMore: false,
      });
    });

    await waitFor(() => {
      expect(
        queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0]?.epic
          ?.light?.title,
      ).toBe("Generated history title");
    });
  });

  it("does not restart a Current tasks pin tail for a task-context update that changes no title", async () => {
    const queryClient = new QueryClient();
    const cloudTasksUserId = "cloud-user-1";
    useAuthStore.setState({
      contextMetadata: { userId: cloudTasksUserId, username: "alice" },
    });
    const tailKey = cloudQueryKeys.currentTasksPinTail(
      "host-a",
      cloudTasksUserId,
      "cursor-1",
    );
    const tailPage: ListTasksResponse = {
      tasks: [makeHistoryTask("another-pinned", "Pinned", cloudTasksUserId)],
      hasMore: false,
    };
    queryClient.setQueryData<ListTasksResponse>(tailKey, tailPage);
    const seenHandles: OpenEpicStoreHandle[] = [];
    const streams: ControlledEpicStream[] = [];
    installStreamFactory((_epicId, callbacks) => {
      streams.push({ callbacks, closeCount: 0 });
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      };
    });

    render(
      <QueryClientProvider client={queryClient}>
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe
            onHandle={(handle) => {
              seenHandles.push(handle);
            }}
          />
        </TestEpicSessionTab>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    act(() => {
      deliverSnapshot(streams[0], "room-history");
    });
    // The subscriber now holds a non-empty title to write through on every
    // matching query update.
    await act(async () => {
      await seenHandles[0].store
        .getState()
        .beginEpicTitleMutation("Generated history title");
    });
    const flush = async (): Promise<void> => {
      await act(async () => {
        for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      });
    };
    await flush();

    // Baseline: whatever the title write itself did to the tail is behind us.
    act(() => {
      queryClient.setQueryData<ListTasksResponse>(tailKey, {
        ...tailPage,
      });
    });
    expect(queryClient.getQueryState(tailKey)?.isInvalidated).toBe(false);

    // Another task's context settles: an ordinary query notification that
    // reaches the subscriber and changes no title.
    act(() => {
      queryClient.setQueryData(
        hostQueryKeys.epicTaskContexts("host-a", cloudTasksUserId, [
          "another-epic",
        ]),
        { tasks: {} },
      );
    });
    await flush();

    expect(queryClient.getQueryState(tailKey)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryData<ListTasksResponse>(tailKey)).toEqual(
      tailPage,
    );

    // Control: the same probe does see an authoritative rename's restart.
    act(() => {
      reconcileAuthoritativeEpicTitleInCloudTaskCaches(
        queryClient,
        { hostId: null, userId: cloudTasksUserId },
        "another-pinned",
        "Renamed elsewhere",
      );
    });
    await flush();
    expect(queryClient.getQueryState(tailKey)?.isInvalidated).toBe(true);
  });

  it("claims desktop epic ownership before acquiring a renderer session", async () => {
    const streams: ControlledStream[] = [];
    const calls = {
      claims: [] as string[],
      releases: [] as string[],
      focusRequests: [] as string[],
      perWindowUpdates: [] as DesktopPerWindowStatePatch[],
    };
    const seenHandles: OpenEpicStoreHandle[] = [];
    let resolveClaim: (result: DesktopOwnershipClaimResult) => void = () =>
      undefined;
    const claim = new Promise<DesktopOwnershipClaimResult>((resolve) => {
      resolveClaim = resolve;
    });
    setDesktopEpicOwnershipBridge(
      createDesktopWindowsBridgeForTests(calls, () => claim),
    );
    installStreamFactory((_epicId, _callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="epic-session-test">
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(calls.claims).toEqual(["epic-session-test:epic-session-test"]);
    });

    expect(screen.getByTestId("handle-probe").dataset.ready).toBe("false");
    expect(seenHandles).toEqual([]);
    expect(streams).toHaveLength(0);

    await act(async () => {
      resolveClaim({ ok: true });
      await claim;
    });

    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    expect(streams).toHaveLength(1);

    act(() => {
      __getOpenEpicRegistryForTests().release(
        "epic-session-test",
        "discard",
        null,
      );
    });
    await waitFor(() => {
      expect(calls.releases).toEqual(["epic-session-test"]);
    });
  });

  it("releases desktop epic ownership when the tab closes, not when the provider merely unmounts", async () => {
    const calls: {
      readonly claims: string[];
      readonly releases: string[];
      readonly focusRequests: string[];
      readonly perWindowUpdates: DesktopPerWindowStatePatch[];
    } = {
      claims: [],
      releases: [],
      focusRequests: [],
      perWindowUpdates: [],
    };
    const seenHandles: OpenEpicStoreHandle[] = [];
    setDesktopEpicOwnershipBridge(
      createDesktopWindowsBridgeForTests(calls, { ok: true }),
    );
    installStreamFactory((_epicId, _callbacks) => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));

    const view = render(
      <TestEpicSessionTab epicId="epic-session-test" tabId="tab-cleanup">
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    expect(calls.claims).toEqual(["tab-cleanup:epic-session-test"]);

    // Desktop ownership is claimed per TAB and released when the tab leaves
    // `openTabOrder`, not when a surface showing it unmounts - the tab is
    // still open (a backgrounded pane), so unmounting alone must release
    // nothing.
    view.unmount();
    await act(() => Promise.resolve());
    expect(calls.releases).toEqual([]);

    act(() => {
      closeTestEpicTab("tab-cleanup");
    });

    await waitFor(() => {
      expect(calls.releases).toEqual(["tab-cleanup"]);
    });
  });

  it("cleans up optimistic desktop tab state when ownership is rejected", async () => {
    const calls = {
      claims: [] as string[],
      releases: [] as string[],
      focusRequests: [] as string[],
      perWindowUpdates: [] as DesktopPerWindowStatePatch[],
    };
    const seenHandles: OpenEpicStoreHandle[] = [];
    setDesktopEpicOwnershipBridge(
      createDesktopWindowsBridgeForTests(calls, {
        ok: false,
        currentOwner: "window-owner",
      }),
    );
    useEpicCanvasStore.getState().openEpicTab("epic-owned", "Owned");
    const conflictTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("epic-conflict", "Conflict");
    useEpicCanvasStore.getState().openTileInTab(conflictTabId, {
      id: "chat-conflict",
      instanceId: "inst-chat-conflict",
      type: "chat",
      name: "Conflict Chat",
      hostId: "test-host",
    });

    render(
      <TestEpicSessionTab epicId="epic-conflict" tabId={conflictTabId}>
        <HandleProbe
          onHandle={(handle) => {
            seenHandles.push(handle);
          }}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(calls.focusRequests).toEqual(["window-owner"]);
    });

    const state = useEpicCanvasStore.getState();
    expect(calls.claims).toEqual([`${conflictTabId}:epic-conflict`]);
    expect(calls.perWindowUpdates).toHaveLength(1);
    const cleanupPatch = calls.perWindowUpdates[0];
    expect(Array.isArray(cleanupPatch.epicTabs)).toBe(true);
    expect(typeof cleanupPatch.activeTabId).toBe("string");
    expect(cleanupPatch.canvasByTabId).toEqual({ [conflictTabId]: null });
    expect(state.openTabOrder).toHaveLength(1);
    expect(state.activeTabId).not.toBeNull();
    expect(state.artifactTreeByEpicId["epic-conflict"]).toEqual([]);
    expect(seenHandles).toEqual([]);
    expect(__getOpenEpicRegistryForTests().size()).toBe(0);
    expect(navigateMock).toHaveBeenCalledWith({ to: "/epics", replace: true });
  });

  describe("a completed re-point keeps the document it merged (B5)", () => {
    function installControlledFactory(streams: ControlledEpicStream[]): void {
      installStreamFactory((_epicId, callbacks) => {
        const stream: ControlledEpicStream = { closeCount: 0, callbacks };
        streams.push(stream);
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => {
            stream.closeCount += 1;
          },
        };
      });
    }

    function providerBody(
      onHandle: (handle: OpenEpicStoreHandle) => void,
    ): React.JSX.Element {
      return (
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe onHandle={onHandle} />
        </TestEpicSessionTab>
      );
    }

    /**
     * The production path, and the one cell the shipped suite never ran: a
     * re-point that SUCCEEDS while directory rows exist for both hosts.
     *
     * The pre-existing merge test publishes no rows, so `ownerIdentityKey` is
     * a constant `null` for both hosts and the identity branch is unreachable
     * in the only test that would exercise it. Publishing rows is the whole
     * difference - it is what lets the tuple carry a key at all, and so what
     * lets a key recorded for host-a be compared against one read from
     * host-b.
     */
    it("does not rebuild after the merge commits, with rows published for both hosts", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");
      rotateRow("host-b", "pubkey-b0");

      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(providerBody((handle) => seenHandles.push(handle)));
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];
      await act(async () => {
        deliverSnapshot(streams[0], "room-a");
        await seedLocalRootEdit(firstHandle, "local-repoint-edit", "pending");
      });

      act(() => {
        hostState.id = "host-b";
        view.rerender(providerBody((handle) => seenHandles.push(handle)));
      });
      await waitFor(() => expect(streams).toHaveLength(2));

      // Same room on both sides, so the merge arm runs and the unacknowledged
      // edit is carried into the replacement.
      act(() => {
        deliverSnapshot(streams[1], "room-a");
      });
      await waitFor(() => expect(seenHandles.at(-1)).not.toBe(firstHandle));
      await act(() => Promise.resolve());

      // The merged edit must SURVIVE the commit. Today the tuple written at
      // commit pairs host-b's handle with host-a's key, the next render reads
      // host-b's key, and the mismatch takes the hard-rebuild arm - disposing
      // the handle that is holding the merge.
      expect(await readRootEdit(seenHandles.at(-1), "local-repoint-edit")).toBe(
        "pending",
      );
      expect(streams).toHaveLength(2);
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);
    });

    /**
     * The control arm: identical to the catch except the signed-in user is
     * cleared, so the key is `null` on BOTH sides and nothing else moves.
     * Must pass before AND after the fix - if it fails, the cause is the rows
     * or the registry emit, not the identity discriminator.
     */
    it("survives a re-point when no owner identity is readable at all", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");
      rotateRow("host-b", "pubkey-b0");
      sessionHostRows.userId = null; // ← THE ONLY DIFFERENCE

      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(providerBody((handle) => seenHandles.push(handle)));
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];
      await act(async () => {
        deliverSnapshot(streams[0], "room-a");
        await seedLocalRootEdit(firstHandle, "local-repoint-edit", "pending");
      });

      act(() => {
        hostState.id = "host-b";
        view.rerender(providerBody((handle) => seenHandles.push(handle)));
      });
      await waitFor(() => expect(streams).toHaveLength(2));
      act(() => {
        deliverSnapshot(streams[1], "room-a");
      });
      await waitFor(() => expect(seenHandles.at(-1)).not.toBe(firstHandle));
      await act(() => Promise.resolve());

      expect(await readRootEdit(seenHandles.at(-1), "local-repoint-edit")).toBe(
        "pending",
      );
      expect(streams).toHaveLength(2);
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);
    });

    /**
     * The failover shape. A transport-death failover reaches this provider
     * with input BYTE-IDENTICAL to a manual Activate, so the ∅ transit is not
     * a mitigation - and it is the worse case, because the host that would
     * have acknowledged the pending edits is the one that died.
     */
    it("keeps the merged document across an A -> null -> B transit", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");
      rotateRow("host-b", "pubkey-b0");

      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(providerBody((handle) => seenHandles.push(handle)));
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];
      await act(async () => {
        deliverSnapshot(streams[0], "room-a");
        await seedLocalRootEdit(firstHandle, "local-repoint-edit", "pending");
      });

      act(() => {
        hostState.id = null;
        view.rerender(providerBody((handle) => seenHandles.push(handle)));
      });
      await act(() => Promise.resolve());
      act(() => {
        hostState.id = "host-b";
        view.rerender(providerBody((handle) => seenHandles.push(handle)));
      });
      await waitFor(() => expect(streams).toHaveLength(2));
      act(() => {
        deliverSnapshot(streams[1], "room-a");
      });
      await waitFor(() => expect(seenHandles.at(-1)).not.toBe(firstHandle));
      await act(() => Promise.resolve());

      expect(await readRootEdit(seenHandles.at(-1), "local-repoint-edit")).toBe(
        "pending",
      );
      expect(streams).toHaveLength(2);
    });

    /**
     * The null-at-commit arm. host-b's directory row is deliberately absent
     * when the replacement commits, so the honest record is "not read yet",
     * and the row lands afterwards.
     *
     * This is NOT covered by the control arm above, which holds the key at
     * `null` on both sides and so never performs a `null -> key` transition.
     * Without this fixture the null-tolerance half ships unproven.
     */
    it("does not rebuild when the new host's row lands after the commit", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");
      // host-b's row is deliberately ABSENT at commit, so its key reads null.

      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(providerBody((handle) => seenHandles.push(handle)));
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];
      await act(async () => {
        deliverSnapshot(streams[0], "room-a");
        await seedLocalRootEdit(firstHandle, "local-repoint-edit", "pending");
      });

      act(() => {
        hostState.id = "host-b";
        view.rerender(providerBody((handle) => seenHandles.push(handle)));
      });
      await waitFor(() => expect(streams).toHaveLength(2));
      act(() => {
        deliverSnapshot(streams[1], "room-a");
      });
      await waitFor(() => expect(seenHandles.at(-1)).not.toBe(firstHandle));
      const mergedHandle = seenHandles.at(-1);

      // The row lands late. An absent reading is not a rotation, so this must
      // complete the tuple in place rather than tear the session down.
      act(() => {
        rotateRow("host-b", "pubkey-b0");
      });
      await act(() => Promise.resolve());

      expect(seenHandles.at(-1)).toBe(mergedHandle);
      expect(await readRootEdit(seenHandles.at(-1), "local-repoint-edit")).toBe(
        "pending",
      );
      expect(streams).toHaveLength(2);
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);

      // The survival above pins the null TOLERANCE, and tolerance alone is
      // satisfied by doing nothing at all - so it cannot see whether the late
      // row was actually RECORDED. This arm is what proves the completion
      // fired on the re-point path: a genuine rotation on the new host must
      // now tear down. Without it the R-1 boundary would be dead for every
      // re-pointed session and every assertion above would still be green.
      act(() => {
        rotateRow("host-b", "pubkey-b1");
      });
      await waitFor(() => {
        expect(seenHandles.at(-1)).not.toBe(mergedHandle);
      });
      expect(streams).toHaveLength(3);
    });

    /**
     * The opposite of the late-row test above: host-b's row is published
     * BEFORE the re-point even starts, so nothing ever notifies the
     * completion into place - the commit's own follow-up reconcile
     * (`scheduleOwnerIdentityCompletion`) has to read the already-published
     * row on its own. A rebuild here would mean the tuple was left
     * honest-absent even though a real reading was available the whole
     * time, and the NEXT genuine rotation on host-b has to prove the
     * completion actually recorded a key rather than silently doing
     * nothing that happened to look the same.
     */
    it("completes the replacement's owner identity with no extra notification, so the next rotation is enforced", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");
      rotateRow("host-b", "pubkey-b0");

      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(providerBody((handle) => seenHandles.push(handle)));
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];
      await act(async () => {
        deliverSnapshot(streams[0], "room-a");
        await seedLocalRootEdit(firstHandle, "local-repoint-edit", "pending");
      });

      act(() => {
        hostState.id = "host-b";
        view.rerender(providerBody((handle) => seenHandles.push(handle)));
      });
      await waitFor(() => expect(streams).toHaveLength(2));
      act(() => {
        deliverSnapshot(streams[1], "room-a");
      });
      await waitFor(() => expect(seenHandles.at(-1)).not.toBe(firstHandle));
      const mergedHandle = seenHandles.at(-1);
      await act(() => Promise.resolve());

      // No further `rotateRow` call for host-b: the tuple must already have
      // been completed from the row published before render, purely from
      // the commit's own internal reconcile.
      act(() => {
        rotateRow("host-b", "pubkey-b1");
      });
      await waitFor(() => {
        expect(seenHandles.at(-1)).not.toBe(mergedHandle);
      });
      expect(streams).toHaveLength(3);
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);
    });

    it("a re-point MOVES the write-throughs: the OLD handle writes nothing, the NEW handle writes both", async () => {
      const queryClient = new QueryClient();
      const cloudTasksUserId = "alice@example.com";
      const queryKey = cloudEpicTasksQueryKey(
        "host-a",
        cloudTasksUserId,
        LIST_CLOUD_TASKS_REQUEST,
      );
      queryClient.setQueryData<ListTasksResponse>(queryKey, {
        tasks: [makeHistoryTask("epic-session-test", "", cloudTasksUserId)],
        hasMore: false,
      });
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);

      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(
        <QueryClientProvider client={queryClient}>
          {providerBody((handle) => seenHandles.push(handle))}
        </QueryClientProvider>,
      );
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];
      act(() => {
        deliverSnapshot(streams[0], "room-a");
      });

      act(() => {
        hostState.id = "host-b";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            {providerBody((handle) => seenHandles.push(handle))}
          </QueryClientProvider>,
        );
      });
      await waitFor(() => expect(streams).toHaveLength(2));
      act(() => {
        deliverSnapshot(streams[1], "room-b");
      });
      await waitFor(() => expect(seenHandles.at(-1)).not.toBe(firstHandle));
      const secondHandle = seenHandles.at(-1);
      if (secondHandle === undefined) {
        throw new Error("expected a replacement handle after the re-point");
      }
      await act(() => Promise.resolve());

      // A title landing on the OLD handle after the commit reaches neither
      // the tab record nor the History row: the re-point MOVED the
      // subscriptions to the replacement, and the old handle's store is no
      // longer observed by anything this module attached.
      // Forced LIVE in the same write: the replaced handle's transport may
      // have closed, and a handle that is merely not live writes nothing
      // either - the MOVE has to be the only thing stopping this title.
      act(() => {
        firstHandle.store.setState((state) => ({
          snapshotLoaded: true,
          hostTransportStatus: "open",
          epic: { ...state.epic, title: "Old Handle Title" },
        }));
      });
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      });
      expect(
        useEpicCanvasStore.getState().tabsById["epic-session-test"]?.name,
      ).toBe(TEST_EPIC_TAB_NAME);
      expect(
        queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0]?.epic
          ?.light?.title,
      ).toBe("");

      // The NEW handle's title reaches both.
      act(() => {
        secondHandle.store.setState((state) => ({
          epic: { ...state.epic, title: "New Handle Title" },
        }));
      });
      expect(
        useEpicCanvasStore.getState().tabsById["epic-session-test"]?.name,
      ).toBe("New Handle Title");
      await waitFor(() => {
        expect(
          queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0]?.epic
            ?.light?.title,
        ).toBe("New Handle Title");
      });
    });

    it("a re-point during an active hold still writes the first title before the session can be evicted", async () => {
      const EPIC_ID = "epic-session-test";
      const queryClient = new QueryClient();
      const cloudTasksUserId = "alice@example.com";
      const queryKey = cloudEpicTasksQueryKey(
        "host-a",
        cloudTasksUserId,
        LIST_CLOUD_TASKS_REQUEST,
      );
      queryClient.setQueryData<ListTasksResponse>(queryKey, {
        tasks: [makeHistoryTask(EPIC_ID, "", cloudTasksUserId)],
        hasMore: false,
      });
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const controller = getEpicSessionController();

      // UNNAMED before the harness opens it (which keeps an existing record),
      // so the surfaced epic also carries a metadata hold. Opening a tab is an
      // acquisition, so the effective host is seeded first - the harness only
      // mirrors it on render, and an earlier test's host would otherwise be
      // what this session is built against.
      setTestEffectiveHost("host-a", true);
      openTestEpicTab(EPIC_ID, EPIC_ID, "");
      const seenHandles: OpenEpicStoreHandle[] = [];
      const view = render(
        <QueryClientProvider client={queryClient}>
          {providerBody((handle) => seenHandles.push(handle))}
        </QueryClientProvider>,
      );
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];
      act(() => {
        deliverSnapshot(streams[0], "room-a");
      });
      expect(controller.readEntryStatusForTests(EPIC_ID)?.metadataHold).toBe(
        true,
      );

      // Re-point while the hold is running; the replacement loads untitled.
      act(() => {
        hostState.id = "host-b";
        view.rerender(
          <QueryClientProvider client={queryClient}>
            {providerBody((handle) => seenHandles.push(handle))}
          </QueryClientProvider>,
        );
      });
      await waitFor(() => expect(streams).toHaveLength(2));
      act(() => {
        deliverSnapshot(streams[1], "room-b");
      });
      // Read off the registry, not the probe: what this test is about happens
      // after the surface is gone, so no React read is part of it.
      await waitFor(() => {
        const mounted = __getOpenEpicRegistryForTests().peek(EPIC_ID);
        expect(mounted).not.toBeNull();
        expect(mounted).not.toBe(firstHandle);
      });
      const secondHandle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (secondHandle === null) {
        throw new Error("expected a replacement handle after the re-point");
      }
      await act(() => Promise.resolve());
      // The hold moved to the replacement with it.
      expect(controller.readEntryStatusForTests(EPIC_ID)?.metadataHold).toBe(
        true,
      );

      // The surface leaves: the hold is now the only demand. And the registry
      // is at its cap with this epic the only idle candidate, so the instant
      // the hold releases that demand the session is evicted - detaching its
      // write-throughs inside the very notification that carries the title.
      view.unmount();
      act(() => {
        for (let i = 0; i < 5; i += 1) {
          const otherId = `epic-session-repoint-hold-other-${i}`;
          openTestEpicTab(otherId, otherId, `Other ${i}`);
          controller.attachSurface(otherId, otherId);
        }
      });
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(secondHandle);

      act(() => {
        secondHandle.store.setState((state) => ({
          epic: { ...state.epic, title: "First Title After Re-point" },
        }));
      });

      expect(controller.readEntryStatusForTests(EPIC_ID)?.metadataHold).toBe(
        false,
      );
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBeNull();
      expect(useEpicCanvasStore.getState().tabsById[EPIC_ID]?.name).toBe(
        "First Title After Re-point",
      );
      expect(
        queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0]?.epic
          ?.light?.title,
      ).toBe("First Title After Re-point");
    });
  });

  describe("warm-handle adoption after a provider remount (F1)", () => {
    function installControlledFactory(streams: ControlledEpicStream[]): void {
      installStreamFactory((_epicId, callbacks) => {
        const stream: ControlledEpicStream = { closeCount: 0, callbacks };
        streams.push(stream);
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => {
            stream.closeCount += 1;
          },
        };
      });
    }

    function providerBody(
      onHandle: (handle: OpenEpicStoreHandle) => void,
    ): React.JSX.Element {
      return (
        <TestEpicSessionTab
          epicId="epic-session-test"
          tabId="epic-session-test"
        >
          <HandleProbe onHandle={onHandle} />
        </TestEpicSessionTab>
      );
    }

    it("records the warm handle's true binding and re-points instead of relabelling it", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");
      rotateRow("host-b", "pubkey-b0");

      const firstMountHandles: OpenEpicStoreHandle[] = [];
      const view = render(
        providerBody((handle) => firstMountHandles.push(handle)),
      );
      await waitFor(() => expect(firstMountHandles).toHaveLength(1));
      const warmHandle = firstMountHandles[0];
      await act(async () => {
        deliverSnapshot(streams[0], "room-a");
        await seedLocalRootEdit(warmHandle, "local-repoint-edit", "pending");
      });

      // Tab closes; the MRU registry keeps the session warm (mounted refs
      // drop to 0, the entry survives below the cap) - the stream keeps
      // running against host-a the whole time.
      view.unmount();
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);
      expect(streams[0].closeCount).toBe(0);

      // The effective host moves while nothing is mounted.
      hostState.id = "host-b";

      // Remount: the registry hands back the WARM handle still streaming
      // from host-a; the factory is not called for the adoption itself.
      const remountHandles: OpenEpicStoreHandle[] = [];
      render(providerBody((handle) => remountHandles.push(handle)));
      await waitFor(() => expect(remountHandles).toHaveLength(1));
      expect(remountHandles[0]).toBe(warmHandle);

      // The stamp names the host the handle is actually bound to - the six
      // stamp consumers (chat-backup RPC, capability gates, artifact image
      // ops, tab model) must route to the machine that owns the stream, not
      // the one the window moved to while the tab was closed.
      expect(getEpicSessionHandleHostId(warmHandle)).toBe("host-a");

      // And the provider takes the SAFE RE-POINT arm toward host-b: a second
      // stream client is constructed while the warm handle stays mounted and
      // its stream stays open. (Relabelling the warm handle instead leaves
      // one stream and a stamp that lies "host-b".)
      await waitFor(() => expect(streams).toHaveLength(2));
      expect(streams[0].closeCount).toBe(0);
      expect(getEpicSessionHandleHostId(warmHandle)).toBe("host-a");
      // End-to-end merge survival across the replacement commit is step 2's
      // (B5) fixture, deliberately not asserted here - see the remediation
      // tracker's partition note.
    });

    it("adopts a warm handle bound to the target as a no-op (control arm)", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");

      const firstMountHandles: OpenEpicStoreHandle[] = [];
      const view = render(
        providerBody((handle) => firstMountHandles.push(handle)),
      );
      await waitFor(() => expect(firstMountHandles).toHaveLength(1));
      const warmHandle = firstMountHandles[0];
      view.unmount();
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);

      // Same remount, host unmoved: adoption must stay a silent no-op. This
      // arm passes before AND after the fix - it pins the fix against
      // over-widening (an adoption that rebuilds or re-points here would
      // churn every tab reopen).
      const remountHandles: OpenEpicStoreHandle[] = [];
      render(providerBody((handle) => remountHandles.push(handle)));
      await waitFor(() => expect(remountHandles).toHaveLength(1));
      expect(remountHandles[0]).toBe(warmHandle);
      expect(getEpicSessionHandleHostId(warmHandle)).toBe("host-a");
      await act(() => Promise.resolve());
      expect(streams).toHaveLength(1);
      expect(streams[0].closeCount).toBe(0);
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);
    });

    it("completes an absent owner reading in place, and still rebuilds on a real rotation", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      // The registry source installs with NO row published for host-a, so
      // the owner-identity reading is absent (null) at acquisition and the
      // tuple records "not yet read".
      const rotateRow = installOwnerIdentityRows();

      const seenHandles: OpenEpicStoreHandle[] = [];
      render(providerBody((handle) => seenHandles.push(handle)));
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];

      // The first real reading for the session's own host lands late. An
      // absent reading is NOT a rotation: the tuple is completed IN PLACE -
      // no rebuild, no second stream, the handle survives. (A refresh loop
      // here fails as "Maximum update depth exceeded"; a rebuild fails the
      // stream count.)
      act(() => {
        rotateRow("host-a", "pubkey-a0");
      });
      await act(() => Promise.resolve());
      expect(streams).toHaveLength(1);
      expect(streams[0].closeCount).toBe(0);
      // Reference identity, not just "a handle is still there": a completion
      // implemented as a rebuild produces correct-looking state, no loop and
      // no red anywhere else - while discarding the Y.Doc, which is the class
      // this remediation exists to close. Only an identity compare forbids it.
      expect(seenHandles.at(-1)).toBe(firstHandle);
      expect(__getOpenEpicRegistryForTests().peek("epic-session-test")).toBe(
        firstHandle,
      );

      // The completion must KEEP the R-1 boundary armed: a genuine same-host
      // public-key rotation after it still tears down and rebuilds. If this
      // arm fails, the in-place completion recorded nothing and rotation
      // detection died with it - the security boundary the discriminator
      // exists for.
      act(() => {
        rotateRow("host-a", "pubkey-a1");
      });
      await waitFor(() => {
        expect(seenHandles.at(-1)).not.toBe(firstHandle);
      });
      expect(streams).toHaveLength(2);
      expect(streams[0].closeCount).toBe(1);
      expect(__getOpenEpicRegistryForTests().size()).toBe(1);
    });

    it("does not treat a vanished owner reading as a rotation", async () => {
      const streams: ControlledEpicStream[] = [];
      installControlledFactory(streams);
      const rotateRow = installOwnerIdentityRows();
      rotateRow("host-a", "pubkey-a0");

      const seenHandles: OpenEpicStoreHandle[] = [];
      render(providerBody((handle) => seenHandles.push(handle)));
      await waitFor(() => expect(seenHandles).toHaveLength(1));
      const firstHandle = seenHandles[0];

      // The serving host is deregistered: its row is removed and the owner
      // reading goes null while the session is mounted. An absent reading is
      // not a rotation - tearing down the live session (and its unsynced
      // edits) on a directory removal would be the discard path by another
      // door.
      act(() => {
        rotateRow("host-a", null);
      });
      await act(() => Promise.resolve());
      expect(streams).toHaveLength(1);
      expect(streams[0].closeCount).toBe(0);
      expect(seenHandles.at(-1)).toBe(firstHandle);
    });
  });

  it("seeds requestedHostId from the create-host marker, so a freshly created epic opens its session on the create host instead of the effective one", async () => {
    const EPIC_ID = "epic-created-host-test";
    // The effective host (`hostState.id`, defaulted to "host-a" in
    // `beforeEach`) is deliberately a DIFFERENT host than the marker records,
    // so a pass here can only mean the marker's host won.
    markEpicCreatedThisSession(EPIC_ID, "host-create");
    installStreamFactory(() => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));

    const seenClients: unknown[] = [];
    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <SessionHostClientProbe
          onClient={(client) => {
            seenClients.push(client);
          }}
        />
      </TestEpicSessionTab>,
    );

    const createHostClient = resolveSessionHostClient("host-create");
    await waitFor(() => {
      expect(seenClients).toContain(createHostClient);
    });
    const effectiveHostClient = resolveSessionHostClient(hostState.id);
    expect(seenClients).not.toContain(effectiveHostClient);
    const mountedHandle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (mountedHandle === null) {
      throw new Error("expected a mounted handle");
    }
    expect(getEpicSessionHandleHostId(mountedHandle)).toBe("host-create");
  });

  it("gives up the create-host seed when the effective host moves", async () => {
    const EPIC_ID = "epic-create-host-move-test";
    // The effective host at mount ("host-a", the `beforeEach` default) is
    // deliberately DIFFERENT from both the create-host marker and the host it
    // later moves to, so a pass here can only mean the seed was actually
    // given up on the move - not that the effective host never differed from
    // the seed in the first place.
    markEpicCreatedThisSession(EPIC_ID, "host-create");
    const streams: ControlledEpicStream[] = [];
    installStreamFactory((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const seenHandles: OpenEpicStoreHandle[] = [];
    const view = render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
      </TestEpicSessionTab>,
    );

    await waitFor(() => expect(seenHandles).toHaveLength(1));
    const firstHandle = seenHandles[0];
    expect(getEpicSessionHandleHostId(firstHandle)).toBe("host-create");

    act(() => {
      hostState.id = "host-b";
      view.rerender(
        <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
        </TestEpicSessionTab>,
      );
    });

    // Giving up the seed re-points against the NEW effective host, opening a
    // second stream - if the seed still won, `targetHostId` would still be
    // "host-create" and no re-point would start at all.
    await waitFor(() => expect(streams).toHaveLength(2));
    act(() => {
      deliverSnapshot(streams[1], "room-a");
    });
    await waitFor(() => expect(seenHandles.at(-1)).not.toBe(firstHandle));

    const mountedHandle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (mountedHandle === null) {
      throw new Error("expected a mounted handle");
    }
    expect(getEpicSessionHandleHostId(mountedHandle)).toBe("host-b");
  });

  it("keeps the create-host seed when the selection authority merely answers for the first time", async () => {
    const EPIC_ID = "epic-create-host-baseline-test";
    // Bootstrap, on BOTH axes: nobody has answered yet. `(attached: false,
    // id: null)` is the pair this file calls bootstrap, and it is the one the
    // seed exists to survive - `(attached: true, id: null)` is the real ∅ and
    // a different case entirely.
    hostState.attached = false;
    hostState.id = null;
    markEpicCreatedThisSession(EPIC_ID, "host-create");
    const streams: ControlledEpicStream[] = [];
    installStreamFactory((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const seenHandles: OpenEpicStoreHandle[] = [];
    const view = render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
      </TestEpicSessionTab>,
    );

    // The seed answers regardless of the authority being detached:
    // `requestedHostId` is non-null, so `targetHostId` never depended on
    // `effectiveHostId` in the first place.
    await waitFor(() => expect(seenHandles).toHaveLength(1));
    const firstHandle = seenHandles[0];
    expect(getEpicSessionHandleHostId(firstHandle)).toBe("host-create");

    // The authority ATTACHES and speaks for the FIRST time, naming a host
    // that is NOT the create host - a baseline, not a move.
    act(() => {
      hostState.attached = true;
      hostState.id = "host-b";
      view.rerender(
        <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
        </TestEpicSessionTab>,
      );
    });
    // Give any erroneous re-point effect a chance to start.
    await act(async () => {
      await Promise.resolve();
    });

    // No second stream: the seed still wins, so `targetHostId` never moved
    // off "host-create".
    expect(streams).toHaveLength(1);
    expect(seenHandles.at(-1)).toBe(firstHandle);
    const mountedHandle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (mountedHandle === null) {
      throw new Error("expected a mounted handle");
    }
    expect(getEpicSessionHandleHostId(mountedHandle)).toBe("host-create");
  });

  it("Retry releases the create-host seed and re-points to the effective host", async () => {
    // hostState.id/attached are left at their `beforeEach` defaults ("host-a",
    // attached) for the ENTIRE test - a DIFFERENT, live host than the
    // create-host marker below, and one that never changes. The give-up-on-a-
    // derivation-move effect (`lastEffectiveHostIdRef` in
    // epic-session-provider.tsx) only fires on a CHANGE to `effectiveHostId`,
    // so it never runs here: this is precisely the case it cannot cover, and
    // the only thing that can release the seed is `retryRepoint` itself.
    vi.useFakeTimers();
    try {
      const EPIC_ID = "epic-create-host-retry-test";
      markEpicCreatedThisSession(EPIC_ID, "host-create");
      const streams: ControlledEpicStream[] = [];
      installStreamFactory((_epicId, callbacks) => {
        const stream: ControlledEpicStream = { closeCount: 0, callbacks };
        streams.push(stream);
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => {
            stream.closeCount += 1;
          },
        };
      });

      const seenHandles: OpenEpicStoreHandle[] = [];
      const presentations: Array<EpicSessionPresentation | null> = [];
      render(
        <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
          <PresentationProbe
            onPresentation={(presentation) => presentations.push(presentation)}
          />
        </TestEpicSessionTab>,
      );

      await act(() => Promise.resolve());
      // The seed wins the first mount - the session opens on the create
      // host, not on the effective one.
      expect(seenHandles).toHaveLength(1);
      expect(getEpicSessionHandleHostId(seenHandles[0])).toBe("host-create");
      expect(streams).toHaveLength(1);
      expect(presentations.at(-1)?.kind).toBe("ready");

      // First Retry. With the fix, this releases the seed and re-points
      // toward `effectiveHostId` ("host-a") - a second stream opens even
      // though nothing ever touched `hostState.id`. Under the ablated
      // `retryRepoint` (seed never released), `targetHostId` stays
      // "host-create" == `current.hostId`, no re-point starts, and every
      // assertion from here on fails.
      act(() => {
        presentations.at(-1)?.retry();
      });
      expect(streams).toHaveLength(2);
      expect(presentations.at(-1)?.kind).toBe("establishing");
      expect(presentations.at(-1)?.targetHostId).toBe("host-a");

      // Let that re-point hang past the deadline, so the user is looking at
      // a genuine `failed` presentation - naming the effective host, not the
      // dead create host - when they press Retry again. The slow candidate
      // keeps trying behind it.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      const failed = presentations.at(-1);
      if (failed?.kind !== "failed")
        throw new Error("expected a failed re-point");
      expect(failed.targetHostId).toBe("host-a");
      expect(failed.successorPending).toBe(true);
      expect(streams[1].closeCount).toBe(0);
      // The original create-host session is untouched by the failed re-point.
      expect(seenHandles.at(-1)).toBe(seenHandles[0]);

      // Second Retry, invoked from the `failed` presentation the way a user
      // would after seeing the failure. The seed is already gone, so this
      // replaces the slow candidate with a new attempt on the same effective
      // host - and this time it succeeds.
      act(() => {
        failed.retry();
      });
      expect(streams).toHaveLength(3);
      expect(streams[1].closeCount).toBe(1);
      act(() => {
        deliverSnapshot(streams[2], "room-a");
      });
      await act(() => Promise.resolve());

      expect(presentations.at(-1)?.kind).toBe("ready");
      expect(seenHandles.at(-1)).not.toBe(seenHandles[0]);
      const mountedHandle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (mountedHandle === null) {
        throw new Error("expected a mounted handle");
      }
      expect(getEpicSessionHandleHostId(mountedHandle)).toBe("host-a");
    } finally {
      vi.useRealTimers();
    }
  });

  it("retryRepoint forces reconnectAll epic-retry when the injected client reports silent, and does not when it does not", async () => {
    const fake = new FakeStreamClient(true);
    const reconnectAll = vi.spyOn(fake, "reconnectAll");
    fakeDurableStreamTransports().opener = (_hostId) => ({
      wsStreamClient: fake,
      close: () => {
        fake.close();
      },
      closeWithReason: () => {
        fake.close();
      },
    });
    installStreamFactory(() => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));

    const presentations: Array<EpicSessionPresentation | null> = [];
    render(
      <TestEpicSessionTab
        epicId="epic-retry-silence"
        tabId="epic-retry-silence"
      >
        <PresentationProbe
          onPresentation={(presentation) => presentations.push(presentation)}
        />
      </TestEpicSessionTab>,
    );
    await act(() => Promise.resolve());
    await waitFor(() => {
      expect(presentations.at(-1)?.kind).toBe("ready");
    });

    fake.silentFor = true;
    act(() => {
      presentations.at(-1)?.retry();
    });
    expect(reconnectAll).toHaveBeenCalledWith("epic-retry", {
      probeFirst: false,
      wakeProbe: null,
    });

    reconnectAll.mockClear();
    fake.silentFor = false;
    act(() => {
      presentations.at(-1)?.retry();
    });
    expect(reconnectAll).not.toHaveBeenCalled();
  });

  it("retryRepoint forces reconnectAll on a WARM handle re-acquired after a provider remount, not the cold-constructed one", async () => {
    // Base (before the fix): `epicStreamClientRef` is a provider-local ref,
    // written only inside THIS provider's own `createHandle`. A warm
    // re-acquire (`registry.acquireMounted`) hands back the existing handle
    // WITHOUT running the factory, so the remounted provider's ref stays
    // null and the silence gate reads "not silent" no matter what the warm
    // handle's actual client reports - Retry never forces a reconnect.
    const fake = new FakeStreamClient(true);
    const reconnectAll = vi.spyOn(fake, "reconnectAll");
    fakeDurableStreamTransports().opener = (_hostId) => ({
      wsStreamClient: fake,
      close: () => {
        fake.close();
      },
      closeWithReason: () => {
        fake.close();
      },
    });
    installStreamFactory(() => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));

    function providerBody(
      onHandle: (handle: OpenEpicStoreHandle) => void,
      onPresentation: (presentation: EpicSessionPresentation | null) => void,
    ): React.JSX.Element {
      return (
        <TestEpicSessionTab
          epicId="epic-retry-warm-remount"
          tabId="epic-retry-warm-remount"
        >
          <HandleProbe onHandle={onHandle} />
          <PresentationProbe onPresentation={onPresentation} />
        </TestEpicSessionTab>
      );
    }

    const firstMountHandles: OpenEpicStoreHandle[] = [];
    const firstMountPresentations: Array<EpicSessionPresentation | null> = [];
    const view = render(
      providerBody(
        (handle) => firstMountHandles.push(handle),
        (presentation) => firstMountPresentations.push(presentation),
      ),
    );
    await waitFor(() => expect(firstMountHandles).toHaveLength(1));
    await waitFor(() =>
      expect(firstMountPresentations.at(-1)?.kind).toBe("ready"),
    );
    const warmHandle = firstMountHandles[0];

    // Unmount: the MRU registry keeps the handle warm - the durable
    // transport (and its stream client) stays alive underneath it.
    view.unmount();
    expect(__getOpenEpicRegistryForTests().size()).toBe(1);

    // Remount on the SAME host: the registry hands back the warm handle and
    // does NOT run the factory again.
    const remountHandles: OpenEpicStoreHandle[] = [];
    const remountPresentations: Array<EpicSessionPresentation | null> = [];
    render(
      providerBody(
        (handle) => remountHandles.push(handle),
        (presentation) => remountPresentations.push(presentation),
      ),
    );
    await waitFor(() => expect(remountHandles).toHaveLength(1));
    expect(remountHandles[0]).toBe(warmHandle);
    await waitFor(() =>
      expect(remountPresentations.at(-1)?.kind).toBe("ready"),
    );

    fake.silentFor = true;
    act(() => {
      remountPresentations.at(-1)?.retry();
    });
    expect(reconnectAll).toHaveBeenCalledTimes(1);
    expect(reconnectAll).toHaveBeenCalledWith("epic-retry", {
      probeFirst: false,
      wakeProbe: null,
    });

    reconnectAll.mockClear();
    fake.silentFor = false;
    act(() => {
      remountPresentations.at(-1)?.retry();
    });
    expect(reconnectAll).not.toHaveBeenCalled();
  });

  it("retires the handle a worker fatal killed, so Retry rebuilds instead of re-presenting the corpse", async () => {
    // A fatal only moved the PRESENTATION to `failed`. The handle stayed
    // registered and undisposed, so Retry - which bumps `retryGeneration` and
    // re-runs the acquire effect - reached `current.hostId === targetHostId`
    // and presented that same dead handle as `ready`. The recovery affordance
    // could not recover from the one failure it is shown for.
    const EPIC_ID = "epic-worker-fatal-retry";
    const streams: ControlledEpicStream[] = [];
    const rig = installWorkerWithFatalOnFirstSpawn((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const seenHandles: OpenEpicStoreHandle[] = [];
    const presentations: Array<EpicSessionPresentation | null> = [];
    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
        <PresentationProbe
          onPresentation={(presentation) => presentations.push(presentation)}
        />
      </TestEpicSessionTab>,
    );
    await act(() => Promise.resolve());

    expect(rig.spawnCount()).toBe(1);
    expect(seenHandles).toHaveLength(1);
    expect(presentations.at(-1)?.kind).toBe("ready");
    const dead = seenHandles[0];

    act(() => {
      rig.fatal();
    });
    expect(presentations.at(-1)?.kind).toBe("failed");
    // PREMISE, positively: the fatal really did leave the corpse mounted.
    // Without this the assertions below could pass because the handle was
    // never registered in the first place.
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(dead);

    act(() => {
      presentations.at(-1)?.retry();
    });
    await act(() => Promise.resolve());

    // A SECOND worker was actually started. This is the assertion that
    // separates the two outcomes: both end at `ready`, and only the spawn
    // count says whether anything was rebuilt.
    expect(rig.spawnCount()).toBe(2);
    expect(seenHandles.at(-1)).not.toBe(dead);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBe(dead);
    expect(presentations.at(-1)?.kind).toBe("ready");
  });

  it("hands a FRESH surface a new handle during the corpse window, before any Retry", async () => {
    // The path the first fix could not reach. `retireDeadMounted` was
    // called from the acquire effect, gated on the surface ALREADY holding the
    // dead handle - so a second tab opening this epic between the fatal and any
    // Retry has no `current`, skips that gate entirely, and adopts the corpse
    // from `acquireMounted`. Same bug shape, one path over.
    //
    // A fix on one path to a state has to enumerate EVERY path to it, and
    // `acquireMounted` is the seam every path goes through: it has exactly one
    // production caller, and it is the line that hands out the handle.
    const EPIC_ID = "epic-corpse-window";
    const streams: ControlledEpicStream[] = [];
    const rig = installWorkerWithFatalOnFirstSpawn((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const firstSurface: OpenEpicStoreHandle[] = [];
    const presentations: Array<EpicSessionPresentation | null> = [];
    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={`${EPIC_ID}-tab-1`}>
        <HandleProbe onHandle={(handle) => firstSurface.push(handle)} />
        <PresentationProbe
          onPresentation={(presentation) => presentations.push(presentation)}
        />
      </TestEpicSessionTab>,
    );
    await act(() => Promise.resolve());
    expect(firstSurface).toHaveLength(1);
    const dead = firstSurface[0];

    act(() => {
      rig.fatal();
    });
    expect(presentations.at(-1)?.kind).toBe("failed");
    // PREMISE: we are INSIDE the corpse window - nobody has retried, and the
    // registry still holds the dead handle. Without this the assertion below
    // could pass because the window had already closed on its own.
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(dead);

    // A SECOND surface on the same epic - a duplicated tab, or the same epic
    // opened in another window. It has no prior handle of its own, which is
    // exactly what makes it take the acquire path rather than any re-point arm.
    const secondSurface: OpenEpicStoreHandle[] = [];
    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={`${EPIC_ID}-tab-2`}>
        <HandleProbe onHandle={(handle) => secondSurface.push(handle)} />
      </TestEpicSessionTab>,
    );
    await act(() => Promise.resolve());

    expect(rig.spawnCount()).toBe(2);
    expect(secondSurface).toHaveLength(1);
    expect(secondSurface[0]).not.toBe(dead);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBe(dead);
  });

  it("disposes the replacement candidate when the provider unmounts mid-transfer", async () => {
    // `commitReplacement` sets `settled = true` before dispatching the
    // transfer, which permanently disarms `disposePending` and the deadline -
    // so from that assignment the transfer tail OWNS the candidate on every
    // exit. Its cancellation exit returned bare, leaving a fully built
    // session - worker, stream transport, socket, accounting registrations -
    // alive with nothing holding a reference that could ever end it.
    const EPIC_ID = "epic-cancelled-transfer";
    const streams: ControlledEpicStream[] = [];
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory((_epicId, callbacks) => {
      const stream: ControlledEpicStream = { closeCount: 0, callbacks };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    const view = render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
      </TestEpicSessionTab>,
    );
    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    const firstHandle = seenHandles.at(-1);
    if (firstHandle === undefined) throw new Error("expected initial handle");
    await act(async () => {
      deliverSnapshot(streams[0], "room-a");
      // A local edit and an EQUAL room, so the swap takes the MERGE path -
      // the only one with an awaited `encodeRootState` / `applyRootUpdate` for
      // an unmount to land inside.
      await seedLocalRootEdit(
        firstHandle,
        "cancelled-transfer-edit",
        "pending",
      );
    });

    act(() => {
      hostState.id = "host-b";
      view.rerender(
        <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
          <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
        </TestEpicSessionTab>,
      );
    });
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    expect(streams[1].closeCount).toBe(0);

    // The snapshot commits the replacement (settled) and dispatches the
    // transfer; the unmount lands while that transfer is still awaiting, in
    // the SAME act so nothing drains in between.
    await act(async () => {
      deliverSnapshot(streams[1], "room-a");
      view.unmount();
      await Promise.resolve();
    });
    await act(() => Promise.resolve());

    // The candidate's own transport. Under the unfixed tree this stays 0 for
    // the life of the tab.
    expect(streams[1].closeCount).toBe(1);
  });

  // ── Renderer parking ─────────────────────────────
  //
  // Pin: "showing a parked tab re-acquires the session ... with a NEW fence
  // identity" (`epics/.../tickets/renderer-parking`). The session-identity
  // half lives here, against the real provider and the real
  // `OpenEpicSessionRegistry` singleton this file already exercises for every
  // other re-acquire pin (identity switch, host re-point, ...) - parking is
  // one more trigger for the same "old handle disposed, new handle built"
  // shape, driven through the real `lib/epics/epic-parking.ts` clock instead
  // of a stand-in. The record-query consequence (a fresh
  // `useEpicSyncChatRecords` call, which is what actually reads the new
  // store's `ingestFenceIdentity`) is pinned beside `<EpicRouteSessionBody />`
  // in `epic-route-session-body.test.tsx`, where that hook's call count is
  // already observable.
  const PARKING_TAB_CLEANUP_IDS = [
    "epic-parking-reacquire",
    "epic-parking-comments",
    "epic-parking-sync-clear",
  ];

  beforeEach(() => {
    // `canPark` reads `epicIsBusy`, which fails CLOSED until the agent
    // activity plane has answered at least once (see the same note in
    // `stores/epics/open-epic/__tests__/session-registry.test.ts`) - without
    // this every park attempt below refuses forever, not because of the
    // 5-minute window but because the plane never vouched for "idle".
    __setAgentActivityPlaneAnsweringForTests();
  });

  afterEach(() => {
    for (const tabId of PARKING_TAB_CLEANUP_IDS) {
      useEpicCanvasStore.getState().closeTab(tabId);
    }
    __syncEpicParkingOpenTabsForTests();
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    // Both parking tests install fake timers and nothing else in this file or
    // its setup restores them - every other fake-timer test here does it
    // inline. Without this the two leak `shouldAdvanceTime` fakes into every
    // test that runs after them.
    vi.useRealTimers();
  });

  it("parks a mounted session (dropping the handle, closing the stream) and re-acquires a genuinely NEW one on show", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-parking-reacquire";
    const streams: ControlledStream[] = [];
    const seenHandles: OpenEpicStoreHandle[] = [];
    installStreamFactory((_epicId, _callbacks) => {
      const stream: ControlledStream = { closeCount: 0 };
      streams.push(stream);
      return {
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => {
          stream.closeCount += 1;
        },
      };
    });

    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <HandleProbe onHandle={(handle) => seenHandles.push(handle)} />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(seenHandles).toHaveLength(1);
    });
    const firstHandle = seenHandles.at(-1);
    if (firstHandle === undefined) throw new Error("expected initial handle");
    expect(streams).toHaveLength(1);

    act(() => {
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(EPIC_ID, EPIC_ID, EPIC_ID);
      __syncEpicParkingOpenTabsForTests();
    });
    act(() => {
      setEpicSurfaceVisibility(EPIC_ID, EPIC_ID, false);
    });
    // Both arms in one flow, matching the "delete the threshold and
    // this cannot fail" bar: nothing released one second short of the window.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS - 1_000);
    });
    expect(isEpicParked(EPIC_ID)).toBe(false);
    expect(streams[0].closeCount).toBe(0);
    expect(screen.getByTestId("handle-probe").dataset.ready).toBe("true");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(isEpicParked(EPIC_ID)).toBe(true);
    expect(streams[0].closeCount).toBe(1);
    expect(screen.getByTestId("handle-probe").dataset.ready).toBe("false");
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).toBeNull();

    act(() => {
      setEpicSurfaceVisibility(EPIC_ID, EPIC_ID, true);
    });
    expect(isEpicParked(EPIC_ID)).toBe(false);

    // Re-acquisition is the provider's own acquire effect reacting to
    // `parked` flipping back - a cold open when a parked tab is shown again.
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    await waitFor(() => {
      expect(seenHandles.at(-1)).not.toBe(firstHandle);
    });
    const secondHandle = seenHandles.at(-1);
    if (secondHandle === undefined) {
      throw new Error("expected the re-acquired handle");
    }
    // A NEW store, never the disposed one. `OpenEpicState.ingestFenceIdentity`
    // is a per-store counter (`store.ts`) that `use-epic-chat-records.ts`
    // reads and compares against on apply, degrading a stale answer to `null`
    // on mismatch - so a consumer built against THIS store can only ever read
    // a fence this store minted, never the disposed one's.
    expect(secondHandle.store).not.toBe(firstHandle.store);
    expect(streams[1].closeCount).toBe(0);
  });

  // The park effect's `setSession(null)` is now SYNCHRONOUS
  // (`epic-session-provider.tsx`, ~1707), not deferred to a `queueMicrotask`
  // with a cancel-on-cleanup guard. The old deferred shape had a race: an
  // unpark landing before that microtask fired ran the effect's cleanup
  // first, so the guarded `setSession(null)` never arrived, and the render
  // that observed `parked === false` again republished the DISPOSED handle
  // through `publishedSessionHandle` - the render guard cannot close that
  // one, because in that render `parked` is already false. The fix makes the
  // clear land in the SAME synchronous turn as the park, so there is nothing
  // left standing for a synchronous unpark to race against.
  it("an unpark landing before microtasks drain never publishes the disposed handle (fixup 2, item 4)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-parking-sync-clear";
    installStreamFactory((_epicId, _callbacks) => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));

    const renderedHandles: Array<OpenEpicStoreHandle | null> = [];
    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
        <RenderCapturingHandleProbe
          onRender={(handle) => renderedHandles.push(handle)}
        />
      </TestEpicSessionTab>,
    );

    await waitFor(() => {
      expect(renderedHandles.some((handle) => handle !== null)).toBe(true);
    });
    const firstHandle = renderedHandles.find((handle) => handle !== null);
    if (firstHandle === undefined) throw new Error("expected initial handle");

    act(() => {
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(EPIC_ID, EPIC_ID, EPIC_ID);
      __syncEpicParkingOpenTabsForTests();
    });
    act(() => {
      setEpicSurfaceVisibility(EPIC_ID, EPIC_ID, false);
    });

    // Only renders from here on matter for the race.
    renderedHandles.length = 0;

    // The race, staged with NO `await` anywhere in this block: advancing the
    // timer SYNCHRONOUSLY (`vi.advanceTimersByTime`, not the async variant)
    // fires the park window's `setTimeout` callback in-line, which flips
    // `parked` and runs the provider's park effect synchronously inside this
    // `act`. The very next statement - still perfectly synchronous, nothing
    // has returned to the microtask queue in between - flips visibility back
    // on and unparks. A `queueMicrotask` scheduled by the park effect (the
    // pre-fix shape) would still be sitting unflushed at this exact point,
    // which is what makes this the race under test; the fix's
    // synchronous `setSession(null)` has nothing left for the unpark to beat.
    act(() => {
      vi.advanceTimersByTime(PARK_HIDDEN_EPIC_AFTER_MS);
    });
    expect(isEpicParked(EPIC_ID)).toBe(true);
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).toBeNull();

    act(() => {
      setEpicSurfaceVisibility(EPIC_ID, EPIC_ID, true);
    });
    expect(isEpicParked(EPIC_ID)).toBe(false);

    // The arm that matters: no render published the disposed handle. A
    // one-shot check after an `await` would miss a handle shown for exactly
    // one render and then corrected, so every recorded render is checked.
    expect(renderedHandles).not.toContain(firstHandle);
    for (const handle of renderedHandles) {
      if (handle === null) continue;
      expect(handle).not.toBe(firstHandle);
    }

    // The positive arm: re-acquisition genuinely happens - a NEW handle,
    // never null forever.
    await waitFor(() => {
      const latest = renderedHandles.at(-1);
      expect(latest).not.toBeNull();
      expect(latest).not.toBe(firstHandle);
    });
  });

  // Pin: "comment-thread polling is not running for a parked epic." All three
  // production callers of `useEpicCommentThreadsForClient` sit inside the
  // canvas subtree behind `EpicSessionGate`, so this drives the same gate
  // directly with a probe standing in for one of them - the pin is that the
  // unmount this gate performs on park actually stops the poll, not that any
  // one caller remembered to read `useEpicParked` itself (none of them do).
  it("stops comment-thread polling once the epic is parked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-parking-comments";
    installStreamFactory((_epicId, _callbacks) => ({
      applyUpdate: () => undefined,
      awareness: () => undefined,
      applyArtifactRoomUpdate: () => undefined,
      artifactRoomAwareness: () => undefined,
      retryMigration: () => undefined,
      close: () => undefined,
    }));

    const requestCount = { value: 0 };
    const commentSpine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => `req-comment-park-${requestCount.value}`,
        handlers: {
          "epic.listCommentThreads": () => {
            requestCount.value += 1;
            return { threads: [] };
          },
        },
      }),
    });
    commentSpine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const commentClient = commentSpine.createRequester(mockLocalHostEntry);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });

    function CommentPollProbe(): null {
      useEpicCommentThreadsForClient({
        client: commentClient,
        epicId: EPIC_ID,
        artifactType: "spec",
        artifactId: "artifact-parking-comments",
        options: { enabled: true, laneDroppedAt: 1_000 },
      });
      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={EPIC_ID}>
          <EpicSessionGate fallback={null}>
            <CommentPollProbe />
          </EpicSessionGate>
        </TestEpicSessionTab>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(requestCount.value).toBeGreaterThan(0);
    });

    // THE POSITIVE CONTROL, and the reason it is here rather than left to the
    // first request alone: the assertion at the end of this test is that a
    // count stops moving, and a count that was never going to move again
    // satisfies that vacuously. Advancing the SAME span before the park, and
    // requiring the poll to have issued more requests over it, is what makes
    // the flat count afterwards evidence of the park rather than of a query
    // that had already gone quiet.
    const beforeParkCount = requestCount.value;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(requestCount.value).toBeGreaterThan(beforeParkCount);

    act(() => {
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(EPIC_ID, EPIC_ID, EPIC_ID);
      __syncEpicParkingOpenTabsForTests();
    });
    act(() => {
      setEpicSurfaceVisibility(EPIC_ID, EPIC_ID, false);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });
    expect(isEpicParked(EPIC_ID)).toBe(true);
    const afterParkCount = requestCount.value;

    // Several 15s cadences' worth of time - a poll still running would have
    // issued more requests by now.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(requestCount.value).toBe(afterParkCount);
  });
});
