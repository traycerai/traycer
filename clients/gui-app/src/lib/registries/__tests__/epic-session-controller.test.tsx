/**
 * Oracle tests for the tab-owned session controller
 * (`lib/registries/epic-session-controller.ts`): a session can exist with no
 * `EpicSessionProvider` mounted at all, driven purely by tab membership and
 * demand (a surface, or unobserved metadata).
 *
 * Most of these tests drive the controller directly - `syncOpenTabs` (via the
 * canvas store + `__syncEpicParkingOpenTabsForTests()`), `attachSurface`,
 * `retry` - and read back `readEntryStatusForTests` / `readTabSnapshot` /
 * the registry, with NO React involved. One test mounts `TestEpicSessionTab`
 * to check the same entry through the public provider surface.
 */
import { use, useEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import * as Y from "yjs";
import type {
  RendererBodyCutEvent,
  RendererBodyCutRef,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import {
  openReleaseRig,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  asShown,
  bodyWrittenInApp,
  HOST_COPY_SHAPES,
  hostWrittenBodyDoc,
  PLAIN_TABLE,
  RESIZED_TABLE,
  shownBody,
  type HostCopyShape,
} from "@/stores/epics/open-epic/test-support/host-copy-after-stop";
import { QueryClient } from "@tanstack/react-query";
import { ArtifactStreamClient } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type { EpicStatusStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type {
  EpicStateSnapshotFrame,
  EpicStateStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import { epicStatusSubscribeServerFrameSchemaV12 } from "@traycer/protocol/host/epic/status-subscribe";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { EpicRuntimeStreamFactories } from "@/stores/epics/open-epic/runtime/worker/epic-runtime-composition";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type {
  ListTasksResponse,
  TaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  type BodyTarget,
  CALL_RESPONSE_PARSERS,
  RUNTIME_BRIDGE_PROTOCOL_VERSION,
  isMainToWorkerFrame,
  isWorkerToMainFrame,
  type RuntimeWorkerCallRequest,
  type RuntimeWorkerCallResponse,
  type WorkerToMainEvent,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";

import {
  getEpicSessionController,
  __resetEpicSessionControllerForTests,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import * as epicSessionHandleFactory from "@/lib/registries/epic-session-handle-factory";
import { observeArtifactBodyEditorMount } from "@/lib/registries/epic-session-body-carry";
import {
  registerRecordingBodyEditorHandoff,
  type RecordingBodyEditorHandoff,
} from "@/lib/registries/test-support/recording-body-editor-handoff";
import { appLogger } from "@/lib/logger";
import {
  __getOpenEpicRegistryForTests,
  disposeAllOpenEpicSessions,
  EpicSessionContext,
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { WsStreamClient } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  completeHandshake,
  makeStubSocketFactory,
  makeStubSocketStreamClientAtEndpoint,
  subscribeFrame,
  type StubStreamWebSocket,
} from "@traycer-clients/shared/host-transport/__testing__/stub-stream-socket";
import { resetStreamMethodSupportMemo } from "@traycer-clients/shared/host-transport/stream-method-support-registry";
import * as hostStreamBuilder from "@/hooks/host/use-host-stream-client-for";
import { openDurableStreamTransport } from "@/lib/host/durable-stream-transport";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  mockLocalHostEntry,
  mockRemoteHostEntry,
} from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { EFFECTIVE_HOST_POST_SESSION_CEILING_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  createInProcessEpicRuntimeWorker,
  createProxiedInProcessEpicRuntimeWorker,
} from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import type {
  BodyEditorBinding,
  BodyEditorHandoff,
  OpenEpicBodyCarryPin,
  OpenEpicStoreHandle,
  PreparedBodyEditorInstall,
} from "@/stores/epics/open-epic/store";
import { EpicSessionEndedError } from "@/stores/epics/open-epic/store";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type {
  OpenEpicSessionRegistry,
  OpenEpicSessionRegistryOptions,
  PoolReplacementWriteDisposition,
} from "@/stores/epics/open-epic/session-registry";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { commitSidebarReparentDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { EpicWriteCommandsDialog } from "@/components/epic-canvas/panels/epic-write-commands-dialog";
import { adoptPoolReplacementWrites } from "@/lib/registries/pool-replacement-write-disposition";
import { UNARY_CAPABILITY_IDEMPOTENCY_KEY } from "@traycer/protocol/framework/ws-protocol";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { poolHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import * as hostWriteNotice from "@/lib/host/host-write-notice";
import {
  ExpiredEpicWriteOutcomeError,
  PoolReplacementAbandonedWriteError,
} from "@/lib/local-epic-write-outcome";
import { writeFieldKeyForIntent } from "@/stores/epics/open-epic/write-field-key";
import {
  useEpicArtifactFragment,
  useEpicSyncPillState,
  useHeldEpicArtifactBody,
} from "@/lib/epic-selectors";
import {
  fakeDurableStreamTransports,
  resetFakeDurableStreamTransports,
} from "@/lib/host/test-support/fake-durable-stream-transport";
import type { InProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { installRealPoolEndpointEnvironment } from "@/lib/registries/test-support/real-pool-endpoint-environment";

import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
  closeTestEpicTab,
  notifyTestSelectionSubscribers,
  setTestEffectiveHost,
  installTestLaneEpicSessions,
  serveTestLaneEpicTask,
  type TestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const { poolReplacementDisposition } = vi.hoisted(() => ({
  poolReplacementDisposition: {
    current: null as PoolReplacementWriteDisposition | null,
  },
}));

type PoolReplacementContext = Parameters<PoolReplacementWriteDisposition>[0];

vi.mock("@/stores/epics/open-epic/session-registry", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/epics/open-epic/session-registry")
    >();
  class TestDispositionSessionRegistry extends actual.OpenEpicSessionRegistry {
    constructor(options: OpenEpicSessionRegistryOptions) {
      super({
        ...options,
        onPoolReplacementWrites: (replacement) =>
          poolReplacementDisposition.current?.(replacement) ??
          options.onPoolReplacementWrites?.(replacement) ??
          new Map(),
      });
    }
  }
  return {
    ...actual,
    OpenEpicSessionRegistry: TestDispositionSessionRegistry,
  };
});
import {
  assertPoolTaskLanes,
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  FakePoolEndpoint,
  installPoolTaskTransportSpy,
  poolOpenLineage,
  realPoolMessengerStack,
  poolStateLaneSnapshot as stateLaneSnapshot,
  poolStatusLaneSnapshot as statusLaneSnapshot,
  wireFatal,
  PUBLICATION_REPLACEMENT_WIRE_INPUTS,
  sendPoolTaskSnapshots,
  type CapturedPoolBodyLane,
  type CapturedPoolTaskSession,
  type PoolTaskTransportSpy,
  type PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import {
  __resetEpicParkingForTests,
  isEpicParked,
} from "@/lib/epics/epic-parking";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import { TITLE_GENERATION_PENDING_TIMEOUT_MS } from "@/stores/epics/canvas/canvas-title-timers";
import {
  SESSION_REBUILD_INITIAL_BACKOFF_MS,
  SESSION_REBUILD_MAX_BACKOFF_MS,
} from "@/lib/host/session-rebuild-backoff";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityPlaneAnsweringForTests,
} from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import {
  artifactSubscribeServerFrameSchemaV12,
  artifactSubscribeServerFrameSchemaV13,
  artifactSubscribeServerFrameSchemaV14,
  artifactSubscribeClientFrameSchemaV17,
  artifactSubscribeServerFrameSchemaV15,
  artifactSubscribeServerFrameSchemaV17,
  type ArtifactSeedCoverage,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import {
  setDesktopEpicOwnershipBridge,
  setOwnershipAdmission,
} from "@/lib/windows/desktop-epic-ownership";
import {
  clearDesktopTabsPersistence,
  observeDesktopLandingRoute,
} from "@/stores/tabs/desktop-tabs-persistence";
import type {
  DesktopOwnershipClaimResult,
  DesktopOwnershipEntry,
  DesktopOwnershipReleaseResult,
  DesktopPerWindowStatePatch,
  DesktopWindowsBridge,
} from "@/lib/windows/types";
import {
  clearSessionCreatedEpics,
  markEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import {
  LIST_CLOUD_TASKS_REQUEST,
  cloudEpicTasksQueryKey,
} from "@/lib/cloud-epic-tasks-query";
import { updateEpicTitleInCloudTaskCaches } from "@/lib/cloud-epic-tasks-query/cache";
import { cloudQueryKeys } from "@/lib/query-keys";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";

// ── Mocks needed only by the React mount test ───────────────────────────────
// `TestEpicSessionTab` renders the real `<EpicSessionProvider>`, which reads
// `useNavigate()` and (through `useHostClientForHostId`) `useHostClient()` /
// `useHostBinding()` - all of which throw outside their real providers. Every
// OTHER test in this file drives the controller directly and never mounts
// anything, so these mocks are inert for them.
const authServiceStub = vi.hoisted(() => ({
  revalidateCurrentContext: vi.fn(() =>
    Promise.resolve({ kind: "valid" as const }),
  ),
}));
const navigateMock = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => authServiceStub,
}));

const redialRemoteSessionsFor = vi.hoisted(() => vi.fn());
vi.mock(
  "@traycer-clients/shared/host-transport/remote/active-remote-sessions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/active-remote-sessions")
    >()),
    redialRemoteSessionsFor,
  }),
);

const remoteReadiness = vi.hoisted(() => ({
  override: null as {
    ready: boolean;
    listeners: Set<() => void>;
  } | null,
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote")
      >();
    return {
      ...original,
      hasReadyRemoteSession: (hostId: string): boolean =>
        remoteReadiness.override === null
          ? original.hasReadyRemoteSession(hostId)
          : remoteReadiness.override.ready,
      subscribeRemoteSessionReadiness: (listener: () => void): (() => void) => {
        const override = remoteReadiness.override;
        if (override === null) {
          return original.subscribeRemoteSessionReadiness(listener);
        }
        override.listeners.add(listener);
        return () => {
          override.listeners.delete(listener);
        };
      },
    };
  },
);

function resetCanvasStore(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
}

function resetAuth(
  status: "signed-out" | "signed-in",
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
  useAuthStore.setState({ status, profile: null, contextMetadata: null });
}

interface TestHostClientOptions {
  readonly hostId: string;
  readonly taskCalls: string[];
  readonly writeCalls: string[] | undefined;
  readonly writeHandlers: MockHandlerMap<HostRpcRegistry> | undefined;
  readonly writeRequestEvidence?: MockHostMessenger<HostRpcRegistry>["calls"][number][];
}

type TestWriteRequestEvidence =
  MockHostMessenger<HostRpcRegistry>["calls"][number];

const successfulPoolWriteHandlers: MockHandlerMap<HostRpcRegistry> = {
  "epic.updateTitle": () => ({ updated: true }),
  "epic.renameArtifact": () => ({ updated: true }),
  "epic.updateArtifactStatus": () => ({ updated: true }),
  "epic.reparentArtifact": () => ({ updated: true }),
  "epic.deleteArtifact": () => ({ deleted: true }),
};

function safeRequeueTitleWriteHandlers(
  onRequest: () => void,
): MockHandlerMap<HostRpcRegistry> {
  return {
    ...successfulPoolWriteHandlers,
    "epic.updateTitle": () => {
      onRequest();
      const refusal = new HostRpcError({
        code: "E_IDEMPOTENCY_CACHE_SATURATED",
        message: "Synthetic safe requeue",
        requestId: "synthetic-write-request",
        method: "epic.updateTitle",
        fatalDetails: null,
      });
      markTargetAnswer(refusal);
      throw refusal;
    },
  };
}

function createTestHostClient(
  options: TestHostClientOptions,
): HostClient<HostRpcRegistry> {
  const { hostId, taskCalls, writeCalls, writeHandlers } = options;
  const hostEntry = { ...mockLocalHostEntry, hostId };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `request-${hostId}`,
    handlers: {
      ...writeHandlers,
      "epic.listTasks": () => {
        taskCalls.push(hostId);
        return { tasks: [], hasMore: false };
      },
    },
  });
  messenger.subscribe((event) => {
    if (event.kind === "request" && event.method !== "epic.listTasks") {
      if (writeCalls !== undefined) {
        writeCalls.push(event.method);
      }
      const request = messenger.calls.at(-1);
      if (request !== undefined) options.writeRequestEvidence?.push(request);
    }
  });
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (candidateHostId) =>
      candidateHostId === hostId ? hostEntry : null,
  });
  client.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test",
      identity: {
        userId: "synthetic-user",
        username: "synthetic-user",
        providerHandle: null,
      },
    }),
  );
  followSignedInRequestContext(client);
  return client.createRequester(hostEntry);
}

/**
 * The host speaks as the signed-in account, as the app's runtime sets it.
 * Signed out it keeps the fixture's default account, which owns no queue.
 */
function followSignedInRequestContext(
  client: HostClient<HostRpcRegistry>,
): void {
  let applied: string | null = null;
  const apply = (): void => {
    const userId = useAuthStore.getState().profile?.userId ?? null;
    if (userId === applied) return;
    applied = userId;
    client.setRequestContext(
      createRequestContextFixture({
        ...(userId === null
          ? {}
          : { identity: { userId, username: userId, providerHandle: null } }),
        origin: "renderer",
        bearerToken: "test",
      }),
    );
  };
  apply();
  onTestFinished(useAuthStore.subscribe(apply));
}

function unauthorizedEpicClose(doorReason: string | null): StreamCloseReason {
  return {
    kind: "fatalError",
    signInVerdict: null,
    details: {
      code: "UNAUTHORIZED",
      reason: "test host refusal",
      incompatibleMethods: null,
      upgradeGuidance: null,
      ...(doorReason === null ? {} : { doorReason }),
    },
  };
}

function expectPoolReplacementResult(options: {
  readonly handle: OpenEpicStoreHandle;
  readonly intent: EpicWriteCommandIntent;
  readonly tabId: string;
  readonly commandId: string;
  readonly dispatch: "not-sent" | "sent-or-possibly-sent";
}): void {
  const { handle, intent, tabId, commandId, dispatch } = options;
  const fieldKey = writeFieldKeyForIntent(intent);
  if (fieldKey !== null) {
    expect(
      handle.store.getState().occupiedWriteFields[fieldKey],
    ).toBeUndefined();
  }
  switch (intent.kind) {
    case "update-epic-title":
      expect(useEpicCanvasStore.getState().tabsById[tabId]?.name).toBe(
        "Synthetic task title",
      );
      break;
    case "rename-artifact":
      expect(
        handle.store.getState().tree.nodeById[intent.artifactId]?.title,
      ).toBe("Synthetic artifact");
      break;
    case "update-artifact-status":
      expect(
        handle.store.getState().tree.nodeById[intent.artifactId]?.status,
      ).toBe(0);
      break;
    case "reparent-artifact":
      expect(
        handle.store.getState().tree.nodeById[intent.artifactId]?.parentId,
      ).toBeNull();
      break;
    case "delete-artifact":
      expect(
        handle.store.getState().tree.nodeById[intent.artifactId],
      ).toBeDefined();
      break;
  }
  expect(handle.store.getState().poolReplacementReparentFailures).toEqual(
    intent.kind === "reparent-artifact" && dispatch === "not-sent"
      ? [{ state: "abandoned", commandId, intent }]
      : [],
  );
  expect(
    handle.store
      .getState()
      .writeCommands.some((command) => command.commandId === commandId),
  ).toBe(false);
}

function poolWriteEchoDelta(
  authorityEpoch: string,
  intent: EpicWriteCommandIntent,
  sequence: number,
) {
  let epicMeta: unknown = null;
  const artifactUpserts: unknown[] = [];
  const artifactTombstones: unknown[] = [];
  switch (intent.kind) {
    case "update-epic-title":
      epicMeta = {
        revision: 2,
        meta: { title: intent.title, updatedAt: intent.updatedAt },
      };
      break;
    case "rename-artifact":
      artifactUpserts.push({
        kind: "spec",
        id: intent.artifactId,
        folderName: `${intent.artifactId}-folder`,
        title: intent.title,
        createdAt: 1000,
        updatedAt: 2000,
        createdManually: true,
        parentId: null,
        revision: 2,
      });
      break;
    case "update-artifact-status":
      artifactUpserts.push({
        kind: "ticket",
        id: intent.artifactId,
        folderName: `${intent.artifactId}-folder`,
        title: "Synthetic ticket",
        assignee: "",
        status: intent.status,
        createdAt: 1000,
        updatedAt: 2000,
        createdManually: true,
        parentId: null,
        revision: 2,
      });
      break;
    case "reparent-artifact":
      artifactUpserts.push({
        kind: "spec",
        id: intent.artifactId,
        folderName: `${intent.artifactId}-folder`,
        title: "Synthetic artifact",
        createdAt: 1000,
        updatedAt: 2000,
        createdManually: true,
        parentId: intent.parentId,
        revision: 2,
      });
      break;
    case "delete-artifact":
      artifactTombstones.push({
        kind: "spec",
        id: intent.artifactId,
        title: "Synthetic artifact",
        deletedAt: "2026-11-28T00:00:00.000Z",
        revision: 2,
      });
      break;
  }
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "delta",
    hasBinaryPayload: false,
    authorityEpoch,
    seq: sequence,
    artifactUpserts,
    artifactTombstones,
    commentThreadUpserts: [],
    commentThreadRemovals: [],
    epicMeta,
  });
  if (frame.kind !== "delta") throw new Error("expected a write echo delta");
  return frame;
}

function poolWritePrefixEchoDelta(authorityEpoch: string) {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "delta",
    hasBinaryPayload: false,
    authorityEpoch,
    seq: 1,
    artifactUpserts: [
      {
        kind: "ticket",
        id: "synthetic-ticket",
        folderName: "synthetic-ticket-folder",
        title: "Synthetic carried rename",
        assignee: "",
        status: 2,
        createdAt: 1000,
        updatedAt: 2000,
        createdManually: true,
        parentId: null,
        revision: 2,
      },
    ],
    artifactTombstones: [],
    commentThreadUpserts: [],
    commentThreadRemovals: [],
    epicMeta: {
      revision: 2,
      meta: { title: "Synthetic abandoned title", updatedAt: 2000 },
    },
  });
  if (frame.kind !== "delta") {
    throw new Error("expected a carried-prefix records delta");
  }
  return frame;
}

async function expectAdoptedWriteCommitted(options: {
  readonly handle: OpenEpicStoreHandle;
  readonly intent: EpicWriteCommandIntent;
  readonly commandId: string;
  readonly state: EpicStateStreamCallbacks;
  readonly authorityEpoch: string;
  readonly sequence: number;
}): Promise<void> {
  const { handle, intent, commandId, state, authorityEpoch, sequence } =
    options;
  const fieldKey = writeFieldKeyForIntent(intent);
  if (fieldKey !== null) {
    expect(handle.store.getState().occupiedWriteFields[fieldKey]).toBeDefined();
  }
  expect(
    handle.store
      .getState()
      .pendingPoolReplacementAdoptions()
      .some(({ command }) => command.commandId === commandId),
  ).toBe(false);
  expect(
    handle.store
      .getState()
      .writeCommands.find((command) => command.commandId === commandId),
  ).toMatchObject({ commandId, intent, state: "committed" });
  expect(handle.store.getState().poolReplacementReparentFailures).toEqual([]);
  act(() =>
    state.onDelta(poolWriteEchoDelta(authorityEpoch, intent, sequence)),
  );
  if (fieldKey !== null) {
    await waitFor(() => {
      expect(
        handle.store.getState().occupiedWriteFields[fieldKey],
      ).toBeUndefined();
    });
  }
}

function writeMethodForIntent(intent: EpicWriteCommandIntent): string {
  switch (intent.kind) {
    case "update-epic-title":
      return "epic.updateTitle";
    case "rename-artifact":
      return "epic.renameArtifact";
    case "update-artifact-status":
      return "epic.updateArtifactStatus";
    case "reparent-artifact":
      return "epic.reparentArtifact";
    case "delete-artifact":
      return "epic.deleteArtifact";
  }
}

function expectOriginalCommandRequest(
  evidence: readonly TestWriteRequestEvidence[],
  commandId: string,
  intent: EpicWriteCommandIntent,
): void {
  expect(
    evidence.map(({ method, idempotencyKey }) => ({ method, idempotencyKey })),
  ).toEqual([
    { method: writeMethodForIntent(intent), idempotencyKey: commandId },
  ]);
}

type ObservedWriteOutcome =
  | { readonly kind: "resolved" }
  | { readonly kind: "rejected"; readonly cause: unknown };

function observeWriteOutcome(
  handle: OpenEpicStoreHandle,
  commandId: string,
): Promise<ObservedWriteOutcome> {
  return handle.store
    .getState()
    .waitForWriteCommand(commandId)
    .then(
      () => ({ kind: "resolved" as const }),
      (cause: unknown) => ({ kind: "rejected" as const, cause }),
    );
}

type EpicTitleWriteIntent = Extract<
  EpicWriteCommandIntent,
  { readonly kind: "update-epic-title" }
>;

function assertAdoptedTitleKeepsItsBusyReservation(options: {
  readonly successor: OpenEpicStoreHandle;
  readonly competingTitle: EpicTitleWriteIntent;
}): void {
  const { successor, competingTitle } = options;
  const fieldKey = writeFieldKeyForIntent(competingTitle);
  if (fieldKey === null) throw new Error("title writes reserve a busy key");
  expect(
    successor.store.getState().occupiedWriteFields[fieldKey],
  ).toBeDefined();
  expect(successor.store.getState().submitWriteCommand(competingTitle)).toBe(
    "busy",
  );
}

function expectUnsentTitleReplacement(options: {
  readonly replacement: PoolReplacementContext;
  readonly outgoing: OpenEpicStoreHandle;
  readonly commandId: string;
}): void {
  const { replacement, outgoing, commandId } = options;
  expect(replacement.outgoing).toBe(outgoing);
  expect(replacement.successor.epicId).toBe(outgoing.epicId);
  expect(replacement.writes).toHaveLength(1);
  expect(replacement.writes[0]).toMatchObject({
    command: {
      commandId,
      intent: { kind: "update-epic-title" },
    },
    dispatch: "not-sent",
    baseline: { kind: "update-epic-title", title: "Synthetic task title" },
  });
}

interface AdoptionPrepareReplyGate {
  readonly waitUntilHeld: () => Promise<void>;
  readonly release: () => void;
}

interface BodyCarryAdmissionGateEvidence {
  readonly admission: BodyCarryAdmission;
  readonly docGuid: string;
  readonly generation: number;
  readonly update: Uint8Array | null;
  readonly binding?: string;
  readonly target?: unknown;
  readonly attemptId?: string;
  readonly reply?: { readonly covered: boolean; readonly admitted?: true };
}

interface BodyMaterializeGateEvidence {
  readonly docGuid: string | null;
  readonly workerOwesBodyWork?: true;
}

type BodyLifecycleCallKind =
  | "body/materialize"
  | "body/demote"
  | "body/release"
  | "body/takeover-seed";

type BodyMaterializeReply = RuntimeWorkerCallResponse<"body/materialize">;

interface BodyLifecycleGateEvidence {
  readonly callId: number;
  readonly kind: BodyLifecycleCallKind;
  readonly request: unknown;
  readonly reply?: BodyMaterializeReply;
}

interface BodyLifecycleGateRule {
  readonly point: "request" | "reply";
  readonly kind: BodyLifecycleCallKind;
  readonly artifactId: string | undefined;
  readonly cursor?: number | null | "release";
}

interface BodyLifecycleGate {
  readonly worker: RuntimeWorkerLike;
  readonly waitUntilHeld: (index: number) => Promise<BodyLifecycleGateEvidence>;
  readonly release: (index: number) => void;
  readonly observedCalls: () => readonly BodyLifecycleGateEvidence[];
}

function isBodyLifecycleCallKind(
  value: string,
): value is BodyLifecycleCallKind {
  return (
    value === "body/materialize" ||
    value === "body/demote" ||
    value === "body/release" ||
    value === "body/takeover-seed"
  );
}

function bodyLifecycleArtifactId(request: unknown): string | undefined {
  if (typeof request !== "object" || request === null) return undefined;
  const record = request as Record<string, unknown>;
  const value = record.artifactId ?? record.docKey;
  return typeof value === "string" ? value : undefined;
}

function bodyTakeoverSeedCursor(
  request: unknown,
): number | null | "release" | undefined {
  if (typeof request !== "object" || request === null) return undefined;
  const cursor = (request as Record<string, unknown>).cursor;
  return cursor === null || typeof cursor === "number" || cursor === "release"
    ? cursor
    : undefined;
}

/**
 * Gates physical body grant/release calls by bridge callId. The worker is real:
 * materialize runs before a gated reply, and an end call is held before the
 * worker can consume that exact grant.
 */
function createBodyLifecycleGate(
  worker: RuntimeWorkerLike,
  rules: readonly BodyLifecycleGateRule[],
  observeKinds: readonly BodyLifecycleCallKind[],
): BodyLifecycleGate {
  const observedCalls: BodyLifecycleGateEvidence[] = [];
  const slots = rules.map(() => {
    let resolvePromise!: (evidence: BodyLifecycleGateEvidence) => void;
    const promise = new Promise<BodyLifecycleGateEvidence>((resolve) => {
      resolvePromise = resolve;
    });
    return {
      promise,
      resolve: resolvePromise,
      matched: false,
      evidence: null as BodyLifecycleGateEvidence | null,
      deliver: null as (() => void) | null,
    };
  });
  const replyByCallId = new Map<
    number,
    { readonly index: number; readonly evidence: BodyLifecycleGateEvidence }
  >();
  const listenerWrappers = new Map<
    (event: BridgeMessageEventLike) => void,
    (event: BridgeMessageEventLike) => void
  >();

  function findNextSlot(
    point: BodyLifecycleGateRule["point"],
    kind: BodyLifecycleCallKind,
    request: unknown,
  ): number | null {
    const artifactId = bodyLifecycleArtifactId(request);
    for (let index = 0; index < rules.length; index += 1) {
      const rule = rules.at(index);
      const slot = slots.at(index);
      assertTestFixture(rule, "expected a body lifecycle gate rule");
      assertTestFixture(slot, "expected a body lifecycle gate slot");
      if (
        !slot.matched &&
        rule.point === point &&
        rule.kind === kind &&
        (rule.artifactId === undefined || rule.artifactId === artifactId) &&
        (rule.cursor === undefined ||
          rule.cursor === bodyTakeoverSeedCursor(request))
      ) {
        slot.matched = true;
        return index;
      }
    }
    return null;
  }

  function hold(
    index: number,
    evidence: BodyLifecycleGateEvidence,
    deliver: () => void,
  ): void {
    const slot = slots.at(index);
    assertTestFixture(slot, "unknown body lifecycle gate slot");
    slot.evidence = evidence;
    slot.deliver = deliver;
    slot.resolve(evidence);
  }

  const gatedWorker: RuntimeWorkerLike = {
    postMessage(message, transfer) {
      if (isMainToWorkerFrame(message) && message.frame === "call") {
        const { call, callId } = message;
        if (isBodyLifecycleCallKind(call.kind)) {
          const evidence: BodyLifecycleGateEvidence = {
            callId,
            kind: call.kind,
            request: call.request,
          };
          const artifactId = bodyLifecycleArtifactId(call.request);
          if (
            observeKinds.includes(call.kind) ||
            rules.some(
              (rule) =>
                rule.kind === call.kind &&
                (rule.artifactId === undefined ||
                  rule.artifactId === artifactId),
            )
          ) {
            observedCalls.push(evidence);
          }
          const requestIndex = findNextSlot("request", call.kind, call.request);
          if (requestIndex !== null) {
            hold(requestIndex, evidence, () =>
              worker.postMessage(message, transfer),
            );
            return;
          }
          const replyIndex = findNextSlot("reply", call.kind, call.request);
          if (replyIndex !== null) {
            replyByCallId.set(callId, { index: replyIndex, evidence });
          }
        }
      }
      worker.postMessage(message, transfer);
    },
    addEventListener(_type, listener) {
      const wrapped = (event: BridgeMessageEventLike): void => {
        const frame = event.data;
        if (isWorkerToMainFrame(frame) && frame.frame === "result") {
          const pending = replyByCallId.get(frame.callId);
          if (pending !== undefined) {
            replyByCallId.delete(frame.callId);
            const reply =
              frame.result.outcome === "ok"
                ? CALL_RESPONSE_PARSERS["body/materialize"](frame.result.value)
                : null;
            hold(
              pending.index,
              { ...pending.evidence, ...(reply === null ? {} : { reply }) },
              () => listener(event),
            );
            return;
          }
        }
        listener(event);
      };
      listenerWrappers.set(listener, wrapped);
      worker.addEventListener("message", wrapped);
    },
    removeEventListener(_type, listener) {
      const wrapped = listenerWrappers.get(listener);
      if (wrapped === undefined) return;
      listenerWrappers.delete(listener);
      worker.removeEventListener("message", wrapped);
    },
    terminate: () => worker.terminate(),
    onWorkerFault: (listener) => worker.onWorkerFault(listener),
  };

  return {
    worker: gatedWorker,
    waitUntilHeld: (index) => {
      const slot = slots.at(index);
      assertTestFixture(slot, "unknown body lifecycle gate slot");
      return slot.promise;
    },
    release: (index) => {
      const slot = slots.at(index);
      if (slot === undefined || slot.evidence === null) {
        throw new Error("body lifecycle call is not held");
      }
      const deliver = slot.deliver;
      if (deliver === null) {
        throw new Error("body lifecycle call release is unavailable");
      }
      slot.evidence = null;
      slot.deliver = null;
      deliver();
    },
    observedCalls: () => [...observedCalls],
  };
}

interface ParkedBodyCutsCoveredEvent {
  readonly event: Extract<WorkerToMainEvent, { kind: "body/cuts-covered" }>;
  readonly deliver: () => void;
}

interface BodyCutsCoveredGate {
  readonly worker: RuntimeWorkerLike;
  readonly waitUntilHeld: () => Promise<ParkedBodyCutsCoveredEvent>;
  readonly release: () => void;
}

/** Park one exact renderer cut-retirement event while the real worker runs. */
function createBodyCutsCoveredGate(
  worker: RuntimeWorkerLike,
  artifactId: string,
): BodyCutsCoveredGate {
  const held = Promise.withResolvers<ParkedBodyCutsCoveredEvent>();
  const listenerWrappers = new Map<
    (event: BridgeMessageEventLike) => void,
    (event: BridgeMessageEventLike) => void
  >();
  const parked: { current: ParkedBodyCutsCoveredEvent | null } = {
    current: null,
  };

  const gatedWorker: RuntimeWorkerLike = {
    postMessage: worker.postMessage.bind(worker),
    addEventListener(_type, listener) {
      const wrapped = (event: BridgeMessageEventLike): void => {
        const frame = event.data;
        if (
          parked.current === null &&
          isWorkerToMainFrame(frame) &&
          frame.frame === "event" &&
          frame.event.kind === "body/cuts-covered" &&
          frame.event.docKey === artifactId
        ) {
          const value: ParkedBodyCutsCoveredEvent = {
            event: frame.event,
            deliver: () => listener(event),
          };
          parked.current = value;
          held.resolve(value);
          return;
        }
        listener(event);
      };
      listenerWrappers.set(listener, wrapped);
      worker.addEventListener("message", wrapped);
    },
    removeEventListener(_type, listener) {
      const wrapped = listenerWrappers.get(listener);
      if (wrapped === undefined) return;
      listenerWrappers.delete(listener);
      worker.removeEventListener("message", wrapped);
    },
    terminate: () => worker.terminate(),
    onWorkerFault: (listener) => worker.onWorkerFault(listener),
  };

  return {
    worker: gatedWorker,
    waitUntilHeld: () => held.promise,
    release: () => {
      const current = parked.current;
      if (current === null) return;
      parked.current = null;
      current.deliver();
    },
  };
}

function gateNextRuntimeWorkerBodyLifecycle(
  spy: PoolTaskTransportSpy,
  rules: readonly BodyLifecycleGateRule[],
  observeKinds: readonly BodyLifecycleCallKind[],
): Promise<BodyLifecycleGate> {
  const constructWorker = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(
    constructWorker,
    "expected the current runtime worker factory",
  );
  const priorWorkerCount = spy.workers.length;
  const gated = Promise.withResolvers<BodyLifecycleGate>();
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = constructWorker();
    if (spy.workers.length === priorWorkerCount + 1) {
      const gate = createBodyLifecycleGate(worker, rules, observeKinds);
      gated.resolve(gate);
      return gate.worker;
    }
    return worker;
  });
  return gated.promise;
}

interface BodyCarryAdmissionGate {
  readonly waitUntilHeld: (
    index: number,
  ) => Promise<BodyCarryAdmissionGateEvidence>;
  readonly release: (index: number) => void;
  readonly heldEvidence: (
    index: number,
  ) => BodyCarryAdmissionGateEvidence | null;
  readonly observedRequests: () => readonly BodyCarryAdmissionGateEvidence[];
  readonly observedMaterializeReplies: () => readonly BodyMaterializeGateEvidence[];
}

interface BodyCarryAdmissionRequest {
  readonly admission:
    | "prepare"
    | "commit"
    | "cancel"
    | "apply"
    | "coverage"
    | undefined;
  readonly docGuid: string;
  readonly generation: number;
  readonly update: Uint8Array | null;
  readonly binding?: string;
  readonly target?: unknown;
  readonly attemptId?: string;
}

type BodyCarryAdmission = BodyCarryAdmissionRequest["admission"];

interface BodyCarryAdmissionGateRule {
  readonly point: "request" | "reply";
  readonly admission: BodyCarryAdmission;
  readonly docGuidFilter: string | undefined;
  readonly matches?: (request: BodyCarryAdmissionRequest) => boolean;
}

function isBodyCarryAdmissionRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isBodyCarryAdmission(value: unknown): value is BodyCarryAdmission {
  return (
    value === undefined ||
    value === "prepare" ||
    value === "commit" ||
    value === "cancel" ||
    value === "apply" ||
    value === "coverage"
  );
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isBodyCarryAdmissionRequest(
  value: unknown,
): value is BodyCarryAdmissionRequest {
  if (!isBodyCarryAdmissionRecord(value)) return false;
  return (
    isBodyCarryAdmission(value.admission) &&
    typeof value.docGuid === "string" &&
    typeof value.generation === "number" &&
    (value.update === null ||
      (ArrayBuffer.isView(value.update) &&
        Object.prototype.toString.call(value.update) ===
          "[object Uint8Array]")) &&
    isOptionalString(value.binding) &&
    isOptionalString(value.attemptId)
  );
}

function parseBodyCarryAdmissionRequest(
  value: unknown,
): BodyCarryAdmissionRequest | null {
  return isBodyCarryAdmissionRequest(value) ? value : null;
}

function createBodyCarryAdmissionGate(
  worker: RuntimeWorkerLike,
  point: "request" | "reply",
  admission: BodyCarryAdmission,
  docGuidFilter: string | undefined,
): BodyCarryAdmissionGate & { readonly worker: RuntimeWorkerLike } {
  return createBodyCarryAdmissionGateSequence(worker, [
    { point, admission, docGuidFilter },
  ]);
}

function createBodyCarryAdmissionGateSequence(
  worker: RuntimeWorkerLike,
  rules: readonly BodyCarryAdmissionGateRule[],
): BodyCarryAdmissionGate & { readonly worker: RuntimeWorkerLike } {
  const observedRequests: BodyCarryAdmissionGateEvidence[] = [];
  const observedMaterializeReplies: BodyMaterializeGateEvidence[] = [];
  const materializeCallIds = new Set<number>();
  const slots = rules.map(() => {
    let resolvePromise!: (evidence: BodyCarryAdmissionGateEvidence) => void;
    const promise = new Promise<BodyCarryAdmissionGateEvidence>((resolve) => {
      resolvePromise = resolve;
    });
    return {
      promise,
      resolve: resolvePromise,
      matched: false,
      evidence: null as BodyCarryAdmissionGateEvidence | null,
      deliver: null as (() => void) | null,
    };
  });
  const callById = new Map<
    number,
    {
      readonly index: number;
      readonly evidence: BodyCarryAdmissionGateEvidence;
    }
  >();
  const listenerWrappers = new Map<
    (event: BridgeMessageEventLike) => void,
    (event: BridgeMessageEventLike) => void
  >();
  function findNextSlot(request: BodyCarryAdmissionRequest): number | null {
    for (let index = 0; index < rules.length; index += 1) {
      const rule = rules.at(index);
      const slot = slots.at(index);
      assertTestFixture(rule, "expected the body carry gate rule");
      assertTestFixture(slot, "expected the body carry gate slot");
      if (
        !slot.matched &&
        rule.admission === request.admission &&
        (rule.docGuidFilter === undefined ||
          rule.docGuidFilter === request.docGuid) &&
        (rule.matches === undefined || rule.matches(request))
      ) {
        slot.matched = true;
        return index;
      }
    }
    return null;
  }

  function hold(
    index: number,
    evidence: BodyCarryAdmissionGateEvidence,
    deliver: () => void,
  ): void {
    const slot = slots.at(index);
    assertTestFixture(slot, "unknown body carry gate slot");
    slot.evidence = evidence;
    slot.deliver = deliver;
    slot.resolve(evidence);
  }

  const gatedWorker: RuntimeWorkerLike = {
    postMessage(message, transfer) {
      if (isMainToWorkerFrame(message) && message.frame === "call") {
        const { call } = message;
        if (call.kind === "body/materialize") {
          materializeCallIds.add(message.callId);
        }
        if (call.kind === "body/accept-carry") {
          const request = parseBodyCarryAdmissionRequest(call.request);
          assertTestFixture(
            request,
            "expected a typed body carry admission request",
          );
          const evidence: BodyCarryAdmissionGateEvidence = {
            admission: request.admission,
            docGuid: request.docGuid,
            generation: request.generation,
            update: request.update,
            ...(request.binding === undefined
              ? {}
              : { binding: request.binding }),
            ...(request.target === undefined ? {} : { target: request.target }),
            ...(request.attemptId === undefined
              ? {}
              : { attemptId: request.attemptId }),
          };
          observedRequests.push(evidence);
          const index = findNextSlot(request);
          const rule = index === null ? undefined : rules.at(index);
          if (index !== null && rule !== undefined) {
            if (rule.point === "request") {
              hold(index, evidence, () =>
                worker.postMessage(message, transfer),
              );
              return;
            }
            callById.set(message.callId, { index, evidence });
          }
        }
      }
      worker.postMessage(message, transfer);
    },
    addEventListener(_type, listener) {
      const wrapped = (event: BridgeMessageEventLike): void => {
        const frame = event.data;
        if (isWorkerToMainFrame(frame) && frame.frame === "result") {
          if (materializeCallIds.delete(frame.callId)) {
            const reply =
              frame.result.outcome === "ok"
                ? CALL_RESPONSE_PARSERS["body/materialize"](frame.result.value)
                : null;
            if (reply !== null) {
              const { docGuid, workerOwesBodyWork } = reply;
              observedMaterializeReplies.push({
                docGuid,
                ...(workerOwesBodyWork === undefined
                  ? {}
                  : { workerOwesBodyWork }),
              });
            }
          }
          const pending = callById.get(frame.callId);
          callById.delete(frame.callId);
          const rule =
            pending === undefined ? undefined : rules.at(pending.index);
          if (pending !== undefined && rule?.point === "reply") {
            const reply =
              frame.result.outcome === "ok"
                ? CALL_RESPONSE_PARSERS["body/accept-carry"](frame.result.value)
                : null;
            hold(
              pending.index,
              {
                ...pending.evidence,
                ...(reply === null ? {} : { reply }),
              },
              () => listener(event),
            );
            return;
          }
        }
        listener(event);
      };
      listenerWrappers.set(listener, wrapped);
      worker.addEventListener("message", wrapped);
    },
    removeEventListener(_type, listener) {
      const wrapped = listenerWrappers.get(listener);
      if (wrapped === undefined) return;
      listenerWrappers.delete(listener);
      worker.removeEventListener("message", wrapped);
    },
    terminate: () => worker.terminate(),
    onWorkerFault: (listener) => worker.onWorkerFault(listener),
  };
  return {
    worker: gatedWorker,
    waitUntilHeld: (index) => {
      const slot = slots.at(index);
      assertTestFixture(slot, "unknown body carry gate slot");
      return slot.promise;
    },
    release: (index) => {
      const slot = slots.at(index);
      if (slot === undefined || slot.evidence === null) {
        throw new Error("body carry admission is not held");
      }
      const deliver = slot.deliver;
      if (deliver === null) {
        throw new Error("body carry admission release is unavailable");
      }
      slot.evidence = null;
      slot.deliver = null;
      deliver();
    },
    heldEvidence: (index) => slots.at(index)?.evidence ?? null,
    observedRequests: () => [...observedRequests],
    observedMaterializeReplies: () => [...observedMaterializeReplies],
  };
}

function gateNextRuntimeWorkerBodyCarryAdmission(
  spy: PoolTaskTransportSpy,
  point: "request" | "reply",
  admission: BodyCarryAdmissionRequest["admission"],
  docGuidFilter: string | undefined,
): Promise<BodyCarryAdmissionGate> {
  const constructWorker = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(
    constructWorker,
    "expected the current runtime worker factory",
  );
  const priorWorkerCount = spy.workers.length;
  const gated = Promise.withResolvers<BodyCarryAdmissionGate>();
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = constructWorker();
    if (spy.workers.length === priorWorkerCount + 1) {
      const gate = createBodyCarryAdmissionGate(
        worker,
        point,
        admission,
        docGuidFilter,
      );
      gated.resolve(gate);
      return gate.worker;
    }
    return worker;
  });
  return gated.promise;
}

function gateNextRuntimeWorkerBodyCarryAdmissionSequence(
  spy: PoolTaskTransportSpy,
  rules: readonly BodyCarryAdmissionGateRule[],
): Promise<BodyCarryAdmissionGate> {
  const constructWorker = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(
    constructWorker,
    "expected the current runtime worker factory",
  );
  const priorWorkerCount = spy.workers.length;
  const gated = Promise.withResolvers<BodyCarryAdmissionGate>();
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = constructWorker();
    if (spy.workers.length === priorWorkerCount + 1) {
      const gate = createBodyCarryAdmissionGateSequence(worker, rules);
      gated.resolve(gate);
      return gate.worker;
    }
    return worker;
  });
  return gated.promise;
}

interface HeldOrdinaryBodyUpdateCall {
  readonly request: RuntimeWorkerCallRequest<"body/update">;
  release(): void;
}

interface OrdinaryBodyUpdateCallGate {
  readonly held: Promise<HeldOrdinaryBodyUpdateCall>;
  readonly response: Promise<{
    readonly value: RuntimeWorkerCallResponse<"body/update">;
    deliver(): void;
  }>;
  hasHeldRequest(): boolean;
  hasObservedResponse(): boolean;
}

/** Post a test-only body/update unary to the real worker and parse its reply. */
async function postBodyUpdateToWorker(
  worker: RuntimeWorkerLike,
  flush: () => Promise<void>,
  request: RuntimeWorkerCallRequest<"body/update">,
  callId: number,
): Promise<RuntimeWorkerCallResponse<"body/update">> {
  const response =
    Promise.withResolvers<RuntimeWorkerCallResponse<"body/update">>();
  const listener = (event: BridgeMessageEventLike): void => {
    const frame = event.data;
    if (
      !isWorkerToMainFrame(frame) ||
      frame.frame !== "result" ||
      frame.callId !== callId
    ) {
      return;
    }
    if (frame.result.outcome !== "ok") {
      response.reject(
        new Error(`test body/update unary failed: ${frame.result.outcome}`),
      );
      return;
    }
    const value = CALL_RESPONSE_PARSERS["body/update"](frame.result.value);
    if (value === null) {
      response.reject(new Error("expected parsed test body/update response"));
      return;
    }
    response.resolve(value);
  };
  worker.addEventListener("message", listener);
  try {
    worker.postMessage(
      {
        frame: "call",
        callId,
        call: { kind: "body/update", request },
      },
      [],
    );
    await flush();
    return await response.promise;
  } finally {
    worker.removeEventListener("message", listener);
  }
}

/** Hold one real ordinary body/update at the bridge, then observe its real reply. */
function gateNextOrdinaryBodyUpdateCall(
  worker: RuntimeWorkerLike,
): OrdinaryBodyUpdateCallGate {
  const held = Promise.withResolvers<HeldOrdinaryBodyUpdateCall>();
  const response =
    Promise.withResolvers<Awaited<OrdinaryBodyUpdateCallGate["response"]>>();
  const originalPostMessage = worker.postMessage.bind(worker);
  const listenerWrappers = new Map<
    (event: BridgeMessageEventLike) => void,
    (event: BridgeMessageEventLike) => void
  >();
  const originalAddEventListener = worker.addEventListener.bind(worker);
  const originalRemoveEventListener = worker.removeEventListener.bind(worker);
  let callId: number | null = null;
  let requestHeld = false;
  let responseObserved = false;

  worker.postMessage = (message, transfer) => {
    if (
      !requestHeld &&
      isMainToWorkerFrame(message) &&
      message.frame === "call" &&
      message.call.kind === "body/update" &&
      message.call.request.completion === undefined
    ) {
      requestHeld = true;
      callId = message.callId;
      held.resolve({
        request: message.call.request,
        release: () => originalPostMessage(message, transfer),
      });
      return;
    }
    originalPostMessage(message, transfer);
  };
  worker.addEventListener = (type, listener) => {
    const wrapped = (event: BridgeMessageEventLike): void => {
      const frame = event.data;
      if (
        callId !== null &&
        isWorkerToMainFrame(frame) &&
        frame.frame === "result" &&
        frame.callId === callId
      ) {
        callId = null;
        responseObserved = true;
        if (frame.result.outcome !== "ok") {
          response.reject(
            new Error(
              `ordinary body/update call failed: ${frame.result.outcome}`,
            ),
          );
          return;
        }
        let delivered = false;
        const value = CALL_RESPONSE_PARSERS["body/update"](frame.result.value);
        assertTestFixture(value, "expected an ordinary body/update result");
        response.resolve({
          value,
          deliver: () => {
            if (delivered) return;
            delivered = true;
            listener(event);
          },
        });
        return;
      }
      listener(event);
    };
    listenerWrappers.set(listener, wrapped);
    originalAddEventListener(type, wrapped);
  };
  worker.removeEventListener = (type, listener) => {
    const wrapped = listenerWrappers.get(listener);
    if (wrapped === undefined) return;
    listenerWrappers.delete(listener);
    originalRemoveEventListener(type, wrapped);
  };
  return {
    held: held.promise,
    response: response.promise,
    hasHeldRequest: () => requestHeld,
    hasObservedResponse: () => responseObserved,
  };
}

interface OrdinaryBodyUpdateCallGateSequence {
  held(index: number): Promise<HeldOrdinaryBodyUpdateCall>;
  response(
    index: number,
  ): Promise<Awaited<OrdinaryBodyUpdateCallGate["response"]>>;
}

function gateNextOrdinaryBodyUpdateCalls(
  worker: RuntimeWorkerLike,
  count: number,
): OrdinaryBodyUpdateCallGateSequence {
  const heldSlots = Array.from({ length: count }, () =>
    Promise.withResolvers<HeldOrdinaryBodyUpdateCall>(),
  );
  const responseSlots = Array.from({ length: count }, () =>
    Promise.withResolvers<Awaited<OrdinaryBodyUpdateCallGate["response"]>>(),
  );
  const callsById = new Map<number, number>();
  const listenerWrappers = new Map<
    (event: BridgeMessageEventLike) => void,
    (event: BridgeMessageEventLike) => void
  >();
  const originalPostMessage = worker.postMessage.bind(worker);
  const originalAddEventListener = worker.addEventListener.bind(worker);
  const originalRemoveEventListener = worker.removeEventListener.bind(worker);
  let nextSlot = 0;

  worker.postMessage = (message, transfer) => {
    if (
      nextSlot < count &&
      isMainToWorkerFrame(message) &&
      message.frame === "call" &&
      message.call.kind === "body/update" &&
      message.call.request.completion === undefined
    ) {
      const index = nextSlot;
      nextSlot += 1;
      callsById.set(message.callId, index);
      heldSlots[index]?.resolve({
        request: message.call.request,
        release: () => originalPostMessage(message, transfer),
      });
      return;
    }
    originalPostMessage(message, transfer);
  };
  worker.addEventListener = (type, listener) => {
    const wrapped = (event: BridgeMessageEventLike): void => {
      const frame = event.data;
      if (isWorkerToMainFrame(frame) && frame.frame === "result") {
        const index = callsById.get(frame.callId);
        if (index !== undefined) {
          callsById.delete(frame.callId);
          const response = responseSlots[index];
          assertTestFixture(response, "expected a body update response slot");
          if (frame.result.outcome !== "ok") {
            response.reject(
              new Error("ordinary body/update failed: " + frame.result.outcome),
            );
            return;
          }
          const value = CALL_RESPONSE_PARSERS["body/update"](
            frame.result.value,
          );
          assertTestFixture(value, "expected an ordinary body/update result");
          let delivered = false;
          response.resolve({
            value,
            deliver: () => {
              if (delivered) return;
              delivered = true;
              listener(event);
            },
          });
          return;
        }
      }
      listener(event);
    };
    listenerWrappers.set(listener, wrapped);
    originalAddEventListener(type, wrapped);
  };
  worker.removeEventListener = (type, listener) => {
    const wrapped = listenerWrappers.get(listener);
    if (wrapped === undefined) return;
    listenerWrappers.delete(listener);
    originalRemoveEventListener(type, wrapped);
  };
  return {
    held: (index) => {
      const slot = heldSlots.at(index);
      assertTestFixture(slot, "unknown body update gate slot");
      return slot.promise;
    },
    response: (index) => {
      const slot = responseSlots.at(index);
      assertTestFixture(slot, "unknown body update response slot");
      return slot.promise;
    },
  };
}

function createAdoptionPrepareReplyGate(
  worker: RuntimeWorkerLike,
): AdoptionPrepareReplyGate & { readonly worker: RuntimeWorkerLike } {
  const callById = new Map<
    number,
    { readonly kind: string; readonly phase: string }
  >();
  const deferredHeld = Promise.withResolvers<void>();
  const listenerWrappers = new Map<
    (event: BridgeMessageEventLike) => void,
    (event: BridgeMessageEventLike) => void
  >();
  let deliverHeld: (() => void) | null = null;
  const gatedWorker: RuntimeWorkerLike = {
    postMessage(message, transfer) {
      if (isMainToWorkerFrame(message) && message.frame === "call") {
        const { call } = message;
        if (call.kind === "command/adopt-replacement") {
          callById.set(message.callId, {
            kind: call.kind,
            phase: call.request.phase,
          });
        }
      }
      worker.postMessage(message, transfer);
    },
    addEventListener(_type, listener) {
      const wrapped = (event: BridgeMessageEventLike): void => {
        const frame = event.data;
        if (isWorkerToMainFrame(frame) && frame.frame === "result") {
          const call = callById.get(frame.callId);
          callById.delete(frame.callId);
          if (
            call?.kind === "command/adopt-replacement" &&
            call.phase === "prepare"
          ) {
            deliverHeld = () => listener(event);
            deferredHeld.resolve();
            return;
          }
        }
        listener(event);
      };
      listenerWrappers.set(listener, wrapped);
      worker.addEventListener("message", wrapped);
    },
    removeEventListener(_type, listener) {
      const wrapped = listenerWrappers.get(listener);
      if (wrapped === undefined) return;
      listenerWrappers.delete(listener);
      worker.removeEventListener("message", wrapped);
    },
    terminate: () => worker.terminate(),
    onWorkerFault: (listener) => worker.onWorkerFault(listener),
  };
  return {
    worker: gatedWorker,
    waitUntilHeld: () => deferredHeld.promise,
    release: () => {
      const deliver = deliverHeld;
      if (deliver === null) throw new Error("prepare reply is not held");
      deliverHeld = null;
      deliver();
    },
  };
}

function gateNextRuntimeWorkerPrepareReply(
  spy: PoolTaskTransportSpy,
): Promise<AdoptionPrepareReplyGate> {
  const constructWorker = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(
    constructWorker,
    "expected the current runtime worker factory",
  );
  const priorWorkerCount = spy.workers.length;
  const gated = Promise.withResolvers<AdoptionPrepareReplyGate>();
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = constructWorker();
    if (spy.workers.length === priorWorkerCount + 1) {
      const gate = createAdoptionPrepareReplyGate(worker);
      gated.resolve(gate);
      return gate.worker;
    }
    return worker;
  });
  return gated.promise;
}

interface DirtyComputerBodyRigOptions {
  readonly epicId: string;
  readonly tabId: string;
  readonly artifactId: string;
  readonly sourceEpoch: string;
  readonly sourceGuid: string;
  readonly sourceClientId: number;
  readonly sourceEdit?: string | null;
  readonly sourceTextRuns?: readonly string[];
  /** What the published body holds beside its text; plain words by default. */
  readonly sourceBody?: PublishedBody;
  /** The published body itself; replaces `sourceBody`. */
  readonly sourceSeed?: (artifactId: string, clientId: number) => Y.Doc;
  readonly additionalArtifacts?: readonly {
    readonly artifactId: string;
    readonly kind: "spec" | "ticket";
    readonly title: string;
  }[];
  readonly mountedSourceHold?: boolean;
  readonly recordMountedSourceEditor?: boolean;
  readonly wrapSourceWorker?: (worker: RuntimeWorkerLike) => RuntimeWorkerLike;
}

interface DirtyComputerBodyRig {
  readonly epicId: string;
  readonly artifactId: string;
  readonly additionalArtifacts: DirtyComputerBodyRigOptions["additionalArtifacts"];
  readonly registry: OpenEpicSessionRegistry;
  readonly spy: PoolTaskTransportSpy;
  readonly sourceHandle: OpenEpicStoreHandle;
  readonly sourceLane: CapturedPoolBodyLane;
  readonly releaseSourceBody?: () => void;
}

interface CleanMountedComputerBodyRig extends DirtyComputerBodyRig {
  readonly sourceFragment: Y.XmlFragment;
}

function waitForRegistryState(
  registry: OpenEpicSessionRegistry,
  predicate: () => boolean,
): Promise<void> {
  if (predicate()) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    unsubscribe = registry.subscribe(() => {
      if (!predicate()) return;
      unsubscribe();
      resolve();
    });
  });
}

function waitForStoreState(
  handle: OpenEpicStoreHandle,
  predicate: () => boolean,
): Promise<void> {
  if (predicate()) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe = (): void => undefined;
    unsubscribe = handle.store.subscribe(() => {
      if (!predicate()) return;
      unsubscribe();
      resolve();
    });
  });
}

async function waitForWorkerOutcome<T>(
  outcome: Promise<T>,
  worker: InProcessEpicRuntimeWorker,
): Promise<T> {
  const workerCompletion = worker.flush();
  if (vi.isFakeTimers())
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  await Promise.all([outcome, workerCompletion]);
  return outcome;
}

async function openCleanMountedComputerBodyRig(
  options: DirtyComputerBodyRigOptions & { readonly threadId: string },
): Promise<CleanMountedComputerBodyRig> {
  const { epicId, tabId, artifactId, sourceEpoch, sourceGuid, sourceClientId } =
    options;
  resetAuth("signed-in", "synthetic-user");
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  setTestEffectiveHost("host-a", true);
  openTestEpicTab(tabId, epicId, "Body carry race successor");
  controller.attachSurface(epicId, tabId);
  const sourceSession = await spy.waitForSession(0);
  assertPoolTaskLanes(sourceSession, "expected source task lanes");
  act(() => {
    sourceSession.status.onConnectionStatus("open", null, null, null);
    sourceSession.state.onConnectionStatus("open", null, null, null);
    sourceSession.status.onSnapshot(statusLaneSnapshot(sourceEpoch), true);
    sourceSession.state.onSnapshot(
      poolStateSnapshotWithArtifact({
        authorityEpoch: sourceEpoch,
        title: "Body carry race successor",
        artifactId,
        artifactKind: undefined,
        includeParent: undefined,
      }),
    );
  });
  await waitForRegistryState(registry, () => registry.peek(epicId) !== null);
  const sourceHandle = registry.peek(epicId);
  assertTestFixture(sourceHandle, "expected the source handle");
  const releaseSourceBody = sourceHandle.store
    .getState()
    .acquireArtifactBodyLease(artifactId);
  const unmountSourceBody = sourceHandle.observeMountedBody?.(
    artifactId,
    "spec",
  );
  assertTestFixture(unmountSourceBody, "expected the mounted source body");
  onTestFinished(() => {
    unmountSourceBody();
    releaseSourceBody();
  });
  const sourceLane = await spy.waitForBodyLane(0, artifactId, undefined);
  const sourceSeed = paragraphBodyDoc(
    artifactId,
    "published words",
    sourceClientId,
  );
  onTestFinished(() => sourceSeed.destroy());
  firstArtifactParagraphText(
    sourceSeed.getXmlFragment(artifactBodyFragmentName(artifactId)),
  ).format(0, 9, {
    threadAnchor: { threadId: options.threadId },
  });
  const sourceWorker = spy.workers.at(0);
  assertTestFixture(sourceWorker, "expected the source worker");
  act(() =>
    deliverArtifactDoc(sourceLane, sourceEpoch, sourceGuid, sourceSeed),
  );
  await waitForWorkerOutcome(
    waitForStoreState(
      sourceHandle,
      () =>
        sourceHandle.store
          .getState()
          .getArtifactBodyAvailability(artifactId) === "ready",
    ),
    sourceWorker,
  );
  expect(
    sourceHandle.store.getState().artifactRooms.docGuidByArtifactId?.[
      artifactId
    ],
  ).toBe(sourceGuid);
  const sourceFragment = sourceHandle.store
    .getState()
    .getArtifactFragment(artifactId);
  assertTestFixture(sourceFragment, "expected the mounted source fragment");
  if (options.recordMountedSourceEditor !== false) {
    const sourceHandoff = registerRecordingBodyEditorHandoff(
      sourceHandle,
      artifactId,
      () => true,
    );
    onTestFinished(() => sourceHandoff.unregister());
  }
  expect(sourceLane.updates).toHaveLength(0);
  expect(firstArtifactParagraphText(sourceFragment).toDelta()).toEqual([
    {
      insert: "published",
      attributes: { threadAnchor: { threadId: options.threadId } },
    },
    { insert: " words" },
  ]);
  expect(registry.hasUnsyncedEdits(epicId)).toBe(false);
  return {
    epicId,
    artifactId,
    additionalArtifacts: options.additionalArtifacts,
    registry,
    spy,
    sourceHandle,
    sourceLane,
    sourceFragment,
  };
}

async function openDirtyComputerBodyRig(
  options: DirtyComputerBodyRigOptions,
): Promise<DirtyComputerBodyRig> {
  return openDirtyComputerBodyRigWithMode(options, false);
}

async function openDirtyComputerBodyRigSignalDriven(
  options: DirtyComputerBodyRigOptions,
): Promise<DirtyComputerBodyRig> {
  return openDirtyComputerBodyRigWithMode(options, true);
}

function dirtyComputerSourceSeed(
  options: DirtyComputerBodyRigOptions,
  artifactId: string,
  sourceClientId: number,
): Y.Doc {
  if (options.sourceSeed !== undefined)
    return options.sourceSeed(artifactId, sourceClientId);
  if (options.sourceTextRuns !== undefined)
    return paragraphBodyDocWithTextRuns(
      artifactId,
      options.sourceTextRuns,
      sourceClientId,
    );
  return publishedBodyDoc(
    artifactId,
    sourceClientId,
    options.sourceBody ?? "plain",
  );
}

function configureDirtyComputerSourceWorker(
  options: DirtyComputerBodyRigOptions,
  spy: PoolTaskTransportSpy,
): void {
  if (options.wrapSourceWorker === undefined) return;
  const constructWorker = getEpicRuntimeWorkerFactoryOverride();
  assertTestFixture(
    constructWorker,
    "expected the source runtime worker factory",
  );
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = constructWorker();
    return spy.workers.length === 1
      ? (options.wrapSourceWorker?.(worker) ?? worker)
      : worker;
  });
}

function observeDirtyComputerSourceBody(
  options: DirtyComputerBodyRigOptions,
  sourceHandle: OpenEpicStoreHandle,
  artifactId: string,
): (() => void) | undefined {
  const unmountBody =
    options.mountedSourceHold === false
      ? undefined
      : sourceHandle.observeMountedBody?.(artifactId, "spec");
  if (
    options.mountedSourceHold !== false &&
    options.recordMountedSourceEditor !== false
  )
    assertTestFixture(unmountBody, "expected the outgoing mounted body");
  return unmountBody;
}

function registerDirtyComputerSourceHandoff(
  options: DirtyComputerBodyRigOptions,
  sourceHandle: OpenEpicStoreHandle,
  artifactId: string,
): void {
  if (
    options.mountedSourceHold === false ||
    options.recordMountedSourceEditor === false
  )
    return;
  const sourceHandoff = registerRecordingBodyEditorHandoff(
    sourceHandle,
    artifactId,
    () => true,
  );
  onTestFinished(() => sourceHandoff.unregister());
}

function releaseDirtyComputerSourceBody(releaseBody: () => void): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseBody();
  };
}

async function waitForDirtyComputerSourceLane(options: {
  readonly signalDriven: boolean;
  readonly spy: PoolTaskTransportSpy;
  readonly sourceSession: CapturedPoolTaskSession;
  readonly sourceWorker: InProcessEpicRuntimeWorker;
  readonly artifactId: string;
  readonly sourceEpoch: string;
}): Promise<CapturedPoolBodyLane> {
  const {
    signalDriven,
    spy,
    sourceSession,
    sourceWorker,
    artifactId,
    sourceEpoch,
  } = options;
  if (signalDriven)
    return waitForWorkerOutcome(
      spy.waitForBodyLane(
        0,
        artifactId,
        (lane) => lane.authorityEpoch === sourceEpoch && !lane.closed,
      ),
      sourceWorker,
    );
  await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(1));
  const lane = sourceSession.bodyLanes.at(0);
  assertTestFixture(lane, "expected the outgoing computer body lane");
  return lane;
}

async function deliverDirtyComputerSourceSeed(options: {
  readonly signalDriven: boolean;
  readonly sourceHandle: OpenEpicStoreHandle;
  readonly sourceWorker: InProcessEpicRuntimeWorker;
  readonly sourceLane: CapturedPoolBodyLane;
  readonly sourceEpoch: string;
  readonly sourceGuid: string;
  readonly sourceSeed: Y.Doc;
  readonly artifactId: string;
}): Promise<void> {
  const {
    signalDriven,
    sourceHandle,
    sourceWorker,
    sourceLane,
    sourceEpoch,
    sourceGuid,
    sourceSeed,
    artifactId,
  } = options;
  const sourceBodyReady = signalDriven
    ? waitForStoreState(
        sourceHandle,
        () =>
          sourceHandle.store
            .getState()
            .getArtifactBodyAvailability(artifactId) === "ready",
      )
    : undefined;
  deliverArtifactDoc(sourceLane, sourceEpoch, sourceGuid, sourceSeed);
  if (sourceBodyReady === undefined) {
    await act(async () => {
      await sourceWorker.flush();
    });
    await waitFor(() =>
      expect(
        sourceHandle.store.getState().getArtifactBodyAvailability(artifactId),
      ).toBe("ready"),
    );
  } else await waitForWorkerOutcome(sourceBodyReady, sourceWorker);
}

async function recordDirtyComputerSourceEdit(options: {
  readonly sourceEdit: string | null;
  readonly signalDriven: boolean;
  readonly sourceFragment: Y.XmlFragment;
  readonly sourceWorker: InProcessEpicRuntimeWorker;
  readonly sourceLane: CapturedPoolBodyLane;
  readonly spy: PoolTaskTransportSpy;
  readonly registry: OpenEpicSessionRegistry;
  readonly epicId: string;
  readonly artifactId: string;
}): Promise<void> {
  const {
    sourceEdit,
    signalDriven,
    sourceFragment,
    sourceWorker,
    sourceLane,
    spy,
    registry,
    epicId,
    artifactId,
  } = options;
  if (sourceEdit !== null) {
    appendArtifactParagraph(sourceFragment, sourceEdit);
    if (signalDriven)
      await waitForWorkerOutcome(
        spy.waitForBodyUpdates(0, artifactId, 1),
        sourceWorker,
      );
    else {
      await act(async () => {
        await sourceWorker.flush();
      });
      await waitFor(() => expect(sourceLane.updates).toHaveLength(1));
    }
    expect(registry.hasUnsyncedEdits(epicId)).toBe(true);
    expect(
      registry.getUnsyncedEdits().filter((row) => row.epicId === epicId),
    ).toHaveLength(1);
    return;
  }
  expect(sourceLane.updates).toHaveLength(0);
  expect(registry.hasUnsyncedEdits(epicId)).toBe(false);
  expect(
    registry.getUnsyncedEdits().filter((row) => row.epicId === epicId),
  ).toHaveLength(0);
}

async function openDirtyComputerBodyRigWithMode(
  options: DirtyComputerBodyRigOptions,
  signalDriven: boolean,
): Promise<DirtyComputerBodyRig> {
  const { epicId, tabId, artifactId, sourceEpoch, sourceGuid, sourceClientId } =
    options;
  const sourceEdit =
    options.sourceEdit === undefined ? "outage word" : options.sourceEdit;
  resetAuth("signed-in", "synthetic-user");
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  configureDirtyComputerSourceWorker(options, spy);
  setTestEffectiveHost("host-a", true);
  const sourceSessionReady = signalDriven ? spy.waitForSession(0) : undefined;
  openTestEpicTab(tabId, epicId, "Body carry race task");
  controller.attachSurface(epicId, tabId);
  if (!signalDriven) await waitFor(() => expect(spy.sessions).toHaveLength(1));
  const sourceSession =
    sourceSessionReady === undefined
      ? spy.sessions.at(0)
      : await sourceSessionReady;
  const sourceWorker = spy.workers.at(0);
  assertTestFixture(sourceWorker, "expected the outgoing computer worker");
  assertPoolTaskLanes(sourceSession, "expected outgoing task lanes");
  const sourceInstalled = signalDriven
    ? waitForRegistryState(registry, () => registry.peek(epicId) !== null)
    : undefined;
  act(() => {
    sourceSession.status.onConnectionStatus("open", null, null, null);
    sourceSession.state.onConnectionStatus("open", null, null, null);
    sourceSession.status.onSnapshot(statusLaneSnapshot(sourceEpoch), true);
    sourceSession.state.onSnapshot(
      poolStateSnapshotWithArtifact({
        authorityEpoch: sourceEpoch,
        title: "Body carry race task",
        artifactId,
        artifactKind: undefined,
        includeParent: undefined,
        additionalArtifacts: options.additionalArtifacts,
      }),
    );
  });
  if (sourceInstalled === undefined)
    await waitFor(() => expect(registry.peek(epicId)).not.toBeNull());
  else await waitForWorkerOutcome(sourceInstalled, sourceWorker);
  const sourceHandle = registry.peek(epicId);
  assertTestFixture(sourceHandle, "expected the outgoing computer handle");
  expect(sourceHandle.hostId).toBe("host-a");
  const releaseBody = sourceHandle.store
    .getState()
    .acquireArtifactBodyLease(artifactId);
  const releaseSourceBody = releaseDirtyComputerSourceBody(releaseBody);
  const unmountBody = observeDirtyComputerSourceBody(
    options,
    sourceHandle,
    artifactId,
  );
  onTestFinished(() => {
    unmountBody?.();
    releaseSourceBody();
  });
  const sourceLane = await waitForDirtyComputerSourceLane({
    signalDriven,
    spy,
    sourceSession,
    sourceWorker,
    artifactId,
    sourceEpoch,
  });
  const sourceSeed = dirtyComputerSourceSeed(
    options,
    artifactId,
    sourceClientId,
  );
  onTestFinished(() => sourceSeed.destroy());
  await deliverDirtyComputerSourceSeed({
    signalDriven,
    sourceHandle,
    sourceWorker,
    sourceLane,
    sourceEpoch,
    sourceGuid,
    sourceSeed,
    artifactId,
  });
  const sourceFragment = sourceHandle.store
    .getState()
    .getArtifactFragment(artifactId);
  assertTestFixture(sourceFragment, "expected the outgoing computer body");
  registerDirtyComputerSourceHandoff(options, sourceHandle, artifactId);
  await recordDirtyComputerSourceEdit({
    sourceEdit,
    signalDriven,
    sourceFragment,
    sourceWorker,
    sourceLane,
    spy,
    registry,
    epicId,
    artifactId,
  });
  return {
    epicId,
    artifactId,
    additionalArtifacts: options.additionalArtifacts,
    registry,
    spy,
    sourceHandle,
    sourceLane,
    releaseSourceBody,
  };
}

function assertHeldBodyAtTakeover(rig: DirtyComputerBodyRig): void {
  const heldBody = rig.registry.heldArtifactBody(rig.epicId, rig.artifactId);
  assertTestFixture(
    heldBody,
    "expected the outgoing body to be held before the successor seed",
  );
  expect(heldBody).toMatchObject({
    artifactId: rig.artifactId,
    source: rig.sourceHandle,
  });
  expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([rig.sourceHandle]);
  expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
}

async function verifyFreshTaskBodyAfterReplacement(options: {
  readonly dirty: boolean;
  readonly artifactId: string;
  readonly epoch: string;
  readonly nextGuid: string;
  readonly epicId: string;
  readonly registry: OpenEpicSessionRegistry;
  readonly successorHandle: OpenEpicStoreHandle;
  readonly candidate: CapturedPoolTaskSession;
  readonly spy: PoolTaskTransportSpy;
  readonly replacementSeedUpdate: Uint8Array;
  readonly oldLane: CapturedPoolBodyLane;
  readonly fencedLane: CapturedPoolBodyLane;
  readonly oldAttachmentWrites: number;
}): Promise<void> {
  const {
    dirty,
    artifactId,
    epoch,
    nextGuid,
    epicId,
    registry,
    successorHandle,
    candidate,
    spy,
    replacementSeedUpdate,
    oldLane,
    fencedLane,
    oldAttachmentWrites,
  } = options;
  const successorLease = successorHandle.store
    .getState()
    .acquireArtifactBodyLease(artifactId);
  onTestFinished(successorLease);
  await waitFor(() => expect(candidate.bodyLanes).toHaveLength(1));
  const successorLane = candidate.bodyLanes.at(0);
  assertTestFixture(successorLane, "expected the fresh task body lane");
  const successorWorker = spy.workers.at(1);
  assertTestFixture(successorWorker, "expected the fresh task worker");
  const successorSeed = new Y.Doc();
  Y.applyUpdate(successorSeed, replacementSeedUpdate);
  onTestFinished(() => successorSeed.destroy());
  await act(async () => {
    deliverArtifactDoc(successorLane, epoch, nextGuid, successorSeed);
    await successorWorker.flush();
  });
  await waitFor(() => {
    expect(
      successorHandle.store.getState().getArtifactBodyAvailability(artifactId),
    ).toBe("ready");
  });
  const successorFragment = successorHandle.store
    .getState()
    .getArtifactFragment(artifactId);
  assertTestFixture(successorFragment, "expected the freshly shown body");
  expect(successorFragment.toJSON()).toContain("replacement body");
  expect(oldLane.updates).toHaveLength(oldAttachmentWrites);
  expect(fencedLane.updates).toHaveLength(0);
  if (!dirty) {
    expect(successorLane.updates).toHaveLength(0);
    expect(registry.hasUnsyncedEdits(epicId)).toBe(false);
    expect(successorHandle.store.getState().isDirty).toBe(false);
    return;
  }

  await waitFor(() => expect(successorLane.updates).toHaveLength(1));
  expect(successorFragment.toJSON()).toContain("local edit");
  expect(registry.hasUnsyncedEdits(epicId)).toBe(true);
  const authority = new Y.Doc();
  try {
    Y.applyUpdate(authority, replacementSeedUpdate);
    const savedUpdate = successorLane.updates.at(0);
    assertTestFixture(savedUpdate, "expected the successor save");
    Y.applyUpdate(authority, savedUpdate.update);
    const authorityBody = authority.getXmlFragment(
      artifactBodyFragmentName(artifactId),
    );
    expect(artifactParagraphTexts(authorityBody)).toEqual([
      "replacement body",
      "local edit",
    ]);
    await act(async () => {
      deliverArtifactDocAck(
        successorLane,
        epoch,
        nextGuid,
        encodeDocStateVectorBase64(authority),
      );
      await successorWorker.flush();
    });
    await waitFor(() => {
      expect(registry.hasUnsyncedEdits(epicId)).toBe(false);
      expect(successorHandle.store.getState().isDirty).toBe(false);
    });
  } finally {
    authority.destroy();
  }
}

function expectCurrentTakeoverOwner(rig: DirtyComputerBodyRig): void {
  const progress = rig.registry.bodyProgressForTests(
    rig.epicId,
    rig.artifactId,
  );
  assertTestFixture(progress, "expected registry ownership for this takeover");
  expect(progress.hasDemand).toBe(true);
  expect(progress.observing).toBe(true);
  expect(
    progress.placing ||
      (progress.awaiting !== null && progress.awaiting !== "blocked"),
  ).toBe(true);
}

interface PoolCarrySuccessorRig {
  readonly session: CapturedPoolTaskSession;
  readonly handle: OpenEpicStoreHandle;
  readonly worker: InProcessEpicRuntimeWorker;
  readonly firstLane: CapturedPoolBodyLane;
}

interface ServedBody {
  readonly lane: CapturedPoolBodyLane;
  readonly epoch: string;
  readonly guid: string;
  readonly doc: Y.Doc;
  readonly worker: InProcessEpicRuntimeWorker;
}

/**
 * A document two windows show: its first paragraph carries a comment anchor,
 * and the other window's words reach this window as the host's updates on
 * the lane that serves it.
 */
function twoWindowDocument(artifactId: string, name: string) {
  const bodyOf = (doc: Y.Doc) =>
    doc.getXmlFragment(artifactBodyFragmentName(artifactId));
  const servedBody = (clientId: number, words: readonly string[]) => {
    const doc = paragraphBodyDoc(
      artifactId,
      ["published words", ...words],
      clientId,
    );
    firstArtifactParagraphText(bodyOf(doc)).format(0, 9, {
      threadAnchor: { threadId: `${name}-thread` },
    });
    onTestFinished(() => doc.destroy());
    return doc;
  };
  const otherWindowTypes = async (served: ServedBody, word: string) => {
    const before = Y.encodeStateVector(served.doc);
    appendArtifactParagraph(bodyOf(served.doc), word);
    await act(async () => {
      deliverArtifactDocUpdate(
        served.lane,
        served.epoch,
        served.guid,
        Y.encodeStateAsUpdate(served.doc, before),
      );
      await served.worker.flush();
    });
  };
  return {
    firstParagraph: `<threadAnchor threadId="${name}-thread">published</threadAnchor> words`,
    servedBody,
    otherWindowTypes,
  };
}

/**
 * The successor's seed lacks a word the computer acknowledged. The computer
 * keeps that word, so the window writes nothing to the seed and waits for a
 * proof, keeping the computer's handle for a seed that holds it.
 */
async function expectAcknowledgedWordReadOnly(
  rig: DirtyComputerBodyRig,
  successor: PoolCarrySuccessorRig,
  guid: string,
): Promise<void> {
  await act(async () => {
    await successor.worker.flush();
  });
  await waitFor(() =>
    expect(
      rig.registry.bodyProgressForTests(rig.epicId, rig.artifactId),
    ).toMatchObject({ hasDemand: true, placing: false, awaiting: "admission" }),
  );
  expect(
    successor.firstLane.updates.filter((update) => update.docGuid === guid),
  ).toHaveLength(0);
  expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(rig.sourceHandle);
}

/**
 * A mounted source is held at takeover with its display unchanged; an
 * unmounted one is not held at all.
 */
function expectSourceBodyAtTakeover(
  rig: DirtyComputerBodyRig,
  mounted: boolean,
  displayAtTakeover: Y.XmlFragment | null,
): void {
  if (mounted) {
    assertHeldBodyAtTakeover(rig);
    expect(
      rig.sourceHandle.store.getState().getArtifactFragment(rig.artifactId),
    ).toBe(displayAtTakeover);
  } else {
    expect(rig.sourceHandle.mountedBodyIds?.()).toEqual([]);
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).toBeNull();
  }
}

async function acknowledgeEditAfterReattach({
  rig,
  sourceWorker,
  acknowledged,
  epoch,
  guid,
  previousAttachment,
  edit,
}: {
  readonly rig: DirtyComputerBodyRig;
  readonly sourceWorker: InProcessEpicRuntimeWorker;
  readonly acknowledged: Y.Doc;
  readonly epoch: string;
  readonly guid: string;
  readonly previousAttachment: string;
  readonly edit: string;
}): Promise<void> {
  const sourceSession = rig.spy.sessions[0];
  assertTestFixture(sourceSession, "expected source body lanes");
  reportBodyMoved(rig.sourceLane, epoch);
  await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(2));
  const renewed = sourceSession.bodyLanes[1];
  assertTestFixture(renewed, "expected exact reattached source lane");
  deliverArtifactDoc(renewed, epoch, guid, acknowledged);
  await act(async () => {
    await sourceWorker.flush();
  });
  await waitFor(() => {
    const resumed = rig.sourceHandle.getBodyTarget?.(rig.artifactId);
    assertTestFixture(resumed, "expected a usable reattached source");
    expect(resumed.attachment).not.toBe(previousAttachment);
  });
  const resumed = rig.sourceHandle.store
    .getState()
    .getArtifactFragment(rig.artifactId);
  assertTestFixture(resumed, "expected the reattached editor");
  appendArtifactParagraph(resumed, edit);
  await act(async () => {
    await sourceWorker.flush();
  });
  await waitFor(() => expect(renewed.updates).toHaveLength(1));
  const secondWrite = renewed.updates[0];
  assertTestFixture(secondWrite, "expected the second authored update");
  Y.applyUpdate(acknowledged, secondWrite.update);
  deliverArtifactDocAck(
    renewed,
    epoch,
    guid,
    encodeDocStateVectorBase64(acknowledged),
  );
  await act(async () => {
    await sourceWorker.flush();
  });
  await waitFor(() =>
    expect(rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(0),
  );
  expect(
    rig.sourceHandle.readAcknowledgedBodyCarry?.(rig.artifactId),
  ).toHaveLength(2);
}

async function checkConcurrentPoolReplacement(
  rig: DirtyComputerBodyRig,
  successor: PoolCarrySuccessorRig,
  { doc: authority, epoch, guid }: Pick<ServedBody, "doc" | "epoch" | "guid">,
  authoredWord: string,
): Promise<void> {
  const fragmentName = artifactBodyFragmentName(rig.artifactId);
  const original = Y.encodeStateAsUpdate(authority);
  const originalBlock = artifactParagraphId(
    authority.getXmlFragment(fragmentName),
    0,
  );
  const peer = new Y.Doc();
  Y.applyUpdate(peer, original);
  onTestFinished(() => peer.destroy());
  const peerBody = peer.getXmlFragment(fragmentName);
  const beforePeer = Y.encodeStateVector(peer);
  peerBody.delete(0, peerBody.length);
  appendArtifactParagraph(peerBody, "published words");
  const peerUpdate = Y.encodeStateAsUpdate(peer, beforePeer);
  const generation =
    successor.handle.store.getState().artifactRooms
      .bodyGenerationByArtifactId?.[rig.artifactId];
  assertTestFixture(generation, "expected the first pool body generation");
  await waitFor(() => expect(successor.firstLane.updates).toHaveLength(1));
  const placed = successor.firstLane.updates[0];
  assertTestFixture(placed, "expected the successor's authored word");
  expect(placed.docGuid).toBe(guid);
  Y.applyUpdate(authority, placed.update);
  const saved = authority.getXmlFragment(fragmentName);
  expect(artifactParagraphTexts(saved)).toEqual([
    "different authority body",
    authoredWord,
  ]);
  expect(artifactParagraphId(saved, 0)).toEqual(originalBlock);
  Y.applyUpdate(authority, peerUpdate);
  Y.applyUpdate(peer, placed.update);
  expect(artifactParagraphTexts(saved)).toEqual(
    artifactParagraphTexts(peerBody),
  );
  expect(artifactParagraphId(saved, 0)).toEqual(
    artifactParagraphId(peerBody, 0),
  );
  await act(async () => {
    deliverArtifactDocUpdate(successor.firstLane, epoch, guid, peerUpdate);
    await successor.worker.flush();
  });
  expect(
    successor.handle.store.getState().artifactRooms
      .bodyGenerationByArtifactId?.[rig.artifactId],
  ).toBe(generation);
}

/** The pool says what a seed of `shape` has of the computer's document. */
function recordSeededEdits(
  rig: DirtyComputerBodyRig,
  shape: string,
  sourceGuid: string,
  saved: { readonly prefix: Y.Doc; readonly terminal: Y.Doc },
): void {
  if (shape === "prefix" || shape === "terminal")
    rig.spy.sessionRecords.set(sourceGuid, Y.snapshot(saved[shape]));
}

function seedAcknowledgedCarrySuccessor({
  rig,
  successor,
  shape,
  epoch,
  guid,
  sourceGuid,
  sourceClientId,
  comparable,
  firstEdit,
  secondEdit,
  body,
}: {
  readonly rig: DirtyComputerBodyRig;
  readonly successor: PoolCarrySuccessorRig;
  readonly shape: string;
  readonly epoch: string;
  readonly guid: string;
  readonly sourceGuid: string;
  readonly sourceClientId: number;
  readonly comparable: boolean;
  readonly firstEdit: string;
  readonly secondEdit: string;
  readonly body: PublishedBody;
}): Y.Doc {
  const clientId = comparable ? sourceClientId : 884;
  const poolBase =
    shape === "same-generation"
      ? paragraphBodyDoc(rig.artifactId, "different authority body", clientId)
      : publishedBodyDoc(rig.artifactId, clientId, body);
  onTestFinished(() => poolBase.destroy());
  const poolBody = poolBase.getXmlFragment(
    artifactBodyFragmentName(rig.artifactId),
  );
  if (shape === "prefix" || shape === "terminal") {
    appendArtifactParagraph(poolBody, firstEdit);
  }
  if (shape === "terminal") appendArtifactParagraph(poolBody, secondEdit);

  expect(guid).not.toBe(sourceGuid);
  if (comparable) {
    deliverArtifactDocWithCoverage(successor.firstLane, epoch, {
      docGuid: guid,
      doc: poolBase,
      seedCoverage: snapshotCoverage(sourceGuid, poolBase),
    });
  } else {
    deliverArtifactDoc(successor.firstLane, epoch, guid, poolBase);
  }
  return poolBase;
}

interface PoolCarrySuccessorTaskRig {
  readonly session: CapturedPoolTaskSession;
  readonly handle: OpenEpicStoreHandle;
  readonly worker: InProcessEpicRuntimeWorker;
}

async function openPoolCarrySuccessorTask(
  rig: DirtyComputerBodyRig,
  authorityEpoch: string,
  signalDriven: boolean,
): Promise<PoolCarrySuccessorTaskRig> {
  const sessionReady = signalDriven ? rig.spy.waitForSession(1) : undefined;
  setTestEffectiveHost(POOL_HOST_ID, true);
  if (!signalDriven)
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(2));
  let session: CapturedPoolTaskSession | undefined;
  if (sessionReady === undefined) session = rig.spy.sessions.at(1);
  else {
    const outgoingWorker = rig.spy.workers.at(0);
    assertTestFixture(outgoingWorker, "expected the outgoing runtime worker");
    session = await waitForWorkerOutcome(sessionReady, outgoingWorker);
  }
  assertPoolTaskLanes(session, "expected the pool successor task lanes");
  const installed = signalDriven
    ? waitForRegistryState(
        rig.registry,
        () =>
          rig.registry.peek(rig.epicId) !== null &&
          rig.registry.peek(rig.epicId) !== rig.sourceHandle,
      )
    : undefined;
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(statusLaneSnapshot(authorityEpoch), true);
    session.state.onSnapshot(
      poolStateSnapshotWithArtifact({
        authorityEpoch,
        title: "Body carry race successor",
        artifactId: rig.artifactId,
        artifactKind: undefined,
        includeParent: undefined,
        additionalArtifacts: rig.additionalArtifacts,
      }),
    );
  });
  const worker = rig.spy.workers.at(1);
  assertTestFixture(worker, "expected the successor runtime worker");
  if (installed === undefined)
    await waitFor(() => {
      const current = rig.registry.peek(rig.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(rig.sourceHandle);
    });
  else await waitForWorkerOutcome(installed, worker);
  const handle = rig.registry.peek(rig.epicId);
  assertTestFixture(handle, "expected the pool successor handle");
  expect(handle.hostId).toBe(POOL_HOST_ID);
  return { session, handle, worker };
}

async function openFreshCarrySuccessorTask(
  rig: Pick<
    DirtyComputerBodyRig,
    "epicId" | "artifactId" | "spy" | "registry" | "additionalArtifacts"
  >,
  options: {
    readonly outgoingHandle: OpenEpicStoreHandle;
    readonly previousSessionCount: number;
    readonly authorityEpoch: string;
    readonly title: string;
  },
): Promise<PoolCarrySuccessorRig> {
  const { outgoingHandle, previousSessionCount, authorityEpoch, title } =
    options;
  await waitFor(() =>
    expect(rig.spy.sessions).toHaveLength(previousSessionCount + 1),
  );
  const session = rig.spy.sessions.at(-1);
  assertPoolTaskLanes(session, "expected the fresh successor task lanes");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(statusLaneSnapshot(authorityEpoch), true);
    session.state.onSnapshot(
      poolStateSnapshotWithArtifact({
        authorityEpoch,
        title,
        artifactId: rig.artifactId,
        artifactKind: undefined,
        includeParent: undefined,
        additionalArtifacts: rig.additionalArtifacts,
      }),
    );
  });
  await waitFor(() => {
    const current = rig.registry.peek(rig.epicId);
    expect(current).not.toBeNull();
    expect(current).not.toBe(outgoingHandle);
  });
  const handle = rig.registry.peek(rig.epicId);
  assertTestFixture(handle, "expected the fresh successor handle");
  const worker = rig.spy.workers.at(-1);
  assertTestFixture(worker, "expected the fresh successor runtime worker");
  onTestFinished(
    handle.store.getState().acquireArtifactBodyLease(rig.artifactId),
  );
  await waitFor(() => {
    const lane = session.bodyLanes.find(
      (candidate) =>
        candidate.artifactId === rig.artifactId &&
        candidate.authorityEpoch === authorityEpoch &&
        !candidate.closed,
    );
    if (lane === undefined)
      throw new Error("expected the first successor body lane");
  });
  const firstLane = session.bodyLanes.find(
    (candidate) =>
      candidate.artifactId === rig.artifactId &&
      candidate.authorityEpoch === authorityEpoch &&
      !candidate.closed,
  );
  assertTestFixture(firstLane, "expected the fresh body lane");
  return { session, handle, worker, firstLane };
}

async function openPoolCarrySuccessor(
  rig: DirtyComputerBodyRig,
  authorityEpoch: string,
): Promise<PoolCarrySuccessorRig> {
  // The successor's body is demanded as a mounted editor demands it: the tile
  // takes its body lease again on the new handle (`useEpicArtifactBodyLease`
  // is keyed on the handle). The held body demands it too, so the lane opens
  // either way.
  return openPoolCarrySuccessorWithDemandMode({
    rig,
    authorityEpoch,
    ensureBodyDemand: true,
    diagnosticEvent: undefined,
    signalDriven: false,
  });
}

async function openPoolCarrySuccessorSignalDriven(
  rig: DirtyComputerBodyRig,
  authorityEpoch: string,
): Promise<PoolCarrySuccessorRig> {
  return openPoolCarrySuccessorWithDemandMode({
    rig,
    authorityEpoch,
    ensureBodyDemand: true,
    diagnosticEvent: undefined,
    signalDriven: true,
  });
}

/**
 * The writer's custody through a takeover: a mounted display that owes
 * nothing is still held from the swap, with the outgoing handle as its carry
 * source, until the successor's first fresh seed.
 */
function expectHeldThroughSwap(rig: DirtyComputerBodyRig): void {
  const held = rig.registry.heldArtifactBody(rig.epicId, rig.artifactId);
  assertTestFixture(held, "expected the display to be held through the swap");
  expect(held.source).toBe(rig.sourceHandle);
  expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([rig.sourceHandle]);
}

/** A clean display is released at once on the successor's first fresh seed. */
async function expectReleasedAtFirstSeed(
  rig: DirtyComputerBodyRig,
): Promise<void> {
  await waitFor(() => {
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).toBeNull();
    expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([]);
  });
}

async function openPoolCarrySuccessorWithDemand(
  rig: DirtyComputerBodyRig,
  authorityEpoch: string,
  ensureBodyDemand: boolean,
  diagnosticEvent: string | undefined,
): Promise<PoolCarrySuccessorRig> {
  return openPoolCarrySuccessorWithDemandMode({
    rig,
    authorityEpoch,
    ensureBodyDemand,
    diagnosticEvent,
    signalDriven: false,
  });
}

interface PoolCarrySuccessorModeOptions {
  readonly rig: DirtyComputerBodyRig;
  readonly authorityEpoch: string;
  readonly ensureBodyDemand: boolean;
  readonly diagnosticEvent: string | undefined;
  readonly signalDriven: boolean;
}

async function openPoolCarrySuccessorWithDemandMode(
  options: PoolCarrySuccessorModeOptions,
): Promise<PoolCarrySuccessorRig> {
  const {
    rig,
    authorityEpoch,
    ensureBodyDemand,
    diagnosticEvent,
    signalDriven,
  } = options;
  const { session, handle, worker } = await openPoolCarrySuccessorTask(
    rig,
    authorityEpoch,
    signalDriven,
  );
  if (ensureBodyDemand) {
    const releaseBody = handle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    onTestFinished(releaseBody);
  }
  let firstLane: CapturedPoolBodyLane | undefined;
  if (signalDriven)
    firstLane = await waitForWorkerOutcome(
      rig.spy.waitForBodyLane(
        1,
        rig.artifactId,
        (lane) => lane.authorityEpoch === authorityEpoch && !lane.closed,
      ),
      worker,
    );
  else {
    await waitFor(() => {
      const lane = session.bodyLanes.find(
        (candidate) =>
          candidate.artifactId === rig.artifactId &&
          candidate.authorityEpoch === authorityEpoch &&
          !candidate.closed,
      );
      if (lane === undefined)
        throw new Error(
          diagnosticEvent === undefined
            ? "expected the first successor body lane"
            : `[progress witness] ${diagnosticEvent} invariant=current eligible successor has no exact live body lane`,
        );
    });
    firstLane = session.bodyLanes.find(
      (candidate) =>
        candidate.artifactId === rig.artifactId &&
        candidate.authorityEpoch === authorityEpoch &&
        !candidate.closed,
    );
  }
  assertTestFixture(
    firstLane,
    diagnosticEvent === undefined
      ? "expected the first successor body lane"
      : `[progress witness] ${diagnosticEvent} invariant=exact live successor body lane absent`,
  );
  return { session, handle, worker, firstLane };
}

type ReadyPoolTaskSession = CapturedPoolTaskSession & {
  readonly status: EpicStatusStreamCallbacks;
  readonly state: EpicStateStreamCallbacks;
};

interface FencedPoolCandidateFixture {
  readonly epicId: string;
  readonly tabId: string;
  readonly controller: EpicSessionController;
  readonly registry: OpenEpicSessionRegistry;
  readonly spy: PoolTaskTransportSpy;
  readonly outgoing: ReadyPoolTaskSession;
  readonly candidate: ReadyPoolTaskSession;
  readonly originalHandle: OpenEpicStoreHandle;
  readonly commandId: string;
  readonly unaryCalls: string[];
  readonly writeRequestEvidence: TestWriteRequestEvidence[];
  readonly originalOutcome: Promise<
    | { readonly kind: "resolved" }
    | { readonly kind: "rejected"; readonly cause: unknown }
  >;
}

interface HoldFencedPoolCandidateOptions {
  readonly epicId: string;
  readonly tabId: string;
  readonly writeHandlers: MockHandlerMap<HostRpcRegistry>;
  /** A pool requester built over the real messenger stack, in place of the mock one. */
  readonly poolRequester?: HostClient<HostRpcRegistry>;
  readonly initialStateSnapshot?: (epoch: string) => EpicStateSnapshotFrame;
  readonly beforeFence:
    | ((fixture: {
        readonly spy: PoolTaskTransportSpy;
        readonly outgoing: ReadyPoolTaskSession;
        readonly outgoingWorker: InProcessEpicRuntimeWorker;
        readonly originalHandle: OpenEpicStoreHandle;
        readonly commandId: string;
      }) => Promise<void> | void)
    | null;
}

async function holdFencedPoolCandidate(
  options: HoldFencedPoolCandidateOptions,
): Promise<FencedPoolCandidateFixture> {
  const {
    epicId,
    tabId,
    writeHandlers,
    poolRequester,
    initialStateSnapshot,
    beforeFence,
  } = options;
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  const unaryCalls: string[] = [];
  const writeRequestEvidence: TestWriteRequestEvidence[] = [];
  const poolClient =
    poolRequester ??
    createTestHostClient({
      hostId: POOL_HOST_ID,
      taskCalls: [],
      writeCalls: unaryCalls,
      writeRequestEvidence,
      writeHandlers,
    });
  installTestEpicSessionEnvironment({
    ...defaultTestEpicSessionEnvironment(),
    resolveHostClient: (hostId) =>
      hostId === POOL_HOST_ID ? poolClient : null,
  });
  resetAuth("signed-in", "synthetic-user");
  setTestEffectiveHost(POOL_HOST_ID, true);
  openTestEpicTab(tabId, epicId, "Synthetic task title");
  controller.attachSurface(epicId, tabId);

  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  const outgoing = spy.sessions.at(0);
  assertPoolTaskLanes(outgoing, "expected the outgoing pool task lanes");
  act(() => {
    outgoing.status.onConnectionStatus("open", null, null, null);
    outgoing.state.onConnectionStatus("open", null, null, null);
    outgoing.status.onSnapshot(statusLaneSnapshot("guard-epoch-1"), true);
    outgoing.state.onSnapshot(
      initialStateSnapshot?.("guard-epoch-1") ??
        stateLaneSnapshot("guard-epoch-1", "Synthetic task title"),
    );
  });
  await waitFor(() => expect(registry.peek(epicId)).not.toBeNull());
  const originalHandle = registry.peek(epicId);
  assertTestFixture(originalHandle, "expected the outgoing pool handle");

  act(() => {
    outgoing.status.onConnectionStatus("reconnecting", null, null, "held");
  });
  const intent: EpicWriteCommandIntent = {
    kind: "update-epic-title",
    title: "Synthetic abandoned title",
    updatedAt: 2000,
  };
  const commandId = await originalHandle.store
    .getState()
    .enqueueWriteCommand(intent);
  assertTestFixture(commandId, "expected the original queued title command");
  const originalOutcome = originalHandle.store
    .getState()
    .waitForWriteCommand(commandId)
    .then(
      () => ({ kind: "resolved" as const }),
      (cause: unknown) => ({ kind: "rejected" as const, cause }),
    );
  const outgoingWorker = spy.workers.at(0);
  assertTestFixture(outgoingWorker, "expected the outgoing pool worker");
  await outgoingWorker.flush();
  await waitFor(() => {
    expect(
      originalHandle.store
        .getState()
        .writeCommands.find((command) => command.commandId === commandId),
    ).toMatchObject({
      commandId,
      intent,
      state: "pending",
      delivery: "queued",
      attempts: 1,
    });
    expect(unaryCalls).toEqual([]);
  });

  if (beforeFence !== null) {
    const preparation = beforeFence({
      spy,
      outgoing,
      outgoingWorker,
      originalHandle,
      commandId,
    });
    if (preparation !== undefined) await preparation;
  }
  act(() => {
    outgoing.status.onSnapshot(statusLaneSnapshot("guard-epoch-2"), true);
  });
  await waitFor(() => expect(spy.sessions).toHaveLength(2));
  const candidate = spy.sessions.at(1);
  assertPoolTaskLanes(candidate, "expected the pending successor candidate");
  expect(registry.peek(epicId)).toBe(originalHandle);

  return {
    epicId,
    tabId,
    controller,
    registry,
    spy,
    outgoing,
    candidate,
    originalHandle,
    commandId,
    unaryCalls,
    writeRequestEvidence,
    originalOutcome,
  };
}

/** A closed tab's unanswered write stays, once, on its original session. */
function expectClosedTabToKeepWrite(input: {
  readonly registry: OpenEpicSessionRegistry;
  readonly epicId: string;
  readonly originalHandle: OpenEpicStoreHandle;
  readonly commandId: string;
}): void {
  expect(input.registry.peek(input.epicId)).toBe(input.originalHandle);
  expect(input.originalHandle.store.getState().writeCommands).toEqual([
    expect.objectContaining({ commandId: input.commandId, state: "pending" }),
  ]);
}

async function cancelPendingCandidate(
  fixture: FencedPoolCandidateFixture,
  cancellation: "close" | "viewer-change",
): Promise<void> {
  if (cancellation === "close") closeTestEpicTab(fixture.tabId);
  else resetAuth("signed-in", "different-synthetic-viewer");

  await waitFor(() => {
    expect(fixture.candidate.statusClosed).toBe(true);
    expect(fixture.candidate.stateClosed).toBe(true);
  });
  if (cancellation === "close") {
    expectClosedTabToKeepWrite(fixture);
    // The auth bridge ends the original writer on account change.
    disposeAllOpenEpicSessions();
  }
  const outcome = await fixture.originalOutcome;
  expect(outcome.kind).toBe("rejected");
  if (outcome.kind === "rejected") {
    expect(outcome.cause).toBeInstanceOf(EpicSessionEndedError);
  }
}

interface RealStackPoolWrite {
  readonly requester: HostClient<HostRpcRegistry>;
  readonly endpoint: FakePoolEndpoint;
  /** Every keyed `epic.updateTitle` frame the pool saw, in order. */
  readonly frames: { readonly socket: number; readonly key: unknown }[];
  /** How many times the pool applied the title. */
  readonly applied: { count: number };
  /** The first frame has reached the pool and is held there. */
  readonly firstFrame: Promise<void>;
  /** The pool's answer to the held first frame, then to each resend. */
  readonly answerHeldFirstFrame: () => void;
  readonly dispose: () => void;
}

/** How the scripted pool answers a held write's first frame and each resend. */
interface RealStackPoolWriteScript {
  readonly first: "restarting" | "refusal";
  readonly answers: readonly ("task-unavailable" | "ok")[];
  readonly answerBeforeSwap?: boolean;
}

/**
 * A pool requester over the app's own messenger stack (door-aware retrying,
 * three attempts, then the auth-aware messenger) on a real `RemoteSession`
 * dialing a scripted pool. `answers` scripts each frame after the first, which
 * is held until `answerHeldFirstFrame`.
 */
function realStackPoolWrite(
  script: RealStackPoolWriteScript,
): RealStackPoolWrite {
  const endpoint = new FakePoolEndpoint("wss://pool.test/pool-replacement", {
    omittedStreamMethods: [],
    acknowledgeOpen: true,
  });
  endpoint.advertisedCapabilities = [UNARY_CAPABILITY_IDEMPOTENCY_KEY];
  const frames: { socket: number; key: unknown }[] = [];
  const applied = { count: 0 };
  const firstFrame = Promise.withResolvers<void>();
  let held: {
    socket: PoolEndpointSocket;
    streamId: number;
    json: Record<string, unknown>;
  } | null = null;
  endpoint.requestHandler = (socket, streamId, json) => {
    frames.push({
      socket: endpoint.sockets.indexOf(socket),
      key: json.idempotencyKey,
    });
    if (held === null) {
      held = { socket, streamId, json };
      firstFrame.resolve();
      return;
    }
    const answer = script.answers[frames.length - 2];
    if (answer === "task-unavailable") {
      socket.sendFatal(streamId, wireFatal("TASK_READ_UNAVAILABLE", true));
      return;
    }
    applied.count += 1;
    socket.sendResponse(streamId, {
      requestId: json.requestId,
      method: json.method,
      result: { updated: true },
      error: null,
    });
  };
  const messenger = realPoolMessengerStack(endpoint, "pool-replacement-user");
  const entry = poolHostDirectoryEntry(endpoint.url);
  assertTestFixture(entry, "expected a pool directory entry");
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? entry : null),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  followSignedInRequestContext(client);
  return {
    requester: client.createRequester(entry),
    endpoint,
    frames,
    applied,
    firstFrame: firstFrame.promise,
    answerHeldFirstFrame: () => {
      assertTestFixture(held, "expected a held first frame");
      if (script.first === "restarting") {
        held.socket.sendFatal(0, wireFatal("HOST_RESTARTING", true));
        return;
      }
      held.socket.sendResponse(held.streamId, {
        requestId: held.json.requestId,
        method: held.json.method,
        result: null,
        error: { code: "FORBIDDEN", message: "no access" },
      });
    },
    dispose: () => {
      client.dispose();
      retireAllRemoteSessions();
    },
  };
}

/** The first frame is held, the task is replaced twice, then the pool answers. */
async function replacePoolTaskWhileWriteHeld(
  script: RealStackPoolWriteScript,
  name: string,
) {
  const wire = realStackPoolWrite(script);
  onTestFinished(wire.dispose);
  const fixture = await holdFencedPoolCandidate({
    epicId: `epic-${name}`,
    tabId: `tab-${name}`,
    writeHandlers: successfulPoolWriteHandlers,
    poolRequester: wire.requester,
    beforeFence: null,
  });
  const noticeAtFrames: number[] = [];
  const notice = vi
    .spyOn(hostWriteNotice, "toastIndeterminateHostWrite")
    .mockImplementation(() => {
      noticeAtFrames.push(wire.frames.length);
    });
  onTestFinished(() => notice.mockRestore());
  act(() => {
    fixture.candidate.status.onConnectionStatus("open", null, null, null);
    fixture.candidate.state.onConnectionStatus("open", null, null, null);
    fixture.candidate.status.onSnapshot(statusLaneSnapshot(`${name}-2`), true);
    fixture.candidate.state.onSnapshot(
      stateLaneSnapshot(`${name}-2`, "Synthetic task title"),
    );
  });
  await wire.firstFrame;
  act(() => {
    fixture.candidate.status.onSnapshot(statusLaneSnapshot(`${name}-3`), true);
  });
  await waitFor(() => expect(fixture.spy.sessions).toHaveLength(3));
  const second = fixture.spy.sessions.at(2);
  assertPoolTaskLanes(second, "expected the H2 pool task lanes");
  if (script.answerBeforeSwap) {
    const issuingWorker = fixture.spy.workers.at(1);
    assertTestFixture(issuingWorker, "expected the issuing pool worker");
    const held = Promise.withResolvers<void>();
    const release = issuingWorker.holdMainFramesFrom((message) => {
      if (!isMainToWorkerFrame(message) || message.frame !== "main-result")
        return false;
      held.resolve();
      return true;
    });
    onTestFinished(release);
    wire.answerHeldFirstFrame();
    await held.promise;
  }
  act(() => {
    second.status.onConnectionStatus("open", null, null, null);
    second.state.onConnectionStatus("open", null, null, null);
    second.status.onSnapshot(statusLaneSnapshot(`${name}-3`), true);
    second.state.onSnapshot(
      stateLaneSnapshot(`${name}-3`, "Synthetic task title"),
    );
  });
  await waitFor(() =>
    expect(fixture.registry.peek(fixture.epicId)).not.toBe(
      fixture.originalHandle,
    ),
  );
  if (!script.answerBeforeSwap) wire.answerHeldFirstFrame();
  return { wire, fixture, notice, noticeAtFrames };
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

function permissionChangedLaneFrame(
  authorityEpoch: string,
  securityEpoch: number,
  permissionRole: "owner" | null,
) {
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "permissionChanged",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch,
    permissionRole,
  });
  if (frame.kind !== "permissionChanged") {
    throw new Error("expected permission change frame");
  }
  return frame;
}

interface PoolStateSnapshotWithArtifactOptions {
  readonly authorityEpoch: string;
  readonly title: string;
  readonly artifactId: string;
  readonly artifactKind: "spec" | "ticket" | undefined;
  readonly includeParent: boolean | undefined;
  readonly parentCreatedAt?: number;
  readonly additionalArtifacts?: readonly {
    readonly artifactId: string;
    readonly kind: "spec" | "ticket";
    readonly title: string;
  }[];
}

function poolStateSnapshotWithArtifact(
  options: PoolStateSnapshotWithArtifactOptions,
) {
  const { authorityEpoch, title, artifactId } = options;
  const artifactKind = options.artifactKind ?? "spec";
  const includeParent = options.includeParent ?? false;
  const parentCreatedAt = options.parentCreatedAt ?? 1000;
  const olderArtifactRecord =
    artifactKind === "ticket"
      ? {
          kind: "ticket",
          id: artifactId,
          folderName: `${artifactId}-folder`,
          title: "Synthetic ticket",
          assignee: "",
          status: 0,
          createdAt: 1000,
          updatedAt: 1000,
          createdManually: true,
          parentId: null,
          revision: 1,
        }
      : {
          kind: "spec",
          id: artifactId,
          folderName: `${artifactId}-folder`,
          title: "Synthetic artifact",
          createdAt: 1000,
          updatedAt: 1000,
          createdManually: true,
          parentId: null,
          revision: 1,
        };
  const additionalArtifactRecords = (options.additionalArtifacts ?? []).map(
    (artifact) =>
      artifact.kind === "ticket"
        ? {
            kind: "ticket",
            id: artifact.artifactId,
            folderName: artifact.artifactId + "-folder",
            title: artifact.title,
            assignee: "",
            status: 0,
            createdAt: 1000,
            updatedAt: 1000,
            createdManually: true,
            parentId: null,
            revision: 1,
          }
        : {
            kind: "spec",
            id: artifact.artifactId,
            folderName: artifact.artifactId + "-folder",
            title: artifact.title,
            createdAt: 1000,
            updatedAt: 1000,
            createdManually: true,
            parentId: null,
            revision: 1,
          },
  );
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: { revision: 0, meta: { title, updatedAt: 1000 } },
    artifactRecords: includeParent
      ? [
          olderArtifactRecord,
          ...additionalArtifactRecords,
          {
            kind: "spec",
            id: "synthetic-parent",
            folderName: "synthetic-parent-folder",
            title: "Synthetic parent",
            createdAt: parentCreatedAt,
            updatedAt: 1000,
            createdManually: true,
            parentId: null,
            revision: 1,
          },
        ]
      : [olderArtifactRecord, ...additionalArtifactRecords],
    deletedArtifacts: [],
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

function deliverArtifactDoc(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  docGuid: string,
  doc: Y.Doc,
): void {
  const frame = artifactSubscribeServerFrameSchemaV13.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(doc),
  });
  if (frame.kind !== "doc") throw new Error("expected artifact doc frame");
  lane.callbacks.onDoc(frame, Y.encodeStateAsUpdate(doc));
}

function deliverReadOnlyArtifactDoc(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  docGuid: string,
  doc: Y.Doc,
): void {
  const frame = artifactSubscribeServerFrameSchemaV13.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(doc),
    readOnly: true,
  });
  if (frame.kind !== "doc") {
    throw new Error("expected read-only artifact doc frame");
  }
  lane.callbacks.onDoc(frame, Y.encodeStateAsUpdate(doc));
}

function deliverArtifactDocWithCoverage(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  seed: {
    readonly docGuid: string;
    readonly doc: Y.Doc;
    readonly seedCoverage: ArtifactSeedCoverage;
  },
): void {
  const frame = artifactSubscribeServerFrameSchemaV14.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid: seed.docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(seed.doc),
    seedCoverage: seed.seedCoverage,
  });
  if (frame.kind !== "doc") throw new Error("expected artifact doc frame");
  lane.callbacks.onDoc(frame, Y.encodeStateAsUpdate(seed.doc));
}

function snapshotCoverage(docGuid: string, doc: Y.Doc): ArtifactSeedCoverage {
  const bytes = Y.encodeSnapshot(Y.snapshot(doc));
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
    "",
  );
  return { docGuid, snapshotBase64: btoa(binary) };
}

function paragraphBodyDoc(
  artifactId: string,
  text: string | readonly string[],
  clientId: number,
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const paragraphTexts = typeof text === "string" ? [text] : text;
  const paragraphs = paragraphTexts.map((paragraphText) => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(paragraphText)]);
    return paragraph;
  });
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, paragraphs);
  return doc;
}

function paragraphBodyDocWithTextRuns(
  artifactId: string,
  textRuns: readonly string[],
  clientId: number,
): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(
    0,
    textRuns.map((text) => new Y.XmlText(text)),
  );
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  return doc;
}

/**
 * The attributes the host writes on the inline `mention` element it creates
 * for a raw `execution:epic-1/exec-1` reference in agent-written Markdown.
 * The host's rendering of that element back to the file is the same raw
 * reference, so the element stays in the body across the host's write-back.
 */
const HOST_REFERENCE_ATTRIBUTES = {
  contextType: "execution",
  id: "exec-1",
  epicId: "epic-1",
  label: "epic-1/exec-1",
} as const;

/**
 * What the published body holds: plain words; the host's `mention` element
 * for a reference, which the host contract declares; an inline node no
 * contract declares, as a computer newer than this app could write; or plain
 * words followed by a wireframe block.
 */
type PublishedBody = "plain" | "reference" | "undeclared" | "wireframe";

/** The node a {@link PublishedBody} `"undeclared"` body holds, as refused. */
const UNDECLARED_CONTENT = 'node "hostWidget"';

/**
 * The published body: one paragraph of plain words, or the paragraph an
 * agent-written file becomes on the host, with an inline element beside its
 * text. The editor schema has no node for either element.
 *
 * A `"wireframe"` body is the paragraph of plain words and, after it, a
 * wireframe block as the app's editor makes it: without `isCompleteHtml`,
 * which the editor does not declare. {@link hostCopyOfWireframeBody} is the
 * host's copy of the same body.
 */
function publishedBodyDoc(
  artifactId: string,
  clientId: number,
  body: PublishedBody,
): Y.Doc {
  if (body === "plain") {
    return paragraphBodyDoc(artifactId, "published words", clientId);
  }
  if (body === "wireframe") {
    const doc = paragraphBodyDoc(artifactId, "published words", clientId);
    const preview = new Y.XmlElement("uiPreviewBlock");
    preview.setAttribute("htmlContent", WIREFRAME_HTML);
    preview.setAttribute("title", "UI Preview");
    doc
      .getXmlFragment(artifactBodyFragmentName(artifactId))
      .insert(1, [preview]);
    return doc;
  }
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const element = new Y.XmlElement(
    body === "reference" ? "mention" : "hostWidget",
  );
  if (body === "reference") {
    for (const [name, value] of Object.entries(HOST_REFERENCE_ATTRIBUTES)) {
      element.setAttribute(name, value);
    }
  } else {
    element.setAttribute("id", "widget-1");
  }
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [
    new Y.XmlText("See "),
    element,
    new Y.XmlText(" for details."),
  ]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  return doc;
}

/** The first text run of {@link publishedBodyDoc}'s paragraph. */
function publishedText(body: PublishedBody): string {
  return body === "plain" || body === "wireframe" ? "published words" : "See ";
}

/** The HTML of {@link publishedBodyDoc}'s `"wireframe"` block. */
const WIREFRAME_HTML = "<p>Preview</p>";

/**
 * The host's copy of {@link publishedBodyDoc}'s `"wireframe"` body, built
 * from the file. It carries the block's `isCompleteHtml`: the host declares
 * it with the default `true` and writes every attribute whose value is not
 * null.
 */
function hostCopyOfWireframeBody(artifactId: string, clientId: number): Y.Doc {
  const doc = publishedBodyDoc(artifactId, clientId, "wireframe");
  const preview = doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .get(1);
  if (
    !(preview instanceof Y.XmlElement) ||
    preview.nodeName !== "uiPreviewBlock"
  ) {
    throw new Error("expected the wireframe block after the paragraph");
  }
  // The host writes this attribute as a boolean.
  const hostAttributes: Y.XmlElement<Record<string, string | boolean>> =
    preview;
  hostAttributes.setAttribute("isCompleteHtml", true);
  return doc;
}

/** The body's wireframe block, after its paragraph, with its attributes. */
function wireframeAttributes(fragment: Y.XmlFragment): Record<string, unknown> {
  expect(fragment.length).toBe(2);
  const preview = fragment.get(1);
  if (
    !(preview instanceof Y.XmlElement) ||
    preview.nodeName !== "uiPreviewBlock"
  ) {
    throw new Error("expected the wireframe block after the paragraph");
  }
  return preview.getAttributes();
}

/**
 * The end state of a body holding content the replay schema does not
 * declare: the owner record names it and keeps everything it held, writes
 * nothing, keeps its wake registered (it is observing, with demand), and
 * stays so once the workers are idle. The epic's row is unsyncable, which the
 * update sheet reads. `writesBefore` is the successor lane's write count
 * before its seed arrived.
 */
async function expectUnreadableHold(
  rig: Pick<DirtyComputerBodyRig, "registry" | "epicId">,
  artifactId: string,
  successor: {
    readonly firstLane: CapturedPoolBodyLane;
    readonly worker: { flush(): Promise<void> };
  },
  writesBefore: number,
): Promise<void> {
  const expectHeld = () => {
    expect(rig.registry.bodyProgressForTests(rig.epicId, artifactId)).toEqual({
      hasDemand: true,
      placing: false,
      awaiting: "unreadable",
      observing: true,
      unreadable: UNDECLARED_CONTENT,
    });
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(
      rig.registry.unsyncableWork().map((entry) => entry.epicId),
    ).toContain(rig.epicId);
    expect(successor.firstLane.updates).toHaveLength(writesBefore);
  };
  await waitFor(expectHeld);
  const sourcesAtVerdict = rig.registry.bodyCarrySources(rig.epicId);
  const heldAtVerdict = rig.registry.heldArtifactBody(rig.epicId, artifactId);
  await act(async () => {
    await successor.worker.flush();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await successor.worker.flush();
  });
  expectHeld();
  expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual(sourcesAtVerdict);
  expect(rig.registry.heldArtifactBody(rig.epicId, artifactId)).toBe(
    heldAtVerdict,
  );
}

/** The first paragraph still holds the host reference, unchanged. */
function expectHostReference(fragment: Y.XmlFragment): void {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected the paragraph holding the host reference");
  }
  const before = paragraph.get(0);
  const mention = paragraph.get(1);
  const after = paragraph.get(2);
  if (!(before instanceof Y.XmlText) || !(after instanceof Y.XmlText)) {
    throw new Error("expected text on both sides of the host reference");
  }
  if (!(mention instanceof Y.XmlElement) || mention.nodeName !== "mention") {
    throw new Error("expected the host reference beside the text");
  }
  expect(before.toString()).toBe("See ");
  expect(mention.getAttributes()).toEqual(HOST_REFERENCE_ATTRIBUTES);
  expect(after.toString()).toBe(" for details.");
  expect(paragraph.length).toBe(3);
}

function bodyDocWithUnsupportedElement(
  artifactId: string,
  text: readonly string[],
  unsupportedText: string,
  clientId: number,
): Y.Doc {
  const doc = paragraphBodyDoc(artifactId, text, clientId);
  const unsupported = new Y.XmlElement("unsupported_body_node");
  unsupported.insert(0, [new Y.XmlText(unsupportedText)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(text.length, [unsupported]);
  return doc;
}

function appendArtifactParagraph(fragment: Y.XmlFragment, text: string): void {
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  fragment.insert(fragment.length, [paragraph]);
}

type CarryScheduleEvent =
  | "proof withdrawal"
  | "lease release"
  | "supersession"
  | "refused capture"
  | "stale ACK"
  | "target-ready";

interface CarryEventSchedule {
  readonly seed: number;
  readonly label: string;
  readonly beforeSupersession: readonly (
    | "proof withdrawal"
    | "lease release"
  )[];
  readonly afterSupersession: readonly (
    | "refused capture"
    | "stale ACK"
    | "target-ready"
  )[];
  readonly events: readonly CarryScheduleEvent[];
}

type AfterCarrySupersessionEvent =
  CarryEventSchedule["afterSupersession"][number];

const AFTER_SUPERSESSION_PROGRESS_EVENT: Record<
  AfterCarrySupersessionEvent,
  string
> = {
  "refused capture": "superseded pool grant refused",
  "stale ACK": "stale source ACK",
  "target-ready": "first returned computer frame delivered",
};

interface FirstComputerFrameResult {
  readonly firstComputerUpdate: CapturedPoolBodyLane["updates"][number];
  readonly firstComputerCoverage: string;
}

function permutations<T>(values: readonly T[]): T[][] {
  if (values.length <= 1) return [[...values]];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function generateCarryEventSchedules(): CarryEventSchedule[] {
  const beforeOrders = permutations([
    "proof withdrawal",
    "lease release",
  ] as const);
  const afterOrders = permutations([
    "refused capture",
    "stale ACK",
    "target-ready",
  ] as const);
  const schedules: CarryEventSchedule[] = [];
  let seed = 4425;
  for (const beforeSupersession of beforeOrders) {
    for (const afterSupersession of afterOrders) {
      const events = [
        ...beforeSupersession,
        "supersession" as const,
        ...afterSupersession,
      ];
      schedules.push({
        seed,
        label: `seed-${seed}-${events.join("-").replaceAll(" ", "-")}`,
        beforeSupersession,
        afterSupersession,
        events,
      });
      seed += 1;
    }
  }
  return schedules;
}

function appendArtifactHeading(fragment: Y.XmlFragment, text: string): void {
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", "1");
  heading.insert(0, [new Y.XmlText(text)]);
  fragment.insert(fragment.length, [heading]);
}

function appendArtifactSchemaInvalidHeading(
  fragment: Y.XmlFragment,
  text: string,
): void {
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", "1");
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  heading.insert(0, [paragraph]);
  fragment.insert(fragment.length, [heading]);
}

function replaceFirstArtifactParagraphText(
  fragment: Y.XmlFragment,
  text: string,
): void {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected the body paragraph");
  }
  const paragraphText = paragraph.get(0);
  if (!(paragraphText instanceof Y.XmlText)) {
    throw new Error("expected the paragraph text");
  }
  paragraphText.delete(0, paragraphText.length);
  paragraphText.insert(0, text);
}

function artifactParagraphTexts(fragment: Y.XmlFragment): string[] {
  const paragraphs: string[] = [];
  for (let index = 0; index < fragment.length; index += 1) {
    const paragraph: unknown = fragment.get(index);
    if (!(paragraph instanceof Y.XmlElement)) {
      throw new Error("expected a body paragraph");
    }
    const text: unknown = paragraph.get(0);
    if (!(text instanceof Y.XmlText)) {
      throw new Error("expected paragraph text");
    }
    const paragraphText: unknown = text.toJSON();
    if (typeof paragraphText !== "string") {
      throw new Error("expected paragraph text content");
    }
    paragraphs.push(paragraphText);
  }
  return paragraphs;
}

function artifactParagraphId(fragment: Y.XmlFragment, index: number): Y.ID {
  const paragraph = fragment.get(index);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error(`expected body paragraph ${String(index)}`);
  }
  const id = Y.createRelativePositionFromTypeIndex(paragraph, 0, -1).type;
  if (id === null) throw new Error("expected paragraph identity");
  return id;
}

function firstArtifactParagraphText(fragment: Y.XmlFragment): Y.XmlText {
  const paragraph = fragment.get(0);
  if (!(paragraph instanceof Y.XmlElement)) {
    throw new Error("expected the first artifact paragraph");
  }
  const text = paragraph.get(0);
  if (!(text instanceof Y.XmlText)) {
    throw new Error("expected text in the first artifact paragraph");
  }
  return text;
}

function deliverArtifactDocAck(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  docGuid: string,
  coverageStateVectorBase64: string,
): void {
  const frame = artifactSubscribeServerFrameSchemaV13.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    coverageStateVectorBase64,
  });
  if (frame.kind !== "docAck")
    throw new Error("expected artifact coverage frame");
  lane.callbacks.onDocAck(frame);
}

/** `artifact.subscribe@1.5` frames: the three that may state a chain position. */
function deliverPositionedDoc(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  {
    docGuid,
    doc,
    publishedSeq,
    readOnly,
  }: {
    readonly docGuid: string;
    readonly doc: Y.Doc;
    readonly publishedSeq: number | undefined;
    readonly readOnly?: true;
  },
): void {
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    stateVectorBase64: encodeDocStateVectorBase64(doc),
    ...(publishedSeq === undefined ? {} : { publishedSeq }),
    ...(readOnly === undefined ? {} : { readOnly }),
  });
  if (frame.kind !== "doc") throw new Error("expected artifact doc frame");
  lane.callbacks.onDoc(frame, Y.encodeStateAsUpdate(doc));
}

function deliverPositionedDocAck(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  {
    docGuid,
    coverageStateVectorBase64,
    publishedSeq,
  }: {
    readonly docGuid: string;
    readonly coverageStateVectorBase64: string;
    readonly publishedSeq: number | undefined;
  },
): void {
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docAck",
    hasBinaryPayload: false,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    coverageStateVectorBase64,
    ...(publishedSeq === undefined ? {} : { publishedSeq }),
  });
  if (frame.kind !== "docAck")
    throw new Error("expected artifact coverage frame");
  lane.callbacks.onDocAck(frame);
}

function deliverPositionedDocUpdate(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  {
    docGuid,
    update,
    publishedSeq,
  }: {
    readonly docGuid: string;
    readonly update: Uint8Array;
    readonly publishedSeq: number | undefined;
  },
): void {
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "docUpdate",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
    ...(publishedSeq === undefined ? {} : { publishedSeq }),
  });
  if (frame.kind !== "docUpdate") {
    throw new Error("expected artifact body update frame");
  }
  lane.callbacks.onDocUpdate(frame, update);
}

function deliverArtifactDocUpdate(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
  docGuid: string,
  update: Uint8Array,
): void {
  const frame = artifactSubscribeServerFrameSchemaV13.parse({
    kind: "docUpdate",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId: lane.artifactId,
    docGuid,
  });
  if (frame.kind !== "docUpdate") {
    throw new Error("expected artifact body update frame");
  }
  lane.callbacks.onDocUpdate(frame, update);
}

/**
 * The pool's session fails before the window has left it, so it can answer
 * nothing more. A window that is not finished with the pool stays until then.
 */
async function failPoolTask(
  session: CapturedPoolTaskSession,
  handle: OpenEpicStoreHandle,
): Promise<void> {
  assertPoolTaskLanes(session, "expected the pool's task lanes");
  act(() => {
    session.status.onConnectionStatus(
      "closed",
      unauthorizedEpicClose(null),
      null,
      null,
    );
  });
  await waitFor(() =>
    expect(handle.store.getState().poolTaskStatus).toBe("failed"),
  );
}

function reportBodyMoved(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
): void {
  const frame = artifactSubscribeServerFrameSchemaV12.parse({
    kind: "unavailable",
    hasBinaryPayload: false,
    authorityEpoch,
    artifactId: lane.artifactId,
    code: "bodyMoved",
    reason: "the task body moved to a new document",
    terminal: true,
  });
  if (frame.kind !== "unavailable")
    throw new Error("expected body movement frame");
  lane.callbacks.onUnavailable(frame);
}

function reportTerminalBodyUnavailable(
  lane: CapturedPoolBodyLane,
  authorityEpoch: string,
): void {
  const frame = artifactSubscribeServerFrameSchemaV13.parse({
    kind: "unavailable",
    hasBinaryPayload: false,
    authorityEpoch,
    artifactId: lane.artifactId,
    code: "bodyUnavailable",
    reason: "the host cannot currently materialize the body",
    terminal: true,
  });
  if (frame.kind !== "unavailable")
    throw new Error("expected terminal body unavailability");
  lane.callbacks.onUnavailable(frame);
}

function cloudDurableStatusLaneSnapshot(authorityEpoch: string) {
  const frame = epicStatusSubscribeServerFrameSchemaV12.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    securityEpoch: 1,
    permissionRole: "owner",
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion: { state: "none" },
    durability: "cloud",
  });
  if (frame.kind !== "snapshot") {
    throw new Error("expected a cloud-durable status snapshot");
  }
  return frame;
}

/**
 * The two facts that make a session an AUTHORITY for its write-throughs
 * (`isEpicSessionLive`): a session that is not live stays attached and writes
 * nothing, so a fixture that injects state straight into the store has to say
 * the session is live, exactly as a fixture that drives a stream has to open it.
 */
const LIVE_SESSION = {
  snapshotLoaded: true,
  hostTransportStatus: "open",
} as const;

/** The title the host states after the session's first snapshot. */
function renameOnLane(lanes: LaneSessionDriver, title: string): void {
  lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    epicMeta: { revision: 1, meta: { title, updatedAt: 1 } },
  });
}

function installPoolStatusLaneFactory(
  onStatusCallbacks: (callbacks: EpicStatusStreamCallbacks) => void,
  onStateCallbacks: (callbacks: EpicStateStreamCallbacks) => void,
): void {
  const stateStreamClientFactory: EpicStateStreamClientFactory = (
    _epicId,
    callbacks,
  ) => {
    onStateCallbacks(callbacks);
    return { close: () => undefined };
  };
  const statusStreamClientFactory: EpicStatusStreamClientFactory = (
    _epicId,
    callbacks,
  ) => {
    onStatusCallbacks(callbacks);
    return { close: () => undefined };
  };
  const artifactStreamClientFactory: ArtifactStreamClientFactory = () => ({
    applyUpdate: () => undefined,
    awareness: () => undefined,
    close: () => undefined,
  });
  const laneSelection: EpicLaneSelectionSources = {
    support: () => "supported",
    subscribeSupport: () => () => undefined,
    stateStreamClientFactory,
    statusStreamClientFactory,
    artifactStreamClientFactory,
    unaries: absentLaneUnaries(),
  };
  const factories: EpicRuntimeStreamFactories = {
    laneSelection,
  };
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker(factories).createWorker(),
  );
}

function taskSubscription(
  socket: PoolEndpointSocket,
  method: "epic.status.subscribe" | "epic.state.subscribe",
  occurrence: number,
): { readonly streamId: number } {
  const subscription = socket.subscriptions
    .filter((candidate) => candidate.method === method)
    .at(occurrence);
  if (subscription === undefined) {
    throw new Error(`expected the ${method} wire subscription`);
  }
  return subscription;
}

function refuseComputerTaskLane(status: EpicStatusStreamCallbacks): void {
  status.onConnectionStatus(
    "closed",
    {
      kind: "fatalError",
      details: {
        code: "INCOMPATIBLE",
        reason: "The computer cannot serve the task status lane",
        incompatibleMethods: null,
        upgradeGuidance: {
          clientShouldUpgrade: false,
          hostShouldUpgrade: true,
        },
      },
      signInVerdict: null,
    },
    null,
    null,
  );
}

function refusePoolTaskOpen(
  socket: PoolEndpointSocket,
  status: { readonly streamId: number },
): void {
  act(() => {
    socket.sendFatal(status.streamId, {
      code: "EPIC_NOT_FOUND",
      reason: "The task could not be opened in the cloud",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    });
  });
}

/** A no-op canvas-store write that still notifies every subscriber. */
function pokeCanvasStoreNoOp(): void {
  useEpicCanvasStore.setState((state) => ({ ...state }));
}

/** Flips the effective host away and back - every input `requestReconcileAll` wakes. */
function pokeSelectionAuthority(): void {
  setTestEffectiveHost("host-b", true);
  setTestEffectiveHost("host-a", true);
}

/**
 * A genuine no-op selection-authority notification: same `effectiveHostId`,
 * same `attached`, so `requestReconcileAll` wakes every entry but no entry's
 * run key can change. Unlike `pokeSelectionAuthority`, which legitimately
 * moves the target host (and so legitimately restarts a NOT-suspended run),
 * this is the poke a "notifications alone add no attempts" assertion needs.
 */
function pokeSelectionAuthorityNoOp(): void {
  notifyTestSelectionSubscribers();
}

type DesktopOwnershipClaimForTests = (
  tabId: string,
  epicId: string,
) => Promise<DesktopOwnershipClaimResult>;

interface TestDesktopBridgeCalls {
  readonly claims: Array<{ readonly tabId: string; readonly epicId: string }>;
  readonly releases: string[];
  readonly focusRequests: string[];
}

/**
 * A minimal `DesktopWindowsBridge` whose `ownership.claim` is supplied by the
 * caller, so a test can control exactly when (and how) a claim resolves. Only
 * the members the controller actually reads are made to do anything; the rest
 * satisfy the interface inertly.
 */
function createTestDesktopBridge(
  calls: TestDesktopBridgeCalls,
  claim: DesktopOwnershipClaimForTests,
): DesktopWindowsBridge {
  // STATEFUL, unlike an unconditional `[]`: a granted claim records an entry,
  // a release removes it, and `snapshot()` reports the current set. This is
  // what the registry's release listener
  // (`releaseDesktopEpicOwnershipForEpic` in
  // `@/lib/windows/desktop-epic-ownership`) reads to release every entry for
  // an evicted/disposed epic - an unconditional `[]` here silently defeated
  // that release path for every suite in this file, because `snapshot()`
  // never reported the grant that a cap eviction or a sign-out needed to walk.
  const records = new Map<string, DesktopOwnershipEntry>();
  return {
    windowId: "window-under-test",
    list: () => Promise.resolve([]),
    onChange: () => ({ dispose: () => undefined }),
    requestNew: () => Promise.resolve(),
    requestFocus: (windowId) => {
      calls.focusRequests.push(windowId);
      return Promise.resolve();
    },
    requestClose: () => Promise.resolve(),
    requestOpenEpicInNewWindow: () =>
      Promise.resolve({
        result: "moved" as const,
        windowId: "window-elsewhere",
      }),
    ownership: {
      snapshot: () => Promise.resolve(Array.from(records.values())),
      claim: (tabId, epicId) => {
        calls.claims.push({ tabId, epicId });
        return claim(tabId, epicId).then((result) => {
          if (result.ok) {
            records.set(tabId, {
              tabId,
              epicId,
              windowId: "window-under-test",
            });
          }
          return result;
        });
      },
      release: (tabId) => {
        calls.releases.push(tabId);
        records.delete(tabId);
        return Promise.resolve();
      },
      onChange: () => ({ dispose: () => undefined }),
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
      update: (_patch: DesktopPerWindowStatePatch) => Promise.resolve(),
      onChange: () => ({ dispose: () => undefined }),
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
      onChange: () => ({ dispose: () => undefined }),
    },
  };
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

it("preserves a sealed pool's displayed writer across a pending return retry", async () => {
  const restore = prepareHeldBodyReleaseWorld();
  onTestFinished(() => {
    restore();
    getEpicSessionController().__resetForTests();
  });
  const name = "pending-return-redial-authority";
  const epicId = `epic-${name}`;
  const rig = await openReleaseRig({
    name,
    paragraphs: ["published words"],
    staysOnComputer: false,
    minors: { pool: 5, computer: 5 },
  });
  const registry = __getOpenEpicRegistryForTests();
  const controller = getEpicSessionController();
  const source = registry.peek(epicId);
  assertTestFixture(source, "expected the displayed pool source");
  const values: ("writable" | "lost" | undefined)[] = [];
  const stop = source.store.subscribe((state) => {
    values.push(state.displayedWriterByArtifactId[rig.artifactId]);
  });
  onTestFinished(stop);
  expect(
    source.store.getState().displayedWriterByArtifactId[rig.artifactId],
  ).toBe("writable");
  await rig.beginComputerReturn();
  await rig.sealPool();
  expect(controller.readEntryStatusForTests(epicId)?.hasPendingSuccessor).toBe(
    true,
  );
  expect(
    source.store.getState().displayedWriterByArtifactId[rig.artifactId],
  ).toBe("writable");
  act(() => controller.retry(epicId));
  await waitFor(() =>
    expect(
      controller.readEntryStatusForTests(epicId)?.hasPendingSuccessor,
    ).toBe(true),
  );
  expect(registry.peek(epicId)).toBe(source);
  expect(values.every((value) => value === "writable")).toBe(true);
  expect(
    source.store.getState().displayedWriterByArtifactId[rig.artifactId],
  ).toBe("writable");
  await rig.abandonComputerReturn();
  expect(
    source.store.getState().displayedWriterByArtifactId[rig.artifactId],
  ).toBe("lost");
}, 20_000);

describe("EpicSessionController: session lifecycle with no surface mounted", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  let constructionCount = 0;

  beforeEach(() => {
    poolReplacementDisposition.current = null;
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    setTestEffectiveHost("host-a", true);

    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    constructionCount = 0;
    __setEpicRuntimeWorkerFactoryForTests(() => {
      constructionCount += 1;
      if (previousWorkerFactory === null) {
        throw new Error("expected the setup worker factory to be installed");
      }
      return previousWorkerFactory();
    });
  });

  afterEach(() => {
    poolReplacementDisposition.current = null;
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    resetCanvasStore();
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    resetAuth("signed-out", null);
    vi.useRealTimers();
  });

  it("swap without activate: an unnamed tab opened in the background acquires a session with no provider mounted", () => {
    const EPIC_ID = "epic-swap-no-activate";
    const controller = getEpicSessionController();

    useEpicCanvasStore.getState().markEpicTitlePending(EPIC_ID, "");
    useEpicCanvasStore.getState().openEpicTabInBackground(EPIC_ID, "");
    __syncEpicParkingOpenTabsForTests();

    const tabId = useEpicCanvasStore
      .getState()
      .openTabOrder.find(
        (id) => useEpicCanvasStore.getState().tabsById[id]?.epicId === EPIC_ID,
      );
    expect(tabId).not.toBeUndefined();
    expect(useEpicCanvasStore.getState().tabsById[tabId ?? ""]?.name).toBe("");

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    expect(fakeDurableStreamTransports().records).toHaveLength(1);

    const status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status).not.toBeNull();
    expect(status?.hasSession).toBe(true);
    expect(status?.demandHeld).toBe(true);
    expect(status?.metadataHold).toBe(true);
    expect(status?.suspended).toBe(false);
  });

  it.each(["enrolment_broken", "host_claimed", null] as const)(
    "does not revalidate sign-in when host-token epic closes (%s)",
    async (doorReason) => {
      const streams: LaneSessionDriver[] = [];
      const revalidateAuth = vi.fn();
      installTestLaneEpicSessions(streams);
      installTestEpicSessionEnvironment({
        ...defaultTestEpicSessionEnvironment(),
        revalidateAuth,
      });
      openTestEpicTab("tab-host-token-close", "epic-host-token-close", "");
      await waitFor(() => expect(streams).toHaveLength(1));
      const stream = streams.at(0);
      if (stream === undefined) throw new Error("expected an epic stream");

      act(() => {
        stream
          .statusCallbacks()
          .onConnectionStatus(
            "closed",
            unauthorizedEpicClose(doorReason),
            null,
            null,
          );
      });

      expect(revalidateAuth).not.toHaveBeenCalled();
    },
  );

  it("still revalidates sign-in when the pool status lane closes unauthorized", async () => {
    const statusCapture: { callbacks: EpicStatusStreamCallbacks | null } = {
      callbacks: null,
    };
    const revalidateAuth = vi.fn();
    installPoolStatusLaneFactory(
      (callbacks) => {
        statusCapture.callbacks = callbacks;
      },
      () => undefined,
    );
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      revalidateAuth,
    });
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab("tab-pool-close", "epic-pool-close", "");
    await waitFor(() => expect(statusCapture.callbacks).not.toBeNull());
    const callbacks = statusCapture.callbacks;
    assertTestFixture(callbacks, "expected the pool status lane");

    act(() => {
      callbacks.onConnectionStatus(
        "closed",
        unauthorizedEpicClose(null),
        null,
        null,
      );
    });

    expect(revalidateAuth).toHaveBeenCalledTimes(1);
  });

  it("keeps the displayed task when a replacement computer refuses the required task lane", async () => {
    const epicId = "epic-computer-lane-refused";
    const tabId = "tab-computer-lane-refused";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const streams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(streams);
    openTestEpicTab(tabId, epicId, "");
    controller.attachSurface(epicId, tabId);
    await waitFor(() => expect(streams).toHaveLength(1));
    act(() => serveTestLaneEpicTask(streams[0]));
    const displayed = registry.peek(epicId);
    assertTestFixture(displayed, "expected the displayed computer task");

    setTestEffectiveHost("host-b", true);
    await waitFor(() => expect(streams).toHaveLength(2));
    act(() => {
      const records = streams[1].stateCallbacks();
      records.onConnectionStatus("open", null, null, null);
      records.onSnapshot(stateLaneSnapshot("computer-b", "Task B"));
    });
    expect(registry.peek(epicId)).toBe(displayed);

    act(() => refuseComputerTaskLane(streams[1].statusCallbacks()));

    await waitFor(() =>
      expect(
        controller.readTabSnapshot(epicId, tabId).presentation,
      ).toMatchObject({
        kind: "failed",
        targetHostId: "host-b",
      }),
    );
    expect(registry.peek(epicId)).toBe(displayed);
    expect(controller.readTabSnapshot(epicId, tabId).handle).toBe(displayed);
  });

  it.each(["records first", "status first"] as const)(
    "keeps the displayed computer task until the next host's lanes agree (%s)",
    async (order) => {
      const epicId = "epic-computer-lane-join";
      const tabId = "tab-computer-lane-join";
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const streams: LaneSessionDriver[] = [];
      installTestLaneEpicSessions(streams);
      openTestEpicTab(tabId, epicId, "");
      controller.attachSurface(epicId, tabId);
      await waitFor(() => expect(streams).toHaveLength(1));
      act(() => serveTestLaneEpicTask(streams[0]));
      const displayed = registry.peek(epicId);
      assertTestFixture(displayed, "expected the displayed computer task");

      setTestEffectiveHost("host-b", true);
      await waitFor(() => expect(streams).toHaveLength(2));
      const records = streams[1].stateCallbacks();
      const status = streams[1].statusCallbacks();
      act(() => {
        records.onConnectionStatus("open", null, null, null);
        status.onConnectionStatus("open", null, null, null);
      });
      const serveRecords = (epoch: string) =>
        records.onSnapshot(stateLaneSnapshot(epoch, "Task B"));
      const serveStatus = () =>
        status.onSnapshot(statusLaneSnapshot("computer-b"), true);
      if (order === "records first") {
        act(() => serveRecords("older-epoch"));
        expect(registry.peek(epicId)).toBe(displayed);
        act(serveStatus);
      } else {
        act(serveStatus);
        expect(registry.peek(epicId)).toBe(displayed);
        act(() => serveRecords("older-epoch"));
      }
      expect(registry.peek(epicId)).toBe(displayed);

      act(() => serveRecords("computer-b"));
      await waitFor(() =>
        expect(controller.readTabSnapshot(epicId, tabId)).toMatchObject({
          sessionHostId: "host-b",
          presentation: { kind: "ready" },
        }),
      );
      const replacement = registry.peek(epicId);
      expect(replacement).not.toBe(displayed);
      expect(replacement?.store.getState().permissionRole).toBe("owner");
    },
  );

  it("keeps the computer task published until a complete pool status and task snapshot, then follows a returning computer", async () => {
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const computerStreams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(computerStreams);
    openTestEpicTab("tab-pool-repoint", "epic-pool-repoint", "");
    controller.attachSurface("epic-pool-repoint", "tab-pool-repoint");
    await waitFor(() => expect(computerStreams).toHaveLength(1));
    const initialComputerStream = computerStreams[0];
    act(() => serveTestLaneEpicTask(initialComputerStream));
    const initialComputerHandle = registry.peek("epic-pool-repoint");
    assertTestFixture(
      initialComputerHandle,
      "expected initial computer task handle",
    );

    const poolCallbacks: {
      status: EpicStatusStreamCallbacks | null;
      state: EpicStateStreamCallbacks | null;
    } = { status: null, state: null };
    installPoolStatusLaneFactory(
      (callbacks) => {
        poolCallbacks.status = callbacks;
      },
      (callbacks) => {
        poolCallbacks.state = callbacks;
      },
    );
    setTestEffectiveHost(POOL_HOST_ID, true);
    await waitFor(() => {
      expect(poolCallbacks.status).not.toBeNull();
      expect(poolCallbacks.state).not.toBeNull();
    });
    expect(registry.peek("epic-pool-repoint")).toBe(initialComputerHandle);
    expect(
      controller.readTabSnapshot("epic-pool-repoint", "tab-pool-repoint")
        .presentation.kind,
    ).toBe("establishing");

    const poolStatus = poolCallbacks.status;
    const poolState = poolCallbacks.state;
    if (poolStatus === null || poolState === null) {
      throw new Error("expected the pool task lanes");
    }
    act(() => {
      poolStatus.onConnectionStatus("open", null, null, null);
      poolState.onConnectionStatus("open", null, null, null);
      poolStatus.onSnapshot(statusLaneSnapshot("pool-epoch-1"), true);
    });
    expect(registry.peek("epic-pool-repoint")).toBe(initialComputerHandle);
    act(() => {
      poolState.onSnapshot(stateLaneSnapshot("pool-epoch-1", "Pool task"));
    });
    await waitFor(() => {
      const current = registry.peek("epic-pool-repoint");
      expect(current).not.toBeNull();
      expect(current).not.toBe(initialComputerHandle);
    });
    const poolHandle = registry.peek("epic-pool-repoint");
    assertTestFixture(poolHandle, "expected pool task handle");
    expect(
      controller.readTabSnapshot("epic-pool-repoint", "tab-pool-repoint")
        .handle,
    ).toBe(poolHandle);

    const returningComputerLanes: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(returningComputerLanes);
    setTestEffectiveHost("host-b", true);
    await waitFor(() => expect(returningComputerLanes).toHaveLength(1));
    const returningComputerStream = returningComputerLanes[0];
    act(() => serveTestLaneEpicTask(returningComputerStream));
    await waitFor(() => {
      const current = registry.peek("epic-pool-repoint");
      expect(current).not.toBeNull();
      expect(current).not.toBe(poolHandle);
    });
    expect(
      controller.readTabSnapshot("epic-pool-repoint", "tab-pool-repoint")
        .sessionHostId,
    ).toBe("host-b");
  });

  it.each([
    {
      name: "last computer",
      createHostId: "host-a",
      initialServingHostId: "host-a",
      nextServingHostId: POOL_HOST_ID,
    },
    {
      name: "team sandbox while pool serves the app",
      createHostId: "host-team",
      initialServingHostId: POOL_HOST_ID,
      nextServingHostId: "host-b",
    },
  ])(
    "retires the $name create seed on the next serving peer move",
    async ({ createHostId, initialServingHostId, nextServingHostId }) => {
      const EPIC_ID = `epic-created-on-${createHostId}`;
      const TAB_ID = `tab-created-on-${createHostId}`;
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      clearSessionCreatedEpics();
      markEpicCreatedThisSession(EPIC_ID, createHostId);
      setTestEffectiveHost(initialServingHostId, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "Created task");
      controller.attachSurface(EPIC_ID, TAB_ID);

      try {
        await waitFor(() => expect(spy.sessions).toHaveLength(1));
        const seededSession = spy.sessions.at(0);
        assertPoolTaskLanes(
          seededSession,
          "expected the create-host task lanes",
        );
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.targetHostId,
        ).toBe(createHostId);
        expect(
          fakeDurableStreamTransports().records.map((record) => record.hostId),
        ).toEqual([createHostId]);
        act(() => {
          seededSession.status.onConnectionStatus("open", null, null, null);
          seededSession.state.onConnectionStatus("open", null, null, null);
          seededSession.status.onSnapshot(
            statusLaneSnapshot("seed-epoch"),
            true,
          );
          seededSession.state.onSnapshot(
            stateLaneSnapshot("seed-epoch", "Created task"),
          );
        });
        await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
        const seededHandle = registry.peek(EPIC_ID);
        assertTestFixture(seededHandle, "expected the create-host handle");

        setTestEffectiveHost(nextServingHostId, true);
        await waitFor(() => expect(spy.sessions).toHaveLength(2));
        const successor = spy.sessions.at(1);
        assertPoolTaskLanes(
          successor,
          "expected a session on the moved serving peer",
        );
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.targetHostId,
        ).toBe(nextServingHostId);
        expect(
          fakeDurableStreamTransports().records.map((record) => record.hostId),
        ).toEqual([createHostId, nextServingHostId]);
        expect(registry.peek(EPIC_ID)).toBe(seededHandle);
        act(() => {
          successor.status.onConnectionStatus("open", null, null, null);
          successor.state.onConnectionStatus("open", null, null, null);
          successor.status.onSnapshot(
            statusLaneSnapshot("successor-epoch"),
            true,
          );
          successor.state.onSnapshot(
            stateLaneSnapshot("successor-epoch", "Created task"),
          );
        });
        await waitFor(() => {
          const current = registry.peek(EPIC_ID);
          expect(current).not.toBeNull();
          expect(current).not.toBe(seededHandle);
        });
        expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).sessionHostId).toBe(
          nextServingHostId,
        );
      } finally {
        clearSessionCreatedEpics();
      }
    },
  );

  it.each(["same-generation", "same-guid-new-generation-reset"] as const)(
    "recomputes an unheld carry after a stale apply refusal (%s)",
    async (race) => {
      const rig = await openDirtyComputerBodyRig({
        epicId: `epic-unheld-apply-peer-race-${race}`,
        tabId: `tab-unheld-apply-peer-race-${race}`,
        artifactId: `spec-unheld-apply-peer-race-${race}`,
        sourceEpoch: "unheld-apply-source-epoch",
        sourceGuid: "unheld-apply-source-guid",
        sourceClientId: 1201,
        mountedSourceHold: false,
        sourceSeed: (artifactId, clientId) =>
          paragraphBodyDoc(artifactId, "Alpha", clientId),
        sourceEdit: null,
      });
      const sourceFragment = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(sourceFragment, "expected the unheld source body");
      const sourceText = firstArtifactParagraphText(sourceFragment);
      sourceText.insert(sourceText.length, " X");
      const sourceWorker = rig.spy.workers.at(0);
      assertTestFixture(sourceWorker, "expected the unheld source worker");
      await sourceWorker.flush();
      await waitFor(() => expect(rig.sourceLane.updates).toHaveLength(1));
      const targetEpoch = "unheld-apply-target-epoch";
      const targetGuid = "unheld-apply-target-guid";
      const applyGatePromise = gateNextRuntimeWorkerBodyCarryAdmissionSequence(
        rig.spy,
        [
          { point: "request", admission: "apply", docGuidFilter: targetGuid },
          { point: "request", admission: "apply", docGuidFilter: targetGuid },
          { point: "request", admission: "apply", docGuidFilter: targetGuid },
        ],
      );
      const successor = await openPoolCarrySuccessor(rig, targetEpoch);
      const seed = paragraphBodyDoc(rig.artifactId, "Alpha", 1202);
      onTestFinished(() => seed.destroy());
      deliverArtifactDoc(successor.firstLane, targetEpoch, targetGuid, seed);
      await successor.worker.flush();
      const gate = await applyGatePromise;
      const staleApply = await gate.waitUntilHeld(0);
      expect(staleApply.admission).toBe("apply");
      expect(staleApply.update).not.toBeNull();
      const pinBodyCarry = successor.handle.pinBodyCarry;
      assertTestFixture(
        pinBodyCarry,
        "expected the destination worker carry pin",
      );
      const destinationPin = pinBodyCarry(new AbortController().signal, {
        artifactId: rig.artifactId,
      });
      const destinationManifest = await destinationPin.manifest;
      expect(destinationManifest.bodyComplete).toBe(true);
      expect(destinationManifest.bodies).toEqual([]);
      expect(successor.firstLane.updates).toHaveLength(0);
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
        rig.sourceHandle,
      );

      let destinationLane = successor.firstLane;
      const peer = new Y.Doc();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(seed));
      onTestFinished(() => peer.destroy());
      const peerText = firstArtifactParagraphText(
        peer.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      );
      peerText.insert(0, "Peer ");
      const peerUpdate = Y.encodeStateAsUpdate(peer, Y.encodeStateVector(seed));
      deliverArtifactDocUpdate(
        successor.firstLane,
        targetEpoch,
        targetGuid,
        peerUpdate,
      );
      await successor.worker.flush();
      expect(successor.firstLane.updates).toHaveLength(0);
      if (race === "same-guid-new-generation-reset") {
        const beforeReset =
          successor.handle.store.getState().artifactRooms
            .bodyGenerationByArtifactId?.[rig.artifactId];
        assertTestFixture(beforeReset, "expected the pre-reset generation");
        reportBodyMoved(successor.firstLane, targetEpoch);
        await waitFor(() =>
          expect(successor.session.bodyLanes).toHaveLength(2),
        );
        const resetLane = successor.session.bodyLanes.at(1);
        assertTestFixture(resetLane, "expected the same-GUID reset lane");
        destinationLane = resetLane;
        deliverArtifactDoc(resetLane, targetEpoch, targetGuid, peer);
        await successor.worker.flush();
        await waitFor(() =>
          expect(
            successor.handle.store.getState().artifactRooms
              .bodyGenerationByArtifactId?.[rig.artifactId],
          ).toBeGreaterThan(beforeReset),
        );
      }
      const residentBeforeApply = successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(residentBeforeApply, "expected the successor resident");
      expect(artifactParagraphTexts(residentBeforeApply)).toEqual([
        "Peer Alpha",
      ]);
      gate.release(0);
      await successor.worker.flush();
      const retry = await gate.waitUntilHeld(1);
      expect(retry.admission).toBe("apply");

      const beforeSecondPeer = Y.encodeStateVector(peer);
      firstArtifactParagraphText(
        peer.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      ).insert(0, "New ");
      const afterRefusalUpdate = Y.encodeStateAsUpdate(peer, beforeSecondPeer);
      deliverArtifactDocUpdate(
        destinationLane,
        targetEpoch,
        targetGuid,
        afterRefusalUpdate,
      );
      await successor.worker.flush();
      expect(destinationLane.updates).toHaveLength(0);

      gate.release(1);
      const finalRetry = await gate.waitUntilHeld(2);
      expect(finalRetry.admission).toBe("apply");
      expect(finalRetry.generation).toBe(
        successor.handle.store.getState().artifactRooms
          .bodyGenerationByArtifactId?.[rig.artifactId],
      );
      expect(destinationLane.updates).toHaveLength(0);
      gate.release(2);
      await successor.worker.flush();

      await waitFor(() => expect(destinationLane.updates).toHaveLength(1));
      const accepted = destinationLane.updates.at(0);
      assertTestFixture(accepted, "expected the fresh unheld carry");
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
        rig.sourceHandle,
      );
      const result = new Y.Doc();
      Y.applyUpdate(result, Y.encodeStateAsUpdate(peer));
      Y.applyUpdate(result, accepted.update);
      onTestFinished(() => result.destroy());
      expect(
        artifactParagraphTexts(
          result.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual(["New Peer Alpha", "Alpha X"]);
      deliverArtifactDocAck(
        destinationLane,
        targetEpoch,
        targetGuid,
        encodeDocStateVectorBase64(result),
      );
      await successor.worker.flush();
      await waitFor(() =>
        expect(rig.registry.bodyCarrySources(rig.epicId)).not.toContain(
          rig.sourceHandle,
        ),
      );
    },
  );

  it("keeps an applied unheld carry in custody while a compatible successor starts", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-unheld-positive-apply-successor",
      tabId: "tab-unheld-positive-apply-successor",
      artifactId: "spec-unheld-positive-apply-successor",
      sourceEpoch: "unheld-positive-source-epoch",
      sourceGuid: "unheld-positive-source-guid",
      sourceClientId: 1211,
      mountedSourceHold: false,
      sourceSeed: (artifactId, clientId) =>
        paragraphBodyDoc(artifactId, "Alpha", clientId),
      sourceEdit: null,
    });
    const sourceFragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(sourceFragment, "expected the unheld source body");
    const sourceText = firstArtifactParagraphText(sourceFragment);
    sourceText.insert(sourceText.length, " X");
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the unheld source worker");
    await sourceWorker.flush();
    await waitFor(() => expect(rig.sourceLane.updates).toHaveLength(1));

    const firstEpoch = "unheld-positive-first-epoch";
    const firstGuid = "unheld-positive-first-guid";
    const replyGatePromise = gateNextRuntimeWorkerBodyCarryAdmission(
      rig.spy,
      "reply",
      "apply",
      firstGuid,
    );
    const first = await openPoolCarrySuccessor(rig, firstEpoch);
    const firstSeed = paragraphBodyDoc(rig.artifactId, "Alpha", 1212);
    onTestFinished(() => firstSeed.destroy());
    deliverArtifactDoc(first.firstLane, firstEpoch, firstGuid, firstSeed);
    await first.worker.flush();
    const replyGate = await replyGatePromise;
    const applied = await replyGate.waitUntilHeld(0);
    expect(applied.admission).toBe("apply");
    expect(applied.reply).toEqual({ covered: false, admitted: true });
    const firstWrite = first.firstLane.updates.at(0);
    assertTestFixture(firstWrite, "expected the applied first successor write");
    expect(Array.from(firstWrite.update)).toEqual(
      Array.from(applied.update ?? new Uint8Array()),
    );
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );

    const nextApplyGatePromise = gateNextRuntimeWorkerBodyCarryAdmission(
      rig.spy,
      "request",
      "apply",
      undefined,
    );
    const previousSessionCount = rig.spy.sessions.length;
    setTestEffectiveHost("host-b", true);
    const second = await openFreshCarrySuccessorTask(rig, {
      outgoingHandle: first.handle,
      previousSessionCount,
      authorityEpoch: "unheld-positive-second-epoch",
      title: "Body carry race second successor",
    });
    const secondSeed = new Y.Doc();
    Y.applyUpdate(secondSeed, Y.encodeStateAsUpdate(firstSeed));
    onTestFinished(() => secondSeed.destroy());
    deliverArtifactDoc(
      second.firstLane,
      "unheld-positive-second-epoch",
      "unheld-positive-second-guid",
      secondSeed,
    );
    await second.worker.flush();
    const nextApplyGate = await nextApplyGatePromise;
    expect(
      nextApplyGate
        .observedRequests()
        .filter((request) => request.update !== null),
    ).toEqual([]);
    expect(second.firstLane.updates).toHaveLength(0);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );

    replyGate.release(0);
    await first.worker.flush();
    await second.worker.flush();
    const replayedApply = await nextApplyGate.waitUntilHeld(0);
    expect(replayedApply.admission).toBe("apply");
    expect(Array.from(replayedApply.update ?? new Uint8Array())).toEqual(
      Array.from(firstWrite.update),
    );
    expect(second.firstLane.updates).toHaveLength(0);
    nextApplyGate.release(0);
    await second.worker.flush();
    await waitFor(() => expect(second.firstLane.updates).toHaveLength(1));
    const secondWrite = second.firstLane.updates.at(0);
    assertTestFixture(
      secondWrite,
      "expected the replayed second successor write",
    );
    expect(Array.from(secondWrite.update)).toEqual(
      Array.from(firstWrite.update),
    );
    const secondFragment = second.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(secondFragment, "expected the second successor body");
    expect(artifactParagraphTexts(secondFragment)).toEqual(["Alpha X"]);
    assertTestFixture(
      secondFragment.doc,
      "expected an attached successor fragment",
    );
    const currentSeedVector = encodeDocStateVectorBase64(secondFragment.doc);
    deliverArtifactDocAck(
      second.firstLane,
      "unheld-positive-second-epoch",
      "unheld-positive-second-guid",
      currentSeedVector,
    );
    await second.worker.flush();
    await waitFor(() =>
      expect(rig.registry.bodyCarrySources(rig.epicId)).not.toContain(
        rig.sourceHandle,
      ),
    );
  });

  it("waits on an unknown pool manifest, then opens all three real task lanes", async () => {
    const EPIC_ID = "epic-pool-manifest-gate";
    const TAB_ID = "tab-pool-manifest-gate";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const endpoint = new FakePoolEndpoint("wss://pool-t8.test/manifest-gate", {
      omittedStreamMethods: [],
      acknowledgeOpen: false,
    });
    const rig = installRealPoolEndpointEnvironment(endpoint, null);
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(endpoint.sockets).toHaveLength(1));
    const socket = endpoint.sockets.at(0);
    assertTestFixture(socket, "expected the pool manifest socket");
    const transport = rig.transports.at(0);
    assertTestFixture(transport, "expected the acquired pool transport");
    const worker = rig.workers.at(0);
    assertTestFixture(worker, "expected the proxied runtime worker");
    await worker.flush();
    expect(
      transport.remoteTransport.streamClient.getMethodSupport(
        "epic.status.subscribe",
      ),
    ).toBe("unknown");
    expect(
      transport.remoteTransport.streamClient.getMethodSupport(
        "epic.state.subscribe",
      ),
    ).toBe("unknown");
    expect(
      transport.remoteTransport.streamClient.getMethodSupport(
        "artifact.subscribe",
      ),
    ).toBe("unknown");
    expect(socket.subscriptions).toEqual([]);
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind).toBe(
      "establishing",
    );
    expect(socket.subscriptions.map(({ method }) => method)).not.toContain(
      "epic.subscribe",
    );

    endpoint.setAcknowledgeOpen(true);
    socket.sendOpenAck();
    await waitFor(() => {
      expect(socket.subscriptions.map((stream) => stream.method)).toEqual(
        expect.arrayContaining([
          "epic.status.subscribe",
          "epic.state.subscribe",
        ]),
      );
    });
    expect(
      transport.remoteTransport.streamClient.getMethodSupport(
        "epic.status.subscribe",
      ),
    ).toBe("supported");
    expect(
      transport.remoteTransport.streamClient.getMethodSupport(
        "epic.state.subscribe",
      ),
    ).toBe("supported");
    expect(
      transport.remoteTransport.streamClient.getMethodSupport(
        "artifact.subscribe",
      ),
    ).toBe("supported");
    sendPoolTaskSnapshots(socket, "manifest-epoch", "Manifest task");
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const handle = registry.peek(EPIC_ID);
    assertTestFixture(handle, "expected the real proxied task handle");
    const releaseBody = handle.store
      .getState()
      .acquireArtifactBodyLease("manifest-artifact");
    await waitFor(() => {
      expect(socket.subscriptions.map((stream) => stream.method)).toContain(
        "artifact.subscribe",
      );
    });
    expect(socket.subscriptions.map((stream) => stream.method)).toEqual(
      expect.arrayContaining([
        "epic.status.subscribe",
        "epic.state.subscribe",
        "artifact.subscribe",
      ]),
    );
    expect(socket.subscriptions.map((stream) => stream.method)).not.toContain(
      "epic.subscribe",
    );
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind).toBe(
      "ready",
    );
    releaseBody();
  });

  it.each([
    {
      label: "artifact only",
      id: "artifact-only",
      omittedStreamMethods: ["artifact.subscribe"],
      expectedStateSupport: "supported",
    },
    {
      label: "state and artifact",
      id: "state-and-artifact",
      omittedStreamMethods: ["epic.state.subscribe", "artifact.subscribe"],
      expectedStateSupport: "unsupported",
    },
  ] as const)(
    "fails an unpublished pool candidate when $label methods are absent",
    async ({ id, omittedStreamMethods, expectedStateSupport }) => {
      const EPIC_ID = `epic-pool-${id}-manifest`;
      const TAB_ID = `tab-pool-${id}-manifest`;
      const endpoint = new FakePoolEndpoint(
        `wss://pool-t8.test/${id}-manifest`,
        {
          omittedStreamMethods,
          acknowledgeOpen: true,
        },
      );
      const rig = installRealPoolEndpointEnvironment(endpoint, null);
      const controller = getEpicSessionController();
      setTestEffectiveHost(POOL_HOST_ID, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "");
      controller.attachSurface(EPIC_ID, TAB_ID);

      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
        ).toBe("failed");
      });
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBeNull();
      const transport = rig.transports.at(0);
      assertTestFixture(transport, "expected the partial-manifest transport");
      expect(
        transport.remoteTransport.streamClient.getMethodSupport(
          "epic.status.subscribe",
        ),
      ).toBe("supported");
      expect(
        transport.remoteTransport.streamClient.getMethodSupport(
          "epic.state.subscribe",
        ),
      ).toBe(expectedStateSupport);
      expect(
        transport.remoteTransport.streamClient.getMethodSupport(
          "artifact.subscribe",
        ),
      ).toBe("unsupported");
      const socket = endpoint.sockets.at(0);
      assertTestFixture(socket, "expected the partial-manifest socket");
      expect(socket.subscriptions).toEqual([]);
    },
  );

  it("retires the pending pool candidate when the outgoing computer leaves the directory", async () => {
    const epicId = "epic-owner-removed-during-repoint";
    const tabId = "tab-owner-removed-during-repoint";
    const hostId = "host-a";
    const artifactId = "spec-unsynced-outgoing";
    const authority = mountTestSelectionAuthority({
      hosts: [
        { hostId, kind: "remote", teamOwned: false, route: "relay" as const },
      ],
      readyComputers: [hostId],
    });
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    const constructWorker = getEpicRuntimeWorkerFactoryOverride();
    assertTestFixture(constructWorker, "expected the task worker spy");
    const closuresAtReplacement: boolean[][] = [];
    __setEpicRuntimeWorkerFactoryForTests(() => {
      const pending = spy.sessions.at(1);
      if (pending !== undefined) {
        closuresAtReplacement.push([pending.statusClosed, pending.stateClosed]);
      }
      return constructWorker();
    });
    const hostEntry = { ...mockRemoteHostEntry, hostId };
    const findById = (id: string) =>
      authority.fleetComputers().some((host) => host.hostId === id)
        ? hostEntry
        : null;
    const rowListeners = new Set<() => void>();
    installHostConnectionRegistrySource({
      directory: {
        findById,
        onDirectoryChanged: (listener) => {
          rowListeners.add(listener);
          return { dispose: () => rowListeners.delete(listener) };
        },
      },
      leases: null,
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      messenger: new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => "task-repoint",
        handlers: {},
      }),
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: findById,
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
    );
    followSignedInRequestContext(spine);
    const outgoingClient = spine.createRequesterForHostId(hostId);
    const poolClient = spine.createRequesterForHostId(POOL_HOST_ID);
    const clients = new Map([
      [hostId, outgoingClient],
      [POOL_HOST_ID, poolClient],
    ]);
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (id) => clients.get(id) ?? null,
    });
    onTestFinished(() => {
      resetHostConnectionRegistryForTest();
      spine.dispose();
    });
    openTestEpicTab(tabId, epicId, "Held computer task");
    controller.attachSurface(epicId, tabId);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const source = spy.sessions.at(0);
    assertPoolTaskLanes(source, "expected the computer task lanes");
    act(() => {
      source.status.onConnectionStatus("open", null, null, null);
      source.state.onConnectionStatus("open", null, null, null);
      source.status.onSnapshot(statusLaneSnapshot("computer-epoch"), true);
      source.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: "computer-epoch",
          title: "Held computer task",
          artifactId,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() =>
      expect(controller.readTabSnapshot(epicId, tabId).presentation.kind).toBe(
        "ready",
      ),
    );
    const held = registry.peek(epicId);
    assertTestFixture(held, "expected the held computer handle");
    const releaseBody = held.store
      .getState()
      .acquireArtifactBodyLease(artifactId);
    onTestFinished(releaseBody);
    await waitFor(() => expect(source.bodyLanes).toHaveLength(1));
    const bodyLane = source.bodyLanes.at(0);
    assertTestFixture(bodyLane, "expected the computer body lane");
    const body = new Y.Doc();
    body
      .getXmlFragment(artifactBodyFragmentName(artifactId))
      .insert(0, [new Y.XmlText("computer body")]);
    deliverArtifactDoc(bodyLane, "computer-epoch", "computer-guid", body);
    body.destroy();
    await waitFor(() =>
      expect(
        held.store.getState().getArtifactBodyAvailability(artifactId),
      ).toBe("ready"),
    );
    const fragment = held.store.getState().getArtifactFragment(artifactId);
    assertTestFixture(fragment, "expected the outgoing body");
    fragment.insert(fragment.length, [new Y.XmlText(" with unsynced edit")]);
    await waitFor(() => expect(registry.hasUnsyncedEdits(epicId)).toBe(true));

    act(() => {
      authority.loseSession(hostId);
      authority.advance(EFFECTIVE_HOST_POST_SESSION_CEILING_MS);
    });
    expect(authority.snapshot().servingPeer).toEqual({ kind: "pool" });
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const first = spy.sessions.at(1);
    assertPoolTaskLanes(first, "expected the first pool candidate");
    expect(first.statusClosed).toBe(false);
    expect(first.stateClosed).toBe(false);
    expect(registry.peek(epicId)).toBe(held);
    expect(
      controller.readTabSnapshot(epicId, tabId).presentation,
    ).toMatchObject({
      kind: "establishing",
      targetHostId: POOL_HOST_ID,
    });
    const publications: OpenEpicStoreHandle[] = [];
    const stopObserving = registry.subscribe(() => {
      const current = registry.peek(epicId);
      if (
        current !== null &&
        current !== held &&
        current !== publications.at(-1)
      ) {
        publications.push(current);
      }
    });
    onTestFinished(stopObserving);
    act(() => {
      authority.publishFleet([], null);
      for (const listener of rowListeners) listener();
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    const second = spy.sessions.at(2);
    assertPoolTaskLanes(second, "expected the second pool candidate");
    expect(closuresAtReplacement).toEqual([[true, true]]);
    expect(
      spy.sessions
        .slice(1)
        .filter((session) => !session.statusClosed && !session.stateClosed),
    ).toEqual([second]);
    expect(controller.readTabSnapshot(epicId, tabId)).toMatchObject({
      presentation: { kind: "establishing", targetHostId: POOL_HOST_ID },
      handle: held,
    });
    expect(publications).toEqual([]);

    act(() => {
      second.status.onConnectionStatus("open", null, null, null);
      second.status.onSnapshot(
        statusLaneSnapshot("pool-replacement-epoch"),
        true,
      );
    });
    expect(registry.peek(epicId)).toBe(held);
    expect(publications).toEqual([]);
    act(() => {
      second.state.onConnectionStatus("open", null, null, null);
      second.state.onSnapshot(
        stateLaneSnapshot("pool-replacement-epoch", "Pool task"),
      );
    });
    await waitFor(() =>
      expect(controller.readTabSnapshot(epicId, tabId).sessionHostId).toBe(
        POOL_HOST_ID,
      ),
    );
    expect(publications).toEqual([registry.peek(epicId)]);
    expect(registry.retainedCountForTests(epicId)).toBe(1);
    expect(registry.hasUnsyncedEdits(epicId)).toBe(true);
    expect(fragment.toJSON()).toBe("computer body with unsynced edit");
  });

  it("closes a replayed pool status lane after a deficient pre-snapshot reconnect", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-pool-deficient-reconnect-before-snapshot";
    const TAB_ID = "tab-pool-deficient-reconnect-before-snapshot";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const computerStreams: LaneSessionDriver[] = [];
    const originalHostClient = createTestHostClient({
      hostId: "host-a",
      taskCalls: [],
      writeCalls: undefined,
      writeHandlers: undefined,
    });
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (hostId) =>
        hostId === "host-a" ? originalHostClient : null,
    });
    installTestLaneEpicSessions(computerStreams);
    setTestEffectiveHost("host-a", true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Loaded computer task");
    controller.attachSurface(EPIC_ID, TAB_ID);

    await waitFor(() => expect(computerStreams).toHaveLength(1));
    const computerStream = computerStreams.at(0);
    assertTestFixture(computerStream, "expected the loaded computer stream");
    // A title only this computer's records lane serves: the held handle's
    // identity in the before-and-after comparison below.
    act(() =>
      computerStream.serve(
        laneTask({ title: "Held computer task", permissionRole: "editor" }),
      ),
    );
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const outgoingHandle = registry.peek(EPIC_ID);
    assertTestFixture(outgoingHandle, "expected the loaded computer handle");
    const loadedComputer = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    expect(loadedComputer.presentation.kind).toBe("ready");
    expect(loadedComputer.handle).toBe(outgoingHandle);
    expect(loadedComputer.sessionHostId).toBe("host-a");
    expect(loadedComputer.sessionHostClient).toBe(originalHostClient);
    const readHeldProjection = () => {
      const state = outgoingHandle.store.getState();
      return {
        permissionRole: state.permissionRole,
        title: state.epic.title,
        cloudSyncStatus: state.cloudSyncStatus,
        connectionStatus: state.connectionStatus,
      };
    };
    const heldProjectionBefore = readHeldProjection();
    expect(heldProjectionBefore.permissionRole).toBe("editor");
    expect(heldProjectionBefore.title).toBe("Held computer task");
    const observedViews: Array<{
      registryHandle: OpenEpicStoreHandle | null;
      controllerHandle: OpenEpicStoreHandle | null;
      heldProjection: typeof heldProjectionBefore;
    }> = [];
    const observeView = () => {
      observedViews.push({
        registryHandle: registry.peek(EPIC_ID),
        controllerHandle: controller.readTabSnapshot(EPIC_ID, TAB_ID).handle,
        heldProjection: readHeldProjection(),
      });
    };
    const stopRegistryObservation = registry.subscribe(observeView);
    const stopControllerObservation = controller.subscribe(observeView);
    const stopHeldStoreObservation =
      outgoingHandle.store.subscribe(observeView);
    onTestFinished(() => {
      stopRegistryObservation();
      stopControllerObservation();
      stopHeldStoreObservation();
    });

    const endpoint = new FakePoolEndpoint(
      "wss://pool-t8.test/deficient-reconnect-before-snapshot",
      {
        omittedStreamMethods: [],
        omittedStreamMethodsByBackend: {
          "status-only": ["epic.state.subscribe", "artifact.subscribe"],
        },
        statusSnapshotsByBackend: {
          "status-only": statusLaneSnapshot("pool-deficient-sentinel-status"),
        },
        acknowledgeOpen: false,
        backendForPhysicalDial: (dialIndex) =>
          dialIndex === 0 ? "complete" : "status-only",
      },
    );
    const rig = installRealPoolEndpointEnvironment(endpoint, (hostId) =>
      hostId === "host-a" ? originalHostClient : null,
    );
    const poolCandidateStartedAt = Date.now();
    setTestEffectiveHost(POOL_HOST_ID, true);

    await waitFor(() => expect(endpoint.sockets).toHaveLength(1));
    const firstSocket = endpoint.sockets.at(0);
    assertTestFixture(firstSocket, "expected the first pool socket");
    expect(firstSocket.backendId).toBe("complete");
    await waitFor(() => expect(firstSocket.opens).toHaveLength(1));
    firstSocket.sendOpenAck();
    await waitFor(() => {
      expect(firstSocket.subscriptions.map(({ method }) => method)).toEqual(
        expect.arrayContaining([
          "epic.status.subscribe",
          "epic.state.subscribe",
        ]),
      );
    });
    const poolTransport = rig.transports.at(0);
    assertTestFixture(poolTransport, "expected the pool transport");
    expect(rig.transports).toHaveLength(1);
    expect(
      poolTransport.remoteTransport.streamClient.getMethodSupport(
        "epic.status.subscribe",
      ),
    ).toBe("supported");
    expect(
      poolTransport.remoteTransport.streamClient.getMethodSupport(
        "epic.state.subscribe",
      ),
    ).toBe("supported");
    expect(
      poolTransport.remoteTransport.streamClient.getMethodSupport(
        "artifact.subscribe",
      ),
    ).toBe("supported");
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind).toBe(
      "establishing",
    );

    firstSocket.closeFromServer();
    expect(firstSocket.serverClosed).toBe(true);
    await waitFor(() => expect(endpoint.sockets).toHaveLength(2));
    const secondSocket = endpoint.sockets.at(1);
    assertTestFixture(secondSocket, "expected the reconnect socket");
    expect(secondSocket.backendId).toBe("status-only");
    await waitFor(() => expect(secondSocket.opens).toHaveLength(1));
    const recoveringView = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    expect(recoveringView.presentation).toMatchObject({
      kind: "establishing",
      targetHostId: POOL_HOST_ID,
    });
    expect(recoveringView.handle).toBe(outgoingHandle);
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
    expect(recoveringView.sessionHostId).toBe("host-a");
    expect(recoveringView.sessionHostClient).toBe(originalHostClient);
    expect(Date.now() - poolCandidateStartedAt).toBeLessThan(
      ESTABLISHING_DEADLINE_MS,
    );

    secondSocket.sendOpenAck();
    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
    });
    expect(rig.transports).toHaveLength(1);
    expect(rig.workers).toHaveLength(1);
    expect(secondSocket.openAckStreamMethods).toHaveLength(1);
    expect(secondSocket.openAckStreamMethods.at(0)).toEqual(
      expect.arrayContaining(["epic.status.subscribe"]),
    );
    expect(secondSocket.openAckStreamMethods.at(0)).not.toContain(
      "epic.state.subscribe",
    );
    expect(secondSocket.openAckStreamMethods.at(0)).not.toContain(
      "artifact.subscribe",
    );
    const poolWorker = rig.workers.at(0);
    assertTestFixture(poolWorker, "expected the pool runtime worker");
    await poolWorker.flush();
    const failedView = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    expect(Date.now() - poolCandidateStartedAt).toBeLessThan(
      ESTABLISHING_DEADLINE_MS,
    );
    expect(failedView.presentation).toMatchObject({
      kind: "failed",
      targetHostId: POOL_HOST_ID,
    });
    expect(failedView.handle).toBe(outgoingHandle);
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
    expect(failedView.sessionHostId).toBe("host-a");
    expect(failedView.sessionHostClient).toBe(originalHostClient);
    expect(
      secondSocket.subscriptions.map(({ method }) => method),
    ).not.toContain("epic.state.subscribe");
    expect(
      secondSocket.subscriptions.map(({ method }) => method),
    ).not.toContain("artifact.subscribe");
    expect(
      endpoint.sockets.flatMap((socket) =>
        socket.subscriptions.map(({ method }) => method),
      ),
    ).not.toContain("epic.subscribe");
    await waitFor(() => {
      for (const replay of secondSocket.subscriptions.filter(
        ({ method }) => method === "epic.status.subscribe",
      )) {
        expect(
          secondSocket.clientClosedStreamIds.includes(replay.streamId) ||
            secondSocket.clientSocketClosed ||
            secondSocket.serverClosed,
        ).toBe(true);
      }
    });
    expect(endpoint.sockets).toHaveLength(2);
    expect(observedViews.length).toBeGreaterThan(0);
    for (const observedView of observedViews) {
      expect(observedView.registryHandle).toBe(outgoingHandle);
      expect(observedView.controllerHandle).toBe(outgoingHandle);
      expect(observedView.heldProjection).toEqual(heldProjectionBefore);
    }
    expect(readHeldProjection()).toEqual(heldProjectionBefore);
  });

  it.each(["fresh", "held"] as const)(
    "keeps the pool's single establishing budget after a loss before the first snapshot (%s tab)",
    async (kind) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const EPIC_ID = `epic-pool-before-snapshot-${kind}`;
      const TAB_ID = `tab-pool-before-snapshot-${kind}`;
      const ARTIFACT_ID = "spec-held-pool-body";
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      const taskCalls: string[] = [];
      const originalHostClient = createTestHostClient({
        hostId: "host-a",
        taskCalls,
        writeCalls: undefined,
        writeHandlers: undefined,
      });
      installTestEpicSessionEnvironment({
        ...defaultTestEpicSessionEnvironment(),
        resolveHostClient: (hostId) =>
          hostId === "host-a" ? originalHostClient : null,
      });

      let outgoingHandle: OpenEpicStoreHandle | null = null;
      let releaseOutgoingBody: (() => void) | null = null;
      if (kind === "held") {
        setTestEffectiveHost("host-a", true);
        openTestEpicTab(TAB_ID, EPIC_ID, "Held task");
        controller.attachSurface(EPIC_ID, TAB_ID);
        await waitFor(() => expect(spy.sessions).toHaveLength(1));
        const source = spy.sessions.at(0);
        assertPoolTaskLanes(
          source,
          "expected the outgoing computer task lanes",
        );
        act(() => {
          source.status.onConnectionStatus("open", null, null, null);
          source.state.onConnectionStatus("open", null, null, null);
          source.status.onSnapshot(statusLaneSnapshot("source-epoch"), true);
          source.state.onSnapshot(
            poolStateSnapshotWithArtifact({
              authorityEpoch: "source-epoch",
              title: "Held task",
              artifactId: ARTIFACT_ID,
              artifactKind: undefined,
              includeParent: undefined,
            }),
          );
        });
        await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
        outgoingHandle = registry.peek(EPIC_ID);
        assertTestFixture(outgoingHandle, "expected the outgoing task handle");
        releaseOutgoingBody = outgoingHandle.store
          .getState()
          .acquireArtifactBodyLease(ARTIFACT_ID);
        await waitFor(() => expect(source.bodyLanes).toHaveLength(1));
        const bodyLane = source.bodyLanes.at(0);
        assertTestFixture(bodyLane, "expected the computer body lane");
        const body = new Y.Doc();
        body
          .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
          .insert(0, [new Y.XmlText("computer body")]);
        deliverArtifactDoc(bodyLane, "source-epoch", "source-guid", body);
        body.destroy();
        await waitFor(() => {
          expect(
            outgoingHandle?.store
              .getState()
              .getArtifactBodyAvailability(ARTIFACT_ID),
          ).toBe("ready");
        });
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).sessionHostClient,
        ).toBe(originalHostClient);
        setTestEffectiveHost(POOL_HOST_ID, true);
      } else {
        setTestEffectiveHost(POOL_HOST_ID, true);
        openTestEpicTab(TAB_ID, EPIC_ID, "Fresh task");
        controller.attachSurface(EPIC_ID, TAB_ID);
      }

      const expectedSessionCount = kind === "held" ? 2 : 1;
      await waitFor(() =>
        expect(spy.sessions).toHaveLength(expectedSessionCount),
      );
      const pending = spy.sessions.at(-1);
      assertPoolTaskLanes(pending, "expected the pending pool task lanes");
      act(() => {
        pending.status.onConnectionStatus("open", null, null, null);
        pending.state.onConnectionStatus("open", null, null, null);
        pending.status.onConnectionStatus("closed", null, null, null);
        pending.state.onConnectionStatus("closed", null, null, null);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
      });
      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
        ).toBe("failed");
      });
      const failed = controller.readTabSnapshot(EPIC_ID, TAB_ID);
      expect(failed.presentation.targetHostId).toBe(POOL_HOST_ID);
      expect(failed.presentation.originalHostId).toBe(
        kind === "held" ? "host-a" : null,
      );
      expect(failed.handle).toBe(outgoingHandle);
      expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
      if (kind === "held") {
        assertTestFixture(outgoingHandle, "expected the held task handle");
        expect(failed.sessionHostId).toBe("host-a");
        expect(failed.sessionHostClient).toBe(originalHostClient);
        expect(
          outgoingHandle.store
            .getState()
            .getArtifactFragment(ARTIFACT_ID)
            ?.toJSON(),
        ).toBe("computer body");
        expect(
          outgoingHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready");
        releaseOutgoingBody?.();
        controller.openOnOriginalHost(EPIC_ID);
        await waitFor(() => {
          expect(controller.readEpicHostId(EPIC_ID)).toBe("host-a");
          expect(
            controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
          ).toBe("ready");
        });
        setTestEffectiveHost("host-b", true);
        expect(controller.readEpicHostId(EPIC_ID)).toBe("host-a");
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.targetHostId,
        ).toBe("host-a");
        const pinnedClient = controller.readTabSnapshot(
          EPIC_ID,
          TAB_ID,
        ).sessionHostClient;
        expect(pinnedClient).toBe(originalHostClient);
        await pinnedClient?.request("epic.listTasks", LIST_CLOUD_TASKS_REQUEST);
        expect(taskCalls).toEqual(["host-a"]);
        expect(
          fakeDurableStreamTransports().records.map((record) => record.hostId),
        ).not.toContain("host-b");
      } else {
        expect(failed.handle).toBeNull();
        controller.retry(EPIC_ID);
        await waitFor(() =>
          expect(spy.sessions.length).toBeGreaterThan(expectedSessionCount),
        );
        const retrySession = spy.sessions.at(-1);
        assertPoolTaskLanes(retrySession, "expected retry task lanes");
        act(() => {
          retrySession.status.onConnectionStatus("open", null, null, null);
          retrySession.state.onConnectionStatus("open", null, null, null);
          retrySession.status.onSnapshot(
            statusLaneSnapshot("retry-epoch"),
            true,
          );
          retrySession.state.onSnapshot(
            stateLaneSnapshot("retry-epoch", "Recovered task"),
          );
        });
        await waitFor(() => {
          const recovered = registry.peek(EPIC_ID);
          expect(recovered).not.toBeNull();
          if (outgoingHandle !== null)
            expect(recovered).not.toBe(outgoingHandle);
        });
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
        ).toBe("ready");
        expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
      }
    },
  );

  it.each(["recover", "expire"] as const)(
    "keeps one pool candidate and its original deadline across a temporary servingPeer gap (%s)",
    async (outcome) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const EPIC_ID = `epic-pool-peer-gap-${outcome}`;
      const TAB_ID = `tab-pool-peer-gap-${outcome}`;
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      setTestEffectiveHost(POOL_HOST_ID, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "Pool reconnect");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const candidate = spy.sessions.at(0);
      assertPoolTaskLanes(candidate, "expected initial pool task lanes");
      act(() => {
        candidate.status.onConnectionStatus("open", null, null, null);
        candidate.state.onConnectionStatus("open", null, null, null);
        candidate.status.onConnectionStatus("closed", null, null, null);
        candidate.state.onConnectionStatus("closed", null, null, null);
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      setTestEffectiveHost(null, true);
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation,
      ).toMatchObject({
        kind: "establishing",
        targetHostId: POOL_HOST_ID,
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });
      setTestEffectiveHost(POOL_HOST_ID, true);
      expect(spy.sessions).toHaveLength(1);
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("establishing");

      if (outcome === "expire") {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1_000);
        });
        await waitFor(() => {
          expect(
            controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
          ).toBe("failed");
        });
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.targetHostId,
        ).toBe(POOL_HOST_ID);
        expect(registry.peek(EPIC_ID)).toBeNull();
        expect(spy.sessions).toHaveLength(1);
        return;
      }

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      act(() => {
        candidate.status.onConnectionStatus("open", null, null, null);
        candidate.state.onConnectionStatus("open", null, null, null);
        candidate.status.onSnapshot(
          statusLaneSnapshot("recovered-epoch"),
          true,
        );
        candidate.state.onSnapshot(
          stateLaneSnapshot("recovered-epoch", "Recovered pool task"),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("ready");
      expect(spy.sessions).toHaveLength(1);
    },
  );

  it.each(["before", "after"] as const)(
    "keeps the open document's unanswered typing when the old pool save is refused %s replacement",
    async (refusalAt) => {
      const epicId = "epic-overlapping-pools";
      const tabId = "tab-overlapping-pools";
      const artifactId = "spec-overlapping-pools";
      const oldEpoch = "old-pool-epoch";
      const nextEpoch = "next-pool-epoch";
      const title = "Overlapping pools";
      const base = "published words";
      const word = "unanswered word";
      resetAuth("signed-in", "pool-t8-test-user");
      const options = { omittedStreamMethods: [], acknowledgeOpen: true };
      const oldEndpoint = new FakePoolEndpoint(
        "wss://pool-overlap.test/old",
        options,
      );
      const nextEndpoint = new FakePoolEndpoint(
        "wss://pool-overlap.test/next",
        options,
      );
      let endpoint = oldEndpoint;
      const rig = installRealPoolEndpointEnvironment(() => endpoint, null);
      const registry = __getOpenEpicRegistryForTests();
      const controller = getEpicSessionController();
      const oldDoc = paragraphBodyDoc(artifactId, base, 3841);
      const nextDoc = paragraphBodyDoc(artifactId, base, 3842);
      onTestFinished(() => oldDoc.destroy());
      onTestFinished(() => nextDoc.destroy());
      const heldSave = Promise.withResolvers<{
        readonly socket: PoolEndpointSocket;
        readonly streamId: number;
        readonly update: Uint8Array;
      }>();

      function serveBody(
        socket: PoolEndpointSocket,
        streamId: number,
        authorityEpoch: string,
        doc: Y.Doc,
      ): void {
        socket.sendStreamFrame(
          streamId,
          artifactSubscribeServerFrameSchemaV15.parse({
            kind: "doc",
            hasBinaryPayload: true,
            authorityEpoch,
            artifactId,
            docGuid: `${authorityEpoch}-doc`,
            stateVectorBase64: encodeDocStateVectorBase64(doc),
          }),
          Y.encodeStateAsUpdate(doc),
        );
      }

      function seedTask(
        socket: PoolEndpointSocket,
        authorityEpoch: string,
      ): void {
        const status = taskSubscription(socket, "epic.status.subscribe", 0);
        const state = taskSubscription(socket, "epic.state.subscribe", 0);
        act(() => {
          socket.sendStreamFrame(
            status.streamId,
            statusLaneSnapshot(authorityEpoch),
            null,
          );
          socket.sendStreamFrame(
            state.streamId,
            poolStateSnapshotWithArtifact({
              authorityEpoch,
              title,
              artifactId,
              artifactKind: undefined,
              includeParent: undefined,
            }),
            null,
          );
        });
      }

      oldEndpoint.observer = {
        onSubscribe: (socket, streamId, json) => {
          if (json.method === "artifact.subscribe")
            serveBody(socket, streamId, oldEpoch, oldDoc);
        },
        onClientStreamFrame: (socket, streamId, json, binary) => {
          if (json.kind === "applyUpdate" && binary !== null)
            heldSave.resolve({ socket, streamId, update: binary });
        },
      };
      nextEndpoint.observer = {
        onSubscribe: (socket, streamId, json) => {
          if (json.method === "artifact.subscribe")
            serveBody(socket, streamId, nextEpoch, nextDoc);
        },
        onClientStreamFrame: (socket, streamId, json, binary) => {
          if (json.kind === "applyUpdate" && binary !== null)
            Y.applyUpdate(nextDoc, binary);
          if (json.kind === "needSessionRecords") {
            const question = artifactSubscribeClientFrameSchemaV17.parse(json);
            if (question.kind !== "needSessionRecords")
              throw new Error("expected a question for session records");
            const { docGuid, requestId, sessions } = question;
            socket.sendStreamFrame(
              streamId,
              artifactSubscribeServerFrameSchemaV17.parse({
                kind: "sessionRecords",
                hasBinaryPayload: false,
                authorityEpoch: nextEpoch,
                artifactId,
                docGuid,
                requestId,
                records: sessions.map((session) => ({
                  result: "none",
                  docGuid: session,
                })),
              }),
              null,
            );
          }
        },
      };

      setTestEffectiveHost(POOL_HOST_ID, true);
      openTestEpicTab(tabId, epicId, title);
      controller.attachSurface(epicId, tabId);
      await waitFor(() =>
        expect(oldEndpoint.sockets.at(0)?.subscriptions).toHaveLength(2),
      );
      const oldSocket = oldEndpoint.sockets.at(0);
      assertTestFixture(oldSocket, "expected the outgoing pool socket");
      seedTask(oldSocket, oldEpoch);
      await waitFor(() => expect(registry.peek(epicId)).not.toBeNull());
      const outgoing = registry.peek(epicId);
      assertTestFixture(outgoing, "expected the outgoing task handle");
      onTestFinished(
        outgoing.store.getState().acquireArtifactBodyLease(artifactId),
      );
      const outgoingEditor = observeArtifactBodyEditorMount(
        artifactId,
        "spec",
        outgoing,
        undefined,
      );
      assertTestFixture(
        outgoingEditor,
        "expected the open editor's body observer",
      );
      onTestFinished(outgoingEditor);
      const stopWriter = outgoing.registerBodyWriter?.(
        artifactId,
        () => undefined,
      );
      assertTestFixture(stopWriter, "expected the outgoing editor writer");
      onTestFinished(stopWriter);
      await waitFor(() =>
        expect(
          outgoing.store.getState().getArtifactBodyAvailability(artifactId),
        ).toBe("ready"),
      );
      const fragment = outgoing.store
        .getState()
        .getArtifactFragment(artifactId);
      assertTestFixture(fragment, "expected the open editor's fragment");
      const outgoingHandoff = registerRecordingBodyEditorHandoff(
        outgoing,
        artifactId,
        () => true,
      );
      onTestFinished(() => outgoingHandoff.unregister());
      act(() => appendArtifactParagraph(fragment, word));
      const stalled = await heldSave.promise;
      await waitFor(() => expect(registry.hasUnsyncedEdits(epicId)).toBe(true));

      // A second consumer keeps the old pool socket open even after the task swaps.
      const oldLease = rig.openPoolTransport(oldEndpoint);
      onTestFinished(() => oldLease.durableTransport.close());
      expect(oldLease.remoteTransport.session.isReady()).toBe(true);
      expect(oldEndpoint.sockets).toEqual([oldSocket]);
      endpoint = nextEndpoint;
      act(() => {
        oldSocket.sendStreamFrame(
          taskSubscription(oldSocket, "epic.status.subscribe", 0).streamId,
          statusLaneSnapshot(nextEpoch),
          null,
        );
      });
      await waitFor(() =>
        expect(nextEndpoint.sockets.at(0)?.subscriptions).toHaveLength(2),
      );
      const replacement = rig.transports.at(1);
      assertTestFixture(replacement, "expected the replacement pool transport");
      const nextSocket = nextEndpoint.sockets.at(0);
      assertTestFixture(nextSocket, "expected the replacement pool socket");

      // The new socket can obtain an editable seed while task presentation is
      // still waiting for its status and state. The grant fences the stalled save.
      const granted = Promise.withResolvers<void>();
      const seedReader = new ArtifactStreamClient({
        wsStreamClient: replacement.remoteTransport.streamClient,
        epicId,
        artifactId,
        authorityEpoch: nextEpoch,
        seedOfferProvider: () => null,
        callbacks: {
          onDoc: () => granted.resolve(),
          onDocUpdate: () => undefined,
          onDocAck: () => undefined,
          onAwareness: () => undefined,
          onUnavailable: () => undefined,
          onSessionRecords: () => {},
          onPlacedRefused: () => {},
          onBodySync: () => undefined,
          onConnectionStatus: () => undefined,
        },
      });
      onTestFinished(() => seedReader.close());
      await granted.promise;
      const oldLineage = poolOpenLineage(stalled.socket);
      const newLineage = poolOpenLineage(nextSocket);

      function releaseStalledSave(): void {
        expect(stalled.socket.clientSocketClosed).toBe(false);
        if (
          oldLineage.id !== newLineage.id ||
          oldLineage.number >= newLineage.number
        ) {
          Y.applyUpdate(oldDoc, stalled.update);
          return;
        }
        act(() => {
          stalled.socket.sendFatal(stalled.streamId, {
            code: "TASK_READ_UNAVAILABLE",
            reason: "Cloud task access could not be confirmed",
            retryable: true,
            incompatibleMethods: null,
            upgradeGuidance: null,
          });
        });
      }

      expect(registry.peek(epicId)).toBe(outgoing);
      if (refusalAt === "before") releaseStalledSave();
      seedTask(nextSocket, nextEpoch);
      await waitFor(() => {
        const current = registry.peek(epicId);
        expect(current).not.toBeNull();
        expect(current).not.toBe(outgoing);
      });
      const current = registry.peek(epicId);
      assertTestFixture(current, "expected the mounted replacement");
      onTestFinished(
        current.store.getState().acquireArtifactBodyLease(artifactId),
      );
      const held = registry.heldArtifactBody(epicId, artifactId);
      const mountedEditor = observeArtifactBodyEditorMount(
        artifactId,
        "spec",
        current,
        held?.source,
      );
      assertTestFixture(
        mountedEditor,
        "expected the replacement editor to mount",
      );
      onTestFinished(mountedEditor);
      await waitFor(() =>
        expect(
          current.store.getState().getArtifactBodyAvailability(artifactId),
        ).toBe("ready"),
      );
      if (refusalAt === "after") releaseStalledSave();
      await waitFor(() => {
        const displayed =
          registry.heldArtifactBody(epicId, artifactId)?.source ?? current;
        const body = displayed.store.getState().getArtifactFragment(artifactId);
        assertTestFixture(body, "expected the open editor's body");
        expect(artifactParagraphTexts(body)).toEqual([base, word]);
        expect(
          artifactParagraphTexts(
            nextDoc.getXmlFragment(artifactBodyFragmentName(artifactId)),
          ),
        ).toEqual([base, word]);
        expect(registry.hasUnsyncedEdits(epicId)).toBe(true);
      });
      expect(
        artifactParagraphTexts(
          oldDoc.getXmlFragment(artifactBodyFragmentName(artifactId)),
        ),
      ).toEqual([base]);
    },
  );

  it("retries a task on one endpoint, then redistributes after its second refusal", async () => {
    const EPIC_ID = "epic-pool-capacity-second-endpoint";
    const TAB_ID = "tab-pool-capacity-second-endpoint";
    const endpoint = new FakePoolEndpoint(
      "wss://pool-t8.test/stable-capacity-url",
      {
        omittedStreamMethods: [],
        acknowledgeOpen: true,
        backendForPhysicalDial: (dialIndex) =>
          dialIndex === 0 ? "replica-a" : "replica-b",
      },
    );
    const rig = installRealPoolEndpointEnvironment(endpoint, null);
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Capacity task");
    controller.attachSurface(EPIC_ID, TAB_ID);

    await waitFor(() => {
      expect(endpoint.sockets).toHaveLength(1);
      expect(rig.transports.at(0)?.remoteTransport.session.isReady()).toBe(
        true,
      );
    });
    const negotiatedTransport = rig.transports.at(0);
    assertTestFixture(
      negotiatedTransport,
      "expected the acquired pool transport",
    );
    expect(
      negotiatedTransport.remoteTransport.streamClient.getMethodSupport(
        "epic.status.subscribe",
      ),
    ).toBe("supported");
    expect(
      negotiatedTransport.remoteTransport.streamClient.getMethodSupport(
        "epic.state.subscribe",
      ),
    ).toBe("supported");
    expect(
      negotiatedTransport.remoteTransport.streamClient.getMethodSupport(
        "artifact.subscribe",
      ),
    ).toBe("supported");
    const runtimeWorker = rig.workers.at(0);
    assertTestFixture(runtimeWorker, "expected the proxied runtime worker");
    await runtimeWorker.flush();
    await waitFor(() => {
      const socket = endpoint.sockets.at(0);
      assertTestFixture(socket, "expected the initial pool socket");
      expect(socket.subscriptions.map(({ method }) => method)).toEqual(
        expect.arrayContaining([
          "epic.status.subscribe",
          "epic.state.subscribe",
        ]),
      );
    });
    const firstSocket = endpoint.sockets.at(0);
    assertTestFixture(firstSocket, "expected the initial pool socket");
    expect(firstSocket.backendId).toBe("replica-a");
    refusePoolTaskOpen(
      firstSocket,
      taskSubscription(firstSocket, "epic.status.subscribe", 0),
    );
    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
    });
    expect(firstSocket.serverClosed).toBe(false);
    expect(firstSocket.clientCloseCount).toBe(0);
    expect(endpoint.sockets).toHaveLength(1);

    controller.retry(EPIC_ID);
    await waitFor(() => {
      expect(
        firstSocket.subscriptions.filter(
          ({ method }) => method === "epic.status.subscribe",
        ),
      ).toHaveLength(2);
      expect(
        firstSocket.subscriptions.filter(
          ({ method }) => method === "epic.state.subscribe",
        ),
      ).toHaveLength(2);
    });
    refusePoolTaskOpen(
      firstSocket,
      taskSubscription(firstSocket, "epic.status.subscribe", 1),
    );
    await waitFor(() => expect(endpoint.sockets).toHaveLength(2));
    const retrySocket = endpoint.sockets.at(1);
    assertTestFixture(retrySocket, "expected the forced-redial socket");
    await waitFor(() => {
      expect(retrySocket.opens).toHaveLength(1);
      expect(retrySocket.subscriptions.map(({ method }) => method)).toEqual(
        expect.arrayContaining([
          "epic.status.subscribe",
          "epic.state.subscribe",
        ]),
      );
    });
    expect(retrySocket.backendId).toBe("replica-b");
    expect(retrySocket.opens).toMatchObject([
      {
        bearer: "pool-t8-test-bearer",
        authzPresent: true,
        authz: null,
      },
    ]);
    const retrySocketFirstAttempt = endpoint.sendAttempts.indexOf(retrySocket);
    sendPoolTaskSnapshots(
      retrySocket,
      "capacity-recovered",
      "Capacity recovered",
    );
    await waitFor(() => {
      expect(registry.peek(EPIC_ID)).not.toBeNull();
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("ready");
    });
    expect(retrySocketFirstAttempt).toBeGreaterThanOrEqual(0);
    expect(endpoint.sendAttempts.lastIndexOf(firstSocket)).toBeLessThan(
      retrySocketFirstAttempt,
    );
    expect(firstSocket.clientSocketClosed).toBe(true);
    expect(endpoint.sockets).toHaveLength(2);
    expect(
      endpoint.sockets.flatMap((socket) =>
        socket.subscriptions.map(({ method }) => method),
      ),
    ).not.toContain("epic.subscribe");
  });

  it("re-subscribes on the same pool connection after capacity returns", async () => {
    const EPIC_ID = "epic-pool-capacity-returns";
    const TAB_ID = "tab-pool-capacity-returns";
    const endpoint = new FakePoolEndpoint(
      "wss://pool-t8.test/single-endpoint-capacity",
      { omittedStreamMethods: [], acknowledgeOpen: true },
    );
    installRealPoolEndpointEnvironment(endpoint, null);
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Capacity returns");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => {
      const socket = endpoint.sockets.at(0);
      assertTestFixture(socket, "expected the initial pool socket");
      expect(socket.subscriptions.map(({ method }) => method)).toEqual(
        expect.arrayContaining([
          "epic.status.subscribe",
          "epic.state.subscribe",
        ]),
      );
    });
    const recoveredSocket = endpoint.sockets.at(0);
    assertTestFixture(recoveredSocket, "expected the pool socket");
    refusePoolTaskOpen(
      recoveredSocket,
      taskSubscription(recoveredSocket, "epic.status.subscribe", 0),
    );
    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
    });
    expect(recoveredSocket.serverClosed).toBe(false);
    expect(recoveredSocket.clientCloseCount).toBe(0);

    controller.retry(EPIC_ID);
    await waitFor(() => {
      expect(
        recoveredSocket.subscriptions.filter(
          ({ method }) => method === "epic.status.subscribe",
        ),
      ).toHaveLength(2);
      expect(
        recoveredSocket.subscriptions.filter(
          ({ method }) => method === "epic.state.subscribe",
        ),
      ).toHaveLength(2);
    });
    expect(recoveredSocket.opens).toHaveLength(1);
    expect(recoveredSocket.backendId).toBe("pool-endpoint");
    sendPoolTaskSnapshots(
      recoveredSocket,
      "capacity-returned",
      "Capacity returned",
    );
    await waitFor(() => {
      expect(registry.peek(EPIC_ID)).not.toBeNull();
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("ready");
    });
    expect(endpoint.sockets).toHaveLength(1);
    expect(recoveredSocket.clientCloseCount).toBe(0);
  });

  it("limits a persistent task refusal to one physical redial", async () => {
    const EPIC_ID = "epic-pool-capacity-refused-twice";
    const TAB_ID = "tab-pool-capacity-refused-twice";
    const endpoint = new FakePoolEndpoint(
      "wss://pool-t8.test/refusal-redial-limit",
      { omittedStreamMethods: [], acknowledgeOpen: true },
    );
    const rig = installRealPoolEndpointEnvironment(endpoint, null);
    const controller = getEpicSessionController();
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Repeated refusal");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => {
      const socket = endpoint.sockets.at(0);
      assertTestFixture(socket, "expected the first endpoint socket");
      expect(socket.subscriptions.map(({ method }) => method)).toEqual(
        expect.arrayContaining([
          "epic.status.subscribe",
          "epic.state.subscribe",
        ]),
      );
    });
    const firstSocket = endpoint.sockets.at(0);
    assertTestFixture(firstSocket, "expected the first endpoint socket");
    refusePoolTaskOpen(
      firstSocket,
      taskSubscription(firstSocket, "epic.status.subscribe", 0),
    );
    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
    });
    expect(firstSocket.serverClosed).toBe(false);
    expect(firstSocket.clientCloseCount).toBe(0);

    controller.retry(EPIC_ID);
    await waitFor(() => {
      expect(
        firstSocket.subscriptions.filter(
          ({ method }) => method === "epic.status.subscribe",
        ),
      ).toHaveLength(2);
      expect(
        firstSocket.subscriptions.filter(
          ({ method }) => method === "epic.state.subscribe",
        ),
      ).toHaveLength(2);
    });
    refusePoolTaskOpen(
      firstSocket,
      taskSubscription(firstSocket, "epic.status.subscribe", 1),
    );
    await waitFor(() => expect(endpoint.sockets).toHaveLength(2));
    const boundedRedial = endpoint.sockets.at(1);
    assertTestFixture(boundedRedial, "expected exactly one forced redial");
    await waitFor(() => {
      expect(boundedRedial.opens).toMatchObject([
        {
          bearer: "pool-t8-test-bearer",
          authzPresent: true,
          authz: null,
        },
      ]);
      expect(boundedRedial.subscriptions.map(({ method }) => method)).toContain(
        "epic.status.subscribe",
      );
      expect(boundedRedial.subscriptions.map(({ method }) => method)).toContain(
        "epic.state.subscribe",
      );
    });
    expect(firstSocket.clientSocketClosed).toBe(true);
    refusePoolTaskOpen(
      boundedRedial,
      taskSubscription(boundedRedial, "epic.status.subscribe", 0),
    );
    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
    });
    const worker = rig.workers.at(0);
    assertTestFixture(worker, "expected the persistent-refusal worker");
    await worker.flush();
    expect(boundedRedial.serverClosed).toBe(false);
    expect(boundedRedial.clientCloseCount).toBe(0);
    expect(endpoint.sockets).toHaveLength(2);
  });

  it("fails a pool task when a required lane is refused", async () => {
    const EPIC_ID = "epic-pool-required-lane-refused";
    const TAB_ID = "tab-pool-required-lane-refused";
    const endpoint = new FakePoolEndpoint(
      "wss://pool-t8.test/required-lane-refusal",
      { omittedStreamMethods: [], acknowledgeOpen: true },
    );
    const rig = installRealPoolEndpointEnvironment(endpoint, null);
    const controller = getEpicSessionController();
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "");
    controller.attachSurface(EPIC_ID, TAB_ID);

    await waitFor(() => {
      const socket = endpoint.sockets.at(0);
      assertTestFixture(socket, "expected the required-lane socket");
      expect(socket.subscriptions.map(({ method }) => method)).toEqual(
        expect.arrayContaining([
          "epic.status.subscribe",
          "epic.state.subscribe",
        ]),
      );
    });
    const socket = endpoint.sockets.at(0);
    assertTestFixture(socket, "expected the required-lane socket");
    refusePoolTaskOpen(
      socket,
      taskSubscription(socket, "epic.state.subscribe", 0),
    );
    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
    });
    const worker = rig.workers.at(0);
    assertTestFixture(worker, "expected the real proxied runtime worker");
    await worker.flush();
    expect(socket.serverClosed).toBe(false);
    expect(socket.clientCloseCount).toBe(0);
    expect(socket.subscriptions.map(({ method }) => method)).not.toContain(
      "epic.subscribe",
    );
  });

  it.each([false, true])(
    "replaces a pool task on authority epoch change and retains only a dirty outgoing handle (dirty=$dirty)",
    async (dirty) => {
      const EPIC_ID = `epic-pool-authority-${String(dirty)}`;
      const TAB_ID = `tab-pool-authority-${String(dirty)}`;
      const ARTIFACT_ID = "spec-pool-authority";
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      setTestEffectiveHost(POOL_HOST_ID, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const outgoing = spy.sessions.at(0);
      assertPoolTaskLanes(outgoing, "expected the outgoing pool lanes");
      act(() => {
        outgoing.status.onConnectionStatus("open", null, null, null);
        outgoing.state.onConnectionStatus("open", null, null, null);
        outgoing.status.onSnapshot(statusLaneSnapshot("authority-1"), true);
        outgoing.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: "authority-1",
            title: "Pool authority task",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const originalHandle = registry.peek(EPIC_ID);
      assertTestFixture(originalHandle, "expected the outgoing task handle");

      if (dirty) {
        const releaseBody = originalHandle.store
          .getState()
          .acquireArtifactBodyLease(ARTIFACT_ID);
        await waitFor(() => expect(outgoing.bodyLanes).toHaveLength(1));
        const bodyLane = outgoing.bodyLanes.at(0);
        assertTestFixture(bodyLane, "expected the outgoing artifact lane");
        const body = new Y.Doc();
        body
          .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
          .insert(0, [new Y.XmlText("cloud body")]);
        deliverArtifactDoc(bodyLane, "authority-1", "authority-guid", body);
        body.destroy();
        await waitFor(() => {
          expect(
            originalHandle.store
              .getState()
              .getArtifactBodyAvailability(ARTIFACT_ID),
          ).toBe("ready");
        });
        const fragment = originalHandle.store
          .getState()
          .getArtifactFragment(ARTIFACT_ID);
        assertTestFixture(fragment, "expected the outgoing body");
        fragment.insert(fragment.length, [new Y.XmlText(" local edit")]);
        const worker = spy.workers.at(0);
        assertTestFixture(worker, "expected the outgoing task worker");
        await worker.flush();
        await waitFor(() => expect(bodyLane.updates).toHaveLength(1));
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

        act(() => {
          outgoing.status.onSnapshot(statusLaneSnapshot("authority-2"), true);
        });
        await waitFor(() => expect(spy.sessions).toHaveLength(2));
        expect(registry.peek(EPIC_ID)).toBe(originalHandle);
        expect(outgoing.bodyLanes.at(0)?.closed).toBe(true);
        releaseBody();
      } else {
        act(() => {
          outgoing.status.onSnapshot(statusLaneSnapshot("authority-2"), true);
        });
        await waitFor(() => expect(spy.sessions).toHaveLength(2));
        expect(registry.peek(EPIC_ID)).toBe(originalHandle);
      }

      await waitFor(() => {
        expect(outgoing.statusClosed).toBe(true);
        expect(outgoing.stateClosed).toBe(true);
      });
      const candidate = spy.sessions.at(1);
      assertPoolTaskLanes(candidate, "expected replacement pool task lanes");
      act(() => {
        candidate.status.onConnectionStatus("open", null, null, null);
        candidate.status.onSnapshot(statusLaneSnapshot("authority-2"), true);
      });
      expect(registry.peek(EPIC_ID)).toBe(originalHandle);
      act(() => {
        candidate.state.onConnectionStatus("open", null, null, null);
        candidate.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: "authority-2",
            title: "Pool authority task",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => {
        const current = registry.peek(EPIC_ID);
        expect(current).not.toBeNull();
        expect(current).not.toBe(originalHandle);
      });
      expect(registry.retainedCountForTests(EPIC_ID)).toBe(dirty ? 1 : 0);
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(dirty);
      expect(
        spy.sessions.filter(
          (session) => !session.statusClosed && !session.stateClosed,
        ),
      ).toEqual([candidate]);
    },
  );

  type PoolQueuedWriteCase = {
    readonly name: string;
    readonly intent: EpicWriteCommandIntent;
    readonly safeRequeue?: boolean;
    readonly expectedDispatch?: "not-sent" | "sent-or-possibly-sent";
  };

  it.each([
    {
      name: "task title",
      intent: {
        kind: "update-epic-title",
        title: "Synthetic title intent",
        updatedAt: 2000,
      },
    },
    {
      name: "artifact rename",
      intent: {
        kind: "rename-artifact",
        artifactId: "synthetic-artifact",
        title: "Synthetic artifact title",
      },
    },
    {
      name: "ticket status",
      intent: {
        kind: "update-artifact-status",
        artifactId: "synthetic-artifact",
        artifactType: "ticket",
        status: 2,
      },
    },
    {
      name: "artifact reparent",
      intent: {
        kind: "reparent-artifact",
        artifactId: "synthetic-artifact",
        parentId: "synthetic-parent",
      },
    },
    {
      name: "artifact delete",
      intent: {
        kind: "delete-artifact",
        artifactId: "synthetic-artifact",
      },
    },
    {
      name: "task title after one safe dispatch",
      intent: {
        kind: "update-epic-title",
        title: "Synthetic requeued title",
        updatedAt: 3000,
      },
      safeRequeue: true,
      expectedDispatch: "sent-or-possibly-sent",
    },
  ] satisfies ReadonlyArray<PoolQueuedWriteCase>)(
    "keeps the original $name operation distinguishable from session end across a real pool replacement",
    async ({
      intent,
      safeRequeue = false,
      expectedDispatch = "not-sent",
    }: PoolQueuedWriteCase) => {
      const EPIC_ID = `epic-pool-queued-${intent.kind}`;
      const TAB_ID = `tab-pool-queued-${intent.kind}`;
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      const neutralNotice = vi.spyOn(
        hostWriteNotice,
        "toastIndeterminateHostWrite",
      );
      onTestFinished(() => neutralNotice.mockRestore());
      const unaryCalls: string[] = [];
      const writeRequestEvidence: TestWriteRequestEvidence[] = [];
      const artifactKind =
        intent.kind === "update-artifact-status" ? "ticket" : "spec";
      const stateSnapshot = (authorityEpoch: string) =>
        intent.kind === "update-epic-title"
          ? stateLaneSnapshot(authorityEpoch, "Synthetic task title")
          : poolStateSnapshotWithArtifact({
              authorityEpoch,
              title: "Synthetic task title",
              artifactId: "synthetic-artifact",
              artifactKind,
              includeParent: intent.kind === "reparent-artifact",
            });
      const poolClient = createTestHostClient({
        hostId: POOL_HOST_ID,
        taskCalls: [],
        writeCalls: unaryCalls,
        writeRequestEvidence,
        writeHandlers: safeRequeue
          ? {
              ...successfulPoolWriteHandlers,
              "epic.updateTitle": () => {
                const refusal = new HostRpcError({
                  code: "E_IDEMPOTENCY_CACHE_SATURATED",
                  message: "Synthetic safe requeue",
                  requestId: "synthetic-write-request",
                  method: "epic.updateTitle",
                  fatalDetails: null,
                });
                markTargetAnswer(refusal);
                throw refusal;
              },
            }
          : successfulPoolWriteHandlers,
      });
      installTestEpicSessionEnvironment({
        ...defaultTestEpicSessionEnvironment(),
        resolveHostClient: (hostId) =>
          hostId === POOL_HOST_ID ? poolClient : null,
      });
      resetAuth("signed-in", "synthetic-user");
      setTestEffectiveHost(POOL_HOST_ID, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task title");
      controller.attachSurface(EPIC_ID, TAB_ID);

      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const outgoing = spy.sessions.at(0);
      assertPoolTaskLanes(outgoing, "expected the outgoing pool task lanes");
      act(() => {
        outgoing.status.onConnectionStatus("open", null, null, null);
        outgoing.state.onConnectionStatus("open", null, null, null);
        outgoing.status.onSnapshot(statusLaneSnapshot("queued-epoch-1"), true);
        outgoing.state.onSnapshot(stateSnapshot("queued-epoch-1"));
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const originalHandle = registry.peek(EPIC_ID);
      assertTestFixture(originalHandle, "expected the original pool handle");

      let dispositionCalls = 0;
      let expectedCommandId: string | null = null;
      poolReplacementDisposition.current = (replacement) => {
        dispositionCalls += 1;
        expect(replacement.outgoing).toBe(originalHandle);
        expect(replacement.successor).toBe(registry.peek(EPIC_ID));
        expect(replacement.outgoing.epicId).toBe(EPIC_ID);
        expect(replacement.successor.epicId).toBe(EPIC_ID);
        expect(replacement.outgoing.userId).toBe("synthetic-user");
        expect(replacement.successor.userId).toBe("synthetic-user");
        expect(replacement.outgoing.store.getState().poolTaskStatus).toBe(
          "replace",
        );
        expect(expectedCommandId).not.toBeNull();
        expect(
          replacement.writes.map(({ command, dispatch }) => ({
            commandId: command.commandId,
            intent: command.intent,
            dispatch,
          })),
        ).toEqual([
          { commandId: expectedCommandId, intent, dispatch: expectedDispatch },
        ]);
        if (expectedDispatch === "not-sent") {
          expect(replacement.writes[0]?.baseline?.kind).toBe(intent.kind);
        }
        const settlements = adoptPoolReplacementWrites(replacement);
        if (
          intent.kind === "update-epic-title" &&
          expectedDispatch === "not-sent"
        ) {
          assertAdoptedTitleKeepsItsBusyReservation({
            successor: replacement.successor,
            competingTitle: {
              kind: "update-epic-title",
              title: "Synthetic follow-up title",
              updatedAt: 4000,
            },
          });
        }
        return settlements;
      };

      if (!safeRequeue) {
        act(() => {
          outgoing.status.onConnectionStatus(
            "reconnecting",
            null,
            null,
            "held",
          );
        });
      }
      const commandId = await originalHandle.store
        .getState()
        .enqueueWriteCommand(intent);
      expect(commandId).not.toBeNull();
      assertTestFixture(commandId, "expected the original command id");
      expectedCommandId = commandId;
      const originalOutcome = originalHandle.store
        .getState()
        .waitForWriteCommand(commandId)
        .then(
          (command) => ({ kind: "resolved" as const, command }),
          (cause: unknown) => ({ kind: "rejected" as const, cause }),
        );
      const outgoingWorker = spy.workers.at(0);
      assertTestFixture(outgoingWorker, "expected the outgoing worker");
      await outgoingWorker.flush();
      await waitFor(() => {
        const queued = originalHandle.store
          .getState()
          .writeCommands.find((command) => command.commandId === commandId);
        expect(queued).toMatchObject({
          commandId,
          intent,
          state: "pending",
          delivery: "queued",
          attempts: 1,
        });
        expect(unaryCalls).toEqual(safeRequeue ? ["epic.updateTitle"] : []);
      });
      expect(dispositionCalls).toBe(0);

      act(() => {
        outgoing.status.onSnapshot(statusLaneSnapshot("queued-epoch-2"), true);
      });
      await waitFor(() => expect(spy.sessions).toHaveLength(2));
      expect(dispositionCalls).toBe(0);
      const successor = spy.sessions.at(1);
      assertPoolTaskLanes(successor, "expected the successor pool task lanes");
      act(() => {
        successor.status.onConnectionStatus("open", null, null, null);
        successor.state.onConnectionStatus("open", null, null, null);
        successor.status.onSnapshot(statusLaneSnapshot("queued-epoch-2"), true);
        successor.state.onSnapshot(stateSnapshot("queued-epoch-2"));
      });
      await waitFor(() => {
        const current = registry.peek(EPIC_ID);
        expect(current).not.toBeNull();
        expect(current).not.toBe(originalHandle);
      });
      expect(dispositionCalls).toBe(1);
      const outcome = await originalOutcome;
      if (expectedDispatch === "not-sent") {
        expect(outcome.kind).toBe("resolved");
        const committedHandle = registry.peek(EPIC_ID);
        assertTestFixture(committedHandle, "expected the committed successor");
        await expectAdoptedWriteCommitted({
          handle: committedHandle,
          intent,
          commandId,
          state: successor.state,
          authorityEpoch: "queued-epoch-2",
          sequence: 1,
        });
      } else {
        expect(outcome.kind).toBe("rejected");
        if (outcome.kind === "rejected") {
          expect(outcome.cause).toBeInstanceOf(
            PoolReplacementAbandonedWriteError,
          );
        }
      }
      expect(neutralNotice).not.toHaveBeenCalled();
      expect(unaryCalls).toEqual(
        safeRequeue ? ["epic.updateTitle"] : [writeMethodForIntent(intent)],
      );
      expectOriginalCommandRequest(writeRequestEvidence, commandId, intent);
      const replacementEvidence =
        originalHandle.store.getState().poolReplacementWriteEvidence;
      const writeEvidence = replacementEvidence?.find(
        (entry) => entry.command.commandId === commandId,
      );
      expect(writeEvidence).toMatchObject({
        command: { commandId },
        dispatch: expectedDispatch,
      });
      if (expectedDispatch === "not-sent") {
        expect(writeEvidence?.baseline).toMatchObject({ kind: intent.kind });
      } else {
        expect(writeEvidence?.baseline).toBeNull();
      }
      const replacementHandle = registry.peek(EPIC_ID);
      assertTestFixture(replacementHandle, "expected the successor handle");
      if (expectedDispatch !== "not-sent") {
        expectPoolReplacementResult({
          handle: replacementHandle,
          intent,
          tabId: TAB_ID,
          commandId,
          dispatch: expectedDispatch,
        });
      }
    },
  );

  it("abandons an adopted title when the H1 raw baseline has changed", async () => {
    const fixture = await holdFencedPoolCandidate({
      epicId: "epic-pool-title-changed-baseline",
      tabId: "tab-pool-title-changed-baseline",
      writeHandlers: successfulPoolWriteHandlers,
      beforeFence: null,
    });
    let dispositionCalls = 0;
    poolReplacementDisposition.current = (replacement) => {
      dispositionCalls += 1;
      expectUnsentTitleReplacement({
        replacement,
        outgoing: fixture.originalHandle,
        commandId: fixture.commandId,
      });
      return adoptPoolReplacementWrites(replacement);
    };

    act(() => {
      fixture.candidate.status.onConnectionStatus("open", null, null, null);
      fixture.candidate.state.onConnectionStatus("open", null, null, null);
      fixture.candidate.status.onSnapshot(
        statusLaneSnapshot("changed-title-epoch-2"),
        true,
      );
      fixture.candidate.state.onSnapshot(
        stateLaneSnapshot(
          "changed-title-epoch-2",
          "Synthetic concurrent title",
        ),
      );
    });
    await waitFor(() => {
      const current = fixture.registry.peek(fixture.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(fixture.originalHandle);
    });

    const outcome = await fixture.originalOutcome;
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") {
      expect(outcome.cause).toBeInstanceOf(PoolReplacementAbandonedWriteError);
    }
    expect(dispositionCalls).toBe(1);
    expect(fixture.unaryCalls).toEqual([]);
    expect(fixture.writeRequestEvidence).toEqual([]);
    expect(useEpicCanvasStore.getState().tabsById[fixture.tabId]?.name).toBe(
      "Synthetic concurrent title",
    );
    const successor = fixture.registry.peek(fixture.epicId);
    assertTestFixture(successor, "expected the H1 title successor");
    expect(
      successor.store.getState().occupiedWriteFields["epic-title"],
    ).toBeUndefined();
  });

  it("re-adopts the same queued title on H2 when H1 is replaced before its first send", async () => {
    const prepareGatePromiseSlot: {
      current: Promise<AdoptionPrepareReplyGate> | null;
    } = { current: null };
    const fixture = await holdFencedPoolCandidate({
      epicId: "epic-pool-title-replacement-before-send",
      tabId: "tab-pool-title-replacement-before-send",
      writeHandlers: successfulPoolWriteHandlers,
      beforeFence: ({ spy }) => {
        prepareGatePromiseSlot.current = gateNextRuntimeWorkerPrepareReply(spy);
      },
    });
    const prepareGatePromise = prepareGatePromiseSlot.current;
    if (prepareGatePromise === null) {
      throw new Error("expected the H1 prepare gate");
    }
    let dispositionCalls = 0;
    const priorSuccessor: { current: OpenEpicStoreHandle | null } = {
      current: null,
    };
    poolReplacementDisposition.current = (replacement) => {
      dispositionCalls += 1;
      const expectedOutgoing =
        dispositionCalls === 1
          ? fixture.originalHandle
          : priorSuccessor.current;
      assertTestFixture(
        expectedOutgoing,
        "expected the previous successor handle",
      );
      expectUnsentTitleReplacement({
        replacement,
        outgoing: expectedOutgoing,
        commandId: fixture.commandId,
      });
      priorSuccessor.current = replacement.successor;
      const settlements = adoptPoolReplacementWrites(replacement);
      assertAdoptedTitleKeepsItsBusyReservation({
        successor: replacement.successor,
        competingTitle: {
          kind: "update-epic-title",
          title: "Synthetic follow-up title",
          updatedAt: 4000,
        },
      });
      return settlements;
    };

    act(() => {
      fixture.candidate.status.onConnectionStatus("open", null, null, null);
      fixture.candidate.state.onConnectionStatus("open", null, null, null);
      fixture.candidate.status.onSnapshot(
        statusLaneSnapshot("guard-epoch-2"),
        true,
      );
      fixture.candidate.state.onSnapshot(
        stateLaneSnapshot("guard-epoch-2", "Synthetic task title"),
      );
    });
    await waitFor(() => {
      const current = fixture.registry.peek(fixture.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(fixture.originalHandle);
    });
    const firstSuccessor = fixture.registry.peek(fixture.epicId);
    assertTestFixture(firstSuccessor, "expected H1 after the winning swap");
    const prepareGate = await prepareGatePromise;
    await prepareGate.waitUntilHeld();

    act(() => {
      fixture.candidate.status.onSnapshot(
        statusLaneSnapshot("guard-epoch-3"),
        true,
      );
    });
    await waitFor(() => expect(fixture.spy.sessions).toHaveLength(3));
    const secondSuccessor = fixture.spy.sessions.at(2);
    assertPoolTaskLanes(secondSuccessor, "expected the H2 pool task lanes");
    act(() => {
      secondSuccessor.status.onConnectionStatus("open", null, null, null);
      secondSuccessor.state.onConnectionStatus("open", null, null, null);
      secondSuccessor.status.onSnapshot(
        statusLaneSnapshot("guard-epoch-3"),
        true,
      );
      secondSuccessor.state.onSnapshot(
        stateLaneSnapshot("guard-epoch-3", "Synthetic task title"),
      );
    });
    await waitFor(() => {
      const current = fixture.registry.peek(fixture.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(firstSuccessor);
    });
    expect(dispositionCalls).toBe(2);
    const firstSuccessorEvidence =
      firstSuccessor.store.getState().poolReplacementWriteEvidence;
    const firstSuccessorWriteEvidence = firstSuccessorEvidence?.find(
      (entry) => entry.command.commandId === fixture.commandId,
    );
    expect(firstSuccessorWriteEvidence).toMatchObject({
      command: { commandId: fixture.commandId },
      dispatch: "not-sent",
      baseline: {
        kind: "update-epic-title",
        title: "Synthetic task title",
      },
    });
    prepareGate.release();

    const outcome = await fixture.originalOutcome;
    expect(outcome.kind).toBe("resolved");
    expect(fixture.unaryCalls).toEqual(["epic.updateTitle"]);
    expectOriginalCommandRequest(
      fixture.writeRequestEvidence,
      fixture.commandId,
      {
        kind: "update-epic-title",
        title: "Synthetic abandoned title",
        updatedAt: 2000,
      },
    );
    const finalHandle = fixture.registry.peek(fixture.epicId);
    assertTestFixture(finalHandle, "expected the final H2 handle");
    await expectAdoptedWriteCommitted({
      handle: finalHandle,
      intent: {
        kind: "update-epic-title",
        title: "Synthetic abandoned title",
        updatedAt: 2000,
      },
      commandId: fixture.commandId,
      state: secondSuccessor.state,
      authorityEpoch: "guard-epoch-3",
      sequence: 1,
    });
  });

  it("keeps H1 writes behind the prepared H0 prefix and refuses a competing title", async () => {
    const titleIntent: EpicWriteCommandIntent = {
      kind: "update-epic-title",
      title: "Synthetic abandoned title",
      updatedAt: 2000,
    };
    const renameIntent: EpicWriteCommandIntent = {
      kind: "rename-artifact",
      artifactId: "synthetic-ticket",
      title: "Synthetic carried rename",
    };
    const competingTitle: EpicWriteCommandIntent = {
      kind: "update-epic-title",
      title: "Synthetic competing title",
      updatedAt: 3000,
    };
    const laterIntent: EpicWriteCommandIntent = {
      kind: "update-artifact-status",
      artifactId: "synthetic-ticket",
      artifactType: "ticket",
      status: 2,
    };
    const prepareGateSlot: {
      current: Promise<AdoptionPrepareReplyGate> | null;
    } = { current: null };
    const additionalWrite: {
      commandId: string | null;
      outcome: Promise<ObservedWriteOutcome> | null;
    } = { commandId: null, outcome: null };
    const fixture = await holdFencedPoolCandidate({
      epicId: "epic-pool-carried-write-prefix-fifo",
      tabId: "tab-pool-carried-write-prefix-fifo",
      writeHandlers: successfulPoolWriteHandlers,
      initialStateSnapshot: (authorityEpoch) =>
        poolStateSnapshotWithArtifact({
          authorityEpoch,
          title: "Synthetic task title",
          artifactId: "synthetic-ticket",
          artifactKind: "ticket",
          includeParent: false,
        }),
      beforeFence: async ({ spy, outgoingWorker, originalHandle }) => {
        prepareGateSlot.current = gateNextRuntimeWorkerPrepareReply(spy);
        const commandId = await originalHandle.store
          .getState()
          .enqueueWriteCommand(renameIntent);
        assertTestFixture(commandId, "expected the original H0 rename id");
        additionalWrite.commandId = commandId;
        additionalWrite.outcome = observeWriteOutcome(
          originalHandle,
          commandId,
        );
        await outgoingWorker.flush();
        await waitFor(() => {
          expect(
            originalHandle.store
              .getState()
              .writeCommands.find((command) => command.commandId === commandId),
          ).toMatchObject({
            commandId,
            intent: renameIntent,
            state: "pending",
            delivery: "queued",
          });
        });
      },
    });
    const prepareGatePromise = prepareGateSlot.current;
    const renameCommandId = additionalWrite.commandId;
    const renameOutcome = additionalWrite.outcome;
    if (
      prepareGatePromise === null ||
      renameCommandId === null ||
      renameOutcome === null
    ) {
      throw new Error("expected the prepared two-command H0 prefix");
    }

    let dispositionCalls = 0;
    poolReplacementDisposition.current = (replacement) => {
      dispositionCalls += 1;
      expect(replacement.outgoing).toBe(fixture.originalHandle);
      expect(
        replacement.writes.map(({ command, dispatch }) => ({
          commandId: command.commandId,
          intent: command.intent,
          dispatch,
        })),
      ).toEqual([
        {
          commandId: fixture.commandId,
          intent: titleIntent,
          dispatch: "not-sent",
        },
        {
          commandId: renameCommandId,
          intent: renameIntent,
          dispatch: "not-sent",
        },
      ]);
      expect(replacement.writes.map(({ baseline }) => baseline?.kind)).toEqual([
        "update-epic-title",
        "rename-artifact",
      ]);
      return adoptPoolReplacementWrites(replacement);
    };

    act(() => {
      fixture.candidate.status.onConnectionStatus("open", null, null, null);
      fixture.candidate.state.onConnectionStatus("open", null, null, null);
      fixture.candidate.status.onSnapshot(
        statusLaneSnapshot("fifo-epoch-2"),
        true,
      );
      fixture.candidate.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: "fifo-epoch-2",
          title: "Synthetic task title",
          artifactId: "synthetic-ticket",
          artifactKind: "ticket",
          includeParent: false,
        }),
      );
    });
    await waitFor(() => {
      const current = fixture.registry.peek(fixture.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(fixture.originalHandle);
    });
    const successor = fixture.registry.peek(fixture.epicId);
    assertTestFixture(successor, "expected the H1 prefix successor");
    const prepareGate = await prepareGatePromise;
    await prepareGate.waitUntilHeld();
    await waitFor(() => {
      expect(
        successor.store
          .getState()
          .pendingPoolReplacementAdoptions()
          .map(({ command }) => command.commandId),
      ).toEqual([fixture.commandId, renameCommandId]);
    });

    assertAdoptedTitleKeepsItsBusyReservation({
      successor,
      competingTitle,
    });
    const laterSubmission = successor.store
      .getState()
      .submitWriteCommand(laterIntent);
    if (laterSubmission === "busy") {
      throw new Error("expected the independent H1 status gesture to enqueue");
    }
    const laterCommandId = await laterSubmission;
    assertTestFixture(laterCommandId, "expected the later H1 status command");
    const laterOutcome = observeWriteOutcome(successor, laterCommandId);
    expect(fixture.unaryCalls).toEqual([]);
    expect(fixture.writeRequestEvidence).toEqual([]);

    prepareGate.release();
    const [titleResult, renameResult] = await Promise.all([
      fixture.originalOutcome,
      renameOutcome,
    ]);
    expect(titleResult.kind).toBe("resolved");
    expect(renameResult.kind).toBe("resolved");
    expect((await laterOutcome).kind).toBe("resolved");
    expect(dispositionCalls).toBe(1);
    expect(fixture.unaryCalls).toEqual([
      "epic.updateTitle",
      "epic.renameArtifact",
      "epic.updateArtifactStatus",
    ]);
    expect(
      fixture.writeRequestEvidence.map(({ method, idempotencyKey }) => ({
        method,
        idempotencyKey,
      })),
    ).toEqual([
      { method: "epic.updateTitle", idempotencyKey: fixture.commandId },
      { method: "epic.renameArtifact", idempotencyKey: renameCommandId },
      { method: "epic.updateArtifactStatus", idempotencyKey: laterCommandId },
    ]);
    expect(
      successor.store.getState().occupiedWriteFields["epic-title"],
    ).toBeDefined();
    expect(
      successor.store.getState().occupiedWriteFields["rename:synthetic-ticket"],
    ).toBeDefined();
    expect(
      successor.store.getState().occupiedWriteFields["status:synthetic-ticket"],
    ).toBeDefined();

    act(() => {
      fixture.candidate.state.onDelta(poolWritePrefixEchoDelta("fifo-epoch-2"));
    });
    await waitFor(() => {
      expect(
        successor.store.getState().occupiedWriteFields["epic-title"],
      ).toBeUndefined();
      expect(
        successor.store.getState().occupiedWriteFields[
          "rename:synthetic-ticket"
        ],
      ).toBeUndefined();
      expect(
        successor.store.getState().occupiedWriteFields[
          "status:synthetic-ticket"
        ],
      ).toBeUndefined();
    });
  });

  it("settles an H1 title from its captured unary's own answer after two replacements, without replaying it or showing the notice", async () => {
    const titleReply = Promise.withResolvers<{ readonly updated: boolean }>();
    const titleRequestStarted = Promise.withResolvers<void>();
    let firstTitleRequest = true;
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      ...successfulPoolWriteHandlers,
      "epic.updateTitle": () => {
        if (!firstTitleRequest) return { updated: true };
        firstTitleRequest = false;
        titleRequestStarted.resolve();
        return titleReply.promise;
      },
    };
    const fixture = await holdFencedPoolCandidate({
      epicId: "epic-pool-title-ambiguous-h1",
      tabId: "tab-pool-title-ambiguous-h1",
      writeHandlers: handlers,
      beforeFence: null,
    });
    const neutralNotice = vi.spyOn(
      hostWriteNotice,
      "toastIndeterminateHostWrite",
    );
    onTestFinished(() => neutralNotice.mockRestore());
    let dispositionCalls = 0;
    poolReplacementDisposition.current = (replacement) => {
      dispositionCalls += 1;
      return adoptPoolReplacementWrites(replacement);
    };

    act(() => {
      fixture.candidate.status.onConnectionStatus("open", null, null, null);
      fixture.candidate.state.onConnectionStatus("open", null, null, null);
      fixture.candidate.status.onSnapshot(
        statusLaneSnapshot("ambiguous-epoch-2"),
        true,
      );
      fixture.candidate.state.onSnapshot(
        stateLaneSnapshot("ambiguous-epoch-2", "Synthetic task title"),
      );
    });
    await titleRequestStarted.promise;
    const firstSuccessor = fixture.registry.peek(fixture.epicId);
    assertTestFixture(firstSuccessor, "expected H1 after the winning swap");

    act(() => {
      fixture.candidate.status.onSnapshot(
        statusLaneSnapshot("ambiguous-epoch-3"),
        true,
      );
    });
    await waitFor(() => expect(fixture.spy.sessions).toHaveLength(3));
    const secondSuccessor = fixture.spy.sessions.at(2);
    assertPoolTaskLanes(secondSuccessor, "expected the H2 pool task lanes");
    act(() => {
      secondSuccessor.status.onConnectionStatus("open", null, null, null);
      secondSuccessor.state.onConnectionStatus("open", null, null, null);
      secondSuccessor.status.onSnapshot(
        statusLaneSnapshot("ambiguous-epoch-3"),
        true,
      );
      secondSuccessor.state.onSnapshot(
        stateLaneSnapshot("ambiguous-epoch-3", "Synthetic task title"),
      );
    });
    await waitFor(() => {
      const current = fixture.registry.peek(fixture.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(firstSuccessor);
    });

    // Let the old request finish after H2 is installed. The request scheduler
    // can then run any attempted replay, which the recorder must never see.
    titleReply.resolve({ updated: true });
    const outcome = await fixture.originalOutcome;
    expect(fixture.unaryCalls).toEqual(["epic.updateTitle"]);
    expect(outcome.kind).toBe("resolved");
    expect(dispositionCalls).toBe(2);
    expect(neutralNotice).not.toHaveBeenCalled();
    expectOriginalCommandRequest(
      fixture.writeRequestEvidence,
      fixture.commandId,
      {
        kind: "update-epic-title",
        title: "Synthetic abandoned title",
        updatedAt: 2000,
      },
    );
  });

  it("a keyed send answered after a pool replacement resolves its waiter, with no notice and one application", async () => {
    const { wire, fixture, notice } = await replacePoolTaskWhileWriteHeld(
      { first: "restarting", answers: ["task-unavailable", "ok"] },
      "pool-replacement-device",
    );
    const outcome = await fixture.originalOutcome;
    expect(outcome.kind).toBe("resolved");
    expect(notice).not.toHaveBeenCalled();
    expect(wire.applied.count).toBe(1);
    expect(wire.frames.map((frame) => frame.key)).toEqual([
      fixture.commandId,
      fixture.commandId,
      fixture.commandId,
    ]);
    expect(wire.frames.map((frame) => frame.socket)).toEqual([0, 1, 1]);
  });

  it("a send whose episode ends with no answer after a replacement shows the notice once and rejects the waiter", async () => {
    const { wire, fixture, notice, noticeAtFrames } =
      await replacePoolTaskWhileWriteHeld(
        {
          first: "restarting",
          answers: ["task-unavailable", "task-unavailable"],
        },
        "pool-replacement-exhausted",
      );
    const outcome = await fixture.originalOutcome;
    expect(outcome.kind).toBe("rejected");
    if (outcome.kind === "rejected") {
      expect(outcome.cause).toBeInstanceOf(ExpiredEpicWriteOutcomeError);
    }
    expect(notice).toHaveBeenCalledTimes(1);
    // Never while a keyed resend is still in flight: after the third frame.
    expect(noticeAtFrames).toEqual([3]);
    expect(wire.applied.count).toBe(0);
    expect(wire.frames).toHaveLength(3);
  });

  it("retains a successful write received just before replacement while its worker projection is pending", async () => {
    const { wire, fixture, notice } = await replacePoolTaskWhileWriteHeld(
      { first: "restarting", answers: ["ok"], answerBeforeSwap: true },
      "pool-replacement-already-committed",
    );
    const record = await fixture.originalHandle.store
      .getState()
      .waitForWriteCommand(fixture.commandId);
    expect(record.resolution).toMatchObject({
      kind: "committed",
      hostId: POOL_HOST_ID,
    });
    expect(wire.applied.count).toBe(1);
    expect(notice).not.toHaveBeenCalled();
  });

  it("retains a refusal received just before replacement while its worker projection is pending", async () => {
    const { wire, fixture, notice } = await replacePoolTaskWhileWriteHeld(
      { first: "refusal", answers: [], answerBeforeSwap: true },
      "pool-replacement-answered",
    );
    const record = await fixture.originalHandle.store
      .getState()
      .waitForWriteCommand(fixture.commandId);
    expect(record.resolution).toMatchObject({
      kind: "rejected",
      code: "FORBIDDEN",
    });
    expect(notice).not.toHaveBeenCalled();
    expect(wire.frames).toHaveLength(1);
  });

  it("a refusal after a replacement reaches the waiter and shows no notice", async () => {
    const { wire, fixture, notice } = await replacePoolTaskWhileWriteHeld(
      { first: "refusal", answers: [] },
      "pool-replacement-refusal",
    );
    const record = await fixture.originalHandle.store
      .getState()
      .waitForWriteCommand(fixture.commandId);
    expect(record.resolution).toMatchObject({ kind: "rejected" });
    expect(notice).not.toHaveBeenCalled();
    expect(wire.applied.count).toBe(0);
    expect(wire.frames).toHaveLength(1);
  });

  it("does not replay an ambiguous title after the same pool handle reconnects", async () => {
    const EPIC_ID = "epic-pool-title-ambiguous-same-handle-reconnect";
    const TAB_ID = "tab-pool-title-ambiguous-same-handle-reconnect";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    const unaryCalls: string[] = [];
    const writeRequestEvidence: TestWriteRequestEvidence[] = [];
    const firstTitleRequestStarted = Promise.withResolvers<void>();
    let titleRequests = 0;
    const intent: EpicWriteCommandIntent = {
      kind: "update-epic-title",
      title: "Synthetic title after same-handle reconnect",
      updatedAt: 3000,
    };
    const poolClient = createTestHostClient({
      hostId: POOL_HOST_ID,
      taskCalls: [],
      writeCalls: unaryCalls,
      writeRequestEvidence,
      writeHandlers: {
        ...successfulPoolWriteHandlers,
        "epic.updateTitle": () => {
          titleRequests += 1;
          if (titleRequests === 1) {
            firstTitleRequestStarted.resolve();
            const ambiguousAnswer = new HostRpcError({
              code: "RPC_ERROR",
              message: "Synthetic host reply with unknown write outcome",
              requestId: "synthetic-write-request",
              method: "epic.updateTitle",
              fatalDetails: null,
            });
            markTargetAnswer(ambiguousAnswer);
            throw ambiguousAnswer;
          }
          return { updated: true };
        },
      },
    });
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (hostId) =>
        hostId === POOL_HOST_ID ? poolClient : null,
    });
    resetAuth("signed-in", "synthetic-user");
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task title");
    controller.attachSurface(EPIC_ID, TAB_ID);

    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const outgoing = spy.sessions.at(0);
    assertPoolTaskLanes(outgoing, "expected the connected pool task lanes");
    act(() => {
      outgoing.status.onConnectionStatus("open", null, null, null);
      outgoing.state.onConnectionStatus("open", null, null, null);
      outgoing.status.onSnapshot(statusLaneSnapshot("same-handle-epoch"), true);
      outgoing.state.onSnapshot(
        stateLaneSnapshot("same-handle-epoch", "Synthetic task title"),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const originalHandle = registry.peek(EPIC_ID);
    assertTestFixture(originalHandle, "expected the original pool handle");
    const originalWorker = spy.workers.at(0);
    assertTestFixture(originalWorker, "expected the original pool worker");

    const commandId = await originalHandle.store
      .getState()
      .enqueueWriteCommand(intent);
    assertTestFixture(commandId, "expected the original title command id");
    const originalOutcome = observeWriteOutcome(originalHandle, commandId);
    await firstTitleRequestStarted.promise;
    await originalWorker.flush();
    await waitFor(() => {
      const command = originalHandle.store
        .getState()
        .writeCommands.find((entry) => entry.commandId === commandId);
      expect(command).toMatchObject({
        commandId,
        intent,
        state: "pending",
        attempts: 1,
      });
      expect(command?.delivery).not.toBe("sending");
    });

    act(() => {
      outgoing.status.onConnectionStatus("reconnecting", null, null, null);
      outgoing.state.onConnectionStatus("reconnecting", null, null, null);
      outgoing.status.onConnectionStatus("open", null, null, null);
      outgoing.state.onConnectionStatus("open", null, null, null);
      outgoing.status.onSnapshot(statusLaneSnapshot("same-handle-epoch"), true);
    });
    await originalWorker.flush();
    expect(registry.peek(EPIC_ID)).toBe(originalHandle);
    expect(spy.sessions).toHaveLength(1);

    act(() => {
      outgoing.state.onSnapshot(
        stateLaneSnapshot("same-handle-epoch", "Synthetic task title"),
      );
    });
    await originalWorker.flush();
    act(() => {
      outgoing.state.onDelta(
        poolWriteEchoDelta("same-handle-epoch", intent, 1),
      );
    });
    const outcome = await originalOutcome;
    expect(outcome.kind).toBe("resolved");
    await waitFor(() => {
      expect(
        originalHandle.store
          .getState()
          .writeCommands.find((command) => command.commandId === commandId),
      ).toMatchObject({ commandId, state: "committed" });
    });
    await originalWorker.flush();
    expect(unaryCalls).toEqual(["epic.updateTitle"]);
    expectOriginalCommandRequest(writeRequestEvidence, commandId, intent);
  });

  it.each(["close", "viewer-change"] as const)(
    "does not transfer a queued H0 waiter when the pending H1 candidate is cancelled by %s",
    async (cancellation) => {
      let dispositionCalls = 0;
      poolReplacementDisposition.current = (replacement) => {
        dispositionCalls += 1;
        return adoptPoolReplacementWrites(replacement);
      };
      const fixture = await holdFencedPoolCandidate({
        epicId: `epic-pool-candidate-cancel-${cancellation}`,
        tabId: `tab-pool-candidate-cancel-${cancellation}`,
        writeHandlers: successfulPoolWriteHandlers,
        beforeFence: null,
      });

      await cancelPendingCandidate(fixture, cancellation);
      expect(dispositionCalls).toBe(0);
      expect(fixture.unaryCalls).toEqual([]);
    },
  );

  it.each(["close", "viewer-change"] as const)(
    "keeps a one-send H0 title ordinary when the pending H1 candidate is cancelled by %s",
    async (cancellation) => {
      let dispositionCalls = 0;
      const titleRequestStarted = Promise.withResolvers<void>();
      poolReplacementDisposition.current = (replacement) => {
        dispositionCalls += 1;
        return adoptPoolReplacementWrites(replacement);
      };
      const fixture = await holdFencedPoolCandidate({
        epicId: `epic-pool-possible-send-cancel-${cancellation}`,
        tabId: `tab-pool-possible-send-cancel-${cancellation}`,
        writeHandlers: safeRequeueTitleWriteHandlers(() =>
          titleRequestStarted.resolve(),
        ),
        beforeFence: async ({
          outgoing,
          outgoingWorker,
          originalHandle,
          commandId,
        }) => {
          act(() => {
            outgoing.status.onConnectionStatus("open", null, null, null);
            outgoing.status.onSnapshot(
              statusLaneSnapshot("guard-epoch-1"),
              true,
            );
          });
          await titleRequestStarted.promise;
          await outgoingWorker.flush();
          await waitFor(() => {
            expect(
              originalHandle.store
                .getState()
                .writeCommands.find(
                  (command) => command.commandId === commandId,
                ),
            ).toMatchObject({
              commandId,
              state: "pending",
              delivery: "queued",
              attempts: 2,
            });
          });
        },
      });

      await cancelPendingCandidate(fixture, cancellation);
      expect(dispositionCalls).toBe(0);
      expect(fixture.unaryCalls).toEqual(["epic.updateTitle"]);
      expectOriginalCommandRequest(
        fixture.writeRequestEvidence,
        fixture.commandId,
        {
          kind: "update-epic-title",
          title: "Synthetic abandoned title",
          updatedAt: 2000,
        },
      );
    },
  );

  it("adopts the original H0 waiter once after a failed H1 candidate and later winning retry", async () => {
    let dispositionCalls = 0;
    const epicId = "epic-pool-candidate-failed-then-retried";
    const fixture = await holdFencedPoolCandidate({
      epicId,
      tabId: "tab-pool-candidate-failed-then-retried",
      writeHandlers: successfulPoolWriteHandlers,
      beforeFence: null,
    });
    const expectedCommandId = fixture.commandId;
    fixture.candidate.status.onConnectionStatus("open", null, null, null);
    fixture.candidate.state.onConnectionStatus("open", null, null, null);
    fixture.candidate.status.onConnectionStatus(
      "closed",
      unauthorizedEpicClose(null),
      null,
      null,
    );
    // Before its first open, a session waits for the records lane's verdict too.
    fixture.candidate.state.onConnectionStatus(
      "closed",
      unauthorizedEpicClose(null),
      null,
      null,
    );
    await waitFor(() => {
      expect(
        fixture.controller.readTabSnapshot(epicId, fixture.tabId).presentation
          .kind,
      ).toBe("failed");
    });
    expect(fixture.registry.peek(epicId)).toBe(fixture.originalHandle);
    expect(fixture.candidate.statusClosed).toBe(true);
    expect(fixture.candidate.stateClosed).toBe(true);
    expect(fixture.unaryCalls).toEqual([]);

    fixture.controller.retry(epicId);
    await waitFor(() => expect(fixture.spy.sessions).toHaveLength(3));
    const winner = fixture.spy.sessions.at(2);
    assertPoolTaskLanes(winner, "expected the later winning pool candidate");
    poolReplacementDisposition.current = (replacement) => {
      dispositionCalls += 1;
      expect(replacement.outgoing).toBe(fixture.originalHandle);
      expect(replacement.successor).toBe(fixture.registry.peek(epicId));
      expect(replacement.successor.hostId).toBe(POOL_HOST_ID);
      expect(replacement.outgoing.store.getState().poolTaskStatus).toBe(
        "replace",
      );
      expect(
        replacement.writes.map(({ command, dispatch }) => ({
          commandId: command.commandId,
          dispatch,
        })),
      ).toEqual([{ commandId: expectedCommandId, dispatch: "not-sent" }]);
      return adoptPoolReplacementWrites(replacement);
    };
    act(() => {
      winner.status.onConnectionStatus("open", null, null, null);
      winner.state.onConnectionStatus("open", null, null, null);
      winner.status.onSnapshot(statusLaneSnapshot("guard-epoch-3"), true);
      winner.state.onSnapshot(
        stateLaneSnapshot("guard-epoch-3", "Synthetic task title"),
      );
    });
    await waitFor(() => {
      const current = fixture.registry.peek(epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(fixture.originalHandle);
      expect(current?.hostId).toBe(POOL_HOST_ID);
    });

    const outcome = await fixture.originalOutcome;
    expect(outcome.kind).toBe("resolved");
    expect(dispositionCalls).toBe(1);
    expect(fixture.unaryCalls).toEqual(["epic.updateTitle"]);
    expectOriginalCommandRequest(
      fixture.writeRequestEvidence,
      fixture.commandId,
      {
        kind: "update-epic-title",
        title: "Synthetic abandoned title",
        updatedAt: 2000,
      },
    );
    const retryHandle = fixture.registry.peek(epicId);
    assertTestFixture(retryHandle, "expected the winning retry handle");
    await expectAdoptedWriteCommitted({
      handle: retryHandle,
      intent: {
        kind: "update-epic-title",
        title: "Synthetic abandoned title",
        updatedAt: 2000,
      },
      commandId: fixture.commandId,
      state: winner.state,
      authorityEpoch: "guard-epoch-3",
      sequence: 1,
    });
  });

  it.each(["not-sent", "safe-requeued"] as const)(
    "keeps a $dispatch pool waiter ordinary when the user repoints to its original host",
    async (dispatch) => {
      const EPIC_ID = `epic-pool-voluntary-repoint-with-waiter-${dispatch}`;
      const TAB_ID = `tab-pool-voluntary-repoint-with-waiter-${dispatch}`;
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      const unaryCalls: string[] = [];
      const writeRequestEvidence: TestWriteRequestEvidence[] = [];
      const originalHostUnaryCalls: string[] = [];
      const originalHostWriteEvidence: TestWriteRequestEvidence[] = [];
      const titleRequestStarted = Promise.withResolvers<void>();
      const poolClient = createTestHostClient({
        hostId: POOL_HOST_ID,
        taskCalls: [],
        writeCalls: unaryCalls,
        writeRequestEvidence,
        writeHandlers:
          dispatch === "safe-requeued"
            ? safeRequeueTitleWriteHandlers(() => titleRequestStarted.resolve())
            : undefined,
      });
      const originalHostClient = createTestHostClient({
        hostId: "host-a",
        taskCalls: [],
        writeCalls: originalHostUnaryCalls,
        writeRequestEvidence: originalHostWriteEvidence,
        writeHandlers: successfulPoolWriteHandlers,
      });
      installTestEpicSessionEnvironment({
        ...defaultTestEpicSessionEnvironment(),
        resolveHostClient: (hostId) => {
          if (hostId === POOL_HOST_ID) return poolClient;
          if (hostId === "host-a") return originalHostClient;
          return null;
        },
      });
      resetAuth("signed-in", "synthetic-user");
      setTestEffectiveHost("host-a", true);
      openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task title");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const originalComputer = spy.sessions.at(0);
      assertPoolTaskLanes(originalComputer, "expected the original computer");
      act(() => {
        originalComputer.status.onConnectionStatus("open", null, null, null);
        originalComputer.state.onConnectionStatus("open", null, null, null);
        originalComputer.status.onSnapshot(
          statusLaneSnapshot("voluntary-computer-epoch"),
          true,
        );
        originalComputer.state.onSnapshot(
          stateLaneSnapshot("voluntary-computer-epoch", "Synthetic task title"),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());

      setTestEffectiveHost(POOL_HOST_ID, true);
      await waitFor(() => expect(spy.sessions).toHaveLength(2));
      const poolCandidate = spy.sessions.at(1);
      assertPoolTaskLanes(poolCandidate, "expected the pool candidate");
      act(() => {
        poolCandidate.status.onConnectionStatus("open", null, null, null);
        poolCandidate.state.onConnectionStatus("open", null, null, null);
        poolCandidate.status.onSnapshot(
          statusLaneSnapshot("voluntary-pool-epoch"),
          true,
        );
        poolCandidate.state.onSnapshot(
          stateLaneSnapshot("voluntary-pool-epoch", "Synthetic task title"),
        );
      });
      await waitFor(() => {
        expect(registry.peek(EPIC_ID)).toBeDefined();
        expect(registry.peek(EPIC_ID)?.hostId).toBe(POOL_HOST_ID);
      });
      const poolHandle = registry.peek(EPIC_ID);
      assertTestFixture(poolHandle, "expected the pool handle");
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.originalHostId,
      ).toBe("host-a");

      act(() => {
        poolCandidate.status.onConnectionStatus(
          "reconnecting",
          null,
          null,
          "held",
        );
      });
      const intent: EpicWriteCommandIntent = {
        kind: "update-epic-title",
        title: "Synthetic voluntary title",
        updatedAt: 3000,
      };
      const commandId = await poolHandle.store
        .getState()
        .enqueueWriteCommand(intent);
      assertTestFixture(commandId, "expected the queued pool write");
      const outcome = observeWriteOutcome(poolHandle, commandId);
      const poolWorker = spy.workers.at(1);
      assertTestFixture(poolWorker, "expected the pool worker");
      await poolWorker.flush();
      if (dispatch === "safe-requeued") {
        act(() => {
          poolCandidate.status.onConnectionStatus("open", null, null, null);
          poolCandidate.status.onSnapshot(
            statusLaneSnapshot("voluntary-pool-epoch"),
            true,
          );
        });
        await titleRequestStarted.promise;
        await poolWorker.flush();
        await waitFor(() => {
          expect(
            poolHandle.store
              .getState()
              .writeCommands.find((command) => command.commandId === commandId),
          ).toMatchObject({
            commandId,
            state: "pending",
            delivery: "queued",
            attempts: 2,
          });
        });
      }

      let dispositionCalls = 0;
      poolReplacementDisposition.current = (replacement) => {
        dispositionCalls += 1;
        return adoptPoolReplacementWrites(replacement);
      };
      controller.openOnOriginalHost(EPIC_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(3));
      const voluntaryCandidate = spy.sessions.at(2);
      assertPoolTaskLanes(
        voluntaryCandidate,
        "expected the voluntary original-host candidate",
      );
      expect(registry.peek(EPIC_ID)).toBe(poolHandle);
      expect(dispositionCalls).toBe(0);
      act(() => {
        voluntaryCandidate.status.onConnectionStatus("open", null, null, null);
        voluntaryCandidate.state.onConnectionStatus("open", null, null, null);
        voluntaryCandidate.status.onSnapshot(
          statusLaneSnapshot("voluntary-original-epoch"),
          true,
        );
        voluntaryCandidate.state.onSnapshot(
          stateLaneSnapshot("voluntary-original-epoch", "Synthetic task title"),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBe(poolHandle));
      const settled = await outcome;
      expect(settled.kind).toBe("rejected");
      if (settled.kind === "rejected") {
        expect(settled.cause).toBeInstanceOf(EpicSessionEndedError);
      }
      expect(dispositionCalls).toBe(0);
      expect(unaryCalls).toEqual(
        dispatch === "safe-requeued" ? ["epic.updateTitle"] : [],
      );
      if (dispatch === "safe-requeued") {
        expectOriginalCommandRequest(writeRequestEvidence, commandId, intent);
      } else {
        expect(writeRequestEvidence).toEqual([]);
      }
      expect(originalHostUnaryCalls).toEqual([]);
      expect(originalHostWriteEvidence).toEqual([]);
    },
  );

  it.each(["close", "viewer-change"] as const)(
    "keeps ordinary %s teardown out of pool-replacement failure presentation",
    async (teardown) => {
      const EPIC_ID = `epic-pool-write-${teardown}-teardown`;
      const TAB_ID = `tab-pool-write-${teardown}-teardown`;
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      const unaryCalls: string[] = [];
      const poolClient = createTestHostClient({
        hostId: POOL_HOST_ID,
        taskCalls: [],
        writeCalls: unaryCalls,
        writeHandlers: undefined,
      });
      installTestEpicSessionEnvironment({
        ...defaultTestEpicSessionEnvironment(),
        resolveHostClient: (hostId) =>
          hostId === POOL_HOST_ID ? poolClient : null,
      });
      resetAuth("signed-in", "synthetic-user");
      setTestEffectiveHost(POOL_HOST_ID, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task title");
      controller.attachSurface(EPIC_ID, TAB_ID);

      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const outgoing = spy.sessions.at(0);
      assertPoolTaskLanes(outgoing, "expected the outgoing pool task lanes");
      act(() => {
        outgoing.state.onConnectionStatus("open", null, null, null);
        outgoing.status.onConnectionStatus("open", null, null, null);
        outgoing.status.onSnapshot(statusLaneSnapshot("teardown-epoch"), true);
        outgoing.state.onSnapshot(
          stateLaneSnapshot("teardown-epoch", "Synthetic task title"),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const originalHandle = registry.peek(EPIC_ID);
      assertTestFixture(originalHandle, "expected the original pool handle");

      let dispositionCalls = 0;
      poolReplacementDisposition.current = (replacement) => {
        dispositionCalls += 1;
        return adoptPoolReplacementWrites(replacement);
      };
      act(() => {
        outgoing.status.onConnectionStatus("reconnecting", null, null, "held");
      });
      const commandId = await originalHandle.store
        .getState()
        .enqueueWriteCommand({
          kind: "update-epic-title",
          title: "Synthetic replacement title",
          updatedAt: 2000,
        });
      assertTestFixture(commandId, "expected a queued title command");
      const outcome = originalHandle.store
        .getState()
        .waitForWriteCommand(commandId)
        .then(
          () => ({ kind: "resolved" as const }),
          (cause: unknown) => ({ kind: "rejected" as const, cause }),
        );
      const outgoingWorker = spy.workers.at(0);
      assertTestFixture(outgoingWorker, "expected the outgoing worker");
      await outgoingWorker.flush();
      expect(unaryCalls).toEqual([]);

      if (teardown === "close") {
        closeTestEpicTab(TAB_ID);
        expectClosedTabToKeepWrite({
          registry,
          epicId: EPIC_ID,
          originalHandle,
          commandId,
        });
        // What the auth bridge does when the viewer changes.
        disposeAllOpenEpicSessions();
      } else {
        resetAuth("signed-in", "different-synthetic-viewer");
      }
      const originalOutcome = await outcome;
      expect(originalOutcome.kind).toBe("rejected");
      if (originalOutcome.kind === "rejected") {
        expect(originalOutcome.cause).toBeInstanceOf(EpicSessionEndedError);
      }
      expect(dispositionCalls).toBe(0);
      expect(unaryCalls).toEqual([]);
    },
  );

  it("keeps a waiterless root-drop reparent in Pending Changes through a second pool replacement until dismissed", async () => {
    const EPIC_ID = "epic-reparent-replacement-pending-row";
    const TAB_ID = "tab-reparent-replacement-pending-row";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    const unaryCalls: string[] = [];
    const poolClient = createTestHostClient({
      hostId: POOL_HOST_ID,
      taskCalls: [],
      writeCalls: unaryCalls,
      writeHandlers: successfulPoolWriteHandlers,
    });
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (hostId) =>
        hostId === POOL_HOST_ID ? poolClient : null,
    });
    resetAuth("signed-in", "synthetic-user");
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task title");
    controller.attachSurface(EPIC_ID, TAB_ID);

    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const outgoing = spy.sessions.at(0);
    assertPoolTaskLanes(outgoing, "expected the outgoing pool task lanes");
    act(() => {
      outgoing.state.onConnectionStatus("open", null, null, null);
      outgoing.status.onConnectionStatus("open", null, null, null);
      outgoing.status.onSnapshot(statusLaneSnapshot("reparent-epoch-1"), true);
      outgoing.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: "reparent-epoch-1",
          title: "Synthetic task title",
          artifactId: "synthetic-artifact",
          artifactKind: "spec",
          includeParent: true,
        }),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const originalHandle = registry.peek(EPIC_ID);
    assertTestFixture(originalHandle, "expected the original pool handle");

    act(() => {
      outgoing.status.onConnectionStatus("reconnecting", null, null, "held");
    });
    commitSidebarReparentDrop({
      epicId: EPIC_ID,
      sourceNodeId: "synthetic-artifact",
      newParentId: "synthetic-parent",
      panelId: "artifacts",
      viewTabId: TAB_ID,
      binding: { kind: "projection" },
    });
    await waitFor(() =>
      expect(originalHandle.store.getState().writeCommands).toHaveLength(1),
    );
    const command = originalHandle.store.getState().writeCommands.at(0);
    assertTestFixture(command, "expected the queued reparent command");
    const commandId = command.commandId;
    expect(command.intent).toEqual({
      kind: "reparent-artifact",
      artifactId: "synthetic-artifact",
      parentId: "synthetic-parent",
    });
    expect(unaryCalls).toEqual([]);

    const outgoingWorker = spy.workers.at(0);
    assertTestFixture(outgoingWorker, "expected the outgoing worker");
    await outgoingWorker.flush();
    act(() => {
      outgoing.status.onSnapshot(statusLaneSnapshot("reparent-epoch-2"), true);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const firstSuccessor = spy.sessions.at(1);
    assertPoolTaskLanes(firstSuccessor, "expected the first successor lanes");
    act(() => {
      firstSuccessor.state.onConnectionStatus("open", null, null, null);
      firstSuccessor.status.onConnectionStatus("open", null, null, null);
      firstSuccessor.status.onSnapshot(
        statusLaneSnapshot("reparent-epoch-2"),
        true,
      );
      firstSuccessor.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: "reparent-epoch-2",
          title: "Synthetic task title",
          artifactId: "synthetic-artifact",
          artifactKind: "spec",
          includeParent: true,
          parentCreatedAt: 2000,
        }),
      );
    });
    await waitFor(() => {
      const current = registry.peek(EPIC_ID);
      expect(current).not.toBeNull();
      expect(current).not.toBe(originalHandle);
    });
    const firstSuccessorHandle = registry.peek(EPIC_ID);
    assertTestFixture(firstSuccessorHandle, "expected the first successor");
    expect(
      firstSuccessorHandle.store.getState().tree.nodeById["synthetic-artifact"]
        ?.parentId,
    ).toBeNull();
    await waitFor(() => {
      expect(
        firstSuccessorHandle.store
          .getState()
          .writeCommands.find((row) => row.commandId === commandId),
      ).toMatchObject({
        state: "abandoned",
        commandId,
        intent: command.intent,
      });
    });
    expect(
      firstSuccessorHandle.store.getState().poolReplacementReparentFailures,
    ).toEqual([]);
    expect(unaryCalls).toEqual([]);

    act(() => {
      firstSuccessor.status.onSnapshot(
        statusLaneSnapshot("reparent-epoch-3"),
        true,
      );
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    const secondSuccessor = spy.sessions.at(2);
    assertPoolTaskLanes(secondSuccessor, "expected the second successor lanes");
    act(() => {
      secondSuccessor.state.onConnectionStatus("open", null, null, null);
      secondSuccessor.status.onConnectionStatus("open", null, null, null);
      secondSuccessor.status.onSnapshot(
        statusLaneSnapshot("reparent-epoch-3"),
        true,
      );
      secondSuccessor.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: "reparent-epoch-3",
          title: "Synthetic task title",
          artifactId: "synthetic-artifact",
          artifactKind: "spec",
          includeParent: true,
        }),
      );
    });
    await waitFor(() => {
      const current = registry.peek(EPIC_ID);
      expect(current).not.toBeNull();
      expect(current).not.toBe(firstSuccessorHandle);
    });
    const finalHandle = registry.peek(EPIC_ID);
    assertTestFixture(finalHandle, "expected the second successor");
    expect(
      finalHandle.store.getState().poolReplacementReparentFailures,
    ).toEqual([{ state: "abandoned", commandId, intent: command.intent }]);
    expect(finalHandle.store.getState().writeCommands).toEqual([]);

    render(
      <EpicSessionContext.Provider value={finalHandle}>
        <EpicWriteCommandsDialog open onOpenChange={() => undefined} />
      </EpicSessionContext.Provider>,
    );
    const row = await screen.findByTestId(`epic-write-command-${commandId}`);
    expect(row.getAttribute("data-stage")).toBe("rejected");
    expect(
      within(row).getByTestId("epic-write-command-status").textContent,
    ).toBe("Refused");
    expect(
      within(row).queryByText(
        /The task session ended before the write was answered/,
      ),
    ).toBeNull();
    expect(within(row).queryByTestId("epic-write-command-retry")).toBeNull();
    fireEvent.click(within(row).getByTestId("epic-write-command-discard"));
    await waitFor(() =>
      expect(
        finalHandle.store.getState().poolReplacementReparentFailures,
      ).toEqual([]),
    );
    expect(screen.queryByTestId(`epic-write-command-${commandId}`)).toBeNull();
    expect(unaryCalls).toEqual([]);
  });

  it("keeps a dirty same-epoch pool body and its request snapshot when replacement misses its deadline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-pool-same-epoch-timeout";
    const TAB_ID = "tab-pool-same-epoch-timeout";
    const ARTIFACT_ID = "spec-same-epoch-timeout";
    const EPOCH = "same-authority-epoch";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Same epoch task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const outgoing = spy.sessions.at(0);
    assertPoolTaskLanes(outgoing, "expected the original pool task lanes");
    act(() => {
      outgoing.status.onConnectionStatus("open", null, null, null);
      outgoing.state.onConnectionStatus("open", null, null, null);
      outgoing.status.onSnapshot(statusLaneSnapshot(EPOCH), true);
      outgoing.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: EPOCH,
          title: "Same epoch task",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const outgoingHandle = registry.peek(EPIC_ID);
    assertTestFixture(outgoingHandle, "expected the published pool handle");
    const releaseBody = outgoingHandle.store
      .getState()
      .acquireArtifactBodyLease(ARTIFACT_ID);
    await waitFor(() => expect(outgoing.bodyLanes).toHaveLength(1));
    const outgoingBodyLane = outgoing.bodyLanes.at(0);
    assertTestFixture(outgoingBodyLane, "expected the original body lane");
    const originalDoc = new Y.Doc();
    originalDoc
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
      .insert(0, [new Y.XmlText("original body")]);
    deliverArtifactDoc(outgoingBodyLane, EPOCH, "same-epoch-guid", originalDoc);
    await waitFor(() => {
      expect(
        outgoingHandle.store
          .getState()
          .getArtifactBodyAvailability(ARTIFACT_ID),
      ).toBe("ready");
    });
    const fragment = outgoingHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(fragment, "expected the original body fragment");
    fragment.insert(fragment.length, [new Y.XmlText(" + local draft")]);
    const outgoingWorker = spy.workers.at(0);
    assertTestFixture(outgoingWorker, "expected the original pool worker");
    await outgoingWorker.flush();
    await waitFor(() => expect(outgoingBodyLane.updates).toHaveLength(1));
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

    reportBodyMoved(outgoingBodyLane, EPOCH);
    await waitFor(() => expect(outgoing.bodyLanes).toHaveLength(2));
    const movedBodyLane = outgoing.bodyLanes.at(1);
    assertTestFixture(movedBodyLane, "expected the same-epoch reattach");
    const movedDoc = new Y.Doc();
    movedDoc
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
      .insert(0, [new Y.XmlText("new replica seed")]);
    deliverArtifactDoc(movedBodyLane, EPOCH, "new-same-epoch-guid", movedDoc);
    movedDoc.destroy();
    await outgoingWorker.flush();
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
    expect(
      controller.readTabSnapshot(EPIC_ID, TAB_ID).sessionHostClient,
    ).toBeNull();
    expect(
      outgoingHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID)
        ?.toJSON(),
    ).toBe("original body + local draft");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
    });
    const failed = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    expect(failed.presentation.targetHostId).toBe(POOL_HOST_ID);
    expect(failed.presentation.originalHostId).toBeNull();
    expect(failed.handle).toBe(outgoingHandle);
    expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    expect(
      outgoingHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID)
        ?.toJSON(),
    ).toBe("original body + local draft");

    // Both live attempts retain their subscriptions. Retry cannot evict one.
    expect(spy.sessions).toHaveLength(3);
    controller.retry(EPIC_ID);
    expect(spy.sessions).toHaveLength(3);
    const retrySession = spy.sessions.at(2);
    assertPoolTaskLanes(retrySession, "expected the same-epoch retry lanes");
    act(() => {
      retrySession.status.onConnectionStatus("open", null, null, null);
      retrySession.state.onConnectionStatus("open", null, null, null);
      retrySession.status.onSnapshot(statusLaneSnapshot(EPOCH), true);
      retrySession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: EPOCH,
          title: "Same epoch replacement",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const replacement = registry.peek(EPIC_ID);
      expect(replacement).not.toBeNull();
      expect(replacement).not.toBe(outgoingHandle);
    });
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    expect(
      registry.getUnsyncedEdits().some((row) => row.epicId === EPIC_ID),
    ).toBe(true);
    releaseBody();
    originalDoc.destroy();
  });

  it("keeps a computer task handle in place when its authority epoch changes", async () => {
    const EPIC_ID = "epic-computer-authority-epoch";
    const TAB_ID = "tab-computer-authority-epoch";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    setTestEffectiveHost("host-a", true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Computer epoch task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    assertPoolTaskLanes(session, "expected the computer task lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(statusLaneSnapshot("computer-epoch-1"), true);
      session.state.onSnapshot(
        stateLaneSnapshot("computer-epoch-1", "Before epoch change"),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const handle = registry.peek(EPIC_ID);
    assertTestFixture(handle, "expected the computer task handle");

    act(() => {
      session.status.onSnapshot(statusLaneSnapshot("computer-epoch-2"), true);
      session.state.onSnapshot(
        stateLaneSnapshot("computer-epoch-2", "After epoch change"),
      );
    });
    await waitFor(() => {
      expect(handle.store.getState().epic.title).toBe("After epoch change");
    });
    expect(registry.peek(EPIC_ID)).toBe(handle);
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).handle).toBe(handle);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
    expect(spy.sessions).toHaveLength(1);
  });

  it("keeps a loaded original-host task ready when its computer lease dies and the app serves elsewhere", async () => {
    const EPIC_ID = "epic-pinned-computer-dead";
    const TAB_ID = "tab-pinned-computer-dead";
    const ARTIFACT_ID = "spec-pinned-computer-dead";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    const taskCalls: string[] = [];
    const originalHostClient = createTestHostClient({
      hostId: "host-a",
      taskCalls,
      writeCalls: undefined,
      writeHandlers: undefined,
    });
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (hostId) =>
        hostId === "host-a" ? originalHostClient : null,
    });
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-a",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
        {
          hostId: "host-b",
          kind: "remote",
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-a", "host-b"],
    });
    openTestEpicTab(TAB_ID, EPIC_ID, "Pinned task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    assertPoolTaskLanes(session, "expected the original computer task lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(statusLaneSnapshot("pinned-epoch"), true);
      session.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: "pinned-epoch",
          title: "Pinned task",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const handle = registry.peek(EPIC_ID);
    assertTestFixture(handle, "expected the published computer handle");
    const releaseBody = handle.store
      .getState()
      .acquireArtifactBodyLease(ARTIFACT_ID);
    await waitFor(() => expect(session.bodyLanes).toHaveLength(1));
    const bodyLane = session.bodyLanes.at(0);
    assertTestFixture(bodyLane, "expected the original computer body lane");
    const body = new Y.Doc();
    body
      .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
      .insert(0, [new Y.XmlText("pinned body")]);
    deliverArtifactDoc(bodyLane, "pinned-epoch", "pinned-guid", body);
    body.destroy();
    await waitFor(() => {
      expect(
        handle.store.getState().getArtifactBodyAvailability(ARTIFACT_ID),
      ).toBe("ready");
    });

    controller.openOnOriginalHost(EPIC_ID);
    authority.goCold("host-a");
    expect(authority.finishReturnDamping()).toMatchObject({
      targetHostId: null,
      servingPeer: { kind: "computer", hostId: "host-b" },
    });

    const snapshot = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    expect(snapshot.presentation).toMatchObject({
      kind: "ready",
      targetHostId: "host-a",
      originalHostId: "host-a",
    });
    expect(snapshot.handle).toBe(handle);
    expect(snapshot.sessionHostId).toBe("host-a");
    expect(snapshot.sessionHostClient).toBe(originalHostClient);
    expect(controller.readEpicHostId(EPIC_ID)).toBe("host-a");
    expect(registry.peek(EPIC_ID)).toBe(handle);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
    expect(
      handle.store.getState().getArtifactFragment(ARTIFACT_ID)?.toJSON(),
    ).toBe("pinned body");
    await snapshot.sessionHostClient?.request(
      "epic.listTasks",
      LIST_CLOUD_TASKS_REQUEST,
    );
    expect(taskCalls).toEqual(["host-a"]);
    expect(spy.sessions).toHaveLength(1);
    expect(
      fakeDurableStreamTransports().records.map((record) => record.hostId),
    ).toEqual(["host-a"]);
    releaseBody();
  });

  it("keeps the original-host deadline and failure when the explicit computer cannot reopen", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-original-host-open-fails";
    const TAB_ID = "tab-original-host-open-fails";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    const originalHostClient = createTestHostClient({
      hostId: "host-a",
      taskCalls: [],
      writeCalls: undefined,
      writeHandlers: undefined,
    });
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (hostId) =>
        hostId === "host-a" ? originalHostClient : null,
    });
    setTestEffectiveHost("host-a", true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Original host task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const originalSession = spy.sessions.at(0);
    assertPoolTaskLanes(
      originalSession,
      "expected the original computer task lanes",
    );
    act(() => {
      originalSession.status.onConnectionStatus("open", null, null, null);
      originalSession.state.onConnectionStatus("open", null, null, null);
      originalSession.status.onSnapshot(
        statusLaneSnapshot("original-epoch"),
        true,
      );
      originalSession.state.onSnapshot(
        stateLaneSnapshot("original-epoch", "Original host task"),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const computerHandle = registry.peek(EPIC_ID);
    assertTestFixture(computerHandle, "expected the original computer handle");

    setTestEffectiveHost(POOL_HOST_ID, true);
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const poolSession = spy.sessions.at(1);
    assertPoolTaskLanes(poolSession, "expected the pool task lanes");
    act(() => {
      poolSession.status.onConnectionStatus("open", null, null, null);
      poolSession.state.onConnectionStatus("open", null, null, null);
      poolSession.status.onSnapshot(statusLaneSnapshot("pool-epoch"), true);
      poolSession.state.onSnapshot(
        stateLaneSnapshot("pool-epoch", "Pool task"),
      );
    });
    await waitFor(() => {
      const current = registry.peek(EPIC_ID);
      expect(current).not.toBeNull();
      expect(current).not.toBe(computerHandle);
    });
    const poolHandle = registry.peek(EPIC_ID);
    assertTestFixture(poolHandle, "expected the pool replacement handle");
    expect(
      controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.originalHostId,
    ).toBe("host-a");

    await failPoolTask(poolSession, poolHandle);
    controller.openOnOriginalHost(EPIC_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    const failedOpen = spy.sessions.at(2);
    assertPoolTaskLanes(
      failedOpen,
      "expected the explicit original-host attempt",
    );
    act(() => {
      failedOpen.status.onConnectionStatus("open", null, null, null);
      failedOpen.state.onConnectionStatus("open", null, null, null);
    });
    setTestEffectiveHost("host-b", true);
    expect(
      controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.targetHostId,
    ).toBe("host-a");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
    });
    const failure = controller.readTabSnapshot(EPIC_ID, TAB_ID);
    expect(failure.presentation).toMatchObject({
      kind: "failed",
      targetHostId: "host-a",
      originalHostId: "host-a",
    });
    expect(failure.handle).toBe(poolHandle);
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);
    expect(
      fakeDurableStreamTransports().records.map((record) => record.hostId),
    ).toEqual(["host-a", POOL_HOST_ID, "host-a"]);
  });

  it.each(["pool", "computer"] as const)(
    "routes nullable permissionChanged through the access-loss path on a %s task session",
    async (host) => {
      const EPIC_ID = `epic-permission-change-${host}`;
      const TAB_ID = `tab-permission-change-${host}`;
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      const servingHostId = host === "pool" ? POOL_HOST_ID : "host-a";
      setTestEffectiveHost(servingHostId, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const session = spy.sessions.at(0);
      assertPoolTaskLanes(session, "expected modern task lanes");
      act(() => {
        session.status.onConnectionStatus("open", null, null, null);
        session.state.onConnectionStatus("open", null, null, null);
        session.status.onSnapshot(statusLaneSnapshot("permission-epoch"), true);
        session.state.onSnapshot(
          stateLaneSnapshot("permission-epoch", "Permission task"),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const handle = registry.peek(EPIC_ID);
      assertTestFixture(handle, "expected the task handle");

      act(() => {
        session.status.onTransition(
          permissionChangedLaneFrame("permission-epoch", 2, null),
          true,
        );
      });
      await waitFor(() =>
        expect(handle.store.getState().accessLost).toBe(true),
      );
      expect(handle.store.getState().permissionRole).toBeNull();
    },
  );

  it.each([
    { dirty: false, nextGuid: "guid-next", replace: true, host: "pool" },
    { dirty: true, nextGuid: "guid-original", replace: false, host: "pool" },
    { dirty: true, nextGuid: "guid-next", replace: true, host: "pool" },
    { dirty: true, nextGuid: "guid-next", replace: true, host: "computer" },
  ])(
    "applies $host body identity change dirty=$dirty nextGuid=$nextGuid as replace=$replace",
    async ({ dirty, nextGuid, replace, host }) => {
      const EPIC_ID = `epic-${host}-body-${String(dirty)}-${nextGuid}`;
      const TAB_ID = `tab-${host}-body-${String(dirty)}-${nextGuid}`;
      const ARTIFACT_ID = "spec-pool-body";
      const EPOCH = "body-epoch-1";
      resetAuth("signed-in", "synthetic-user");
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      const servingHostId = host === "pool" ? POOL_HOST_ID : "host-a";
      setTestEffectiveHost(servingHostId, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(spy.sessions.length).toBe(1);
        expect(spy.sessions.at(0)?.state).not.toBeNull();
      });
      const firstSession = spy.sessions.at(0);
      assertPoolTaskLanes(firstSession, "expected the initial pool task lanes");
      act(() => {
        firstSession.status.onConnectionStatus("open", null, null, null);
        firstSession.state.onConnectionStatus("open", null, null, null);
        firstSession.status.onSnapshot(statusLaneSnapshot(EPOCH), true);
        firstSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: EPOCH,
            title: "Pool body task",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => {
        expect(registry.peek(EPIC_ID)).not.toBeNull();
      });
      const originalHandle = registry.peek(EPIC_ID);
      assertTestFixture(originalHandle, "expected pool task handle");
      expect(originalHandle.userId).toBe("synthetic-user");
      const releaseBody = originalHandle.store
        .getState()
        .acquireArtifactBodyLease(ARTIFACT_ID);
      await waitFor(() => expect(firstSession.bodyLanes).toHaveLength(1));
      const bodyLane = firstSession.bodyLanes.at(0);
      assertTestFixture(bodyLane, "expected pool artifact lane");

      const seedDoc = paragraphBodyDoc(ARTIFACT_ID, "published body", 501);
      deliverArtifactDoc(bodyLane, EPOCH, "guid-original", seedDoc);
      await waitFor(() => {
        expect(
          originalHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready");
      });
      const initialFragment = originalHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(initialFragment, "expected seeded body");
      if (dirty) {
        appendArtifactParagraph(initialFragment, "local edit");
        await waitFor(() => {
          expect(originalHandle.store.getState().isDirty).toBe(true);
        });
        const worker = spy.workers.at(0);
        assertTestFixture(worker, "expected the initial task worker");
        await worker.flush();
        await waitFor(() => expect(bodyLane.updates).toHaveLength(1));
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      }

      const sameDocumentReseed = dirty && nextGuid === "guid-original";
      const oldAttachmentWritesBeforeReplacement = bodyLane.updates.length;
      if (sameDocumentReseed) {
        act(() => {
          firstSession.status.onConnectionStatus("closed", null, null, null);
          firstSession.status.onConnectionStatus("open", null, null, null);
        });
      } else {
        reportBodyMoved(bodyLane, EPOCH);
      }
      if (!sameDocumentReseed) {
        await waitFor(() => expect(firstSession.bodyLanes).toHaveLength(2));
      }
      const reattachedBodyLane = sameDocumentReseed
        ? bodyLane
        : firstSession.bodyLanes.at(1);
      assertTestFixture(
        reattachedBodyLane,
        "expected a reattached pool body lane",
      );
      const replacementDoc = new Y.Doc();
      if (sameDocumentReseed) {
        Y.applyUpdate(replacementDoc, Y.encodeStateAsUpdate(seedDoc));
      }
      seedDoc.destroy();
      appendArtifactParagraph(
        replacementDoc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
        "replacement body",
      );
      const replacementSeedUpdate = Y.encodeStateAsUpdate(replacementDoc);
      act(() =>
        deliverArtifactDoc(reattachedBodyLane, EPOCH, nextGuid, replacementDoc),
      );
      const worker = spy.workers.at(0);
      assertTestFixture(worker, "expected the initial task worker");
      await worker.flush();
      replacementDoc.destroy();

      if (replace) {
        expect(originalHandle.store.getState().poolTaskStatus).toBe("replace");
      }

      if (!replace) {
        expect(registry.peek(EPIC_ID)).toBe(originalHandle);
        expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
        await waitFor(() => {
          expect(
            originalHandle.store
              .getState()
              .getArtifactBodyAvailability(ARTIFACT_ID),
          ).toBe("ready");
        });
        expect(
          originalHandle.store
            .getState()
            .getArtifactFragment(ARTIFACT_ID)
            ?.toJSON(),
        ).toContain("local edit");
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      } else {
        await waitFor(() => expect(spy.sessions).toHaveLength(2));
        expect(registry.peek(EPIC_ID)).toBe(originalHandle);
        const candidate = spy.sessions.at(1);
        assertPoolTaskLanes(candidate, "expected replacement pool lanes");
        act(() => {
          candidate.status.onConnectionStatus("open", null, null, null);
          candidate.state.onConnectionStatus("open", null, null, null);
          candidate.status.onSnapshot(statusLaneSnapshot(EPOCH), true);
          candidate.state.onSnapshot(
            poolStateSnapshotWithArtifact({
              authorityEpoch: EPOCH,
              title: "Pool body task",
              artifactId: ARTIFACT_ID,
              artifactKind: undefined,
              includeParent: undefined,
            }),
          );
        });
        await waitFor(() => {
          const current = registry.peek(EPIC_ID);
          expect(current).not.toBeNull();
          expect(current).not.toBe(originalHandle);
        });
        const successorHandle = registry.peek(EPIC_ID);
        assertTestFixture(successorHandle, "expected the fresh task handle");
        expect(registry.retainedCountForTests(EPIC_ID)).toBe(dirty ? 1 : 0);
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(dirty);
        expect(
          registry.getUnsyncedEdits().some((row) => row.epicId === EPIC_ID),
        ).toBe(dirty);
        expect(bodyLane.closed).toBe(true);
        await verifyFreshTaskBodyAfterReplacement({
          dirty,
          artifactId: ARTIFACT_ID,
          epoch: EPOCH,
          nextGuid,
          epicId: EPIC_ID,
          registry,
          successorHandle,
          candidate,
          spy,
          replacementSeedUpdate,
          oldLane: bodyLane,
          fencedLane: reattachedBodyLane,
          oldAttachmentWrites: oldAttachmentWritesBeforeReplacement,
        });
        releaseBody();
      }
    },
  );

  it.each(PUBLICATION_REPLACEMENT_WIRE_INPUTS)(
    "replaces at A4 row $boundaryRows: $boundary and independently checks body and warning",
    async (testCase) => {
      const {
        boundary,
        boundaryRows,
        direction,
        coveringAckReceived,
        objectSuccessorRevision,
        successorSeedContainsEdit,
        convergesWhenSourceReturns,
        storage,
      } = testCase;
      const boundaryId = boundaryRows.join("-");
      const EPIC_ID = `epic-publication-boundary-${boundaryId}-${boundary.replaceAll(" ", "-")}`;
      const TAB_ID = `tab-publication-boundary-${boundaryId}-${boundary.replaceAll(" ", "-")}`;
      const ARTIFACT_ID = "spec-publication-boundary";
      const EPOCH = "publication-epoch";
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      const sourceHostId =
        direction === "pool-to-computer" ? POOL_HOST_ID : "host-a";
      const destinationHostId =
        direction === "pool-to-computer" ? "host-b" : POOL_HOST_ID;
      setTestEffectiveHost(sourceHostId, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(spy.sessions).toHaveLength(1);
        expect(spy.sessions.at(0)?.state).not.toBeNull();
      });
      const outgoing = spy.sessions.at(0);
      assertPoolTaskLanes(outgoing, "expected the outgoing task lanes");
      act(() => {
        outgoing.status.onConnectionStatus("open", null, null, null);
        outgoing.state.onConnectionStatus("open", null, null, null);
        outgoing.status.onSnapshot(statusLaneSnapshot(EPOCH), true);
        outgoing.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: EPOCH,
            title: "Publication task",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const outgoingHandle = registry.peek(EPIC_ID);
      assertTestFixture(outgoingHandle, "expected the outgoing task handle");
      const releaseOutgoingBody = outgoingHandle.store
        .getState()
        .acquireArtifactBodyLease(ARTIFACT_ID);
      await waitFor(() => expect(outgoing.bodyLanes).toHaveLength(1));
      const outgoingBodyLane = outgoing.bodyLanes.at(0);
      assertTestFixture(
        outgoingBodyLane,
        "expected the outgoing artifact body lane",
      );

      const seededDoc = new Y.Doc();
      seededDoc
        .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
        .insert(0, [new Y.XmlText("cloud body")]);
      const cloudSeed = Y.encodeStateAsUpdate(seededDoc);
      deliverArtifactDoc(
        outgoingBodyLane,
        EPOCH,
        "publication-guid",
        seededDoc,
      );
      await waitFor(() => {
        expect(
          outgoingHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready");
      });
      const outgoingFragment = outgoingHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(outgoingFragment, "expected the seeded body");
      outgoingFragment.insert(outgoingFragment.length, [
        new Y.XmlText(" + edit"),
      ]);
      const outgoingWorker = spy.workers.at(0);
      assertTestFixture(outgoingWorker, "expected the outgoing worker");
      await outgoingWorker.flush();
      await waitFor(() => expect(outgoingBodyLane.updates).toHaveLength(1));
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

      const update = outgoingBodyLane.updates.at(0);
      assertTestFixture(update, "expected the local body update");
      let coverageStateVectorBase64: string | null = null;
      if (coveringAckReceived) {
        const coveredDoc = new Y.Doc();
        Y.applyUpdate(coveredDoc, Y.encodeStateAsUpdate(seededDoc));
        Y.applyUpdate(coveredDoc, update.update);
        coverageStateVectorBase64 = encodeDocStateVectorBase64(coveredDoc);
        coveredDoc.destroy();
        deliverArtifactDocAck(
          outgoingBodyLane,
          EPOCH,
          update.docGuid,
          coverageStateVectorBase64,
        );
        await waitFor(() =>
          expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false),
        );
      }
      setTestEffectiveHost(destinationHostId, true);
      await waitFor(() => {
        expect(spy.sessions).toHaveLength(2);
        expect(spy.sessions.at(1)?.state).not.toBeNull();
      });
      const candidate = spy.sessions.at(1);
      assertPoolTaskLanes(candidate, "expected replacement task lanes");
      expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
      act(() => {
        candidate.status.onConnectionStatus("open", null, null, null);
        candidate.state.onConnectionStatus("open", null, null, null);
        candidate.status.onSnapshot(
          statusLaneSnapshot("replacement-epoch"),
          true,
        );
        candidate.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: "replacement-epoch",
            title: "Publication task",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => {
        const replacement = registry.peek(EPIC_ID);
        expect(replacement).not.toBeNull();
        expect(replacement).not.toBe(outgoingHandle);
      });
      const replacementHandle = registry.peek(EPIC_ID);
      assertTestFixture(replacementHandle, "expected replacement handle");
      const releaseReplacementBody = replacementHandle.store
        .getState()
        .acquireArtifactBodyLease(ARTIFACT_ID);
      await waitFor(() => expect(candidate.bodyLanes).toHaveLength(1));
      const replacementLane = candidate.bodyLanes.at(0);
      assertTestFixture(
        replacementLane,
        "expected replacement artifact body lane",
      );
      const replacementDoc = new Y.Doc();
      Y.applyUpdate(replacementDoc, cloudSeed);
      const successorContainsEdit =
        storage === "object"
          ? objectSuccessorRevision === "edit"
          : successorSeedContainsEdit;
      if (successorContainsEdit) {
        Y.applyUpdate(replacementDoc, update.update);
      }
      deliverArtifactDoc(
        replacementLane,
        "replacement-epoch",
        "replacement-guid",
        replacementDoc,
      );
      const replacementWorker = spy.workers.at(1);
      assertTestFixture(replacementWorker, "expected the replacement worker");
      await replacementWorker.flush();
      replacementDoc.destroy();
      await waitFor(() => {
        expect(
          replacementHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready");
      });

      const replacementFragment = replacementHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(replacementFragment, "expected the replacement body");
      expect(replacementFragment.toJSON()).toBe(
        successorSeedContainsEdit ? "cloud body + edit" : "cloud body",
      );
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(!coveringAckReceived);
      expect(registry.retainedCountForTests(EPIC_ID)).toBe(
        coveringAckReceived ? 0 : 1,
      );
      expect(
        registry.getUnsyncedEdits().some((row) => row.epicId === EPIC_ID),
      ).toBe(!coveringAckReceived);
      expect(outgoingBodyLane.closed).toBe(true);
      if (convergesWhenSourceReturns) {
        expect(replacementFragment.toJSON()).toBe("cloud body");
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
        expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
        await act(async () => {
          deliverArtifactDocUpdate(
            replacementLane,
            "replacement-epoch",
            "replacement-guid",
            update.update,
          );
          await replacementWorker.flush();
        });
        await waitFor(() => {
          expect(
            replacementHandle.store
              .getState()
              .getArtifactFragment(ARTIFACT_ID)
              ?.toJSON(),
          ).toBe("cloud body + edit");
        });
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
        expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
      }
      seededDoc.destroy();
      releaseOutgoingBody();
      releaseReplacementBody();
    },
  );

  it.each([
    {
      caseName: "computer to pool outage paragraph",
      sourceHostId: "host-a",
      successorHostId: POOL_HOST_ID,
      edit: "outage" as const,
      sourceSeedParagraphs: ["published words"],
      sourceEditedParagraphs: null,
      successorSeedParagraphs: null,
      expectedFinalParagraphs: null,
      sourceDocGuid: "computer-source-guid",
      successorDocGuid: "pool-successor-guid",
      sourceClientId: 311,
      successorClientId: 411,
      successorSeedIncludesEdit: false,
      resetBeforeAck: false,
    },
    {
      caseName: "pool to computer outage paragraph",
      sourceHostId: POOL_HOST_ID,
      successorHostId: "host-b",
      edit: "outage" as const,
      sourceSeedParagraphs: ["published words"],
      sourceEditedParagraphs: null,
      successorSeedParagraphs: null,
      expectedFinalParagraphs: null,
      sourceDocGuid: "pool-source-guid",
      successorDocGuid: "computer-successor-guid",
      sourceClientId: 312,
      successorClientId: 412,
      successorSeedIncludesEdit: false,
      resetBeforeAck: false,
    },
    {
      caseName: "computer to pool delete only",
      sourceHostId: "host-a",
      successorHostId: POOL_HOST_ID,
      edit: "delete-only" as const,
      sourceSeedParagraphs: ["published words"],
      sourceEditedParagraphs: null,
      successorSeedParagraphs: null,
      expectedFinalParagraphs: null,
      sourceDocGuid: "delete-source-guid",
      successorDocGuid: "delete-successor-guid",
      sourceClientId: 313,
      successorClientId: 413,
      successorSeedIncludesEdit: false,
      resetBeforeAck: false,
    },
    {
      caseName: "clean computer to pool control",
      sourceHostId: "host-a",
      successorHostId: POOL_HOST_ID,
      edit: "none" as const,
      sourceSeedParagraphs: ["published words"],
      sourceEditedParagraphs: null,
      successorSeedParagraphs: null,
      expectedFinalParagraphs: null,
      sourceDocGuid: "clean-source-guid",
      successorDocGuid: "clean-successor-guid",
      sourceClientId: 314,
      successorClientId: 414,
      successorSeedIncludesEdit: false,
      resetBeforeAck: false,
    },
    {
      caseName: "computer to pool exact successor seed",
      sourceHostId: "host-a",
      successorHostId: POOL_HOST_ID,
      edit: "outage" as const,
      sourceSeedParagraphs: ["published words"],
      sourceEditedParagraphs: null,
      successorSeedParagraphs: null,
      expectedFinalParagraphs: null,
      sourceDocGuid: "exact-source-guid",
      successorDocGuid: "exact-successor-guid",
      sourceClientId: 315,
      successorClientId: 415,
      successorSeedIncludesEdit: true,
      resetBeforeAck: false,
    },
    {
      caseName: "computer to pool same-GUID attachment reset before ACK",
      sourceHostId: "host-a",
      successorHostId: POOL_HOST_ID,
      edit: "outage" as const,
      sourceSeedParagraphs: ["published words"],
      sourceEditedParagraphs: null,
      successorSeedParagraphs: null,
      expectedFinalParagraphs: null,
      sourceDocGuid: "reset-source-guid",
      successorDocGuid: "reset-successor-guid",
      sourceClientId: 316,
      successorClientId: 416,
      successorSeedIncludesEdit: false,
      resetBeforeAck: true,
    },
    {
      caseName: "computer to pool changed first paragraph seed",
      sourceHostId: "host-a",
      successorHostId: POOL_HOST_ID,
      edit: "replace" as const,
      sourceSeedParagraphs: ["left center right"],
      sourceEditedParagraphs: ["left myword1 center right"],
      successorSeedParagraphs: ["left center right otherword1"],
      expectedFinalParagraphs: [
        // The server does not say whether the word arrived.
        "left center right otherword1",
        "left myword1 center right",
      ],
      sourceDocGuid: "changed-source-guid-3",
      successorDocGuid: "changed-successor-guid-3",
      sourceClientId: 317,
      successorClientId: 417,
      successorSeedIncludesEdit: false,
      resetBeforeAck: false,
    },
    {
      caseName: "computer to pool changed seed paragraphs",
      sourceHostId: "host-a",
      successorHostId: POOL_HOST_ID,
      edit: "replace" as const,
      sourceSeedParagraphs: ["red cat"],
      sourceEditedParagraphs: ["red fox"],
      successorSeedParagraphs: ["rouge", "dog"],
      expectedFinalParagraphs: ["rouge", "red fox", "dog"],
      sourceDocGuid: "changed-source-guid-4",
      successorDocGuid: "changed-successor-guid-4",
      sourceClientId: 318,
      successorClientId: 418,
      successorSeedIncludesEdit: false,
      resetBeforeAck: false,
    },
  ])(
    "handles schema-valid body edits across $caseName with matching coverage",
    async ({
      caseName,
      sourceHostId,
      successorHostId,
      edit,
      sourceSeedParagraphs,
      sourceEditedParagraphs,
      successorSeedParagraphs,
      expectedFinalParagraphs,
      sourceDocGuid,
      successorDocGuid,
      sourceClientId,
      successorClientId,
      successorSeedIncludesEdit,
      resetBeforeAck,
    }) => {
      const EPIC_ID = `epic-body-carry-${caseName.replaceAll(" ", "-")}`;
      const TAB_ID = `tab-body-carry-${caseName.replaceAll(" ", "-")}`;
      const ARTIFACT_ID = "spec-body-carry";
      const SOURCE_EPOCH = "body-carry-source-epoch";
      const SUCCESSOR_EPOCH = "body-carry-successor-epoch";
      resetAuth("signed-in", "synthetic-user");
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      setTestEffectiveHost(sourceHostId, true);
      openTestEpicTab(TAB_ID, EPIC_ID, "Body carry task");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const sourceSessionCandidate = spy.sessions.at(0);
      assertPoolTaskLanes(
        sourceSessionCandidate,
        "expected the source task lanes",
      );
      const sourceSession = sourceSessionCandidate;
      act(() => {
        sourceSession.status.onConnectionStatus("open", null, null, null);
        sourceSession.state.onConnectionStatus("open", null, null, null);
        sourceSession.status.onSnapshot(statusLaneSnapshot(SOURCE_EPOCH), true);
        sourceSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: SOURCE_EPOCH,
            title: "Body carry task",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const sourceHandleCandidate = registry.peek(EPIC_ID);
      assertTestFixture(sourceHandleCandidate, "expected the source handle");
      const sourceHandle = sourceHandleCandidate;
      const releaseSourceBody = sourceHandle.store
        .getState()
        .acquireArtifactBodyLease(ARTIFACT_ID);
      await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(1));
      const sourceBodyLaneCandidate = sourceSession.bodyLanes.at(0);
      assertTestFixture(
        sourceBodyLaneCandidate,
        "expected the source body lane",
      );
      const sourceBodyLane = sourceBodyLaneCandidate;
      const sourceSeedDoc = paragraphBodyDoc(
        ARTIFACT_ID,
        sourceSeedParagraphs,
        sourceClientId,
      );
      const sourceSeedUpdate = Y.encodeStateAsUpdate(sourceSeedDoc);
      const sourceSeedStateVector = encodeDocStateVectorBase64(sourceSeedDoc);
      expect(successorDocGuid).not.toBe(sourceDocGuid);
      expect(successorClientId).not.toBe(sourceClientId);
      deliverArtifactDoc(
        sourceBodyLane,
        SOURCE_EPOCH,
        sourceDocGuid,
        sourceSeedDoc,
      );
      await waitFor(() => {
        expect(
          sourceHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready");
      });
      const sourceFragmentCandidate = sourceHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(sourceFragmentCandidate, "expected the source body");
      const sourceFragment = sourceFragmentCandidate;
      async function publishSourceEdit(): Promise<void> {
        if (edit === "outage") {
          appendArtifactParagraph(sourceFragment, "outage word");
        } else if (edit === "delete-only") {
          const paragraph = sourceFragment.get(0);
          if (!(paragraph instanceof Y.XmlElement)) {
            throw new Error("expected the source body paragraph");
          }
          const text = paragraph.get(0);
          if (!(text instanceof Y.XmlText)) {
            throw new Error("expected the source paragraph text");
          }
          text.delete(0, text.length);
        } else if (edit === "replace") {
          const replacementText = sourceEditedParagraphs.at(0);
          if (replacementText === undefined) {
            throw new Error("expected the changed source paragraph");
          }
          replaceFirstArtifactParagraphText(sourceFragment, replacementText);
        }
        const sourceWorker = spy.workers.at(0);
        assertTestFixture(sourceWorker, "expected the source runtime worker");
        if (edit !== "none") {
          await sourceWorker.flush();
          await waitFor(() => expect(sourceBodyLane.updates).toHaveLength(1));
        }
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(edit !== "none");
        if (edit === "delete-only") {
          const sourceUpdate = sourceBodyLane.updates.at(0);
          assertTestFixture(
            sourceUpdate,
            "expected the delete-only source update",
          );
          const sourceAfterEdit = new Y.Doc();
          Y.applyUpdate(sourceAfterEdit, sourceSeedUpdate);
          Y.applyUpdate(sourceAfterEdit, sourceUpdate.update);
          expect(encodeDocStateVectorBase64(sourceAfterEdit)).toBe(
            sourceSeedStateVector,
          );
          sourceAfterEdit.destroy();
          // The servers say that the deletion never arrived.
          spy.sessionRecords.set(sourceDocGuid, Y.snapshot(sourceSeedDoc));
        }
      }
      await publishSourceEdit();

      setTestEffectiveHost(successorHostId, true);
      await waitFor(() => expect(spy.sessions).toHaveLength(2));
      const successorSessionCandidate = spy.sessions.at(1);
      assertPoolTaskLanes(
        successorSessionCandidate,
        "expected the successor task lanes",
      );
      const successorSession = successorSessionCandidate;
      const successorStatus = epicStatusSubscribeServerFrameSchemaV11.parse({
        kind: "snapshot",
        hasBinaryPayload: false,
        authorityEpoch: SUCCESSOR_EPOCH,
        securityEpoch: 1,
        permissionRole: "owner",
        cloudSyncStatus: "connected",
        durability: "cloud",
        dirty: false,
        migration: null,
        deletion: { state: "none" },
      });
      if (successorStatus.kind !== "snapshot") {
        throw new Error("expected successor status snapshot");
      }
      act(() => {
        successorSession.status.onConnectionStatus("open", null, null, null);
        successorSession.state.onConnectionStatus("open", null, null, null);
        successorSession.status.onSnapshot(successorStatus, true);
        successorSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: SUCCESSOR_EPOCH,
            title: "Body carry successor",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => {
        const current = registry.peek(EPIC_ID);
        expect(current).not.toBeNull();
        expect(current).not.toBe(sourceHandle);
      });
      const successorHandleCandidate = registry.peek(EPIC_ID);
      assertTestFixture(
        successorHandleCandidate,
        "expected the successor handle",
      );
      const successorHandle = successorHandleCandidate;
      function acquireSuccessorBodyLease(): () => void {
        if (edit !== "none" && !successorSeedIncludesEdit) {
          return () => undefined;
        }
        return successorHandle.store
          .getState()
          .acquireArtifactBodyLease(ARTIFACT_ID);
      }
      const releaseSuccessorBody = acquireSuccessorBodyLease();
      await waitFor(() =>
        expect(successorSession.bodyLanes.length).toBeGreaterThan(0),
      );
      const successorBodyLane = successorSession.bodyLanes.at(0);
      assertTestFixture(successorBodyLane, "expected the successor body lane");
      function makeSuccessorSeedDoc(): Y.Doc {
        if (!successorSeedIncludesEdit) {
          return paragraphBodyDoc(
            ARTIFACT_ID,
            successorSeedParagraphs ?? sourceSeedParagraphs,
            successorClientId,
          );
        }
        const sourceUpdate = sourceBodyLane.updates.at(0);
        assertTestFixture(sourceUpdate, "expected the retained source update");
        const doc = new Y.Doc();
        Y.applyUpdate(doc, sourceSeedUpdate);
        Y.applyUpdate(doc, sourceUpdate.update);
        return doc;
      }
      const successorSeedDoc = makeSuccessorSeedDoc();
      const successorSeedBlockIds =
        caseName === "computer to pool changed seed paragraphs"
          ? [
              artifactParagraphId(
                successorSeedDoc.getXmlFragment(
                  artifactBodyFragmentName(ARTIFACT_ID),
                ),
                0,
              ),
              artifactParagraphId(
                successorSeedDoc.getXmlFragment(
                  artifactBodyFragmentName(ARTIFACT_ID),
                ),
                1,
              ),
            ]
          : [];
      const successorSeedUpdate = Y.encodeStateAsUpdate(successorSeedDoc);
      const successorSeedStateVector =
        encodeDocStateVectorBase64(successorSeedDoc);
      deliverArtifactDoc(
        successorBodyLane,
        SUCCESSOR_EPOCH,
        successorDocGuid,
        successorSeedDoc,
      );
      const successorWorkerCandidate = spy.workers.at(1);
      assertTestFixture(
        successorWorkerCandidate,
        "expected the successor runtime worker",
      );
      const successorWorker = successorWorkerCandidate;
      await successorWorker.flush();
      await waitFor(() => {
        expect(
          successorHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready");
      });
      const successorFragmentCandidate = successorHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(
        successorFragmentCandidate,
        "expected the successor body",
      );
      const successorFragment = successorFragmentCandidate;
      if (successorSeedIncludesEdit) {
        await waitFor(() =>
          expect(registry.retainedCountForTests(EPIC_ID)).toBe(0),
        );
      }
      const dirty = edit !== "none" && !successorSeedIncludesEdit;
      expect(registry.retainedCountForTests(EPIC_ID)).toBe(dirty ? 1 : 0);
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(dirty);
      expect(successorHandle.store.getState().isDirty).toBe(dirty);
      const { result } = renderHook(() => useEpicSyncPillState(), {
        wrapper: ({ children }) => (
          <EpicSessionContext.Provider value={successorHandle}>
            {children}
          </EpicSessionContext.Provider>
        ),
      });
      expect(result.current).toBe(dirty ? "syncing" : "synced");

      async function verifyDirtySuccessor(): Promise<void> {
        const successorUpdates = successorSession.bodyLanes.flatMap(
          (lane) => lane.updates,
        );
        expect(successorUpdates).toHaveLength(1);
        const updateLane = successorSession.bodyLanes.find(
          (lane) => lane.updates.length > 0,
        );
        assertTestFixture(updateLane, "expected the successor update lane");
        const successorUpdate = updateLane.updates.at(0);
        assertTestFixture(
          successorUpdate,
          "expected the carried successor update",
        );
        expect(successorUpdate.docGuid).toBe(successorDocGuid);
        const carriedDoc = new Y.Doc();
        Y.applyUpdate(carriedDoc, successorSeedUpdate);
        Y.applyUpdate(carriedDoc, successorUpdate.update);
        const carriedBody = carriedDoc.getXmlFragment(
          artifactBodyFragmentName(ARTIFACT_ID),
        );
        const carriedParagraphs = artifactParagraphTexts(carriedBody);
        if (caseName === "computer to pool changed seed paragraphs") {
          expect(artifactParagraphId(carriedBody, 0)).toEqual(
            successorSeedBlockIds[0],
          );
          expect(artifactParagraphId(carriedBody, 2)).toEqual(
            successorSeedBlockIds[1],
          );
          expect(artifactParagraphId(successorFragment, 0)).toEqual(
            successorSeedBlockIds[0],
          );
          expect(artifactParagraphId(successorFragment, 2)).toEqual(
            successorSeedBlockIds[1],
          );
        }
        expect(artifactParagraphTexts(successorFragment)).toEqual(
          carriedParagraphs,
        );
        if (expectedFinalParagraphs !== null) {
          expect(carriedParagraphs).toEqual(expectedFinalParagraphs);
          expect(artifactParagraphTexts(successorFragment)).toEqual(
            expectedFinalParagraphs,
          );
        }
        if (edit === "outage") {
          expect(carriedBody.toJSON()).toContain("outage word");
        } else if (edit === "delete-only") {
          expect(carriedBody.toJSON()).not.toContain("published words");
          const paragraph = carriedBody.get(0);
          if (!(paragraph instanceof Y.XmlElement)) {
            throw new Error("expected the carried body paragraph");
          }
          const text = paragraph.get(0);
          if (!(text instanceof Y.XmlText)) {
            throw new Error("expected the carried paragraph text");
          }
          expect(text.toString()).toBe("");
          expect(encodeDocStateVectorBase64(carriedDoc)).toBe(
            successorSeedStateVector,
          );
        }
        const carriedBodyText = carriedBody.toJSON();
        expect(successorFragment.toJSON()).toBe(carriedBodyText);
        carriedDoc.destroy();
        expect(successorHandle.store.getState().retainedUnsyncedEdits).toEqual({
          liveIsDirty: true,
        });
        expect(result.current).toBe("syncing");
        expect(sourceBodyLane.closed).toBe(true);

        const coveredDoc = new Y.Doc();
        Y.applyUpdate(coveredDoc, successorSeedUpdate);
        Y.applyUpdate(coveredDoc, successorUpdate.update);
        const coverageStateVectorBase64 =
          encodeDocStateVectorBase64(coveredDoc);
        deliverArtifactDocAck(
          updateLane,
          SUCCESSOR_EPOCH,
          `${successorDocGuid}-superseded`,
          coverageStateVectorBase64,
        );
        expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
        expect(result.current).toBe("syncing");
        if (resetBeforeAck) {
          reportBodyMoved(updateLane, SUCCESSOR_EPOCH);
          await waitFor(() =>
            expect(successorSession.bodyLanes).toHaveLength(2),
          );
          const resetLane = successorSession.bodyLanes.at(1);
          assertTestFixture(resetLane, "expected the reset same-GUID lane");
          const resetSeedDoc = new Y.Doc();
          Y.applyUpdate(resetSeedDoc, successorSeedUpdate);
          deliverArtifactDoc(
            resetLane,
            SUCCESSOR_EPOCH,
            successorDocGuid,
            resetSeedDoc,
          );
          await successorWorker.flush();
          await waitFor(() => {
            expect(
              successorHandle.store
                .getState()
                .getArtifactBodyAvailability(ARTIFACT_ID),
            ).toBe("ready");
          });
          await waitFor(() => expect(resetLane.updates).toHaveLength(1));
          const resetUpdate = resetLane.updates.at(0);
          assertTestFixture(
            resetUpdate,
            "expected the reset-lane carry resend",
          );
          expect(resetUpdate.docGuid).toBe(successorDocGuid);
          expect(Array.from(resetUpdate.update)).toEqual(
            Array.from(successorUpdate.update),
          );
          expect(
            successorSession.bodyLanes.flatMap((lane) => lane.updates),
          ).toHaveLength(2);
          Y.applyUpdate(resetSeedDoc, resetUpdate.update);
          const resetHostBody = resetSeedDoc.getXmlFragment(
            artifactBodyFragmentName(ARTIFACT_ID),
          );
          expect(resetHostBody.toJSON().match(/outage word/g)).toHaveLength(1);
          const resetCoverageStateVectorBase64 =
            encodeDocStateVectorBase64(resetSeedDoc);
          expect(resetCoverageStateVectorBase64).toBe(
            coverageStateVectorBase64,
          );
          await waitFor(() => {
            const resetFragment = successorHandle.store
              .getState()
              .getArtifactFragment(ARTIFACT_ID);
            assertTestFixture(resetFragment, "expected the reset body");
            expect(resetFragment.toJSON().match(/outage word/g)).toHaveLength(
              1,
            );
          });
          await act(async () => {
            deliverArtifactDocAck(
              updateLane,
              SUCCESSOR_EPOCH,
              successorDocGuid,
              coverageStateVectorBase64,
            );
            await successorWorker.flush();
          });
          expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
          expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
          expect(result.current).toBe("syncing");
          await act(async () => {
            deliverArtifactDocAck(
              resetLane,
              SUCCESSOR_EPOCH,
              successorDocGuid,
              resetCoverageStateVectorBase64,
            );
            await successorWorker.flush();
          });
          resetSeedDoc.destroy();
        } else {
          await act(async () => {
            deliverArtifactDocAck(
              updateLane,
              SUCCESSOR_EPOCH,
              successorDocGuid,
              coverageStateVectorBase64,
            );
            await successorWorker.flush();
          });
        }
        coveredDoc.destroy();
        await waitFor(() => {
          expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
          expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
          expect(successorHandle.store.getState().isDirty).toBe(false);
        });
        await waitFor(() => expect(result.current).toBe("synced"));
      }
      function verifyCleanSuccessor(): void {
        expect(
          successorSession.bodyLanes.flatMap((lane) => lane.updates),
        ).toHaveLength(0);
        expect(successorFragment.toJSON()).toContain("published words");
        if (successorSeedIncludesEdit) {
          expect(successorFragment.toJSON().match(/outage word/g)).toHaveLength(
            1,
          );
        }
      }
      if (dirty) {
        await verifyDirtySuccessor();
      } else {
        verifyCleanSuccessor();
      }

      sourceSeedDoc.destroy();
      successorSeedDoc.destroy();
      releaseSourceBody();
      releaseSuccessorBody();
    },
  );

  it("carries a refused held edit at the first readable writable seed", async () => {
    const sourceEpoch = "held-requirement-source-epoch";
    const sourceGuid = "held-requirement-source-guid";
    const updateGate: { current: OrdinaryBodyUpdateCallGate | null } = {
      current: null,
    };
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-held-requirement-refusal",
      tabId: "tab-held-requirement-refusal",
      artifactId: "spec-held-requirement-refusal",
      sourceEpoch,
      sourceGuid,
      sourceClientId: 953,
      sourceEdit: null,
      wrapSourceWorker: (worker) => {
        updateGate.current = gateNextOrdinaryBodyUpdateCall(worker);
        return worker;
      },
    });
    const source = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    const sourceWorker = rig.spy.workers.at(0);
    const gate = updateGate.current;
    assertTestFixture(source, "expected the mounted outgoing editor");
    assertTestFixture(source.doc, "expected the outgoing document");
    assertTestFixture(sourceWorker, "expected the outgoing worker");
    assertTestFixture(gate, "expected the ordinary body update gate");
    const coveredSeed = new Y.Doc();
    onTestFinished(() => coveredSeed.destroy());
    Y.applyUpdate(coveredSeed, Y.encodeStateAsUpdate(source.doc));

    appendArtifactParagraph(source, "refused mounted edit");
    const heldUpdate = await gate.held;
    // Let the worker refuse this dispatch while keeping its exact source
    // attachment available for the later held-body read.
    Object.assign(heldUpdate.request, { attachment: crypto.randomUUID() });
    heldUpdate.release();
    await sourceWorker.flush();
    const refusal = await gate.response;
    expect(refusal.value).toMatchObject({ admission: { kind: "refused" } });
    await act(async () => {
      refusal.deliver();
      await sourceWorker.flush();
    });

    const successorEpoch = "held-requirement-stable-pool-epoch";
    const successorGuid = "held-requirement-stable-pool-guid";
    const successor = await openPoolCarrySuccessor(rig, successorEpoch);
    assertHeldBodyAtTakeover(rig);
    expectCurrentTakeoverOwner(rig);
    expect(successor.firstLane.updates).toHaveLength(0);

    deliverArtifactDocWithCoverage(successor.firstLane, successorEpoch, {
      docGuid: successorGuid,
      doc: coveredSeed,
      seedCoverage: snapshotCoverage(sourceGuid, coveredSeed),
    });
    await waitFor(() => expect(successor.firstLane.updates).toHaveLength(1));
    const refusedPlacement = successor.firstLane.updates.at(0);
    assertTestFixture(refusedPlacement, "expected the refused edit placement");
    Y.applyUpdate(coveredSeed, refusedPlacement.update);
    expect(
      artifactParagraphTexts(
        coveredSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      ),
    ).toEqual(["published words", "refused mounted edit"]);
    expectCurrentTakeoverOwner(rig);
    expect(rig.registry.peek(rig.epicId)).toBe(successor.handle);
    expect(successor.session.bodyLanes).toEqual([successor.firstLane]);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);

    deliverArtifactDocAck(
      successor.firstLane,
      successorEpoch,
      successorGuid,
      encodeDocStateVectorBase64(coveredSeed),
    );
    await waitFor(() =>
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false),
    );
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).toBeNull();
    expect(successor.firstLane.updates).toHaveLength(1);
  });

  it("places the mounted edit on a writable stale seed and settles it on a covered reload", async () => {
    const EPIC_ID = "epic-mounted-outgoing-stale-seed";
    const TAB_ID = "tab-mounted-outgoing-stale-seed";
    const ARTIFACT_ID = "spec-mounted-outgoing-stale-seed";
    const SOURCE_EPOCH = "mounted-source-epoch";
    const DESTINATION_EPOCH = "mounted-destination-epoch";
    const SOURCE_GUID = "mounted-source-guid";
    resetAuth("signed-in", "synthetic-user");
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    setTestEffectiveHost("host-a", true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Mounted body task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const sourceSession = spy.sessions.at(0);
    assertPoolTaskLanes(sourceSession, "expected the outgoing task lanes");
    act(() => {
      sourceSession.status.onConnectionStatus("open", null, null, null);
      sourceSession.state.onConnectionStatus("open", null, null, null);
      sourceSession.status.onSnapshot(statusLaneSnapshot(SOURCE_EPOCH), true);
      sourceSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: SOURCE_EPOCH,
          title: "Mounted body task",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const outgoingHandle = registry.peek(EPIC_ID);
    assertTestFixture(outgoingHandle, "expected the outgoing handle");
    const releaseBody = outgoingHandle.store
      .getState()
      .acquireArtifactBodyLease(ARTIFACT_ID);
    const unmountBody = outgoingHandle.observeMountedBody?.(
      ARTIFACT_ID,
      "spec",
    );
    assertTestFixture(unmountBody, "expected the mounted editor body");
    onTestFinished(() => {
      releaseBody();
      unmountBody();
    });
    await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(1));
    const sourceLane = sourceSession.bodyLanes.at(0);
    assertTestFixture(sourceLane, "expected the outgoing body lane");
    const sourceSeed = paragraphBodyDoc(ARTIFACT_ID, "published words", 801);
    const staleReceipt = snapshotCoverage(SOURCE_GUID, sourceSeed);
    deliverArtifactDoc(sourceLane, SOURCE_EPOCH, SOURCE_GUID, sourceSeed);
    await waitFor(() =>
      expect(
        outgoingHandle.store
          .getState()
          .getArtifactBodyAvailability(ARTIFACT_ID),
      ).toBe("ready"),
    );
    const outgoingFragment = outgoingHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(outgoingFragment, "expected the outgoing editor body");
    const handoff = registerRecordingBodyEditorHandoff(
      outgoingHandle,
      ARTIFACT_ID,
      () => true,
    );
    onTestFinished(() => handoff.unregister());
    const sourceWorker = spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the outgoing runtime worker");
    const sourceVector = Y.encodeStateVector(sourceSeed);
    appendArtifactParagraph(
      sourceSeed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      "confirmed peer revision",
    );
    deliverArtifactDocUpdate(
      sourceLane,
      SOURCE_EPOCH,
      SOURCE_GUID,
      Y.encodeStateAsUpdate(sourceSeed, sourceVector),
    );
    await sourceWorker.flush();
    expect(outgoingFragment.toJSON()).toContain("confirmed peer revision");
    appendArtifactParagraph(outgoingFragment, "outage word");
    await sourceWorker.flush();
    await waitFor(() => expect(sourceLane.updates).toHaveLength(1));
    const outgoingUpdate = sourceLane.updates.at(0);
    assertTestFixture(outgoingUpdate, "expected the outgoing local update");
    const coveredSource = new Y.Doc();
    Y.applyUpdate(coveredSource, Y.encodeStateAsUpdate(sourceSeed));
    Y.applyUpdate(coveredSource, outgoingUpdate.update);
    const coveredReceipt = snapshotCoverage(SOURCE_GUID, coveredSource);
    expect(
      artifactParagraphTexts(
        coveredSource.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ),
    ).toEqual(["published words", "confirmed peer revision", "outage word"]);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

    setTestEffectiveHost(POOL_HOST_ID, true);
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const destinationSession = spy.sessions.at(1);
    assertPoolTaskLanes(destinationSession, "expected destination task lanes");
    act(() => {
      destinationSession.status.onConnectionStatus("open", null, null, null);
      destinationSession.state.onConnectionStatus("open", null, null, null);
      destinationSession.status.onSnapshot(
        statusLaneSnapshot(DESTINATION_EPOCH),
        true,
      );
      destinationSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: DESTINATION_EPOCH,
          title: "Mounted body destination",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const current = registry.peek(EPIC_ID);
      expect(current).not.toBeNull();
      expect(current).not.toBe(outgoingHandle);
    });
    const destinationHandle = registry.peek(EPIC_ID);
    assertTestFixture(destinationHandle, "expected destination handle");
    await waitFor(() =>
      expect(destinationSession.bodyLanes.length).toBeGreaterThan(0),
    );
    const staleLane = destinationSession.bodyLanes.at(0);
    assertTestFixture(staleLane, "expected the initial destination body lane");
    const staleSeed = paragraphBodyDoc(ARTIFACT_ID, "published words", 802);
    deliverArtifactDocWithCoverage(staleLane, DESTINATION_EPOCH, {
      docGuid: "destination-stale-guid",
      doc: staleSeed,
      seedCoverage: staleReceipt,
    });
    const destinationWorker = spy.workers.at(1);
    assertTestFixture(destinationWorker, "expected destination runtime worker");
    await destinationWorker.flush();
    await waitFor(() => expect(staleLane.updates).toHaveLength(1));
    const firstWrite = staleLane.updates[0];
    Y.applyUpdate(staleSeed, firstWrite.update);
    expect(
      artifactParagraphTexts(
        staleSeed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ),
    ).toContain("outage word");
    staleSeed.destroy();
    await waitFor(() =>
      expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull(),
    );
    expect(outgoingFragment.toJSON()).toContain("outage word");
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

    reportBodyMoved(staleLane, DESTINATION_EPOCH);
    await waitFor(() => expect(destinationSession.bodyLanes).toHaveLength(2));
    const reloadedLane = destinationSession.bodyLanes.at(1);
    assertTestFixture(reloadedLane, "expected the reloaded destination lane");
    const reloadedStaleSeed = paragraphBodyDoc(
      ARTIFACT_ID,
      "published words",
      803,
    );
    deliverArtifactDocWithCoverage(reloadedLane, DESTINATION_EPOCH, {
      docGuid: "destination-reloaded-guid",
      doc: reloadedStaleSeed,
      seedCoverage: staleReceipt,
    });
    await destinationWorker.flush();
    reloadedStaleSeed.destroy();
    expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull();
    expect(outgoingFragment.toJSON()).toContain("outage word");
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

    setTestEffectiveHost("host-b", true);
    await waitFor(() => expect(spy.sessions.length).toBeGreaterThan(2));
    const reloadSession = spy.sessions.at(-1);
    assertPoolTaskLanes(
      reloadSession,
      "expected the reloaded destination lanes",
    );
    const RELOAD_EPOCH = "mounted-destination-reload-epoch";
    act(() => {
      reloadSession.status.onConnectionStatus("open", null, null, null);
      reloadSession.state.onConnectionStatus("open", null, null, null);
      reloadSession.status.onSnapshot(statusLaneSnapshot(RELOAD_EPOCH), true);
      reloadSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: RELOAD_EPOCH,
          title: "Reloaded body destination",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const current = registry.peek(EPIC_ID);
      expect(current).not.toBeNull();
      expect(current).not.toBe(destinationHandle);
    });
    const reloadedHandle = registry.peek(EPIC_ID);
    assertTestFixture(
      reloadedHandle,
      "expected the reloaded destination handle",
    );
    await waitFor(() => expect(reloadSession.bodyLanes).toHaveLength(1));
    const coveredLane = reloadSession.bodyLanes.at(0);
    assertTestFixture(
      coveredLane,
      "expected the covered destination reload lane",
    );
    const coveredSeed = new Y.Doc();
    Y.applyUpdate(coveredSeed, Y.encodeStateAsUpdate(coveredSource));
    deliverArtifactDocWithCoverage(coveredLane, RELOAD_EPOCH, {
      docGuid: "destination-covered-guid",
      doc: coveredSeed,
      seedCoverage: coveredReceipt,
    });
    await destinationWorker.flush();
    await waitFor(() =>
      expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull(),
    );
    const destinationFragment = reloadedHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(
      destinationFragment,
      "expected installed destination body",
    );
    expect(destinationFragment.toJSON().match(/outage word/g)).toHaveLength(1);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
    sourceSeed.destroy();
    coveredSource.destroy();
    coveredSeed.destroy();
  });

  /**
   * A window that only shows the document, whose computer had served a
   * revision after the copy the pool serves next. The window owes nothing, so
   * it is held through the swap and released at the successor's first seed.
   */
  async function openStaleSeedTakeover(name: string) {
    const epicId = `epic-${name}`;
    const tabId = `tab-${name}`;
    const artifactId = `spec-${name}`;
    const sourceEpoch = `${name}-source-epoch`;
    const sourceGuid = `${name}-source-guid`;
    const rig = await openCleanMountedComputerBodyRig({
      epicId,
      tabId,
      artifactId,
      sourceEpoch,
      sourceGuid,
      sourceClientId: 811,
      threadId: `${name}-thread`,
    });
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the source worker");
    const sourceDoc = rig.sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected the source Y.Doc");
    const host = new Y.Doc();
    onTestFinished(() => host.destroy());
    Y.applyUpdate(host, Y.encodeStateAsUpdate(sourceDoc));
    const staleReceipt = snapshotCoverage(sourceGuid, host);
    const staleCopy = new Y.Doc();
    onTestFinished(() => staleCopy.destroy());
    Y.applyUpdate(staleCopy, Y.encodeStateAsUpdate(host));
    const seedVector = Y.encodeStateVector(host);
    appendArtifactParagraph(
      host.getXmlFragment(artifactBodyFragmentName(artifactId)),
      "host revision",
    );
    deliverArtifactDocUpdate(
      rig.sourceLane,
      sourceEpoch,
      sourceGuid,
      Y.encodeStateAsUpdate(host, seedVector),
    );
    await act(async () => {
      await sourceWorker.flush();
    });
    await waitFor(() =>
      expect(rig.sourceFragment.toJSON()).toContain("host revision"),
    );
    expect(rig.registry.hasUnsyncedEdits(epicId)).toBe(false);
    return { rig, staleReceipt, staleCopy };
  }

  it.each([
    { caseName: "with the receipt of its older copy", withReceipt: true },
    { caseName: "with no receipt", withReceipt: false },
  ])(
    "holds a clean display through the swap, then shows the successor's older copy at once on its first seed, reading synced, $caseName",
    async ({ caseName, withReceipt }) => {
      const name = `mounted-clean-stale-seed-${caseName.replaceAll(" ", "-")}`;
      const epoch = `${name}-destination-epoch`;
      const { rig, staleReceipt, staleCopy } =
        await openStaleSeedTakeover(name);
      const successor = await openPoolCarrySuccessor(rig, epoch);
      expectHeldThroughSwap(rig);
      if (withReceipt) {
        deliverArtifactDocWithCoverage(successor.firstLane, epoch, {
          docGuid: `${name}-stale-guid`,
          doc: staleCopy,
          seedCoverage: staleReceipt,
        });
      } else {
        deliverArtifactDoc(
          successor.firstLane,
          epoch,
          `${name}-stale-guid`,
          staleCopy,
        );
      }
      await act(async () => {
        await successor.worker.flush();
      });
      await waitFor(() =>
        expect(
          successor.handle.store
            .getState()
            .getArtifactBodyAvailability(rig.artifactId),
        ).toBe("ready"),
      );
      await expectReleasedAtFirstSeed(rig);
      const shown = successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(shown, "expected the successor's seed body");
      expect(shown.toJSON()).toContain("published");
      expect(shown.toJSON()).not.toContain("host revision");
      act(() => {
        successor.session.status?.onSnapshot(
          cloudDurableStatusLaneSnapshot(epoch),
          true,
        );
      });
      const { result: syncPill } = renderHook(() => useEpicSyncPillState(), {
        wrapper: ({ children }) => (
          <EpicSessionContext.Provider value={successor.handle}>
            {children}
          </EpicSessionContext.Provider>
        ),
      });
      expect(syncPill.current).toBe("synced");
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
      expect(successor.firstLane.updates).toHaveLength(0);
      expect(rig.sourceLane.updates).toHaveLength(0);
    },
  );

  it.each([
    { caseName: "after the first exact ACK", replaceBeforeAck: false },
    { caseName: "after the first ACK is lost", replaceBeforeAck: true },
  ])(
    "keeps the writable target live while retained work remains protected $caseName",
    async ({ caseName, replaceBeforeAck }) => {
      const suffix = caseName.replaceAll(" ", "-");
      const EPIC_ID = `epic-mounted-clean-stale-seed-${suffix}`;
      const TAB_ID = `tab-mounted-clean-stale-seed-${suffix}`;
      const ARTIFACT_ID = `spec-mounted-clean-stale-seed-${suffix}`;
      const SOURCE_EPOCH = `mounted-clean-source-epoch-${suffix}`;
      const DESTINATION_EPOCH = `mounted-clean-destination-epoch-${suffix}`;
      const RELOAD_EPOCH = `mounted-clean-reload-epoch-${suffix}`;
      const SOURCE_GUID = `mounted-clean-source-guid-${suffix}`;
      const DESTINATION_GUID = `mounted-clean-covered-guid-${suffix}`;
      resetAuth("signed-in", "synthetic-user");
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      const docs: Y.Doc[] = [];
      onTestFinished(() => {
        for (const doc of docs) doc.destroy();
      });
      setTestEffectiveHost("host-a", true);
      openTestEpicTab(TAB_ID, EPIC_ID, "Mounted clean body task");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const sourceSession = spy.sessions.at(0);
      assertPoolTaskLanes(
        sourceSession,
        "expected the clean outgoing task lanes",
      );
      act(() => {
        sourceSession.status.onConnectionStatus("open", null, null, null);
        sourceSession.state.onConnectionStatus("open", null, null, null);
        sourceSession.status.onSnapshot(statusLaneSnapshot(SOURCE_EPOCH), true);
        sourceSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: SOURCE_EPOCH,
            title: "Mounted clean body task",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const outgoingHandle = registry.peek(EPIC_ID);
      assertTestFixture(outgoingHandle, "expected the clean outgoing handle");
      const releaseBody = outgoingHandle.store
        .getState()
        .acquireArtifactBodyLease(ARTIFACT_ID);
      const unmountBody = outgoingHandle.observeMountedBody?.(
        ARTIFACT_ID,
        "spec",
      );
      assertTestFixture(unmountBody, "expected the mounted clean editor body");
      onTestFinished(() => {
        releaseBody();
        unmountBody();
      });
      await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(1));
      const sourceLane = sourceSession.bodyLanes.at(0);
      assertTestFixture(sourceLane, "expected the clean outgoing body lane");
      const sourceSeed = paragraphBodyDoc(ARTIFACT_ID, "published words", 811);
      docs.push(sourceSeed);
      deliverArtifactDoc(sourceLane, SOURCE_EPOCH, SOURCE_GUID, sourceSeed);
      await waitFor(() =>
        expect(
          outgoingHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready"),
      );
      const outgoingFragment = outgoingHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(outgoingFragment, "expected the clean outgoing body");
      const handoff = registerRecordingBodyEditorHandoff(
        outgoingHandle,
        ARTIFACT_ID,
        () => true,
      );
      onTestFinished(() => handoff.unregister());
      const sourceWorker = spy.workers.at(0);
      assertTestFixture(sourceWorker, "expected the clean outgoing worker");
      const staleReceipt = snapshotCoverage(SOURCE_GUID, sourceSeed);
      const seedVector = Y.encodeStateVector(sourceSeed);
      appendArtifactParagraph(
        sourceSeed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
        "host revision",
      );
      deliverArtifactDocUpdate(
        sourceLane,
        SOURCE_EPOCH,
        SOURCE_GUID,
        Y.encodeStateAsUpdate(sourceSeed, seedVector),
      );
      await act(async () => {
        await sourceWorker.flush();
      });
      await waitFor(() =>
        expect(outgoingFragment.toJSON()).toContain("host revision"),
      );
      expect(outgoingHandle.store.getState().isDirty).toBe(false);
      expect(sourceLane.updates).toHaveLength(0);
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
      const freshReceipt = snapshotCoverage(SOURCE_GUID, sourceSeed);
      const coveredSource = new Y.Doc();
      docs.push(coveredSource);
      Y.applyUpdate(coveredSource, Y.encodeStateAsUpdate(sourceSeed));
      const coveredSourceFragment = coveredSource.getXmlFragment(
        artifactBodyFragmentName(ARTIFACT_ID),
      );
      expect(coveredSourceFragment.toJSON()).toContain("host revision");
      expect(coveredSourceFragment.toJSON()).not.toContain("post-hold edit");

      setTestEffectiveHost(POOL_HOST_ID, true);
      await waitFor(() => expect(spy.sessions).toHaveLength(2));
      const destinationSession = spy.sessions.at(1);
      assertPoolTaskLanes(
        destinationSession,
        "expected the clean destination task lanes",
      );
      act(() => {
        destinationSession.status.onConnectionStatus("open", null, null, null);
        destinationSession.state.onConnectionStatus("open", null, null, null);
        destinationSession.status.onSnapshot(
          statusLaneSnapshot(DESTINATION_EPOCH),
          true,
        );
        destinationSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: DESTINATION_EPOCH,
            title: "Mounted clean body destination",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => {
        const current = registry.peek(EPIC_ID);
        expect(current).not.toBeNull();
        expect(current).not.toBe(outgoingHandle);
      });
      const destinationHandle = registry.peek(EPIC_ID);
      assertTestFixture(
        destinationHandle,
        "expected the clean destination handle",
      );
      await waitFor(() =>
        expect(destinationSession.bodyLanes.length).toBeGreaterThan(0),
      );
      const staleLane = destinationSession.bodyLanes.at(0);
      assertTestFixture(staleLane, "expected the first clean destination lane");
      const destinationWorker = spy.workers.at(1);
      assertTestFixture(
        destinationWorker,
        "expected the clean destination worker",
      );
      // A clean display is held from the swap, and released at once by the
      // first fresh seed it meets. The word is typed into the held body
      // before the stale seed arrives, so the display owes work when it does.
      expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).not.toBeNull();
      expect(outgoingHandle.store.getState().isDirty).toBe(false);
      expect(sourceLane.updates).toHaveLength(0);
      expect(outgoingFragment.toJSON()).toContain("host revision");
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

      appendArtifactParagraph(outgoingFragment, "post-hold edit");
      await act(async () => {
        await sourceWorker.flush();
      });
      await waitFor(() =>
        expect(outgoingFragment.toJSON()).toContain("post-hold edit"),
      );
      expect(outgoingHandle.store.getState().isDirty).toBe(true);
      expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).not.toBeNull();
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

      const staleSeed = paragraphBodyDoc(ARTIFACT_ID, "published words", 812);
      docs.push(staleSeed);
      deliverArtifactDocWithCoverage(staleLane, DESTINATION_EPOCH, {
        docGuid: "mounted-clean-stale-guid",
        doc: staleSeed,
        seedCoverage: staleReceipt,
      });
      await destinationWorker.flush();
      expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull();

      await waitFor(() => expect(staleLane.updates).toHaveLength(1));
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      reportBodyMoved(staleLane, DESTINATION_EPOCH);
      await waitFor(() => expect(destinationSession.bodyLanes).toHaveLength(2));
      const reloadedStaleLane = destinationSession.bodyLanes.at(1);
      assertTestFixture(
        reloadedStaleLane,
        "expected the reloaded stale destination lane",
      );
      const reloadedStaleSeed = paragraphBodyDoc(
        ARTIFACT_ID,
        "published words",
        813,
      );
      docs.push(reloadedStaleSeed);
      deliverArtifactDocWithCoverage(reloadedStaleLane, DESTINATION_EPOCH, {
        docGuid: "mounted-clean-reloaded-stale-guid",
        doc: reloadedStaleSeed,
        seedCoverage: staleReceipt,
      });
      await destinationWorker.flush();
      expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull();

      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

      setTestEffectiveHost("host-b", true);
      await waitFor(() => expect(spy.sessions.length).toBeGreaterThan(2));
      const reloadSession = spy.sessions.at(-1);
      assertPoolTaskLanes(
        reloadSession,
        "expected the fresh destination lanes",
      );
      act(() => {
        reloadSession.status.onConnectionStatus("open", null, null, null);
        reloadSession.state.onConnectionStatus("open", null, null, null);
        reloadSession.status.onSnapshot(
          cloudDurableStatusLaneSnapshot(RELOAD_EPOCH),
          true,
        );
        reloadSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: RELOAD_EPOCH,
            title: "Mounted clean body reload",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => {
        const current = registry.peek(EPIC_ID);
        expect(current).not.toBeNull();
        expect(current).not.toBe(destinationHandle);
      });
      const reloadedHandle = registry.peek(EPIC_ID);
      assertTestFixture(
        reloadedHandle,
        "expected the fresh destination handle",
      );
      await waitFor(() => expect(reloadSession.bodyLanes).toHaveLength(1));
      const coveredLane = reloadSession.bodyLanes.at(0);
      assertTestFixture(
        coveredLane,
        "expected the fresh destination body lane",
      );
      const reloadWorker = spy.workers.at(-1);
      assertTestFixture(reloadWorker, "expected the fresh destination worker");
      const coveredSeed = new Y.Doc();
      docs.push(coveredSeed);
      Y.applyUpdate(coveredSeed, Y.encodeStateAsUpdate(sourceSeed));
      deliverArtifactDocWithCoverage(coveredLane, RELOAD_EPOCH, {
        docGuid: DESTINATION_GUID,
        doc: coveredSeed,
        seedCoverage: freshReceipt,
      });
      await reloadWorker.flush();
      await waitFor(() => expect(coveredLane.updates).toHaveLength(1));
      const carriedUpdate = coveredLane.updates.at(0);
      assertTestFixture(carriedUpdate, "expected the post-hold carry update");
      expect(carriedUpdate.docGuid).toBe(DESTINATION_GUID);
      await waitFor(() =>
        expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull(),
      );
      expect(registry.bodyCarrySources(EPIC_ID)).toContain(outgoingHandle);
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      expect(
        registry.getUnsyncedEdits().filter((row) => row.epicId === EPIC_ID),
      ).toHaveLength(1);
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      let activeViewHandle = reloadedHandle;
      const { result: bodyView, rerender: rerenderBodyView } = renderHook(
        () => {
          const held = useHeldEpicArtifactBody(ARTIFACT_ID);
          return {
            heldSource: held?.source,
            fragment: useEpicArtifactFragment(ARTIFACT_ID, held?.source),
          };
        },
        {
          wrapper: ({ children }) => (
            <EpicSessionContext.Provider value={activeViewHandle}>
              {children}
            </EpicSessionContext.Provider>
          ),
        },
      );
      const { result: syncPill, rerender: rerenderSyncPill } = renderHook(
        () => useEpicSyncPillState(),
        {
          wrapper: ({ children }) => (
            <EpicSessionContext.Provider value={activeViewHandle}>
              {children}
            </EpicSessionContext.Provider>
          ),
        },
      );
      expect(syncPill.current).toBe("syncing");
      await waitFor(() => expect(bodyView.current.fragment).not.toBeNull());
      expect(bodyView.current.heldSource).toBeUndefined();
      expect(bodyView.current.fragment).toBe(
        reloadedHandle.store.getState().getArtifactFragment(ARTIFACT_ID),
      );
      const beforeAck = bodyView.current.fragment;
      assertTestFixture(beforeAck, "expected the writable target body");
      expect(beforeAck.toJSON().match(/post-hold edit/g)).toHaveLength(1);
      expect(
        coveredSeed
          .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
          .toJSON(),
      ).not.toContain("post-hold edit");

      act(() => appendArtifactParagraph(beforeAck, "target edit"));
      await act(async () => {
        await reloadWorker.flush();
      });
      await waitFor(() => expect(beforeAck.toJSON()).toContain("target edit"));
      expect(coveredLane.updates).toHaveLength(1);
      expect(
        registry.getUnsyncedEdits().filter((row) => row.epicId === EPIC_ID),
      ).toHaveLength(1);
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      expect(syncPill.current).toBe("syncing");

      Y.applyUpdate(coveredSeed, carriedUpdate.update);
      const carriedBody = coveredSeed.getXmlFragment(
        artifactBodyFragmentName(ARTIFACT_ID),
      );
      expect(carriedBody.toJSON().match(/host revision/g)).toHaveLength(1);
      expect(carriedBody.toJSON().match(/post-hold edit/g)).toHaveLength(1);
      if (replaceBeforeAck) {
        const beforeFinal = spy.sessions.length;
        setTestEffectiveHost("host-c", true);
        await waitFor(() =>
          expect(spy.sessions.length).toBeGreaterThan(beforeFinal),
        );
        const finalSession = spy.sessions.at(-1);
        assertPoolTaskLanes(finalSession, "expected the final successor lanes");
        act(() => {
          finalSession.status.onConnectionStatus("open", null, null, null);
          finalSession.state.onConnectionStatus("open", null, null, null);
          finalSession.status.onSnapshot(
            cloudDurableStatusLaneSnapshot("final-epoch"),
            true,
          );
          finalSession.state.onSnapshot(
            poolStateSnapshotWithArtifact({
              authorityEpoch: "final-epoch",
              title: "Mounted clean body final successor",
              artifactId: ARTIFACT_ID,
              artifactKind: undefined,
              includeParent: undefined,
            }),
          );
        });
        await waitFor(() => {
          const current = registry.peek(EPIC_ID);
          expect(current).not.toBeNull();
          expect(current).not.toBe(reloadedHandle);
        });
        const finalHandle = registry.peek(EPIC_ID);
        assertTestFixture(finalHandle, "expected the final successor handle");
        activeViewHandle = finalHandle;
        rerenderBodyView();
        rerenderSyncPill();
        await waitFor(() => expect(finalSession.bodyLanes).toHaveLength(1));
        const finalLane = finalSession.bodyLanes.at(0);
        assertTestFixture(finalLane, "expected the final successor body lane");
        const finalWorker = spy.workers.at(-1);
        assertTestFixture(finalWorker, "expected the final successor worker");
        const finalSeed = new Y.Doc();
        docs.push(finalSeed);
        Y.applyUpdate(finalSeed, Y.encodeStateAsUpdate(sourceSeed));
        deliverArtifactDocWithCoverage(finalLane, "final-epoch", {
          docGuid: "mounted-clean-final-guid",
          doc: finalSeed,
          seedCoverage: freshReceipt,
        });
        await finalWorker.flush();
        await waitFor(() => expect(finalLane.updates).toHaveLength(1));
        const finalUpdate = finalLane.updates.at(0);
        assertTestFixture(finalUpdate, "expected the carried target edit");
        expect(finalUpdate.docGuid).toBe("mounted-clean-final-guid");
        expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull();
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
        expect(
          registry.getUnsyncedEdits().filter((row) => row.epicId === EPIC_ID),
        ).toHaveLength(1);
        expect(syncPill.current).toBe("syncing");
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
        await waitFor(() =>
          expect(bodyView.current.fragment).toBe(
            finalHandle.store.getState().getArtifactFragment(ARTIFACT_ID),
          ),
        );
        expect(bodyView.current.heldSource).toBeUndefined();
        expect(bodyView.current.fragment?.toJSON()).toContain("target edit");
        Y.applyUpdate(finalSeed, finalUpdate.update);
        const finalBody = finalSeed.getXmlFragment(
          artifactBodyFragmentName(ARTIFACT_ID),
        );
        expect(finalBody.toJSON().match(/post-hold edit/g)).toHaveLength(1);
        expect(finalBody.toJSON().match(/target edit/g)).toHaveLength(1);
        const finalStateVector = encodeDocStateVectorBase64(finalSeed);
        await act(async () => {
          deliverArtifactDocAck(
            finalLane,
            "final-epoch",
            "mounted-clean-final-guid-superseded",
            finalStateVector,
          );
          await finalWorker.flush();
        });
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
        expect(syncPill.current).toBe("syncing");
        await act(async () => {
          deliverArtifactDocAck(
            finalLane,
            "final-epoch",
            "mounted-clean-final-guid",
            finalStateVector,
          );
          await finalWorker.flush();
        });
        await waitFor(() => {
          expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
          expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
        });
        expect(syncPill.current).toBe("synced");
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
      } else {
        const firstCoverageStateVector =
          encodeDocStateVectorBase64(coveredSeed);
        await act(async () => {
          deliverArtifactDocAck(
            coveredLane,
            RELOAD_EPOCH,
            `${DESTINATION_GUID}-superseded`,
            firstCoverageStateVector,
          );
          await reloadWorker.flush();
        });
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
        expect(
          registry.getUnsyncedEdits().filter((row) => row.epicId === EPIC_ID),
        ).toHaveLength(1);
        expect(syncPill.current).toBe("syncing");
        await act(async () => {
          deliverArtifactDocAck(
            coveredLane,
            RELOAD_EPOCH,
            DESTINATION_GUID,
            firstCoverageStateVector,
          );
          await reloadWorker.flush();
        });
        await waitFor(() => expect(coveredLane.updates).toHaveLength(2));
        const targetUpdate = coveredLane.updates.at(1);
        assertTestFixture(targetUpdate, "expected the serialized target edit");
        expect(targetUpdate.docGuid).toBe(DESTINATION_GUID);
        Y.applyUpdate(coveredSeed, targetUpdate.update);
        expect(carriedBody.toJSON().match(/post-hold edit/g)).toHaveLength(1);
        expect(carriedBody.toJSON().match(/target edit/g)).toHaveLength(1);
        expect(artifactParagraphTexts(beforeAck)).toContain("target edit");
        const targetCoverageStateVector =
          encodeDocStateVectorBase64(coveredSeed);
        await act(async () => {
          deliverArtifactDocAck(
            coveredLane,
            RELOAD_EPOCH,
            DESTINATION_GUID,
            targetCoverageStateVector,
          );
          await reloadWorker.flush();
        });
        await waitFor(() => {
          expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
          expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
        });
        expect(syncPill.current).toBe("synced");
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
      }
      const installedHandle = registry.peek(EPIC_ID);
      assertTestFixture(
        installedHandle,
        "expected the installed target handle",
      );
      const installedBody = installedHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(installedBody, "expected the acknowledged target body");
      expect(installedBody.toJSON().match(/post-hold edit/g)).toHaveLength(1);
      expect(installedBody.toJSON().match(/target edit/g)).toHaveLength(1);
    },
  );

  // A held editor gets one automatic retry after the first terminal refusal,
  // then parks through unmount until a genuine remount. At the accepted seed,
  // a typed word is carried once and a clean display is released without carry.
  it.each([
    { caseName: "a word typed into the held body", typeWord: true },
    { caseName: "nothing typed", typeWord: false },
  ])(
    "allows one automatic retry, then parks until remount and carries or releases at the accepted seed ($caseName)",
    async ({ typeWord }) => {
      const EPIC_ID = "epic-held-terminal-body-retry";
      const TAB_ID = "tab-held-terminal-body-retry";
      const ARTIFACT_ID = "spec-held-terminal-body-retry";
      const SOURCE_EPOCH = "held-terminal-source-epoch";
      const SUCCESSOR_EPOCH = "held-terminal-successor-epoch";
      const SOURCE_GUID = "held-terminal-source-guid";
      const SUCCESSOR_GUID = "held-terminal-successor-guid";
      const docs: Y.Doc[] = [];
      let observerStop: (() => void) | undefined;
      onTestFinished(() => {
        observerStop?.();
        for (const doc of docs) doc.destroy();
      });
      resetAuth("signed-in", "synthetic-user");
      const controller = getEpicSessionController();
      const registry = __getOpenEpicRegistryForTests();
      const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
      setTestEffectiveHost("host-a", true);
      openTestEpicTab(TAB_ID, EPIC_ID, "Held terminal body task");
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const sourceSession = spy.sessions.at(0);
      assertPoolTaskLanes(sourceSession, "expected outgoing task lanes");
      act(() => {
        sourceSession.status.onConnectionStatus("open", null, null, null);
        sourceSession.state.onConnectionStatus("open", null, null, null);
        sourceSession.status.onSnapshot(statusLaneSnapshot(SOURCE_EPOCH), true);
        sourceSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: SOURCE_EPOCH,
            title: "Held terminal body task",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const sourceHandle = registry.peek(EPIC_ID);
      assertTestFixture(sourceHandle, "expected outgoing handle");
      const releaseSourceBody = sourceHandle.store
        .getState()
        .acquireArtifactBodyLease(ARTIFACT_ID);
      onTestFinished(releaseSourceBody);
      await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(1));
      const sourceLane = sourceSession.bodyLanes.at(0);
      assertTestFixture(sourceLane, "expected outgoing body lane");
      const sourceSeed = paragraphBodyDoc(ARTIFACT_ID, "published words", 821);
      docs.push(sourceSeed);
      deliverArtifactDoc(sourceLane, SOURCE_EPOCH, SOURCE_GUID, sourceSeed);
      await waitFor(() =>
        expect(
          sourceHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready"),
      );
      observerStop = observeArtifactBodyEditorMount(
        ARTIFACT_ID,
        "spec",
        sourceHandle,
        undefined,
      );
      assertTestFixture(observerStop, "expected the outgoing editor observer");
      const outgoingFragment = sourceHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(outgoingFragment, "expected outgoing editor body");
      let handoff = registerRecordingBodyEditorHandoff(
        sourceHandle,
        ARTIFACT_ID,
        () => true,
      );
      onTestFinished(() => handoff.unregister());
      const sourceWorker = spy.workers.at(0);
      assertTestFixture(sourceWorker, "expected outgoing worker");
      const vectorBeforeHostUpdate = Y.encodeStateVector(sourceSeed);
      appendArtifactParagraph(
        sourceSeed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
        "host revision",
      );
      deliverArtifactDocUpdate(
        sourceLane,
        SOURCE_EPOCH,
        SOURCE_GUID,
        Y.encodeStateAsUpdate(sourceSeed, vectorBeforeHostUpdate),
      );
      await act(async () => {
        await sourceWorker.flush();
      });
      await waitFor(() =>
        expect(outgoingFragment.toJSON()).toContain("host revision"),
      );
      const acceptedReceipt = snapshotCoverage(SOURCE_GUID, sourceSeed);

      setTestEffectiveHost(POOL_HOST_ID, true);
      await waitFor(() => expect(spy.sessions).toHaveLength(2));
      const successorSession = spy.sessions.at(1);
      assertPoolTaskLanes(successorSession, "expected successor task lanes");
      act(() => {
        successorSession.status.onConnectionStatus("open", null, null, null);
        successorSession.state.onConnectionStatus("open", null, null, null);
        successorSession.status.onSnapshot(
          statusLaneSnapshot(SUCCESSOR_EPOCH),
          true,
        );
        successorSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: SUCCESSOR_EPOCH,
            title: "Held terminal body successor",
            artifactId: ARTIFACT_ID,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => {
        const current = registry.peek(EPIC_ID);
        expect(current).not.toBeNull();
        expect(current).not.toBe(sourceHandle);
      });
      const successorHandle = registry.peek(EPIC_ID);
      assertTestFixture(successorHandle, "expected successor handle");
      await waitFor(() => expect(successorSession.bodyLanes).toHaveLength(1));
      const firstLane = successorSession.bodyLanes.at(0);
      assertTestFixture(firstLane, "expected first successor body lane");
      const successorWorker = spy.workers.at(1);
      assertTestFixture(successorWorker, "expected successor worker");
      // No seed has arrived: the clean display is held from the swap.
      expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).not.toBeNull();
      expect(outgoingFragment.toJSON()).toContain("host revision");
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      expect(sourceLane.closed).toBe(true);
      if (typeWord) appendArtifactParagraph(outgoingFragment, "post-hold edit");
      await act(async () => {
        await sourceWorker.flush();
      });
      expect(sourceLane.updates).toHaveLength(0);
      expect(outgoingFragment.toJSON().includes("post-hold edit")).toBe(
        typeWord,
      );
      // A held body counts as unsynced while it is held, typed or not.
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      expect(
        registry.getUnsyncedEdits().filter((row) => row.epicId === EPIC_ID),
      ).toHaveLength(1);

      const sourceStop = observerStop;
      assertTestFixture(sourceStop, "expected the outgoing observer cleanup");
      sourceStop();
      observerStop = observeArtifactBodyEditorMount(
        ARTIFACT_ID,
        "spec",
        successorHandle,
        sourceHandle,
      );
      assertTestFixture(observerStop, "expected the held body observer");
      reportTerminalBodyUnavailable(firstLane, SUCCESSOR_EPOCH);
      await waitFor(() =>
        expect(
          successorHandle.store.getState().artifactRooms.stateByArtifactId[
            ARTIFACT_ID
          ],
        ).toBe("unavailable"),
      );
      await waitFor(() => expect(successorSession.bodyLanes).toHaveLength(2));
      const secondLane = successorSession.bodyLanes.at(1);
      assertTestFixture(
        secondLane,
        "expected the held editor's automatic retry lane",
      );
      reportTerminalBodyUnavailable(secondLane, SUCCESSOR_EPOCH);
      await act(async () => {
        await successorWorker.flush();
      });
      await waitFor(() =>
        expect(
          successorHandle.store.getState().artifactRooms.stateByArtifactId[
            ARTIFACT_ID
          ],
        ).toBe("unavailable"),
      );
      expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).not.toBeNull();
      expect(outgoingFragment.toJSON()).toContain("host revision");
      expect(outgoingFragment.toJSON().includes("post-hold edit")).toBe(
        typeWord,
      );
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
      expect(successorSession.bodyLanes).toHaveLength(2);
      expect(observerStop).toBeDefined();
      const firstMountedStop = observerStop;
      assertTestFixture(firstMountedStop, "expected mounted observer cleanup");
      firstMountedStop();
      observerStop = undefined;
      handoff.unregister();
      await act(async () => {
        await sourceWorker.flush();
        await successorWorker.flush();
      });
      expect(sourceHandle.mountedBodyIds?.()).not.toContain(ARTIFACT_ID);
      expect(successorSession.bodyLanes).toHaveLength(2);

      observerStop = observeArtifactBodyEditorMount(
        ARTIFACT_ID,
        "spec",
        successorHandle,
        sourceHandle,
      );
      assertTestFixture(observerStop, "expected remounted body observer");
      handoff = registerRecordingBodyEditorHandoff(
        sourceHandle,
        ARTIFACT_ID,
        () => true,
      );
      await waitFor(() => expect(successorSession.bodyLanes).toHaveLength(3));
      const acceptedLane = successorSession.bodyLanes.at(2);
      assertTestFixture(acceptedLane, "expected the remount retry lane");
      const secondMountedStop = observerStop;
      assertTestFixture(secondMountedStop, "expected second observer cleanup");
      secondMountedStop();
      observerStop = undefined;
      expect(successorSession.bodyLanes).toHaveLength(3);
      const acceptedSeed = new Y.Doc();
      docs.push(acceptedSeed);
      Y.applyUpdate(acceptedSeed, Y.encodeStateAsUpdate(sourceSeed));
      deliverArtifactDocWithCoverage(acceptedLane, SUCCESSOR_EPOCH, {
        docGuid: SUCCESSOR_GUID,
        doc: acceptedSeed,
        seedCoverage: acceptedReceipt,
      });
      await successorWorker.flush();
      if (typeWord) {
        await waitFor(() => expect(acceptedLane.updates).toHaveLength(1));
        const carriedUpdate = acceptedLane.updates.at(0);
        assertTestFixture(carriedUpdate, "expected normal held-body carry");
        expect(carriedUpdate.docGuid).toBe(SUCCESSOR_GUID);
        await waitFor(() =>
          expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull(),
        );
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
        const taskRows = registry
          .getUnsyncedEdits()
          .filter((row) => row.epicId === EPIC_ID);
        expect(taskRows).toHaveLength(1);
        const hostBody = acceptedSeed.getXmlFragment(
          artifactBodyFragmentName(ARTIFACT_ID),
        );
        Y.applyUpdate(acceptedSeed, carriedUpdate.update);
        expect(hostBody.toJSON().match(/host revision/g)).toHaveLength(1);
        expect(hostBody.toJSON().match(/post-hold edit/g)).toHaveLength(1);
      } else {
        // A clean display takes the accepted seed as served: nothing to carry.
        await waitFor(() =>
          expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull(),
        );
        expect(registry.bodyCarrySources(EPIC_ID)).toEqual([]);
        expect(acceptedLane.updates).toHaveLength(0);
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
      }
      const stateVector = encodeDocStateVectorBase64(acceptedSeed);
      await act(async () => {
        deliverArtifactDocAck(
          acceptedLane,
          SUCCESSOR_EPOCH,
          SUCCESSOR_GUID,
          stateVector,
        );
        await successorWorker.flush();
      });
      await waitFor(() => {
        expect(registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull();
        expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
      });
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
    },
  );

  it.each([
    { caseName: "omits the thread mark", destinationHasAnchor: false },
    { caseName: "preserves the thread mark", destinationHasAnchor: true },
  ])(
    "holds a clean source through the swap, then shows the successor's copy at once on its first seed whether or not the copy keeps its thread anchor ($caseName)",
    async ({ destinationHasAnchor }) => {
      const EPIC_ID = "epic-incomparable-anchor-coverage";
      const ARTIFACT_ID = "spec-incomparable-anchor-coverage";
      const THREAD_ID = "synthetic-thread-anchor";
      const SUCCESSOR_EPOCH = "incomparable-anchor-successor-epoch";
      const SOURCE_GUID = "incomparable-anchor-source-guid";
      const SUCCESSOR_GUID = "incomparable-anchor-successor-guid";
      expect(SUCCESSOR_GUID).not.toBe(SOURCE_GUID);
      const rig = await openCleanMountedComputerBodyRig({
        epicId: EPIC_ID,
        tabId: "tab-incomparable-anchor-coverage",
        artifactId: ARTIFACT_ID,
        sourceEpoch: "incomparable-anchor-source-epoch",
        sourceGuid: SOURCE_GUID,
        sourceClientId: 851,
        threadId: THREAD_ID,
      });
      const successor = await openPoolCarrySuccessor(rig, SUCCESSOR_EPOCH);
      expectHeldThroughSwap(rig);
      const seed = paragraphBodyDoc(ARTIFACT_ID, "published words", 852);
      onTestFinished(() => seed.destroy());
      if (destinationHasAnchor) {
        firstArtifactParagraphText(
          seed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
        ).format(0, 9, {
          threadAnchor: { threadId: THREAD_ID },
        });
      }
      // The V13 doc frame deliberately supplies no candidate seed receipt.
      deliverArtifactDoc(
        successor.firstLane,
        SUCCESSOR_EPOCH,
        SUCCESSOR_GUID,
        seed,
      );
      await act(async () => {
        await successor.worker.flush();
      });
      await waitFor(() =>
        expect(
          successor.handle.store.getState().artifactRooms.docGuidByArtifactId?.[
            ARTIFACT_ID
          ],
        ).toBe(SUCCESSOR_GUID),
      );

      expect(rig.sourceLane.updates).toHaveLength(0);
      expect(successor.firstLane.updates).toHaveLength(0);
      const successorFragment = successor.handle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(successorFragment, "expected successor body fragment");
      // The window owes nothing, so it shows the copy as served: with the
      // thread mark when the copy keeps it, without it when the copy omits it.
      expect(firstArtifactParagraphText(successorFragment).toDelta()).toEqual(
        destinationHasAnchor
          ? [
              {
                insert: "published",
                attributes: { threadAnchor: { threadId: THREAD_ID } },
              },
              { insert: " words" },
            ]
          : [{ insert: "published words" }],
      );
      await expectReleasedAtFirstSeed(rig);
      await waitFor(() => {
        expect(rig.registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
        expect(
          rig.registry.bodyProgressForTests(EPIC_ID, ARTIFACT_ID),
        ).toBeNull();
        expect(rig.registry.retainedCountForTests(EPIC_ID)).toBe(0);
      });
    },
  );

  it("opens a clean mounted stale display on its ready successor without Reload or a stranded hold", async () => {
    const rig = await openCleanMountedComputerBodyRig({
      epicId: "epic-clean-mounted-stale-display-takeover",
      tabId: "tab-clean-mounted-stale-display-takeover",
      artifactId: "spec-clean-mounted-stale-display-takeover",
      sourceEpoch: "clean-mounted-stale-source-epoch",
      sourceGuid: "clean-mounted-stale-source-guid",
      sourceClientId: 861,
      threadId: "clean-mounted-stale-thread",
    });
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the source worker");
    await act(async () => {
      rig.sourceLane.callbacks.onConnectionStatus(
        "reconnecting",
        null,
        null,
        null,
      );
      await sourceWorker.flush();
    });
    expect(rig.sourceHandle.getBodyTarget?.(rig.artifactId)).toBeNull();
    expect(
      rig.sourceHandle.store.getState().getArtifactFragment(rig.artifactId),
    ).toBe(rig.sourceFragment);

    const successor = await openPoolCarrySuccessorWithDemand(
      rig,
      "clean-mounted-stale-successor-epoch",
      true,
      undefined,
    );
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId)?.source,
    ).toBe(rig.sourceHandle);

    const currentSeed = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      862,
    );
    firstArtifactParagraphText(
      currentSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
    ).format(0, 9, {
      threadAnchor: { threadId: "clean-mounted-stale-thread" },
    });
    onTestFinished(() => currentSeed.destroy());
    deliverArtifactDoc(
      successor.firstLane,
      "clean-mounted-stale-successor-epoch",
      "clean-mounted-stale-current-guid",
      currentSeed,
    );
    await act(async () => {
      await successor.worker.flush();
    });

    await waitFor(() => {
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready");
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull();
    });
    const activeBody = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(activeBody, "expected the freshly served successor body");
    expect(firstArtifactParagraphText(activeBody).toDelta()).toEqual([
      {
        insert: "published",
        attributes: {
          threadAnchor: { threadId: "clean-mounted-stale-thread" },
        },
      },
      { insert: " words" },
    ]);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    expect(rig.spy.sessions).toHaveLength(2);
  });

  // Two windows show one document. One types; this one only shows it, so it
  // holds no work. Across a stop and a return it holds its mounted body from
  // the swap, and releases it at once on the successor's first seed. The other window's words reach this window as the
  // host's updates on its lane.
  async function showDocumentThroughStopAndReturn(
    name: string,
    otherWindowTypesBeforeSeed: boolean,
    returnSeedCarriesItsBaseReceipt: boolean,
  ) {
    const rig = await openCleanMountedComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-computer-epoch`,
      sourceGuid: `${name}-computer-guid`,
      sourceClientId: 971,
      threadId: `${name}-thread`,
    });
    const { firstParagraph, servedBody, otherWindowTypes } = twoWindowDocument(
      rig.artifactId,
      name,
    );

    // The stop: the pool serves the computer's copy, and the window moves to
    // it. The tile then shows the pool's body.
    const poolEpoch = `${name}-pool-epoch`;
    const pool = await openPoolCarrySuccessor(rig, poolEpoch);
    // The window owes nothing, but the stop holds its mounted body from the
    // swap, until the pool's first seed.
    expectHeldThroughSwap(rig);
    const poolServed = {
      lane: pool.firstLane,
      epoch: poolEpoch,
      guid: `${name}-pool-guid`,
      doc: servedBody(972, []),
      worker: pool.worker,
    };
    await act(async () => {
      deliverArtifactDoc(
        poolServed.lane,
        poolServed.epoch,
        poolServed.guid,
        poolServed.doc,
      );
      await pool.worker.flush();
    });
    await expectReleasedAtFirstSeed(rig);
    const poolSeedShown = pool.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(poolSeedShown, "expected the pool's seed to be shown");
    expect(artifactParagraphTexts(poolSeedShown)).toEqual([firstParagraph]);
    const releasePoolTile = pool.handle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    const unmountPoolTile = pool.handle.observeMountedBody?.(
      rig.artifactId,
      "spec",
    );
    assertTestFixture(unmountPoolTile, "expected the tile on the pool's body");
    onTestFinished(() => {
      unmountPoolTile();
      releasePoolTile();
    });
    await otherWindowTypes(poolServed, "ts01");
    const poolShown = pool.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(poolShown, "expected the pool's body");
    expect(artifactParagraphTexts(poolShown)).toEqual([firstParagraph, "ts01"]);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);

    // The return: the computer serves its copy of the pool's body, folded
    // from the pool's document as it stood now. When the other window typed
    // first, the computer had its word before this window's seed. The
    // computer sends the receipt for that fold only with a doc no editor has
    // written to yet (markdown-editor-sessions.ts); the pool sends its
    // revision's receipt at any position (task-room-worker.ts).
    const poolFoldReceipt = snapshotCoverage(poolServed.guid, poolServed.doc);
    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
    const computerSession = rig.spy.sessions.at(2);
    assertPoolTaskLanes(computerSession, "expected the returning computer");
    const returnEpoch = `${name}-return-epoch`;
    act(() => {
      computerSession.status.onConnectionStatus("open", null, null, null);
      computerSession.state.onConnectionStatus("open", null, null, null);
      computerSession.status.onSnapshot(statusLaneSnapshot(returnEpoch), true);
      computerSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: returnEpoch,
          title: "Body carry race successor",
          artifactId: rig.artifactId,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const current = rig.registry.peek(rig.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(pool.handle);
    });
    const computerHandle = rig.registry.peek(rig.epicId);
    assertTestFixture(computerHandle, "expected the returning computer handle");
    // The window still owes nothing, but the return holds its mounted pool
    // body from the swap, until the computer's first seed.
    const heldOnReturn = rig.registry.heldArtifactBody(
      rig.epicId,
      rig.artifactId,
    );
    assertTestFixture(heldOnReturn, "expected the pool body held on return");
    expect(heldOnReturn.source).toBe(pool.handle);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([pool.handle]);
    // The tile takes its body lease again on the returning handle, as a
    // mounted editor does.
    onTestFinished(
      computerHandle.store.getState().acquireArtifactBodyLease(rig.artifactId),
    );
    await waitFor(() =>
      expect(
        computerSession.bodyLanes.some(
          (lane) =>
            lane.artifactId === rig.artifactId &&
            lane.authorityEpoch === returnEpoch &&
            !lane.closed,
        ),
      ).toBe(true),
    );
    const computerLane = computerSession.bodyLanes.find(
      (lane) =>
        lane.artifactId === rig.artifactId &&
        lane.authorityEpoch === returnEpoch &&
        !lane.closed,
    );
    assertTestFixture(computerLane, "expected the returning computer's lane");
    const computerWorker = rig.spy.workers.at(2);
    assertTestFixture(computerWorker, "expected the returning computer worker");
    const returned = {
      lane: computerLane,
      epoch: returnEpoch,
      guid: `${name}-return-guid`,
      doc: servedBody(
        973,
        otherWindowTypesBeforeSeed ? ["ts01", "tr01"] : ["ts01"],
      ),
      worker: computerWorker,
    };
    await act(async () => {
      if (returnSeedCarriesItsBaseReceipt)
        deliverArtifactDocWithCoverage(returned.lane, returned.epoch, {
          docGuid: returned.guid,
          doc: returned.doc,
          seedCoverage: poolFoldReceipt,
        });
      else
        deliverArtifactDoc(
          returned.lane,
          returned.epoch,
          returned.guid,
          returned.doc,
        );
      await computerWorker.flush();
    });
    if (!otherWindowTypesBeforeSeed) await otherWindowTypes(returned, "tr01");
    await otherWindowTypes(returned, "tr02");
    return { rig, pool, computerHandle, computerLane, firstParagraph };
  }

  // Typing before the seed with no receipt: nothing proves the seed
  // descends from the shown body, but the seed holds every word the window
  // shows, and the window owes nothing, so it shows the seed.
  it.each([
    { order: "after", typesFirst: false, receipt: false, seed: "no receipt" },
    {
      order: "before",
      typesFirst: true,
      receipt: true,
      seed: "its base's receipt",
    },
    { order: "before", typesFirst: true, receipt: false, seed: "no receipt" },
  ])(
    "a window that only shows the document ends synced with every word through a stop and a return, the other window typing $order its seed, which carries $seed",
    async ({ order, typesFirst, receipt }) => {
      const { rig, pool, computerHandle, computerLane, firstParagraph } =
        await showDocumentThroughStopAndReturn(
          `show-only-stop-return-${order}-${receipt ? "receipt" : "bare"}`,
          typesFirst,
          receipt,
        );
      await expectReleasedAtFirstSeed(rig);
      const shown = computerHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(shown, "expected the returning computer's body");
      expect(artifactParagraphTexts(shown)).toEqual([
        firstParagraph,
        "ts01",
        "tr01",
        "tr02",
      ]);
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
      expect(computerLane.updates).toHaveLength(0);
      expect(pool.firstLane.updates).toHaveLength(0);
    },
  );

  // The VM's second-return shape (T): two windows on one document, through
  // two stops and two returns. The other window's words go into one
  // paragraph. Before the second return it types a word that the pool
  // publishes but this window has not received yet, so this window is one
  // word behind the head when the computer starts. The computer's seed holds
  // that word, and its receipt names no document this window showed. This
  // window owes nothing, and the seed holds every word it shows, so it shows
  // the seed.
  it("a window that only shows the document ends synced at a second return when it is one word behind the head", async () => {
    const name = "show-only-second-return-behind";
    const rig = await openCleanMountedComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-computer-epoch`,
      sourceGuid: `${name}-computer-guid`,
      sourceClientId: 981,
      threadId: `${name}-thread`,
    });
    const fragmentOf = (doc: Y.Doc) =>
      doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId));
    const words = ["published words"];
    // Every host keeps the rig's comment anchor on "published".
    const served = (clientId: number) => {
      const doc = paragraphBodyDoc(rig.artifactId, words.join(" "), clientId);
      firstArtifactParagraphText(fragmentOf(doc)).format(0, 9, {
        threadAnchor: { threadId: `${name}-thread` },
      });
      onTestFinished(() => doc.destroy());
      return doc;
    };
    const anchored = `<threadAnchor threadId="${name}-thread">published</threadAnchor> words`;
    // The other window types a word into the paragraph on the serving host.
    // `delivered` says whether this window's lane receives it.
    const otherWindowTypes = async (
      host: {
        readonly lane: CapturedPoolBodyLane;
        readonly epoch: string;
        readonly guid: string;
        readonly doc: Y.Doc;
        readonly worker: InProcessEpicRuntimeWorker;
      },
      word: string,
      delivered: boolean,
    ) => {
      const before = Y.encodeStateVector(host.doc);
      const text = firstArtifactParagraphText(fragmentOf(host.doc));
      text.insert(text.length, ` ${word}`);
      words.push(word);
      if (!delivered) return;
      await act(async () => {
        deliverArtifactDocUpdate(
          host.lane,
          host.epoch,
          host.guid,
          Y.encodeStateAsUpdate(host.doc, before),
        );
        await host.worker.flush();
      });
    };
    let releaseTile = () => {};
    // The serving host changes, the tile moves to the new handle, and the
    // host serves its copy of the document.
    const serveFrom = async ({
      hostId,
      sessionIndex,
      epoch,
      clientId,
      previous,
    }: {
      readonly hostId: string;
      readonly sessionIndex: number;
      readonly epoch: string;
      readonly clientId: number;
      readonly previous: OpenEpicStoreHandle;
    }) => {
      setTestEffectiveHost(hostId, true);
      await waitFor(() =>
        expect(rig.spy.sessions).toHaveLength(sessionIndex + 1),
      );
      const session = rig.spy.sessions.at(sessionIndex);
      assertPoolTaskLanes(session, "expected the next host's lanes");
      act(() => {
        session.status.onConnectionStatus("open", null, null, null);
        session.state.onConnectionStatus("open", null, null, null);
        session.status.onSnapshot(statusLaneSnapshot(epoch), true);
        session.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: epoch,
            title: "Body carry race successor",
            artifactId: rig.artifactId,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        );
      });
      await waitFor(() => {
        const current = rig.registry.peek(rig.epicId);
        expect(current).not.toBeNull();
        expect(current).not.toBe(previous);
      });
      const handle = rig.registry.peek(rig.epicId);
      assertTestFixture(handle, "expected the next host's handle");
      releaseTile();
      const releaseLease = handle.store
        .getState()
        .acquireArtifactBodyLease(rig.artifactId);
      const unmount = handle.observeMountedBody?.(rig.artifactId, "spec");
      assertTestFixture(unmount, "expected the tile on the next host");
      let mounted = true;
      releaseTile = () => {
        if (!mounted) return;
        mounted = false;
        unmount();
        releaseLease();
      };
      onTestFinished(() => releaseTile());
      const liveLane = () =>
        session.bodyLanes.find(
          (lane) =>
            lane.artifactId === rig.artifactId &&
            lane.authorityEpoch === epoch &&
            !lane.closed,
        );
      await waitFor(() => expect(liveLane()).toBeDefined());
      const lane = liveLane();
      assertTestFixture(lane, "expected the next host's lane");
      const worker = rig.spy.workers.at(sessionIndex);
      assertTestFixture(worker, "expected the next host's worker");
      const host = {
        lane,
        epoch,
        guid: `${epoch}-guid`,
        doc: served(clientId),
        worker,
      };
      await act(async () => {
        deliverArtifactDoc(host.lane, host.epoch, host.guid, host.doc);
        await worker.flush();
      });
      return { handle, host };
    };
    const shownOn = (handle: OpenEpicStoreHandle) => {
      const fragment = handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(fragment, "expected the shown body");
      return artifactParagraphTexts(fragment);
    };

    // The first stop and return: the window follows the document.
    const firstPool = await serveFrom({
      hostId: POOL_HOST_ID,
      sessionIndex: 1,
      epoch: `${name}-pool-1`,
      clientId: 982,
      previous: rig.sourceHandle,
    });
    await otherWindowTypes(firstPool.host, "vts1", true);
    const firstReturn = await serveFrom({
      hostId: "host-a",
      sessionIndex: 2,
      epoch: `${name}-return-1`,
      clientId: 983,
      previous: firstPool.handle,
    });
    await otherWindowTypes(firstReturn.host, "vtr1", true);
    await waitFor(() =>
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull(),
    );
    expect(shownOn(firstReturn.handle)).toEqual([`${anchored} vts1 vtr1`]);

    // The second stop. The other window types two words on the pool; the
    // second reaches the head but not this window.
    const secondPool = await serveFrom({
      hostId: POOL_HOST_ID,
      sessionIndex: 3,
      epoch: `${name}-pool-2`,
      clientId: 984,
      previous: firstReturn.handle,
    });
    await otherWindowTypes(secondPool.host, "vts2", true);
    await otherWindowTypes(secondPool.host, "vtr2", false);
    await waitFor(() =>
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull(),
    );
    expect(shownOn(secondPool.handle)).toEqual([`${anchored} vts1 vtr1 vts2`]);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);

    // The second return: the computer serves the head, with vtr2.
    const secondReturn = await serveFrom({
      hostId: "host-a",
      sessionIndex: 4,
      epoch: `${name}-return-2`,
      clientId: 985,
      previous: secondPool.handle,
    });
    for (let pass = 0; pass < 5; pass += 1)
      await act(async () => {
        await secondReturn.host.worker.flush();
      });
    await waitFor(() => {
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull();
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    });
    expect(shownOn(secondReturn.handle)).toEqual([
      `${anchored} vts1 vtr1 vts2 vtr2`,
    ]);
    for (const { host } of [firstPool, firstReturn, secondPool, secondReturn])
      expect(host.lane.updates).toHaveLength(0);
  });

  // Two windows show one document on a pool, and both pools are replaced.
  // One window types; this one only shows the document, so it holds no work.
  // The first pool's transport is detached before the new pool installs, so
  // nothing holds the first pool's body; the tile moves to the new pool. Each
  // pool process opens its own editor session, a new document
  // (markdown-editor-sessions.ts). A pool serves only a published head, with
  // that revision's receipt (task-room-worker.ts), so the receipt names the
  // session that published the head.
  async function showDocumentThroughPoolRestart(
    name: string,
    head:
      | "first-pool-fold"
      | "same-head"
      | "second-pool-fold"
      | "first-pool-unpublished",
    atRestart: {
      readonly finishedWrite: boolean;
      readonly typed: string | null;
    },
  ) {
    const { finishedWrite, typed } = atRestart;
    const rig = await openCleanMountedComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-computer-epoch`,
      sourceGuid: `${name}-computer-guid`,
      sourceClientId: 961,
      threadId: `${name}-thread`,
    });
    const { firstParagraph, servedBody, otherWindowTypes } = twoWindowDocument(
      rig.artifactId,
      name,
    );

    // The first pool answers writes when this window finishes one on it.
    if (finishedWrite) {
      const poolClient = createTestHostClient({
        hostId: POOL_HOST_ID,
        taskCalls: [],
        writeCalls: undefined,
        writeHandlers: successfulPoolWriteHandlers,
      });
      installTestEpicSessionEnvironment({
        ...defaultTestEpicSessionEnvironment(),
        resolveHostClient: (hostId) =>
          hostId === POOL_HOST_ID ? poolClient : null,
      });
    }

    // The window moves to the first pool, which serves the computer's head.
    const firstEpoch = `${name}-pool-1-epoch`;
    const first = await openPoolCarrySuccessor(rig, firstEpoch);
    const firstServed = {
      lane: first.firstLane,
      epoch: firstEpoch,
      guid: `${name}-pool-1-guid`,
      doc: servedBody(962, []),
      worker: first.worker,
    };
    await act(async () => {
      deliverArtifactDoc(
        firstServed.lane,
        firstServed.epoch,
        firstServed.guid,
        firstServed.doc,
      );
      await first.worker.flush();
    });
    await waitFor(() =>
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull(),
    );
    const releaseFirstTile = first.handle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    const unmountFirstTile = first.handle.observeMountedBody?.(
      rig.artifactId,
      "spec",
    );
    assertTestFixture(unmountFirstTile, "expected the tile on the first pool");
    let firstTileMounted = true;
    const moveFirstTile = () => {
      if (!firstTileMounted) return;
      firstTileMounted = false;
      unmountFirstTile();
      releaseFirstTile();
    };
    onTestFinished(moveFirstTile);
    // The other window types on the first pool when that pool publishes its
    // own fold before it is replaced, or shows this window the word and never
    // publishes it.
    if (head === "first-pool-fold" || head === "first-pool-unpublished")
      await otherWindowTypes(firstServed, "tp01");
    const firstFold = snapshotCoverage(firstServed.guid, firstServed.doc);
    const shownBefore = first.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(shownBefore, "expected the first pool's body");
    const shownWords =
      head === "first-pool-fold" || head === "first-pool-unpublished"
        ? [firstParagraph, "tp01"]
        : [firstParagraph];
    expect(artifactParagraphTexts(shownBefore)).toEqual(shownWords);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    const firstSession = first.session;
    assertPoolTaskLanes(firstSession, "expected the first pool's lanes");

    // host-3's w3: this window renamed the document on the first pool, and
    // the pool answered. The finished command stays listed until the person
    // dismisses it, and owes nothing.
    if (finishedWrite) {
      const rename: EpicWriteCommandIntent = {
        kind: "rename-artifact",
        artifactId: rig.artifactId,
        title: `${name} renamed`,
      };
      const commandId = await first.handle.store
        .getState()
        .enqueueWriteCommand(rename);
      assertTestFixture(commandId, "expected the rename's command id");
      await act(async () => {
        await first.worker.flush();
      });
      await waitFor(() =>
        expect(first.handle.store.getState().writeCommands).toEqual([
          expect.objectContaining({ commandId, state: "committed" }),
        ]),
      );
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    }
    // The window types a word the first pool never acknowledges, so the
    // first pool's handle is kept to carry it.
    if (typed !== null) {
      appendArtifactParagraph(shownBefore, typed);
      await act(async () => {
        await first.worker.flush();
      });
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    }

    // Both pools are replaced: the first announces a new authority, and the
    // second pool's process serves the task.
    const secondEpoch = `${name}-pool-2-epoch`;
    act(() => {
      firstSession.status.onSnapshot(statusLaneSnapshot(secondEpoch), true);
    });
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
    const secondSession = rig.spy.sessions.at(2);
    assertPoolTaskLanes(secondSession, "expected the replacement pool");
    act(() => {
      secondSession.status.onConnectionStatus("open", null, null, null);
      secondSession.state.onConnectionStatus("open", null, null, null);
      secondSession.status.onSnapshot(statusLaneSnapshot(secondEpoch), true);
      secondSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: secondEpoch,
          title: "Body carry race successor",
          artifactId: rig.artifactId,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const current = rig.registry.peek(rig.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(first.handle);
    });
    const secondHandle = rig.registry.peek(rig.epicId);
    assertTestFixture(secondHandle, "expected the replacement pool handle");
    expect(secondHandle.hostId).toBe(POOL_HOST_ID);
    // The tile moves to the new handle, as the surface rebinds to it.
    moveFirstTile();
    const releaseSecondTile = secondHandle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    const unmountSecondTile = secondHandle.observeMountedBody?.(
      rig.artifactId,
      "spec",
    );
    assertTestFixture(unmountSecondTile, "expected the tile on the new pool");
    onTestFinished(() => {
      unmountSecondTile();
      releaseSecondTile();
    });
    const liveSecondLane = () =>
      secondSession.bodyLanes.find(
        (lane) =>
          lane.artifactId === rig.artifactId &&
          lane.authorityEpoch === secondEpoch &&
          !lane.closed,
      );
    await waitFor(() => expect(liveSecondLane()).toBeDefined());
    const secondLane = liveSecondLane();
    assertTestFixture(secondLane, "expected the replacement pool's lane");
    const secondWorker = rig.spy.workers.at(2);
    assertTestFixture(secondWorker, "expected the replacement pool worker");

    // The second pool's seed is the published head and its receipt:
    // - first-pool-fold: the first pool's fold of the shown document;
    // - same-head and first-pool-unpublished: the computer's head, unchanged,
    //   whose receipt names the computer's document;
    // - second-pool-fold: the other window typed on the second pool first,
    //   and the second pool published its own fold.
    const secondGuid = `${name}-pool-2-guid`;
    const seedWords: Record<typeof head, readonly string[]> = {
      "first-pool-fold": ["tp01"],
      "same-head": [],
      "second-pool-fold": ["tq01"],
      "first-pool-unpublished": [],
    };
    const secondServed = {
      lane: secondLane,
      epoch: secondEpoch,
      guid: secondGuid,
      doc: servedBody(963, seedWords[head]),
      worker: secondWorker,
    };
    const computerReceipt = () =>
      snapshotCoverage(`${name}-computer-guid`, servedBody(961, []));
    const receipts: Record<typeof head, () => ArtifactSeedCoverage> = {
      "first-pool-fold": () => firstFold,
      "same-head": computerReceipt,
      "second-pool-fold": () => snapshotCoverage(secondGuid, secondServed.doc),
      "first-pool-unpublished": computerReceipt,
    };
    const receipt = receipts[head]();
    await act(async () => {
      deliverArtifactDocWithCoverage(secondServed.lane, secondServed.epoch, {
        docGuid: secondServed.guid,
        doc: secondServed.doc,
        seedCoverage: receipt,
      });
      await secondWorker.flush();
    });
    if (head !== "second-pool-fold")
      await otherWindowTypes(secondServed, "tq01");
    await otherWindowTypes(secondServed, "tq02");
    return {
      rig,
      first,
      secondHandle,
      secondLane,
      secondWorker,
      secondServed,
      firstParagraph,
      shownWords,
    };
  }

  // host-3's w3: a window that was synced and only showed the document stayed
  // "syncing" after both pools restarted. The old pool's handle stayed kept as
  // a carry source with nothing to carry, and nothing released it.
  it.each([
    { head: "first-pool-fold" as const, seed: "the first pool's fold" },
    { head: "same-head" as const, seed: "the computer's unchanged head" },
    {
      head: "second-pool-fold" as const,
      seed: "its own fold of the other window's word",
    },
  ])(
    "a window that only shows the document ends synced with every word, keeping nothing, when both pools are replaced and the new pool serves $seed",
    async ({ head }) => {
      const { rig, first, secondHandle, secondLane, shownWords } =
        await showDocumentThroughPoolRestart(
          `show-only-pool-restart-${head}`,
          head,
          { finishedWrite: false, typed: null },
        );
      await waitFor(() => {
        expect(
          rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
        ).toBeNull();
        expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
        expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
      });
      const shown = secondHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(shown, "expected the replacement pool's body");
      expect(artifactParagraphTexts(shown)).toEqual([
        ...shownWords,
        "tq01",
        "tq02",
      ]);
      expect(secondLane.updates).toHaveLength(0);
      expect(first.firstLane.updates).toHaveLength(0);
    },
  );

  // host-3's w3: the window finished a rename on the first pool, and both
  // pools were replaced. Here it also typed a word the first pool never
  // acknowledged, which keeps the first pool's handle until the new pool
  // takes the word. A finished command owes nothing, so once the word is
  // taken the handle goes and the window reads synced. The control has no
  // finished command.
  it.each([
    { finishedWrite: true, label: "a finished rename" },
    { finishedWrite: false, label: "no write command" },
  ])(
    "a window with $label on the first pool keeps nothing once the new pool takes its typed word, when both pools are replaced",
    async ({ finishedWrite }) => {
      const {
        rig,
        first,
        secondHandle,
        secondLane,
        secondWorker,
        secondServed,
        shownWords,
      } = await showDocumentThroughPoolRestart(
        `pool-restart-typed-${finishedWrite ? "finished" : "control"}`,
        "same-head",
        { finishedWrite, typed: "tw01" },
      );
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(first.handle);
      await waitFor(() => expect(secondLane.updates.length).toBeGreaterThan(0));
      const onPool = new Y.Doc();
      onTestFinished(() => onPool.destroy());
      Y.applyUpdate(onPool, Y.encodeStateAsUpdate(secondServed.doc));
      for (const write of secondLane.updates)
        Y.applyUpdate(onPool, write.update);
      await act(async () => {
        deliverArtifactDocAck(
          secondLane,
          secondServed.epoch,
          secondServed.guid,
          encodeDocStateVectorBase64(onPool),
        );
        await secondWorker.flush();
      });
      for (let pass = 0; pass < 8; pass += 1)
        await act(async () => {
          await secondWorker.flush();
        });
      await waitFor(() => {
        expect(
          rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
        ).toBeNull();
        expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([]);
        expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
        expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
      });
      const shown = secondHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(shown, "expected the replacement pool's body");
      expect([...artifactParagraphTexts(shown)].sort()).toEqual(
        [...shownWords, "tq01", "tq02", "tw01"].sort(),
      );
    },
  );

  // The first pool showed this window the other window's word and never
  // published it, and both pools are replaced. The new pool serves a head
  // without the word. This window owes nothing, so it shows the document the
  // new pool serves, with the other window's later words, and does not hold
  // the first pool's body.
  it("a window that only shows the document shows the new pool's body, with nothing kept, when the new pool's head lacks a word the first pool showed", async () => {
    const { rig, first, secondHandle, secondLane, firstParagraph } =
      await showDocumentThroughPoolRestart(
        "show-only-pool-restart-unpublished",
        "first-pool-unpublished",
        { finishedWrite: false, typed: null },
      );
    await waitFor(() => {
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull();
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    });
    const shown = secondHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(shown, "expected the replacement pool's body");
    expect(artifactParagraphTexts(shown)).toEqual([
      firstParagraph,
      "tq01",
      "tq02",
    ]);
    expect(secondLane.updates).toHaveLength(0);
    expect(first.firstLane.updates).toHaveLength(0);
  });

  // The same acknowledged word, but the successor's seed already holds it,
  // with another writer's later word after it, and a receipt for the held
  // document that covers the word. Nothing is the window's to send.
  it("sends nothing at a stop whose receipted seed already holds the acknowledged word and a later one", async () => {
    const name = "acknowledged-word-in-receipted-seed";
    const rig = await openDirtyComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-computer-epoch`,
      sourceGuid: `${name}-computer-guid`,
      sourceClientId: 995,
      sourceEdit: "tk1",
    });
    const bodyOf = (doc: Y.Doc) =>
      doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId));
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the computer's worker");
    const typed = rig.sourceLane.updates.at(0);
    assertTestFixture(typed, "expected the window's word on the computer");
    const computerBody = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      995,
    );
    onTestFinished(() => computerBody.destroy());
    Y.applyUpdate(computerBody, typed.update);
    await act(async () => {
      deliverArtifactDocAck(
        rig.sourceLane,
        `${name}-computer-epoch`,
        `${name}-computer-guid`,
        encodeDocStateVectorBase64(computerBody),
      );
      await sourceWorker.flush();
    });
    await waitFor(() =>
      expect(rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(
        0,
      ),
    );
    const receipt = snapshotCoverage(`${name}-computer-guid`, computerBody);

    const poolEpoch = `${name}-pool-epoch`;
    const poolGuid = `${name}-pool-guid`;
    const pool = await openPoolCarrySuccessor(rig, poolEpoch);
    const poolBody = paragraphBodyDoc(
      rig.artifactId,
      ["published words", "tk1", "other window"],
      996,
    );
    onTestFinished(() => poolBody.destroy());
    const poolSeedBytes = Y.encodeStateAsUpdate(poolBody);
    await act(async () => {
      deliverArtifactDocWithCoverage(pool.firstLane, poolEpoch, {
        docGuid: poolGuid,
        doc: poolBody,
        seedCoverage: receipt,
      });
      await pool.worker.flush();
    });
    for (let pass = 0; pass < 5; pass += 1) {
      await act(async () => {
        await pool.worker.flush();
      });
    }
    await waitFor(() =>
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull(),
    );
    for (let pass = 0; pass < 3; pass += 1) {
      await act(async () => {
        await pool.worker.flush();
      });
    }
    const sentToPool = pool.firstLane.updates.filter(
      (update) => update.docGuid === poolGuid,
    );
    const poolWithWrites = new Y.Doc();
    onTestFinished(() => poolWithWrites.destroy());
    Y.applyUpdate(poolWithWrites, poolSeedBytes);
    for (const write of sentToPool) Y.applyUpdate(poolWithWrites, write.update);
    const held = rig.registry.heldArtifactBody(rig.epicId, rig.artifactId);
    const shownFragment = (held === null ? pool.handle : rig.sourceHandle).store
      .getState()
      .getArtifactFragment(rig.artifactId);
    const observed = {
      writesToPool: sentToPool.length,
      poolAfterWrites: artifactParagraphTexts(bodyOf(poolWithWrites)),
      held: held !== null,
      shown:
        shownFragment === null ? null : artifactParagraphTexts(shownFragment),
    };
    expect(observed).toEqual({
      writesToPool: 0,
      poolAfterWrites: ["published words", "tk1", "other window"],
      held: false,
      shown: ["published words", "tk1", "other window"],
    });
  });

  async function expectPoolCopyBeforeAck(
    rig: DirtyComputerBodyRig,
    pool: PoolCarrySuccessorRig,
    { doc: poolBody, guid: poolGuid }: Pick<ServedBody, "doc" | "guid">,
    words: readonly string[],
  ): Promise<void> {
    await waitFor(() => expect(pool.firstLane.updates).toHaveLength(1));
    const write = pool.firstLane.updates[0];
    assertTestFixture(write, "expected the write to the pool");
    expect(write.docGuid).toBe(poolGuid);
    Y.applyUpdate(poolBody, write.update);
    expect(
      artifactParagraphTexts(
        poolBody.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      ),
    ).toEqual(words);
    const shown = pool.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(shown, "expected the adopted pool editor");
    expect(artifactParagraphTexts(shown)).toEqual(words);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
  }

  // The computer journals tk1 before disconnecting. The pool has neither tk1
  // nor th1, which the person types while the original editor reconnects.
  it("keeps the body and a word typed while the killed computer reconnects through the pool's takeover, and places that word once when the computer returns", async () => {
    const name = "kill-reconnect-typed";
    const rig = await openDirtyComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-computer-epoch`,
      sourceGuid: `${name}-computer-guid`,
      sourceClientId: 985,
      sourceEdit: "tk1",
    });
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the computer's worker");
    const typed = rig.sourceLane.updates.at(0);
    assertTestFixture(typed, "expected the window's word on the computer");
    const computerBody = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      985,
    );
    onTestFinished(() => computerBody.destroy());
    Y.applyUpdate(computerBody, typed.update);
    await act(async () => {
      deliverArtifactDocAck(
        rig.sourceLane,
        `${name}-computer-epoch`,
        `${name}-computer-guid`,
        encodeDocStateVectorBase64(computerBody),
      );
      await sourceWorker.flush();
    });
    await waitFor(() =>
      expect(rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(
        0,
      ),
    );
    // The kill: the computer's connection drops and the window reconnects.
    const sourceSession = rig.spy.sessions.at(0);
    assertPoolTaskLanes(sourceSession, "expected the computer's lanes");
    await act(async () => {
      sourceSession.status.onConnectionStatus("connecting", null, null, null);
      sourceSession.state.onConnectionStatus("connecting", null, null, null);
      rig.sourceLane.callbacks.onConnectionStatus(
        "connecting",
        null,
        null,
        null,
      );
      await sourceWorker.flush();
    });
    // The person types while the window reconnects.
    const shown = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(shown, "expected the shown body");
    appendArtifactParagraph(shown, "th1");
    await act(async () => {
      await sourceWorker.flush();
    });
    const retained = rig.sourceHandle.retainMountedBody?.(rig.artifactId);
    const retainable = retained !== null && retained !== undefined;
    retained?.release();
    const poolEpoch = `${name}-pool-epoch`;
    const poolGuid = `${name}-pool-guid`;
    const pool = await openPoolCarrySuccessor(rig, poolEpoch);
    const poolBody = paragraphBodyDoc(rig.artifactId, "published words", 986);
    onTestFinished(() => poolBody.destroy());
    await act(async () => {
      deliverArtifactDoc(pool.firstLane, poolEpoch, poolGuid, poolBody);
      await pool.worker.flush();
    });
    expect(retainable).toBe(true);
    await expectPoolCopyBeforeAck(
      rig,
      pool,
      { doc: poolBody, guid: poolGuid },
      ["published words", "tk1", "th1"],
    );
    // The return: the computer folds its journal, so its seed holds tk1.
    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
    const computerSession = rig.spy.sessions.at(2);
    assertPoolTaskLanes(computerSession, "expected the returning computer");
    const returnEpoch = `${name}-return-epoch`;
    const returnGuid = `${name}-return-guid`;
    act(() => {
      computerSession.status.onConnectionStatus("open", null, null, null);
      computerSession.state.onConnectionStatus("open", null, null, null);
      computerSession.status.onSnapshot(statusLaneSnapshot(returnEpoch), true);
      computerSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: returnEpoch,
          title: "Body carry race task",
          artifactId: rig.artifactId,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const current = rig.registry.peek(rig.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(pool.handle);
    });
    const computerHandle = rig.registry.peek(rig.epicId);
    assertTestFixture(computerHandle, "expected the returning computer handle");
    const liveComputerLane = () =>
      computerSession.bodyLanes.find(
        (lane) =>
          lane.artifactId === rig.artifactId &&
          lane.authorityEpoch === returnEpoch &&
          !lane.closed,
      );
    await waitFor(() => expect(liveComputerLane()).toBeDefined());
    const computerLane = liveComputerLane();
    assertTestFixture(computerLane, "expected the returning computer's lane");
    const computerWorker = rig.spy.workers.at(2);
    assertTestFixture(computerWorker, "expected the returning computer worker");
    const returned = paragraphBodyDoc(
      rig.artifactId,
      ["published words", "tk1"],
      987,
    );
    rig.spy.sessionRecords.set(
      `${name}-computer-guid`,
      Y.snapshot(computerBody),
    );
    onTestFinished(() => returned.destroy());
    await act(async () => {
      deliverArtifactDoc(computerLane, returnEpoch, returnGuid, returned);
      await computerWorker.flush();
    });
    await waitFor(() => expect(computerLane.updates).toHaveLength(1));
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    const onComputer = new Y.Doc();
    onTestFinished(() => onComputer.destroy());
    Y.applyUpdate(onComputer, Y.encodeStateAsUpdate(returned));
    for (const write of computerLane.updates)
      Y.applyUpdate(onComputer, write.update);
    // The computer journals the placed word and acknowledges it.
    await act(async () => {
      deliverArtifactDocAck(
        computerLane,
        returnEpoch,
        returnGuid,
        encodeDocStateVectorBase64(onComputer),
      );
      await computerWorker.flush();
    });
    await waitFor(() => {
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull();
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    });
    const shownAtEnd = computerHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(shownAtEnd, "expected the returning computer's body");
    expect(artifactParagraphTexts(shownAtEnd)).toEqual([
      "published words",
      "tk1",
      "th1",
    ]);
    expect(
      artifactParagraphTexts(
        onComputer.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      ),
    ).toEqual(["published words", "tk1", "th1"]);
    expect(pool.firstLane.updates).toHaveLength(1);
  });

  it("places the acknowledged word on the writable pool and follows the returning computer's folded journal", async () => {
    const name = "kill-return-acknowledged";
    const rig = await openDirtyComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-computer-epoch`,
      sourceGuid: `${name}-computer-guid`,
      sourceClientId: 981,
      sourceEdit: "tk1",
    });
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the computer's worker");
    const typed = rig.sourceLane.updates.at(0);
    assertTestFixture(typed, "expected the window's word on the computer");
    // The computer acknowledges tk1.
    const computerBody = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      981,
    );
    onTestFinished(() => computerBody.destroy());
    Y.applyUpdate(computerBody, typed.update);
    await act(async () => {
      deliverArtifactDocAck(
        rig.sourceLane,
        `${name}-computer-epoch`,
        `${name}-computer-guid`,
        encodeDocStateVectorBase64(computerBody),
      );
      await sourceWorker.flush();
    });
    await waitFor(() =>
      expect(rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(
        0,
      ),
    );
    expect(
      rig.sourceHandle.readAcknowledgedBodyCarry?.(rig.artifactId),
    ).toHaveLength(1);

    // The kill: the pool serves the body the computer last published.
    const poolEpoch = `${name}-pool-epoch`;
    const poolGuid = `${name}-pool-guid`;
    const pool = await openPoolCarrySuccessor(rig, poolEpoch);
    const poolBody = paragraphBodyDoc(rig.artifactId, "published words", 982);
    onTestFinished(() => poolBody.destroy());
    await act(async () => {
      deliverArtifactDoc(pool.firstLane, poolEpoch, poolGuid, poolBody);
      await pool.worker.flush();
    });
    await expectPoolCopyBeforeAck(
      rig,
      pool,
      { doc: poolBody, guid: poolGuid },
      ["published words", "tk1"],
    );

    // The return: the computer's seed is its published body with its journal
    // folded in, so it holds tk1.
    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
    const computerSession = rig.spy.sessions.at(2);
    assertPoolTaskLanes(computerSession, "expected the returning computer");
    const returnEpoch = `${name}-return-epoch`;
    const returnGuid = `${name}-return-guid`;
    act(() => {
      computerSession.status.onConnectionStatus("open", null, null, null);
      computerSession.state.onConnectionStatus("open", null, null, null);
      computerSession.status.onSnapshot(statusLaneSnapshot(returnEpoch), true);
      computerSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: returnEpoch,
          title: "Body carry race task",
          artifactId: rig.artifactId,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const current = rig.registry.peek(rig.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(pool.handle);
    });
    const computerHandle = rig.registry.peek(rig.epicId);
    assertTestFixture(computerHandle, "expected the returning computer handle");
    const liveComputerLane = () =>
      computerSession.bodyLanes.find(
        (lane) =>
          lane.artifactId === rig.artifactId &&
          lane.authorityEpoch === returnEpoch &&
          !lane.closed,
      );
    await waitFor(() => expect(liveComputerLane()).toBeDefined());
    const computerLane = liveComputerLane();
    assertTestFixture(computerLane, "expected the returning computer's lane");
    const computerWorker = rig.spy.workers.at(2);
    assertTestFixture(computerWorker, "expected the returning computer worker");
    const returned = paragraphBodyDoc(
      rig.artifactId,
      ["published words", "tk1"],
      983,
    );
    rig.spy.sessionRecords.set(
      `${name}-computer-guid`,
      Y.snapshot(computerBody),
    );
    onTestFinished(() => returned.destroy());
    await act(async () => {
      deliverArtifactDoc(computerLane, returnEpoch, returnGuid, returned);
      await computerWorker.flush();
    });
    await waitFor(() => {
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull();
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(
        rig.registry.bodyProgressForTests(rig.epicId, rig.artifactId),
      ).toBeNull();
    });
    const shown = computerHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(shown, "expected the returning computer's body");
    expect(artifactParagraphTexts(shown)).toEqual(["published words", "tk1"]);
    expect(computerLane.updates).toHaveLength(0);
    expect(
      pool.firstLane.updates.filter((update) => update.docGuid === poolGuid),
    ).toHaveLength(1);
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
  });

  it("holds a clean display through the swap, then follows its successor's first seed at once even when its scoped capture is incomplete", async () => {
    const artifactId = "spec-incomplete-mounted-takeover-capture";
    const threadId = "incomplete-mounted-takeover-thread";
    const successorEpoch = "incomplete-mounted-successor-epoch";
    const rig = await openCleanMountedComputerBodyRig({
      epicId: "epic-incomplete-mounted-takeover-capture",
      tabId: "tab-incomplete-mounted-takeover-capture",
      artifactId,
      sourceEpoch: "incomplete-mounted-source-epoch",
      sourceGuid: "incomplete-mounted-source-guid",
      sourceClientId: 871,
      threadId,
    });
    const pinBodyCarry = rig.sourceHandle.pinBodyCarry;
    assertTestFixture(pinBodyCarry, "expected the source carry pin");
    const pin = vi.spyOn(rig.sourceHandle, "pinBodyCarry");
    pin.mockImplementation((signal, scope) => {
      const scoped = pinBodyCarry(signal, scope);
      if (scope?.artifactId !== artifactId) return scoped;
      return {
        ...scoped,
        manifest: scoped.manifest.then((manifest) => ({
          ...manifest,
          bodyComplete: false,
        })),
      };
    });

    const successor = await openPoolCarrySuccessor(rig, successorEpoch);
    expectHeldThroughSwap(rig);
    const seed = paragraphBodyDoc(artifactId, "published words", 872);
    onTestFinished(() => seed.destroy());
    firstArtifactParagraphText(
      seed.getXmlFragment(artifactBodyFragmentName(artifactId)),
    ).format(0, 9, { threadAnchor: { threadId } });
    deliverArtifactDoc(
      successor.firstLane,
      successorEpoch,
      "first-proof",
      seed,
    );
    await act(async () => {
      await successor.worker.flush();
    });
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(artifactId),
      ).toBe("ready"),
    );
    await expectReleasedAtFirstSeed(rig);
    await waitFor(() => {
      expect(
        rig.registry.bodyProgressForTests(rig.epicId, artifactId),
      ).toBeNull();
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    });
    const shown = successor.handle.store
      .getState()
      .getArtifactFragment(artifactId);
    assertTestFixture(shown, "expected the successor's body");
    expect(firstArtifactParagraphText(shown).toDelta()).toEqual([
      { insert: "published", attributes: { threadAnchor: { threadId } } },
      { insert: " words" },
    ]);
    expect(successor.firstLane.closed).toBe(false);
    expect(successor.firstLane.updates).toHaveLength(0);
  });

  async function replayUnacknowledgedSourceUpdateFromBaseSeed(
    body: PublishedBody,
  ): Promise<void> {
    const PUBLISHED = publishedText(body);
    const ARTIFACT_ID = "spec-inflight-base-seed-held-driver";
    const SOURCE_GUID = "inflight-base-seed-source-guid";
    const SOURCE_EPOCH = "inflight-base-seed-source-epoch";
    const POOL_EPOCH = "inflight-base-seed-pool-epoch";
    const POOL_GUID = "inflight-base-seed-new-pool-guid";
    const SOURCE_CLIENT_ID = 881;
    const W1 = "unacknowledged W1";
    const W2 = "later held W2";
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-inflight-base-seed-held-driver",
      tabId: "tab-inflight-base-seed-held-driver",
      artifactId: ARTIFACT_ID,
      sourceEpoch: SOURCE_EPOCH,
      sourceGuid: SOURCE_GUID,
      sourceClientId: SOURCE_CLIENT_ID,
      sourceEdit: W1,
      sourceBody: body,
    });
    const sourceTarget = rig.sourceHandle.getBodyTarget?.(ARTIFACT_ID);
    assertTestFixture(sourceTarget, "expected the current source body target");
    const sourceBinding = rig.sourceHandle.getBodyWriteBinding?.();
    assertTestFixture(
      sourceBinding,
      "expected the current source body binding",
    );
    const sourceFragmentIdentity = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(
      sourceFragmentIdentity,
      "expected the mounted source fragment",
    );
    expect(sourceTarget.docGuid).toBe(SOURCE_GUID);
    expect(sourceTarget.attachment).not.toBe("");
    expect(rig.sourceLane.updates).toHaveLength(1);
    expect(rig.sourceLane.updates[0]?.docGuid).toBe(SOURCE_GUID);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    // There is deliberately no ACK for W1 on the source lane.

    // Reconnect withdraws the write target while the editor keeps its fragment.
    act(() => {
      rig.sourceLane.callbacks.onConnectionStatus(
        "reconnecting",
        null,
        null,
        "held",
      );
    });
    expect(rig.sourceHandle.getBodyTarget?.(ARTIFACT_ID)).toBeNull();
    expect(
      rig.sourceHandle.store.getState().getArtifactFragment(ARTIFACT_ID),
    ).toBe(sourceFragmentIdentity);

    const successor = await openPoolCarrySuccessor(rig, POOL_EPOCH);
    assertHeldBodyAtTakeover(rig);
    expectCurrentTakeoverOwner(rig);
    expect(
      rig.registry.heldArtifactBody(rig.epicId, ARTIFACT_ID),
    ).toMatchObject({ source: rig.sourceHandle, artifactId: ARTIFACT_ID });
    expect(rig.sourceHandle.getBodyWriteBinding?.()).toBe(sourceBinding);
    expect(
      rig.sourceHandle.store.getState().getArtifactFragment(ARTIFACT_ID),
    ).toBe(sourceFragmentIdentity);

    // The operator types on the held display after takeover and before the
    // pool offers its body. W1 and W2 must remain owed through that gap.
    const sourceFragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(sourceFragment, "expected the held source body");
    const sourceDoc = sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected the held source Y.Doc");
    const beforeW2 = Y.encodeStateVector(sourceDoc);
    appendArtifactParagraph(sourceFragment, W2);
    const w2Update = Y.encodeStateAsUpdate(sourceDoc, beforeW2);
    expect(w2Update.byteLength).toBeGreaterThan(0);
    const poolWritesBeforeW2 = successor.firstLane.updates.length;
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the original source worker");
    await act(async () => {
      await sourceWorker.flush();
    });
    expectCurrentTakeoverOwner(rig);
    expect(artifactParagraphTexts(sourceFragment)).toEqual([PUBLISHED, W1, W2]);

    // This is byte-for-byte the original published base from the same source
    // client ID. Its comparable receipt covers that base only, not W1.
    const sourceBase = publishedBodyDoc(ARTIFACT_ID, SOURCE_CLIENT_ID, body);
    onTestFinished(() => sourceBase.destroy());
    const sourceBaseBytes = Y.encodeStateAsUpdate(sourceBase);
    expect(sourceBase.clientID).toBe(SOURCE_CLIENT_ID);
    expect(
      artifactParagraphTexts(
        sourceBase.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ),
    ).toEqual([PUBLISHED]);
    const baseCoverage = snapshotCoverage(SOURCE_GUID, sourceBase);
    expect(POOL_GUID).not.toBe(SOURCE_GUID);
    deliverArtifactDocWithCoverage(successor.firstLane, POOL_EPOCH, {
      docGuid: POOL_GUID,
      doc: sourceBase,
      seedCoverage: baseCoverage,
    });
    await act(async () => {
      await successor.worker.flush();
    });
    if (body === "undeclared") {
      await expectUnreadableHold(
        rig,
        ARTIFACT_ID,
        successor,
        poolWritesBeforeW2,
      );
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
        rig.sourceHandle,
      );
      expect(
        rig.registry.heldArtifactBody(rig.epicId, ARTIFACT_ID),
      ).toMatchObject({ source: rig.sourceHandle, artifactId: ARTIFACT_ID });
      expect(artifactParagraphTexts(sourceFragment)).toEqual([
        PUBLISHED,
        W1,
        W2,
      ]);
      return;
    }
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(ARTIFACT_ID),
      ).toBe("ready"),
    );

    await waitFor(() => {
      expect(successor.firstLane.updates.length).toBeGreaterThan(
        poolWritesBeforeW2,
      );
    });

    const poolWrites = successor.firstLane.updates.filter(
      (update) => update.docGuid === POOL_GUID,
    );
    expect(poolWrites.length).toBeGreaterThan(0);
    const reconstructedPool = new Y.Doc();
    Y.applyUpdate(reconstructedPool, sourceBaseBytes);
    for (const write of poolWrites) {
      Y.applyUpdate(reconstructedPool, write.update);
    }
    onTestFinished(() => reconstructedPool.destroy());
    const poolParagraphs = artifactParagraphTexts(
      reconstructedPool.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
    );
    expect(poolParagraphs).toEqual([PUBLISHED, W1, W2]);
    expect(poolParagraphs.filter((text) => text === W1)).toHaveLength(1);
    expect(poolParagraphs.filter((text) => text === W2)).toHaveLength(1);
    if (body === "reference") {
      expectHostReference(
        reconstructedPool.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      );
      const successorBody = successor.handle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(successorBody, "expected the successor body");
      expectHostReference(successorBody);
    }
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(rig.registry.heldArtifactBody(rig.epicId, ARTIFACT_ID)).toBeNull();
    expectCurrentTakeoverOwner(rig);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);

    // A base-only ACK cannot retire the W1/W2 source custody.
    await act(async () => {
      deliverArtifactDocAck(
        successor.firstLane,
        POOL_EPOCH,
        POOL_GUID,
        encodeDocStateVectorBase64(sourceBase),
      );
      await successor.worker.flush();
    });
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expectCurrentTakeoverOwner(rig);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);

    // Only the exact pool ACK that contains both ordered edits retires the hold.
    await act(async () => {
      deliverArtifactDocAck(
        successor.firstLane,
        POOL_EPOCH,
        POOL_GUID,
        encodeDocStateVectorBase64(reconstructedPool),
      );
      await successor.worker.flush();
    });
    await waitFor(() => {
      expect(rig.registry.heldArtifactBody(rig.epicId, ARTIFACT_ID)).toBeNull();
      expect(rig.registry.bodyCarrySources(rig.epicId)).not.toContain(
        rig.sourceHandle,
      );
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(
        rig.registry.bodyProgressForTests(rig.epicId, ARTIFACT_ID),
      ).toBeNull();
    });
  }

  it("replays an unacknowledged source update and a later held edit from its base seed", async () => {
    await replayUnacknowledgedSourceUpdateFromBaseSeed("plain");
  });

  it("replays an unacknowledged source update and a later held edit beside a host reference", async () => {
    await replayUnacknowledgedSourceUpdateFromBaseSeed("reference");
  });

  it("holds an unacknowledged source update and a later held edit as unreadable beside content no contract declares", async () => {
    await replayUnacknowledgedSourceUpdateFromBaseSeed("undeclared");
  });

  function ensureMountedEditorHandoff(
    source: OpenEpicStoreHandle,
    artifactId: string,
    fragment: Y.XmlFragment | null,
  ): void {
    assertTestFixture(fragment, "expected the mounted display");
    const doc = fragment.doc;
    const awareness = source.store
      .getState()
      .getArtifactBodyAwareness(artifactId);
    assertTestFixture(doc, "expected the mounted display document");
    assertTestFixture(awareness, "expected the mounted display awareness");
    const handoffs = source.readBodyEditorHandoffs?.(artifactId);
    assertTestFixture(handoffs, "expected the editor handoff reader");
    if (
      handoffs.some((editor) =>
        editor.ownsBinding({ doc, fragment, awareness }),
      )
    )
      return;
    const handoff = registerRecordingBodyEditorHandoff(
      source,
      artifactId,
      () => true,
    );
    onTestFinished(() => handoff.unregister());
  }

  async function carrySourceAckedRendererEdit({
    mounted,
    comparable,
    shape,
    body,
  }: {
    readonly mounted: boolean;
    readonly comparable: boolean;
    readonly shape: string;
    readonly body: PublishedBody;
  }): Promise<void> {
    const PUBLISHED = publishedText(body);
    const ARTIFACT_ID = "spec-source-acked-cut-pool-base";
    const SOURCE_GUID = "source-acked-cut-source-guid";
    const SOURCE_EPOCH = "source-acked-cut-source-epoch";
    const POOL_EPOCH = "source-acked-cut-pool-epoch";
    const POOL_GUID = "source-acked-cut-pool-guid";
    const SOURCE_CLIENT_ID = 883;
    const W1 = "source-acked W1";
    const W2 = "source-acked W2";
    const twoEdits = ["before-chain", "prefix", "terminal"].includes(shape);
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-source-acked-cut-pool-base",
      tabId: "tab-source-acked-cut-pool-base",
      artifactId: ARTIFACT_ID,
      sourceEpoch: SOURCE_EPOCH,
      sourceGuid: SOURCE_GUID,
      sourceClientId: SOURCE_CLIENT_ID,
      sourceEdit: W1,
      mountedSourceHold: mounted,
      sourceBody: body,
    });
    const sourceTarget = rig.sourceHandle.getBodyTarget?.(ARTIFACT_ID);
    assertTestFixture(sourceTarget, "expected the current source body target");
    const sourceBinding = rig.sourceHandle.getBodyWriteBinding?.();
    assertTestFixture(
      sourceBinding,
      "expected the current source body binding",
    );
    const sourceFragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(sourceFragment, "expected the mounted source fragment");
    const sourceDoc = sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected the source body document");
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the original source worker");
    const sourceWrite = rig.sourceLane.updates.at(0);
    assertTestFixture(sourceWrite, "expected the actual source body update");
    expect(sourceWrite.docGuid).toBe(SOURCE_GUID);
    expect(rig.sourceLane.updates).toHaveLength(1);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(artifactParagraphTexts(sourceFragment)).toEqual([PUBLISHED, W1]);

    const readOwedCuts = rig.sourceHandle.readOwedBodyCuts;
    assertTestFixture(readOwedCuts, "expected the renderer cut reader");
    expect(readOwedCuts.call(rig.sourceHandle, ARTIFACT_ID)).toHaveLength(1);

    const sourceBase = publishedBodyDoc(ARTIFACT_ID, SOURCE_CLIENT_ID, body);
    onTestFinished(() => sourceBase.destroy());
    expect(sourceBase.clientID).toBe(SOURCE_CLIENT_ID);
    expect(
      artifactParagraphTexts(
        sourceBase.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ),
    ).toEqual([PUBLISHED]);
    const sourceAuthority = new Y.Doc();
    Y.applyUpdate(sourceAuthority, Y.encodeStateAsUpdate(sourceBase));
    Y.applyUpdate(sourceAuthority, sourceWrite.update);
    onTestFinished(() => sourceAuthority.destroy());
    expect(
      artifactParagraphTexts(
        sourceAuthority.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ),
    ).toEqual([PUBLISHED, W1]);

    await act(async () => {
      deliverArtifactDocAck(
        rig.sourceLane,
        SOURCE_EPOCH,
        SOURCE_GUID,
        encodeDocStateVectorBase64(sourceAuthority),
      );
      await sourceWorker.flush();
    });
    await waitFor(() =>
      expect(readOwedCuts.call(rig.sourceHandle, ARTIFACT_ID)).toHaveLength(0),
    );
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    expect(rig.sourceHandle.getBodyTarget?.(ARTIFACT_ID)).toEqual(sourceTarget);
    expect(rig.sourceHandle.getBodyWriteBinding?.()).toBe(sourceBinding);

    const acknowledged = new Y.Doc();
    Y.applyUpdate(acknowledged, Y.encodeStateAsUpdate(sourceAuthority));
    onTestFinished(() => acknowledged.destroy());
    if (twoEdits)
      await acknowledgeEditAfterReattach({
        rig,
        sourceWorker,
        acknowledged,
        epoch: SOURCE_EPOCH,
        guid: SOURCE_GUID,
        previousAttachment: sourceTarget.attachment,
        edit: W2,
      });

    const displayAtTakeover = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    if (mounted)
      ensureMountedEditorHandoff(
        rig.sourceHandle,
        ARTIFACT_ID,
        displayAtTakeover,
      );
    if (!mounted) rig.releaseSourceBody?.();
    const successor = await openPoolCarrySuccessor(rig, POOL_EPOCH);
    expect(rig.sourceLane.closed).toBe(true);
    expectSourceBodyAtTakeover(rig, mounted, displayAtTakeover);
    expectCurrentTakeoverOwner(rig);
    expect(rig.sourceHandle.getBodyWriteBinding?.()).toBe(sourceBinding);

    recordSeededEdits(rig, shape, SOURCE_GUID, {
      prefix: sourceAuthority,
      terminal: acknowledged,
    });
    const writesBeforeSeed = successor.firstLane.updates.length;
    const poolBase = seedAcknowledgedCarrySuccessor({
      rig,
      successor,
      shape,
      epoch: POOL_EPOCH,
      guid: POOL_GUID,
      sourceGuid: SOURCE_GUID,
      sourceClientId: SOURCE_CLIENT_ID,
      comparable,
      firstEdit: W1,
      secondEdit: W2,
      body,
    });
    const poolBody = poolBase.getXmlFragment(
      artifactBodyFragmentName(ARTIFACT_ID),
    );
    await act(async () => {
      await successor.worker.flush();
    });
    if (body === "undeclared") {
      await expectUnreadableHold(rig, ARTIFACT_ID, successor, writesBeforeSeed);
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
        rig.sourceHandle,
      );
      return;
    }
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(ARTIFACT_ID),
      ).toBe("ready"),
    );

    if (shape === "terminal") {
      await waitFor(() => {
        expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
        expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      });
      expect(successor.firstLane.updates).toHaveLength(0);
      expect(artifactParagraphTexts(poolBody)).toEqual([PUBLISHED, W1, W2]);
      if (body === "reference") expectHostReference(poolBody);
      return;
    }

    const expected = twoEdits ? [PUBLISHED, W1, W2] : [PUBLISHED, W1];
    if (shape === "same-generation") {
      await checkConcurrentPoolReplacement(
        rig,
        successor,
        { doc: poolBase, epoch: POOL_EPOCH, guid: POOL_GUID },
        W1,
      );
    } else {
      await expectPoolCopyBeforeAck(
        rig,
        successor,
        { doc: poolBase, guid: POOL_GUID },
        expected,
      );
    }
    expect(artifactParagraphTexts(poolBody)).toEqual(expected);
    const successorBody = successor.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(successorBody, "expected the successor body");
    expect(artifactParagraphTexts(successorBody)).toEqual(expected);
    if (body === "reference") {
      expectHostReference(poolBody);
      expectHostReference(successorBody);
    }
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    await act(async () => {
      deliverArtifactDocAck(
        successor.firstLane,
        POOL_EPOCH,
        POOL_GUID,
        encodeDocStateVectorBase64(poolBase),
      );
      await successor.worker.flush();
    });
    await waitFor(() => {
      expect(rig.registry.bodyCarrySources(rig.epicId)).not.toContain(
        rig.sourceHandle,
      );
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    });
    expect(successor.firstLane.updates).toHaveLength(1);
  }

  it.each([
    { mounted: false, comparable: false, shape: "terminal" },
    { mounted: true, comparable: false, shape: "terminal" },
  ])(
    "settles a source-ACKed renderer edit the original pool base seed holds, sending nothing (mounted: $mounted, comparable receipt: $comparable, $shape)",
    async (row) => {
      await carrySourceAckedRendererEdit({ ...row, body: "plain" });
    },
  );

  it.each([
    { mounted: true, comparable: true, shape: "one" },
    { mounted: true, comparable: false, shape: "one" },
    { mounted: false, comparable: false, shape: "same-generation" },
    { mounted: false, comparable: false, shape: "before-chain" },
    { mounted: false, comparable: false, shape: "prefix" },
    { mounted: true, comparable: false, shape: "prefix" },
  ])(
    "places the missing acknowledged edits on the writable pool (mounted: $mounted, comparable receipt: $comparable, $shape)",
    async (row) => {
      await carrySourceAckedRendererEdit({ ...row, body: "plain" });
    },
  );

  it.each([
    { mounted: true, comparable: true, shape: "one" },
    { mounted: true, comparable: false, shape: "one" },
    { mounted: false, comparable: false, shape: "before-chain" },
  ])(
    "places the missing acknowledged edits beside the pool host reference (mounted: $mounted, comparable receipt: $comparable, $shape)",
    async (row) => {
      await carrySourceAckedRendererEdit({ ...row, body: "reference" });
    },
  );

  // The before-chain row ends earlier, at its same-host move: see the next
  // test.
  it.each([
    { mounted: true, comparable: true, shape: "one" },
    { mounted: true, comparable: false, shape: "one" },
  ])(
    "holds a source-ACKed renderer edit as unreadable beside content no contract declares (mounted: $mounted, comparable receipt: $comparable, $shape)",
    async (row) => {
      await carrySourceAckedRendererEdit({ ...row, body: "undeclared" });
    },
  );

  /**
   * The acknowledged shape's before-chain row up to its same-host move. The
   * computer acknowledges the edit W1, then serves the moved body to the same
   * window. `addToMoved` changes the moved body's seed before it is sent.
   */
  async function moveAcknowledgedBodyOnSameComputer({
    name,
    sourceClientId,
    sourceBody,
    addToMoved,
  }: {
    readonly name: string;
    readonly sourceClientId: number;
    readonly sourceBody: PublishedBody;
    readonly addToMoved: (body: Y.XmlFragment) => void;
  }) {
    const artifactId = `spec-${name}`;
    const epoch = `${name}-epoch`;
    const guid = `${name}-guid`;
    const rig = await openDirtyComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId,
      sourceEpoch: epoch,
      sourceGuid: guid,
      sourceClientId,
      sourceEdit: `${name} W1`,
      mountedSourceHold: false,
      sourceBody,
    });
    const sourceTarget = rig.sourceHandle.getBodyTarget?.(artifactId);
    assertTestFixture(sourceTarget, "expected the current source body target");
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the original source worker");
    const sourceWrite = rig.sourceLane.updates.at(0);
    assertTestFixture(sourceWrite, "expected the actual source body update");
    const sourceSession = rig.spy.sessions[0];
    assertTestFixture(sourceSession, "expected source body lanes");

    const authority = publishedBodyDoc(artifactId, sourceClientId, sourceBody);
    onTestFinished(() => authority.destroy());
    Y.applyUpdate(authority, sourceWrite.update);
    await act(async () => {
      deliverArtifactDocAck(
        rig.sourceLane,
        epoch,
        guid,
        encodeDocStateVectorBase64(authority),
      );
      await sourceWorker.flush();
    });
    await waitFor(() =>
      expect(rig.sourceHandle.readOwedBodyCuts?.(artifactId)).toHaveLength(0),
    );
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    const archivedCuts = () =>
      (rig.sourceHandle.readAcknowledgedBodyCarry?.(artifactId) ?? []).map(
        (carry) => carry.cutId,
      );
    const archived = archivedCuts();
    expect(archived).toHaveLength(1);

    reportBodyMoved(rig.sourceLane, epoch);
    await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(2));
    const renewed = sourceSession.bodyLanes[1];
    assertTestFixture(renewed, "expected the reattached source lane");
    const moved = new Y.Doc();
    Y.applyUpdate(moved, Y.encodeStateAsUpdate(authority));
    onTestFinished(() => moved.destroy());
    const movedBody = moved.getXmlFragment(
      artifactBodyFragmentName(artifactId),
    );
    addToMoved(movedBody);
    deliverArtifactDoc(renewed, epoch, guid, moved);
    await act(async () => {
      await sourceWorker.flush();
    });

    await expectUnreadableHold(
      rig,
      artifactId,
      { firstLane: renewed, worker: sourceWorker },
      0,
    );
    expect(rig.sourceHandle.getBodyTarget?.(artifactId)).toBeNull();
    expect(archivedCuts()).toEqual(archived);
    expect(rig.registry.heldArtifactBody(rig.epicId, artifactId)).toBeNull();

    /** Sends the computer's next change to the moved body. */
    const changeMoved = async (change: (body: Y.XmlFragment) => void) => {
      const before = Y.encodeStateVector(moved);
      change(movedBody);
      await act(async () => {
        deliverArtifactDocUpdate(
          renewed,
          epoch,
          guid,
          Y.encodeStateAsUpdate(moved, before),
        );
        await sourceWorker.flush();
      });
    };
    return {
      rig,
      artifactId,
      sourceTarget,
      sourceWorker,
      renewed,
      archived,
      archivedCuts,
      changeMoved,
    };
  }

  async function expectMovedBodyInstalled(moved: {
    readonly rig: DirtyComputerBodyRig;
    readonly artifactId: string;
    readonly sourceTarget: BodyTarget;
    readonly renewed: CapturedPoolBodyLane;
  }): Promise<void> {
    await waitFor(() => {
      expect(
        moved.rig.registry.bodyProgressForTests(
          moved.rig.epicId,
          moved.artifactId,
        ),
      ).toBeNull();
      expect(moved.rig.registry.hasUnsyncedEdits(moved.rig.epicId)).toBe(false);
      expect(moved.rig.registry.unsyncableWork()).toEqual([]);
      const resumed = moved.rig.sourceHandle.getBodyTarget?.(moved.artifactId);
      assertTestFixture(resumed, "expected a usable moved body");
      expect(resumed.attachment).not.toBe(moved.sourceTarget.attachment);
    });
    expect(moved.renewed.updates).toHaveLength(0);
    const shown = moved.rig.sourceHandle.store
      .getState()
      .getArtifactFragment(moved.artifactId);
    assertTestFixture(shown, "expected the installed moved body");
    expect(shown.toJSON()).toContain(" W1");
    expect(shown.toJSON()).not.toContain("widget");
  }

  // The before-chain row with a node no contract declares in the body from
  // the start. After the computer acknowledges W1, the body moves on the same
  // computer and the moved body's seed still holds the node, so its install
  // is refused. The acknowledged edit was made in this very document and is in
  // it, so nothing has to be read from the archive once the node is gone.
  it("installs a same-host move's body once the computer removed the content no contract declares", async () => {
    const moved = await moveAcknowledgedBodyOnSameComputer({
      name: "same-host-move-unreadable",
      sourceClientId: 921,
      sourceBody: "undeclared",
      addToMoved: () => undefined,
    });

    await moved.changeMoved((body) => {
      const paragraph = body.get(0);
      if (!(paragraph instanceof Y.XmlElement))
        throw new Error("expected the paragraph holding the node");
      paragraph.delete(1, 1);
    });
    await expectMovedBodyInstalled(moved);
  });

  it("reads a same-host move's refused body again when a later seed no longer holds the undeclared content, and installs it", async () => {
    const moved = await moveAcknowledgedBodyOnSameComputer({
      name: "same-host-move-recovery",
      sourceClientId: 923,
      sourceBody: "plain",
      // The computer that serves the moved body adds a paragraph holding a
      // node no contract declares. The archive does not hold it.
      addToMoved: (body) => {
        const widget = new Y.XmlElement("hostWidget");
        widget.setAttribute("id", "widget-1");
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText("See "), widget]);
        body.insert(body.length, [paragraph]);
      },
    });

    await moved.changeMoved((body) => {
      body.delete(body.length - 1, 1);
    });
    await expectMovedBodyInstalled(moved);
  });

  it("publishes a held prepare only on the replacement body lane", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-prepare-reset-race",
      tabId: "tab-carry-prepare-reset-race",
      artifactId: "spec-carry-prepare-reset-race",
      sourceEpoch: "carry-prepare-source-epoch",
      sourceGuid: "carry-prepare-source-guid",
      sourceClientId: 831,
    });
    const prepareReplyGatePromise = gateNextRuntimeWorkerBodyCarryAdmission(
      rig.spy,
      "reply",
      "prepare",
      undefined,
    );
    const successor = await openPoolCarrySuccessor(
      rig,
      "carry-prepare-successor-epoch",
    );
    expect(rig.sourceLane.closed).toBe(true);
    assertHeldBodyAtTakeover(rig);
    const staleGuid = "carry-prepare-stale-guid";
    const staleSeed = paragraphBodyDoc(rig.artifactId, "published words", 832);
    onTestFinished(() => staleSeed.destroy());
    deliverArtifactDoc(
      successor.firstLane,
      "carry-prepare-successor-epoch",
      staleGuid,
      staleSeed,
    );
    await successor.worker.flush();
    const prepareReplyGate = await prepareReplyGatePromise;
    const stalePrepare = await prepareReplyGate.waitUntilHeld(0);
    expect(stalePrepare.docGuid).toBe(staleGuid);
    expect(stalePrepare.update).not.toBeNull();
    expect(successor.firstLane.updates).toHaveLength(0);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(
      rig.registry
        .getUnsyncedEdits()
        .filter((row) => row.epicId === rig.epicId),
    ).toHaveLength(1);

    reportBodyMoved(successor.firstLane, "carry-prepare-successor-epoch");
    await waitFor(() => expect(successor.session.bodyLanes).toHaveLength(2));
    const currentGuid = "carry-prepare-current-guid";
    const currentSeed = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      833,
    );
    onTestFinished(() => currentSeed.destroy());
    const previousSessionCount = rig.spy.sessions.length;
    const reopenedLane = successor.session.bodyLanes.at(1);
    assertTestFixture(reopenedLane, "expected the reopened successor lane");
    deliverArtifactDoc(
      reopenedLane,
      "carry-prepare-successor-epoch",
      currentGuid,
      currentSeed,
    );
    await successor.worker.flush();

    const freshTask = await openFreshCarrySuccessorTask(rig, {
      outgoingHandle: successor.handle,
      previousSessionCount,
      authorityEpoch: "carry-prepare-replacement-epoch",
      title: "Body carry race successor",
    });
    const currentLane = freshTask.firstLane;
    deliverArtifactDoc(
      currentLane,
      "carry-prepare-replacement-epoch",
      currentGuid,
      currentSeed,
    );
    await freshTask.worker.flush();
    await waitFor(() =>
      expect(
        freshTask.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );
    expect(
      freshTask.handle.store.getState().artifactRooms.docGuidByArtifactId?.[
        rig.artifactId
      ],
    ).toBe(currentGuid);

    expect(successor.session.bodyLanes.flatMap((lane) => lane.updates)).toEqual(
      [],
    );

    prepareReplyGate.release(0);
    await waitFor(() => expect(currentLane.updates).toHaveLength(1));
    const currentUpdate = currentLane.updates.at(0);
    assertTestFixture(currentUpdate, "expected the current attachment carry");
    expect(currentUpdate.docGuid).toBe(currentGuid);
    expect(successor.firstLane.updates).toHaveLength(0);
    expect(freshTask.session.bodyLanes.flatMap((lane) => lane.updates)).toEqual(
      [currentUpdate],
    );
    Y.applyUpdate(currentSeed, currentUpdate.update);
    const currentHostBody = currentSeed.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    expect(artifactParagraphTexts(currentHostBody)).toEqual([
      "published words",
      "outage word",
    ]);
    const currentFragment = freshTask.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(currentFragment, "expected the current renderer body");
    expect(artifactParagraphTexts(currentFragment)).toEqual(
      artifactParagraphTexts(currentHostBody),
    );
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(
      rig.registry
        .getUnsyncedEdits()
        .filter((row) => row.epicId === rig.epicId),
    ).toHaveLength(1);

    const staleAckDoc = new Y.Doc();
    onTestFinished(() => staleAckDoc.destroy());
    Y.applyUpdate(staleAckDoc, Y.encodeStateAsUpdate(staleSeed));
    assertTestFixture(
      stalePrepare.update,
      "expected the stale prepared update",
    );
    Y.applyUpdate(staleAckDoc, stalePrepare.update);
    deliverArtifactDocAck(
      successor.firstLane,
      "carry-prepare-successor-epoch",
      staleGuid,
      encodeDocStateVectorBase64(staleAckDoc),
    );
    await successor.worker.flush();
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
    const currentStateVector = encodeDocStateVectorBase64(currentSeed);
    await act(async () => {
      deliverArtifactDocAck(
        currentLane,
        "carry-prepare-replacement-epoch",
        currentGuid,
        currentStateVector,
      );
      await freshTask.worker.flush();
    });
    await waitFor(() => {
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    });
    expect(successor.session.bodyLanes.flatMap((lane) => lane.updates)).toEqual(
      [],
    );
  });

  it("drives a held same-GUID commit once after reset and waits for its current ACK", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-commit-reset-race",
      tabId: "tab-carry-commit-reset-race",
      artifactId: "spec-carry-commit-reset-race",
      sourceEpoch: "carry-commit-source-epoch",
      sourceGuid: "carry-commit-source-guid",
      sourceClientId: 841,
    });
    const commitRequestGatePromise = gateNextRuntimeWorkerBodyCarryAdmission(
      rig.spy,
      "request",
      "commit",
      undefined,
    );
    const successor = await openPoolCarrySuccessor(
      rig,
      "carry-commit-successor-epoch",
    );
    expect(rig.sourceLane.closed).toBe(true);
    assertHeldBodyAtTakeover(rig);
    const currentGuid = "carry-commit-same-guid";
    const firstSeed = paragraphBodyDoc(rig.artifactId, "published words", 842);
    onTestFinished(() => firstSeed.destroy());
    deliverArtifactDoc(
      successor.firstLane,
      "carry-commit-successor-epoch",
      currentGuid,
      firstSeed,
    );
    await successor.worker.flush();
    const commitRequestGate = await commitRequestGatePromise;
    const heldCommit = await commitRequestGate.waitUntilHeld(0);
    expect(heldCommit.docGuid).toBe(currentGuid);
    assertTestFixture(heldCommit.update, "expected the staged carry update");
    await waitFor(() => {
      const liveFragment = successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(liveFragment, "expected the live successor body");
      expect(artifactParagraphTexts(liveFragment)).toEqual([
        "published words",
        "outage word",
      ]);
    });
    const initialGeneration =
      successor.handle.store.getState().artifactRooms
        .bodyGenerationByArtifactId?.[rig.artifactId];
    assertTestFixture(
      initialGeneration,
      "expected the initial body generation",
    );
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).toBeNull();
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(
      rig.registry
        .getUnsyncedEdits()
        .filter((row) => row.epicId === rig.epicId),
    ).toHaveLength(1);
    expect(successor.firstLane.updates).toHaveLength(0);

    reportBodyMoved(successor.firstLane, "carry-commit-successor-epoch");
    await waitFor(() => expect(successor.session.bodyLanes).toHaveLength(2));
    const resetLane = successor.session.bodyLanes.at(1);
    assertTestFixture(resetLane, "expected the same-GUID reset lane");
    const resetSeed = new Y.Doc();
    Y.applyUpdate(resetSeed, Y.encodeStateAsUpdate(firstSeed));
    onTestFinished(() => resetSeed.destroy());
    expect(encodeDocStateVectorBase64(resetSeed)).toBe(
      encodeDocStateVectorBase64(firstSeed),
    );
    deliverArtifactDoc(
      resetLane,
      "carry-commit-successor-epoch",
      currentGuid,
      resetSeed,
    );
    await successor.worker.flush();
    await waitFor(() => {
      const state = successor.handle.store.getState();
      expect(state.artifactRooms.docGuidByArtifactId?.[rig.artifactId]).toBe(
        currentGuid,
      );
      expect(
        state.artifactRooms.bodyGenerationByArtifactId?.[rig.artifactId],
      ).toBeGreaterThan(initialGeneration);
      expect(state.getArtifactBodyAvailability(rig.artifactId)).toBe("ready");
    });
    expect(successor.firstLane.updates).toHaveLength(0);
    await waitFor(() => expect(resetLane.updates).toHaveLength(1));
    const currentUpdate = resetLane.updates.at(0);
    assertTestFixture(currentUpdate, "expected the current-generation send");
    expect(currentUpdate.docGuid).toBe(currentGuid);
    expect(
      successor.session.bodyLanes.flatMap((lane) => lane.updates),
    ).toHaveLength(1);
    Y.applyUpdate(resetSeed, currentUpdate.update);
    const currentHostBody = resetSeed.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    expect(artifactParagraphTexts(currentHostBody)).toEqual([
      "published words",
      "outage word",
    ]);
    expect(currentHostBody.toJSON().match(/outage word/g)).toHaveLength(1);
    const currentFragment = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(currentFragment, "expected the reset renderer body");
    expect(artifactParagraphTexts(currentFragment)).toEqual(
      artifactParagraphTexts(currentHostBody),
    );
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);

    commitRequestGate.release(0);
    await successor.worker.flush();
    expect(resetLane.updates).toHaveLength(1);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);

    const currentStateVector = encodeDocStateVectorBase64(resetSeed);
    await act(async () => {
      deliverArtifactDocAck(
        resetLane,
        "carry-commit-successor-epoch",
        currentGuid,
        currentStateVector,
      );
      await successor.worker.flush();
    });
    await waitFor(() => {
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    });
    expect
      .soft(Array.from(currentUpdate.update))
      .toEqual(Array.from(heldCommit.update));
  });

  it("discard before replay admission fences the prepared attempt across late replies and same-GUID reseed", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-discard-before-commit",
      tabId: "tab-carry-discard-before-commit",
      artifactId: "spec-carry-discard-before-commit",
      sourceEpoch: "carry-discard-source-epoch",
      sourceGuid: "carry-discard-source-guid",
      sourceClientId: 861,
    });
    const targetEpoch = "carry-discard-target-epoch";
    const targetGuid = "carry-discard-same-guid";
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, [
        { point: "reply", admission: "prepare", docGuidFilter: targetGuid },
        { point: "request", admission: "cancel", docGuidFilter: targetGuid },
      ]);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const releaseSuccessorBody = successor.handle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    onTestFinished(releaseSuccessorBody);
    const firstSeed = paragraphBodyDoc(rig.artifactId, "published words", 862);
    onTestFinished(() => firstSeed.destroy());
    deliverArtifactDoc(successor.firstLane, targetEpoch, targetGuid, firstSeed);
    await successor.worker.flush();
    const admissionGate = await admissionGatePromise;
    const prepared = await admissionGate.waitUntilHeld(0);
    expect(prepared.admission).toBe("prepare");
    expect(prepared.docGuid).toBe(targetGuid);
    expect(prepared.binding).toEqual(expect.any(String));
    expect(prepared.attemptId).toEqual(expect.any(String));
    expect(prepared.target).toMatchObject({ docGuid: targetGuid });
    expect(prepared.update).not.toBeNull();
    expect(successor.firstLane.updates).toHaveLength(0);

    rig.registry.drainUnsyncedEdits(rig.epicId);
    await successor.worker.flush();
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    admissionGate.release(0);
    const staleCancel = await admissionGate.waitUntilHeld(1);
    expect(staleCancel.admission).toBe("cancel");
    expect(staleCancel.attemptId).toBe(prepared.attemptId);
    expect(staleCancel.binding).toBe(prepared.binding);
    expect(staleCancel.target).toEqual(prepared.target);
    admissionGate.release(1);
    await successor.worker.flush();

    // Discard rotates the write binding while the existing demand keeps its lane.
    expect(successor.session.bodyLanes).toEqual([successor.firstLane]);
    const resetLane = successor.firstLane;
    const resetSeed = new Y.Doc();
    Y.applyUpdate(resetSeed, Y.encodeStateAsUpdate(firstSeed));
    onTestFinished(() => resetSeed.destroy());
    deliverArtifactDoc(resetLane, targetEpoch, targetGuid, resetSeed);
    await successor.worker.flush();
    await waitFor(() => {
      const reseededTarget = successor.handle.getBodyTarget?.(rig.artifactId);
      expect(reseededTarget).toMatchObject({ docGuid: targetGuid });
      expect(reseededTarget).not.toEqual(prepared.target);
    });
    expect(successor.handle.getBodyWriteBinding?.()).not.toBe(prepared.binding);
    expect(successor.session.bodyLanes).toEqual([resetLane]);
    const resetFragment = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(resetFragment, "expected the reseeded body");
    appendArtifactParagraph(resetFragment, "fresh after discard");
    await successor.worker.flush();
    await waitFor(() => expect(resetLane.updates).toHaveLength(1));
    const freshUpdate = resetLane.updates.at(0);
    assertTestFixture(freshUpdate, "expected the post-discard body write");
    expect(freshUpdate.docGuid).toBe(targetGuid);
    expect(resetLane.updates).toHaveLength(1);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    Y.applyUpdate(resetSeed, freshUpdate.update);
    const resetBody = resetSeed.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    expect(artifactParagraphTexts(resetBody)).toEqual([
      "published words",
      "fresh after discard",
    ]);
    expect(resetBody.toJSON().match(/fresh after discard/g)).toHaveLength(1);

    await act(async () => {
      deliverArtifactDocAck(
        resetLane,
        targetEpoch,
        targetGuid,
        encodeDocStateVectorBase64(resetSeed),
      );
      await successor.worker.flush();
    });
    await waitFor(() =>
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false),
    );
  });

  it("discard after replay admission leaves the authorized host write intact", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-discard-after-commit",
      tabId: "tab-carry-discard-after-commit",
      artifactId: "spec-carry-discard-after-commit",
      sourceEpoch: "carry-discard-after-source-epoch",
      sourceGuid: "carry-discard-after-source-guid",
      sourceClientId: 871,
    });
    const targetEpoch = "carry-discard-after-target-epoch";
    const targetGuid = "carry-discard-after-guid";
    const commitRequestGatePromise = gateNextRuntimeWorkerBodyCarryAdmission(
      rig.spy,
      "request",
      "commit",
      targetGuid,
    );
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const seed = paragraphBodyDoc(rig.artifactId, "published words", 872);
    onTestFinished(() => seed.destroy());
    deliverArtifactDoc(successor.firstLane, targetEpoch, targetGuid, seed);
    await successor.worker.flush();
    const commitRequestGate = await commitRequestGatePromise;
    const admitted = await commitRequestGate.waitUntilHeld(0);
    expect(admitted.admission).toBe("commit");
    expect(admitted.docGuid).toBe(targetGuid);
    expect(admitted.binding).toEqual(expect.any(String));
    expect(admitted.attemptId).toEqual(expect.any(String));
    commitRequestGate.release(0);
    await successor.worker.flush();
    await waitFor(() => expect(successor.firstLane.updates).toHaveLength(1));
    const authorizedWrite = successor.firstLane.updates.at(0);
    assertTestFixture(authorizedWrite, "expected the admitted host write");
    expect(authorizedWrite.docGuid).toBe(targetGuid);

    rig.registry.drainUnsyncedEdits(rig.epicId);
    await successor.worker.flush();
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    expect(successor.firstLane.updates).toEqual([authorizedWrite]);

    Y.applyUpdate(seed, authorizedWrite.update);
    const authorizedBody = seed.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    expect(artifactParagraphTexts(authorizedBody)).toEqual([
      "published words",
      "outage word",
    ]);
    expect(authorizedBody.toJSON().match(/outage word/g)).toHaveLength(1);
    await act(async () => {
      deliverArtifactDocAck(
        successor.firstLane,
        targetEpoch,
        targetGuid,
        encodeDocStateVectorBase64(seed),
      );
      await successor.worker.flush();
    });
    expect(successor.firstLane.updates).toEqual([authorizedWrite]);
  });

  it("starts a restored unrelated ticket before an older writer drain completes", async () => {
    const writerArtifactId = "spec-transition-writer-room";
    const restoredTicketId = "ticket-restored-unrelated-r2";
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-transition-unrelated-ticket-gate",
      tabId: "tab-transition-unrelated-ticket-gate",
      artifactId: "spec-transition-held-room-a",
      sourceEpoch: "transition-writer-source-epoch",
      sourceGuid: "transition-writer-source-guid",
      sourceClientId: 921,
      additionalArtifacts: [
        {
          artifactId: writerArtifactId,
          kind: "spec",
          title: "Older outgoing writer room",
        },
        {
          artifactId: restoredTicketId,
          kind: "ticket",
          title: "Restored inactive R2",
        },
      ],
    });

    const writerLease = rig.sourceHandle.store
      .getState()
      .acquireArtifactBodyLease(writerArtifactId);
    onTestFinished(writerLease);
    const sourceSession = rig.spy.sessions.at(0);
    assertPoolTaskLanes(sourceSession, "expected the outgoing source lanes");
    await waitFor(() =>
      expect(
        sourceSession.bodyLanes.some(
          (lane) => lane.artifactId === writerArtifactId,
        ),
      ).toBe(true),
    );
    const writerLane = sourceSession.bodyLanes.find(
      (lane) => lane.artifactId === writerArtifactId,
    );
    assertTestFixture(writerLane, "expected the older writer's body lane");
    const writerSeed = paragraphBodyDoc(
      writerArtifactId,
      "clean writer room",
      922,
    );
    onTestFinished(() => writerSeed.destroy());
    deliverArtifactDoc(
      writerLane,
      "transition-writer-source-epoch",
      "transition-writer-room-guid",
      writerSeed,
    );
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the outgoing runtime worker");
    await act(async () => {
      await sourceWorker.flush();
    });

    const releaseWriterRegistration = rig.sourceHandle.registerBodyWriter?.(
      writerArtifactId,
      () => {},
    );
    assertTestFixture(
      releaseWriterRegistration,
      "expected a registered outgoing writer drain",
    );
    let writerRegistered = true;
    const releaseWriterDrain = (): void => {
      if (!writerRegistered) return;
      writerRegistered = false;
      releaseWriterRegistration();
    };
    onTestFinished(releaseWriterDrain);

    const lifecycleGatePromise = gateNextRuntimeWorkerBodyLifecycle(
      rig.spy,
      [
        {
          point: "reply",
          kind: "body/materialize",
          artifactId: restoredTicketId,
        },
      ],
      [],
    );
    // The normal helper waits for any successor body lane. The outgoing writer
    // drain intentionally blocks that lane, so keep its promise pending while
    // observing the real replacement handle and selecting R2.
    const successorPromise = openPoolCarrySuccessor(
      rig,
      "transition-writer-successor-epoch",
    );
    await waitFor(() => {
      const current = rig.registry.peek(rig.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(rig.sourceHandle);
    });
    const handle = rig.registry.peek(rig.epicId);
    assertTestFixture(handle, "expected the pool successor handle");
    const session = rig.spy.sessions.at(1);
    assertPoolTaskLanes(session, "expected the pool successor task lanes");
    const worker = rig.spy.workers.at(1);
    assertTestFixture(worker, "expected the successor runtime worker");
    assertHeldBodyAtTakeover(rig);
    const lifecycleGate = await lifecycleGatePromise;

    const unmountRestoredTicket = handle.observeMountedBody?.(
      restoredTicketId,
      "ticket",
    );
    assertTestFixture(
      unmountRestoredTicket,
      "expected the restored R2 view mount",
    );
    onTestFinished(unmountRestoredTicket);
    const releaseRestoredTicket = handle.store
      .getState()
      .acquireArtifactBodyLease(restoredTicketId);
    onTestFinished(releaseRestoredTicket);

    await waitFor(
      () => {
        expect(
          session.bodyLanes.some(
            (lane) => lane.artifactId === restoredTicketId,
          ),
        ).toBe(true);
        expect(
          lifecycleGate
            .observedCalls()
            .filter(
              (call) =>
                call.kind === "body/materialize" &&
                bodyLifecycleArtifactId(call.request) === restoredTicketId,
            ),
        ).toHaveLength(1);
      },
      { timeout: 500 },
    ).then(
      () => undefined,
      () => undefined,
    );
    const subscribedBeforeWriterRelease = session.bodyLanes.some(
      (lane) => lane.artifactId === restoredTicketId,
    );
    const materializedBeforeWriterRelease = lifecycleGate
      .observedCalls()
      .some(
        (call) =>
          call.kind === "body/materialize" &&
          bodyLifecycleArtifactId(call.request) === restoredTicketId,
      );

    // This is the only event that ends the unrelated outgoing writer drain.
    releaseWriterDrain();
    const materializeCall = await lifecycleGate.waitUntilHeld(0);
    expect(materializeCall.kind).toBe("body/materialize");
    expect(materializeCall.request).toMatchObject({
      artifactId: restoredTicketId,
    });
    expect(
      session.bodyLanes.some((lane) => lane.artifactId === restoredTicketId),
    ).toBe(true);
    const successor = await successorPromise;
    expect(successor.handle).toBe(handle);
    const restoredLane = session.bodyLanes.find(
      (lane) => lane.artifactId === restoredTicketId,
    );
    assertTestFixture(restoredLane, "expected the subscribed restored R2 lane");
    const restoredSeed = paragraphBodyDoc(
      restoredTicketId,
      "clean restored R2",
      923,
    );
    onTestFinished(() => restoredSeed.destroy());
    deliverArtifactDoc(
      restoredLane,
      "transition-writer-successor-epoch",
      "transition-restored-r2-guid",
      restoredSeed,
    );
    await worker.flush();
    lifecycleGate.release(0);
    await worker.flush();
    await waitFor(() => {
      const state = handle.store.getState();
      expect(state.artifactRooms.docGuidByArtifactId?.[restoredTicketId]).toBe(
        "transition-restored-r2-guid",
      );
      expect(state.getArtifactBodyAvailability(restoredTicketId)).toBe("ready");
    });

    // On 9c85 the unrelated capture barrier prevents this until the line above
    // releases the writer; keep the post-release proof so the failure is local.
    expect({
      subscribedBeforeWriterRelease,
      materializedBeforeWriterRelease,
    }).toEqual({
      subscribedBeforeWriterRelease: true,
      materializedBeforeWriterRelease: true,
    });
  });

  it("keeps a malformed same-GUID seed unchanged when a held carry cannot be staged", async () => {
    const stageError = vi.spyOn(appLogger, "error");
    onTestFinished(() => stageError.mockRestore());
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-malformed-held-heading",
      tabId: "tab-carry-malformed-held-heading",
      artifactId: "spec-carry-malformed-held-heading",
      sourceEpoch: "carry-malformed-heading-source-epoch",
      sourceGuid: "carry-malformed-heading-source-guid",
      sourceClientId: 891,
      sourceEdit: null,
    });
    const sourceFragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(sourceFragment, "expected the source base paragraph");
    const sourceDoc = sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected the source Y.Doc");
    const sourceBaseUpdate = Y.encodeStateAsUpdate(sourceDoc);
    const sourceBase = new Y.Doc();
    Y.applyUpdate(sourceBase, sourceBaseUpdate);
    onTestFinished(() => sourceBase.destroy());
    appendArtifactHeading(sourceFragment, "local heading");
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the source runtime worker");
    await act(async () => {
      await sourceWorker.flush();
    });
    expect(JSON.stringify(sourceFragment.toJSON())).toContain("local heading");
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);

    const targetEpoch = "carry-malformed-heading-target-epoch";
    const targetGuid = "carry-malformed-heading-source-guid";
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, []);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    assertHeldBodyAtTakeover(rig);

    const malformedSeed = new Y.Doc();
    malformedSeed.clientID = 892;
    Y.applyUpdate(malformedSeed, sourceBaseUpdate);
    appendArtifactSchemaInvalidHeading(
      malformedSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      "local heading",
    );
    onTestFinished(() => malformedSeed.destroy());
    deliverArtifactDocWithCoverage(successor.firstLane, targetEpoch, {
      docGuid: targetGuid,
      doc: malformedSeed,
      seedCoverage: snapshotCoverage(
        "carry-malformed-heading-source-guid",
        sourceBase,
      ),
    });
    await successor.worker.flush();
    const admissionGate = await admissionGatePromise;
    await waitFor(() => {
      const state = successor.handle.store.getState();
      expect(state.artifactRooms.docGuidByArtifactId?.[rig.artifactId]).toBe(
        targetGuid,
      );
      expect(state.getArtifactBodyAvailability(rig.artifactId)).toBe("ready");
    });

    const beforeFragment = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(beforeFragment, "expected the clean-installed seed");
    const beforeDoc = beforeFragment.doc;
    assertTestFixture(beforeDoc, "expected the resident destination Y.Doc");
    const beforeFragmentJson = beforeFragment.toJSON();
    const beforeBytes = Y.encodeStateAsUpdate(beforeDoc);
    const beforeStateVector = encodeDocStateVectorBase64(beforeDoc);
    expect(
      JSON.stringify(
        beforeDoc
          .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
          .toJSON(),
      ),
    ).toContain("local heading");

    await waitFor(() => {
      expect(
        rig.registry.bodyProgressForTests(rig.epicId, rig.artifactId),
      ).toMatchObject({ awaiting: "proof" });
      expect(stageError).toHaveBeenCalledWith(
        "[open-epic] could not stage a held body carry",
        { artifactId: rig.artifactId },
        expect.any(Error),
      );
    });

    const afterFragment = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    expect(afterFragment).toBe(beforeFragment);
    expect(afterFragment?.doc).toBe(beforeDoc);
    expect(afterFragment?.toJSON()).toEqual(beforeFragmentJson);
    expect(Array.from(Y.encodeStateAsUpdate(beforeDoc))).toEqual(
      Array.from(beforeBytes),
    );
    expect(encodeDocStateVectorBase64(beforeDoc)).toBe(beforeStateVector);
    expect(admissionGate.observedRequests()).toEqual([]);
    expect(successor.session.bodyLanes.flatMap((lane) => lane.updates)).toEqual(
      [],
    );
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).toMatchObject({
      artifactId: rig.artifactId,
      source: rig.sourceHandle,
    });
  });

  it("preserves adjacent XmlText siblings while a held heading is placed in another block", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-heading-adjacent-text-siblings",
      tabId: "tab-carry-heading-adjacent-text-siblings",
      artifactId: "spec-carry-heading-adjacent-text-siblings",
      sourceEpoch: "carry-heading-adjacent-source-epoch",
      sourceGuid: "carry-heading-adjacent-source-guid",
      sourceClientId: 893,
      sourceEdit: null,
      sourceTextRuns: ["incoming ", "characters"],
    });
    const sourceFragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(sourceFragment, "expected the source base paragraph");
    const sourceDoc = sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected the source Y.Doc");
    const sourceBaseUpdate = Y.encodeStateAsUpdate(sourceDoc);
    appendArtifactHeading(sourceFragment, "local heading");
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the source runtime worker");
    await act(async () => {
      await sourceWorker.flush();
    });
    expect(JSON.stringify(sourceFragment.toJSON())).toContain("local heading");
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);

    const targetEpoch = "carry-heading-adjacent-target-epoch";
    const targetGuid = "carry-heading-adjacent-target-guid";
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, [
        { point: "reply", admission: "prepare", docGuidFilter: targetGuid },
        { point: "request", admission: "commit", docGuidFilter: targetGuid },
      ]);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    assertHeldBodyAtTakeover(rig);

    const cleanSeed = new Y.Doc();
    cleanSeed.clientID = 894;
    Y.applyUpdate(cleanSeed, sourceBaseUpdate);
    onTestFinished(() => cleanSeed.destroy());
    deliverArtifactDoc(successor.firstLane, targetEpoch, targetGuid, cleanSeed);
    await successor.worker.flush();
    const admissionGate = await admissionGatePromise;
    await waitFor(() => {
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready");
    });

    const initialFragment = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(
      initialFragment,
      "expected the installed split-text body",
    );
    const initialDoc = initialFragment.doc;
    assertTestFixture(initialDoc, "expected the installed destination Y.Doc");
    const initialParagraph = initialDoc
      .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
      .get(0);
    if (!(initialParagraph instanceof Y.XmlElement)) {
      throw new Error("expected the destination paragraph");
    }
    const initialSiblings = initialParagraph.toArray();
    expect(initialSiblings).toHaveLength(2);
    expect(initialSiblings[0]).toBeInstanceOf(Y.XmlText);
    expect(initialSiblings[1]).toBeInstanceOf(Y.XmlText);
    const initialSiblingJson = initialSiblings.map((sibling) =>
      sibling.toJSON(),
    );
    expect(initialSiblingJson).toEqual(["incoming ", "characters"]);

    const prepare = await admissionGate.waitUntilHeld(0);
    expect(prepare.admission).toBe("prepare");
    expect(prepare.docGuid).toBe(targetGuid);
    expect(prepare.update).not.toBeNull();
    expect(successor.firstLane.updates).toHaveLength(0);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );

    admissionGate.release(0);
    await successor.worker.flush();
    const commit = await admissionGate.waitUntilHeld(1);
    expect(commit.admission).toBe("commit");
    expect(commit.docGuid).toBe(targetGuid);
    expect(commit.update).not.toBeNull();
    expect(successor.firstLane.updates).toHaveLength(0);
    admissionGate.release(1);
    await successor.worker.flush();

    await waitFor(() => expect(successor.firstLane.updates).toHaveLength(1));
    const placedUpdate = successor.firstLane.updates.at(0);
    assertTestFixture(placedUpdate, "expected the held heading write");
    expect(placedUpdate.docGuid).toBe(targetGuid);
    const hostAfter = new Y.Doc();
    Y.applyUpdate(hostAfter, Y.encodeStateAsUpdate(cleanSeed));
    Y.applyUpdate(hostAfter, placedUpdate.update);
    onTestFinished(() => hostAfter.destroy());
    const hostFragment = hostAfter.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    const hostParagraph = hostFragment.get(0);
    if (!(hostParagraph instanceof Y.XmlElement)) {
      throw new Error("expected the host paragraph after placement");
    }
    expect(hostParagraph.toArray().map((sibling) => sibling.toJSON())).toEqual(
      initialSiblingJson,
    );
    const finalFragment = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(finalFragment, "expected the installed successor body");
    const finalDoc = finalFragment.doc;
    assertTestFixture(finalDoc, "expected the installed successor Y.Doc");
    const finalParagraph = finalDoc
      .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
      .get(0);
    if (!(finalParagraph instanceof Y.XmlElement)) {
      throw new Error("expected the resident paragraph after placement");
    }
    const finalSiblings = finalParagraph.toArray();
    expect(finalSiblings).toHaveLength(2);
    expect(finalSiblings[0]).toBeInstanceOf(Y.XmlText);
    expect(finalSiblings[1]).toBeInstanceOf(Y.XmlText);
    expect(finalSiblings.map((sibling) => sibling.toJSON())).toEqual(
      initialSiblingJson,
    );
    const placedHeading = hostFragment.get(1);
    if (!(placedHeading instanceof Y.XmlElement)) {
      throw new Error("expected the separately placed heading block");
    }
    expect(placedHeading.nodeName).toBe("heading");
    expect(placedHeading.toArray().map((child) => child.toJSON())).toEqual([
      "local heading",
    ]);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
    expect(successor.session.bodyLanes.flatMap((lane) => lane.updates)).toEqual(
      [placedUpdate],
    );
  });

  it("a late cancel for an earlier reservation cannot revoke a later attempt on the same attachment", async () => {
    const sourceBase: { doc: Y.Doc | null } = { doc: null };
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-stale-cancel-same-attachment",
      tabId: "tab-carry-stale-cancel-same-attachment",
      artifactId: "spec-carry-stale-cancel-same-attachment",
      sourceEpoch: "carry-stale-cancel-source-epoch",
      sourceGuid: "carry-stale-cancel-source-guid",
      sourceClientId: 881,
      sourceSeed: (artifactId, clientId) => {
        const doc = paragraphBodyDoc(artifactId, "published words", clientId);
        sourceBase.doc = doc;
        return doc;
      },
    });
    const targetEpoch = "carry-stale-cancel-target-epoch";
    const targetGuid = "carry-stale-cancel-target-guid";
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, [
        { point: "reply", admission: "prepare", docGuidFilter: targetGuid },
        { point: "reply", admission: "prepare", docGuidFilter: targetGuid },
        { point: "request", admission: "cancel", docGuidFilter: targetGuid },
        { point: "request", admission: "commit", docGuidFilter: targetGuid },
      ]);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const seedDoc = paragraphBodyDoc(rig.artifactId, "published words", 882);
    onTestFinished(() => seedDoc.destroy());
    assertTestFixture(sourceBase.doc, "expected the source base seed");
    const sourceReceipt = snapshotCoverage(
      "carry-stale-cancel-source-guid",
      sourceBase.doc,
    );
    deliverArtifactDocWithCoverage(successor.firstLane, targetEpoch, {
      docGuid: targetGuid,
      doc: seedDoc,
      seedCoverage: sourceReceipt,
    });
    await successor.worker.flush();
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );
    const admissionGate = await admissionGatePromise;
    const attemptN = await admissionGate.waitUntilHeld(0);
    expect(attemptN.admission).toBe("prepare");
    expect(attemptN.attemptId).toEqual(expect.any(String));

    const beforePeer = Y.encodeStateVector(seedDoc);
    appendArtifactParagraph(
      seedDoc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      "peer word",
    );
    deliverArtifactDocUpdate(
      successor.firstLane,
      targetEpoch,
      targetGuid,
      Y.encodeStateAsUpdate(seedDoc, beforePeer),
    );
    await successor.worker.flush();
    admissionGate.release(0);
    await waitFor(() => {
      expect(
        admissionGate.observedRequests().map((request) => request.admission),
      ).toContain("cancel");
    });
    const staleCancel = await admissionGate.waitUntilHeld(2);
    expect(staleCancel.admission).toBe("cancel");
    expect(staleCancel.attemptId).toBe(attemptN.attemptId);
    expect(staleCancel.binding).toBe(attemptN.binding);
    expect(staleCancel.target).toEqual(attemptN.target);
    await waitFor(() => {
      expect(
        admissionGate
          .observedRequests()
          .filter((request) => request.admission === "prepare"),
      ).toHaveLength(2);
    });
    const attemptNPlusOne = await admissionGate.waitUntilHeld(1);
    expect(attemptNPlusOne.admission).toBe("prepare");
    expect(attemptNPlusOne.attemptId).toEqual(expect.any(String));
    expect(attemptNPlusOne.attemptId).not.toBe(attemptN.attemptId);
    expect(attemptNPlusOne.binding).toBe(attemptN.binding);
    expect(attemptNPlusOne.target).toEqual(attemptN.target);

    admissionGate.release(2);
    await successor.worker.flush();
    admissionGate.release(1);
    const currentCommit = await admissionGate.waitUntilHeld(3);
    expect(currentCommit.admission).toBe("commit");
    expect(currentCommit.attemptId).toBe(attemptNPlusOne.attemptId);
    expect(currentCommit.binding).toBe(attemptNPlusOne.binding);
    expect(currentCommit.target).toEqual(attemptNPlusOne.target);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);

    admissionGate.release(3);
    await successor.worker.flush();
    await waitFor(() => expect(successor.firstLane.updates).toHaveLength(1));
    const currentUpdate = successor.firstLane.updates.at(0);
    assertTestFixture(currentUpdate, "expected the current attempt's write");
    expect(currentUpdate.docGuid).toBe(targetGuid);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);

    Y.applyUpdate(seedDoc, currentUpdate.update);
    const hostBody = seedDoc.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    expect(artifactParagraphTexts(hostBody)).toEqual([
      "published words",
      "peer word",
      "outage word",
    ]);
    expect(hostBody.toJSON().match(/outage word/g)).toHaveLength(1);
    await act(async () => {
      deliverArtifactDocAck(
        successor.firstLane,
        targetEpoch,
        targetGuid,
        encodeDocStateVectorBase64(seedDoc),
      );
      await successor.worker.flush();
    });
    await waitFor(() => {
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    });
  });

  it("publishes the accepted carry before synchronous handoff reentry drains", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-synchronous-adoption-reentry",
      tabId: "tab-carry-synchronous-adoption-reentry",
      artifactId: "spec-carry-synchronous-adoption-reentry",
      sourceEpoch: "carry-reentry-source-epoch",
      sourceGuid: "carry-reentry-source-guid",
      sourceClientId: 891,
      recordMountedSourceEditor: false,
    });
    const targetEpoch = "carry-reentry-target-epoch";
    const targetGuid = "carry-reentry-target-guid";
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, [
        { point: "reply", admission: "prepare", docGuidFilter: targetGuid },
        { point: "request", admission: "commit", docGuidFilter: targetGuid },
      ]);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const seed = paragraphBodyDoc(rig.artifactId, "published words", 892);
    onTestFinished(() => seed.destroy());
    deliverArtifactDoc(successor.firstLane, targetEpoch, targetGuid, seed);
    await successor.worker.flush();
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );
    const admissionGate = await admissionGatePromise;
    const prepared = await admissionGate.waitUntilHeld(0);
    expect(prepared.admission).toBe("prepare");
    expect(prepared.docGuid).toBe(targetGuid);

    const sourceState = rig.sourceHandle.store.getState();
    const sourceFragment = sourceState.getArtifactFragment(rig.artifactId);
    assertTestFixture(sourceFragment, "expected the outgoing body");
    const sourceDoc = sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected the outgoing Y.Doc");
    const sourceAwareness = sourceState.getArtifactBodyAwareness(
      rig.artifactId,
    );
    assertTestFixture(sourceAwareness, "expected the outgoing awareness");
    let currentBinding: BodyEditorBinding = {
      doc: sourceDoc,
      fragment: sourceFragment,
      awareness: sourceAwareness,
    };
    let reentered = false;
    let heldAtReentry: unknown = "observer did not run";
    const outgoingHandoff: BodyEditorHandoff = {
      drain: () => true,
      composing: () => false,
      onInputSettled: () => () => undefined,
      ownsBinding: (binding) =>
        binding.doc === currentBinding.doc &&
        binding.fragment === currentBinding.fragment &&
        binding.awareness === currentBinding.awareness,
      prepareInstall: (binding): PreparedBodyEditorInstall => ({
        install: () => {
          currentBinding = binding;
          if (reentered) return;
          reentered = true;
          heldAtReentry = rig.registry.heldArtifactBody(
            rig.epicId,
            rig.artifactId,
          );
          rig.registry.drainUnsyncedEdits(rig.epicId);
        },
        fallback: (error) => {
          throw error;
        },
        dispose: () => undefined,
      }),
    };
    const unregister = rig.sourceHandle.registerBodyEditorInstall?.(
      rig.artifactId,
      outgoingHandoff,
    );
    assertTestFixture(unregister, "expected the outgoing handoff registration");
    onTestFinished(() => unregister());

    admissionGate.release(0);
    const oldCommit = await admissionGate.waitUntilHeld(1);
    expect(oldCommit.admission).toBe("commit");
    expect(oldCommit.docGuid).toBe(targetGuid);
    expect(reentered).toBe(true);
    expect(heldAtReentry).toBeNull();
    admissionGate.release(1);
    await successor.worker.flush();
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);

    expect(successor.firstLane.updates).toHaveLength(0);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
  });

  async function followCleanDisplayToReadOnlySuccessor(
    body: PublishedBody,
  ): Promise<void> {
    const PUBLISHED = publishedText(body);
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-clean-read-only-successor",
      tabId: "tab-carry-clean-read-only-successor",
      artifactId: "spec-carry-clean-read-only-successor",
      sourceEpoch: "carry-clean-read-only-source-epoch",
      sourceGuid: "carry-clean-read-only-source-guid",
      sourceClientId: 901,
      sourceEdit: null,
      sourceBody: body,
    });
    const targetEpoch = "carry-clean-read-only-target-epoch";
    const targetGuid = "carry-clean-read-only-same-guid";
    const heldWriterValues: ("writable" | "lost" | undefined)[] = [];
    const stopObservingWriter = rig.sourceHandle.store.subscribe((state) => {
      if (
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId)?.source ===
        rig.sourceHandle
      )
        heldWriterValues.push(
          state.displayedWriterByArtifactId[rig.artifactId],
        );
    });
    onTestFinished(stopObservingWriter);
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, []);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const admissionGate = await admissionGatePromise;
    expect(rig.sourceLane.updates).toHaveLength(0);
    // The display owes nothing, but the takeover holds it from the swap until
    // the successor's first seed.
    expectHeldThroughSwap(rig);

    const seed = publishedBodyDoc(rig.artifactId, 902, body);
    onTestFinished(() => seed.destroy());
    deliverReadOnlyArtifactDoc(
      successor.firstLane,
      targetEpoch,
      targetGuid,
      seed,
    );
    await successor.worker.flush();
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );
    await expectReleasedAtFirstSeed(rig);
    expect(heldWriterValues).not.toContain("lost");

    const successorBody = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(successorBody, "expected the read-only successor body");
    expect(artifactParagraphTexts(successorBody)).toEqual([PUBLISHED]);
    if (body === "reference") expectHostReference(successorBody);
    if (body === "undeclared") {
      // The copy is installed as served, content no contract declares
      // included, and the window reads it as ready and synced.
      expect(successorBody.toJSON()).toContain("<hostwidget");
      expect(
        rig.registry.bodyProgressForTests(rig.epicId, rig.artifactId),
      ).toBeNull();
      expect(rig.registry.unsyncableWork()).toEqual([]);
    }
    expect(
      successor.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
        rig.artifactId
      ],
    ).toBe(true);
    expect(admissionGate.observedRequests()).toEqual([]);
    expect(successor.firstLane.updates).toHaveLength(0);
    expect(rig.sourceLane.updates).toHaveLength(0);
    await waitFor(() => {
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    });
  }

  it("holds a clean display through the swap, then follows a read-only successor's copy at once on its first seed", async () => {
    await followCleanDisplayToReadOnlySuccessor("plain");
  });

  it("recomputes the displayed writer if replacement is refused without a winner", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-refused-writer-move",
      tabId: "tab-refused-writer-move",
      artifactId: "spec-refused-writer-move",
      sourceEpoch: "refused-writer-source",
      sourceGuid: "refused-writer-source-guid",
      sourceClientId: 916,
      sourceEdit: null,
    });
    const replace = vi
      .spyOn(rig.registry, "replaceMounted")
      .mockReturnValue(false);
    onTestFinished(() => replace.mockRestore());
    setTestEffectiveHost(POOL_HOST_ID, true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(2));
    expect(
      getEpicSessionController().readEntryStatusForTests(rig.epicId)
        ?.hasPendingSuccessor,
    ).toBe(true);
    const sourceSeed = publishedBodyDoc(rig.artifactId, 917, "plain");
    onTestFinished(() => sourceSeed.destroy());
    deliverReadOnlyArtifactDoc(
      rig.sourceLane,
      "refused-writer-source",
      "refused-writer-source-guid",
      sourceSeed,
    );
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the source worker");
    await act(async () => sourceWorker.flush());
    expect(
      rig.sourceHandle.store.getState().displayedWriterByArtifactId[
        rig.artifactId
      ],
    ).toBe("writable");
    const candidate = rig.spy.sessions.at(1);
    assertPoolTaskLanes(candidate, "expected the successor lanes");
    act(() => {
      candidate.status.onConnectionStatus("open", null, null, null);
      candidate.state.onConnectionStatus("open", null, null, null);
      candidate.status.onSnapshot(
        statusLaneSnapshot("refused-writer-target"),
        true,
      );
      candidate.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: "refused-writer-target",
          title: "Body carry race successor",
          artifactId: rig.artifactId,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => expect(replace).toHaveBeenCalled());
    expect(
      getEpicSessionController().readEntryStatusForTests(rig.epicId)
        ?.hasPendingSuccessor,
    ).toBe(false);
    expect(rig.registry.peek(rig.epicId)).toBe(rig.sourceHandle);
    expect(
      rig.sourceHandle.store.getState().displayedWriterByArtifactId[
        rig.artifactId
      ],
    ).toBe("lost");
  });

  it("holds a clean display through the swap, then follows a read-only successor's copy at once on its first seed, beside a host reference", async () => {
    await followCleanDisplayToReadOnlySuccessor("reference");
  });

  // A wireframe made in the app, then a serving change with no receipt: the
  // successor's seed is the host's copy, which carries the block's
  // `isCompleteHtml` where the app's block lacks it. Replay must read the two
  // as one body, or the held body waits for a proof that never comes.
  it("holds a clean display through the swap, then shows a read-only successor's copy of a wireframe made in the app at once on its first seed", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-clean-wireframe",
      tabId: "tab-carry-clean-wireframe",
      artifactId: "spec-carry-clean-wireframe",
      sourceEpoch: "carry-clean-wireframe-source-epoch",
      sourceGuid: "carry-clean-wireframe-source-guid",
      sourceClientId: 907,
      sourceEdit: null,
      sourceBody: "wireframe",
    });
    const targetEpoch = "carry-clean-wireframe-target-epoch";
    const targetGuid = "carry-clean-wireframe-same-guid";
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, []);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const admissionGate = await admissionGatePromise;
    expectHeldThroughSwap(rig);

    const seed = hostCopyOfWireframeBody(rig.artifactId, 908);
    onTestFinished(() => seed.destroy());
    deliverReadOnlyArtifactDoc(
      successor.firstLane,
      targetEpoch,
      targetGuid,
      seed,
    );
    await successor.worker.flush();
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );
    await expectReleasedAtFirstSeed(rig);

    const successorBody = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(successorBody, "expected the read-only successor body");
    expect(wireframeAttributes(successorBody)).toEqual({
      htmlContent: WIREFRAME_HTML,
      title: "UI Preview",
      isCompleteHtml: true,
    });
    expect(admissionGate.observedRequests()).toEqual([]);
    expect(successor.firstLane.updates).toHaveLength(0);
    expect(rig.sourceLane.updates).toHaveLength(0);
    await waitFor(() => {
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    });
  });

  it("holds a clean display through the swap, then shows a read-only successor's copy holding content no contract declares on its first seed", async () => {
    await followCleanDisplayToReadOnlySuccessor("undeclared");
  });

  /**
   * The window shows a body the person changed earlier, which the computer
   * took and holds as the app wrote it. The computer stops cleanly and the
   * body is served again from the host's copy, which is what the host serves
   * after a restart (`HOST_COPY_SHAPES`). Nothing is owed, so the window is
   * held only through the swap and shows the copy as served at its first seed.
   */
  async function serveHostCopyAfterStop(
    shape: HostCopyShape,
    name: string,
    successorCopy: JsonContent,
  ) {
    const rig = await openDirtyComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-source-epoch`,
      sourceGuid: `${name}-source-guid`,
      sourceClientId: 931 + shape.index,
      sourceEdit: null,
      sourceSeed: (artifactId, clientId) =>
        bodyWrittenInApp(artifactId, clientId, shape),
    });
    const targetEpoch = `${name}-target-epoch`;
    const shownBeforeStop = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(
      shownBeforeStop,
      "expected the body shown before the stop",
    );
    expect(shownBody(shownBeforeStop)).toEqual(asShown(shape.edited));
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, []);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const admissionGate = await admissionGatePromise;
    expectHeldThroughSwap(rig);

    const seed = hostWrittenBodyDoc(
      rig.artifactId,
      941 + shape.index,
      successorCopy,
    );
    onTestFinished(() => seed.destroy());
    deliverReadOnlyArtifactDoc(
      successor.firstLane,
      targetEpoch,
      `${name}-target-guid`,
      seed,
    );
    await successor.worker.flush();
    return { rig, successor, admissionGate };
  }

  it.each(HOST_COPY_SHAPES)(
    "holds a clean display through the swap, then shows the host's copy after a clean stop at once on its first seed, for a display holding $name",
    async (shape) => {
      const { rig, successor, admissionGate } = await serveHostCopyAfterStop(
        shape,
        `clean-stop-host-copy-${shape.index}`,
        shape.hostCopy,
      );
      await waitFor(() =>
        expect(
          successor.handle.store
            .getState()
            .getArtifactBodyAvailability(rig.artifactId),
        ).toBe("ready"),
      );
      await expectReleasedAtFirstSeed(rig);

      const shown = successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(shown, "expected the successor's body");
      expect(shownBody(shown)).toEqual(asShown(shape.hostCopy));
      expect(admissionGate.observedRequests()).toEqual([]);
      expect(successor.firstLane.updates).toHaveLength(0);
      expect(rig.sourceLane.updates).toHaveLength(0);
      await waitFor(() => {
        expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
        expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      });
    },
  );

  // A copy made before the computer had the resize renders to the same file
  // as the displayed body. The window owes nothing, so it shows the copy as
  // served and loses the resize, as a reload would. It is held only until that
  // first seed.
  it("shows the copy served after a stop at its first seed even when it was made before the resize, holding nothing after", async () => {
    const resize = HOST_COPY_SHAPES[0];
    assertTestFixture(resize, "expected the resize shape");
    expect(resize.edited).toEqual(RESIZED_TABLE);
    const { rig, successor } = await serveHostCopyAfterStop(
      resize,
      "clean-stop-older-copy",
      PLAIN_TABLE,
    );
    for (let pass = 0; pass < 3; pass += 1) {
      await act(async () => {
        await successor.worker.flush();
      });
    }
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );
    await expectReleasedAtFirstSeed(rig);
    const shown = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(shown, "expected the successor's body");
    expect(shownBody(shown)).toEqual(asShown(PLAIN_TABLE));
    expect(shownBody(shown)).not.toEqual(asShown(RESIZED_TABLE));
    expect(successor.firstLane.updates).toHaveLength(0);
    await waitFor(() =>
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false),
    );
  });

  it("holds a clean display through the swap, follows it from a first seed holding undeclared content to the next seed without it", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-unreadable-recovery",
      tabId: "tab-carry-unreadable-recovery",
      artifactId: "spec-carry-unreadable-recovery",
      sourceEpoch: "carry-unreadable-recovery-source-epoch",
      sourceGuid: "carry-unreadable-recovery-source-guid",
      sourceClientId: 905,
      sourceEdit: null,
    });
    const targetEpoch = "carry-unreadable-recovery-target-epoch";
    const targetGuid = "carry-unreadable-recovery-same-guid";
    const admissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, []);
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const admissionGate = await admissionGatePromise;
    expectHeldThroughSwap(rig);

    // The successor's body is the shown one plus a paragraph holding a node no
    // contract declares, as a computer newer than this app could write.
    const seed = publishedBodyDoc(rig.artifactId, 906, "plain");
    onTestFinished(() => seed.destroy());
    const widget = new Y.XmlElement("hostWidget");
    widget.setAttribute("id", "widget-1");
    const widgetParagraph = new Y.XmlElement("paragraph");
    widgetParagraph.insert(0, [new Y.XmlText("See "), widget]);
    const seedBody = seed.getXmlFragment(
      artifactBodyFragmentName(rig.artifactId),
    );
    seedBody.insert(1, [widgetParagraph]);
    deliverReadOnlyArtifactDoc(
      successor.firstLane,
      targetEpoch,
      targetGuid,
      seed,
    );
    await successor.worker.flush();
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );
    expect(
      successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId)
        ?.toJSON(),
    ).toContain("<hostwidget");
    await expectReleasedAtFirstSeed(rig);
    expect(rig.registry.unsyncableWork()).toEqual([]);

    // The computer removes the node. Its update is the new seed.
    const beforeRemoval = Y.encodeStateVector(seed);
    seedBody.delete(1, 1);
    await act(async () => {
      deliverArtifactDocUpdate(
        successor.firstLane,
        targetEpoch,
        targetGuid,
        Y.encodeStateAsUpdate(seed, beforeRemoval),
      );
      await successor.worker.flush();
    });

    await waitFor(() => {
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull();
      expect(
        rig.registry.bodyProgressForTests(rig.epicId, rig.artifactId),
      ).toBeNull();
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.unsyncableWork()).toEqual([]);
    });
    const successorBody = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(successorBody, "expected the read-only successor body");
    expect(artifactParagraphTexts(successorBody)).toEqual(["published words"]);
    expect(admissionGate.observedRequests()).toEqual([]);
    expect(successor.firstLane.updates).toHaveLength(0);
    expect(rig.sourceLane.updates).toHaveLength(0);
  });

  it("holds a mounted unacknowledged edit when a new records authority serves a kept task read only", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-kept-body",
      tabId: "tab-kept-body",
      artifactId: "spec-kept-body",
      sourceEpoch: "live-epoch",
      sourceGuid: "live-guid",
      sourceClientId: 947,
    });
    const heldFragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(heldFragment, "expected the mounted outgoing body");
    const source = rig.spy.sessions.at(0);
    assertPoolTaskLanes(source, "expected the live computer's lanes");
    const keptEpoch = "kept-epoch";

    act(() =>
      source.state.onSnapshot({
        ...poolStateSnapshotWithArtifact({
          authorityEpoch: keptEpoch,
          title: "Kept task",
          artifactId: rig.artifactId,
          artifactKind: undefined,
          includeParent: undefined,
        }),
        basis: "authorityEpochChanged",
      }),
    );
    const successor = await openFreshCarrySuccessorTask(rig, {
      outgoingHandle: rig.sourceHandle,
      previousSessionCount: 1,
      authorityEpoch: keptEpoch,
      title: "Kept task",
    });
    const kept = paragraphBodyDoc(rig.artifactId, "published words", 948);
    onTestFinished(() => kept.destroy());
    deliverReadOnlyArtifactDoc(
      successor.firstLane,
      keptEpoch,
      "kept-guid",
      kept,
    );
    await successor.worker.flush();
    await waitFor(() =>
      expect(
        successor.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
          rig.artifactId
        ],
      ).toBe(true),
    );

    expect(rig.sourceLane.closed).toBe(true);
    assertHeldBodyAtTakeover(rig);
    expect(artifactParagraphTexts(heldFragment)).toEqual([
      "published words",
      "outage word",
    ]);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(successor.firstLane.updates).toEqual([]);
  });

  it("revokes a parked carry commit on a same-GUID read-only seed", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-read-only-revokes-commit",
      tabId: "tab-carry-read-only-revokes-commit",
      artifactId: "spec-carry-read-only-revokes-commit",
      sourceEpoch: "carry-read-only-revoke-source-epoch",
      sourceGuid: "carry-read-only-revoke-source-guid",
      sourceClientId: 911,
    });
    const targetEpoch = "carry-read-only-revoke-target-epoch";
    const targetGuid = "carry-read-only-revoke-same-guid";
    const commitRequestGatePromise = gateNextRuntimeWorkerBodyCarryAdmission(
      rig.spy,
      "request",
      "commit",
      targetGuid,
    );
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const firstSeed = paragraphBodyDoc(rig.artifactId, "published words", 912);
    onTestFinished(() => firstSeed.destroy());
    deliverArtifactDoc(successor.firstLane, targetEpoch, targetGuid, firstSeed);
    await successor.worker.flush();

    const commitRequestGate = await commitRequestGatePromise;
    const parkedCommit = await commitRequestGate.waitUntilHeld(0);
    expect(parkedCommit.admission).toBe("commit");
    expect(parkedCommit.docGuid).toBe(targetGuid);
    expect(parkedCommit.update).not.toBeNull();
    expect(successor.firstLane.updates).toHaveLength(0);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);

    const currentLane = successor.firstLane;
    const readOnlySeed = new Y.Doc();
    Y.applyUpdate(readOnlySeed, Y.encodeStateAsUpdate(firstSeed));
    onTestFinished(() => readOnlySeed.destroy());
    deliverReadOnlyArtifactDoc(
      currentLane,
      targetEpoch,
      targetGuid,
      readOnlySeed,
    );
    await successor.worker.flush();
    await waitFor(() =>
      expect(
        successor.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );

    const readOnlyBody = successor.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(readOnlyBody, "expected the read-only seeded body");
    expect(
      successor.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
        rig.artifactId
      ],
    ).toBe(true);
    const retainedSources = rig.registry.bodyCarrySources(rig.epicId);
    const retainedCount = rig.registry.retainedCountForTests(rig.epicId);
    const heldBody = rig.registry.heldArtifactBody(rig.epicId, rig.artifactId);
    const dirtyBeforeStaleCommit = successor.handle.store.getState().isDirty;

    commitRequestGate.release(0);
    await successor.worker.flush();
    expect(
      successor.session.bodyLanes.flatMap((lane) => lane.updates),
    ).toHaveLength(0);
    expect(successor.handle.store.getState().isDirty).toBe(
      dirtyBeforeStaleCommit,
    );
    expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual(retainedSources);
    expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(retainedCount);
    expect(rig.registry.heldArtifactBody(rig.epicId, rig.artifactId)).toBe(
      heldBody,
    );
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
  });

  it("keeps the visible carried body when unsupported same-GUID materialize arrives during parked commit", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-unsupported-during-parked-commit",
      tabId: "tab-carry-unsupported-during-parked-commit",
      artifactId: "spec-carry-unsupported-during-parked-commit",
      sourceEpoch: "carry-unsupported-parked-source-epoch",
      sourceGuid: "carry-unsupported-parked-source-guid",
      sourceClientId: 921,
    });
    const targetEpoch = "carry-unsupported-parked-target-epoch";
    const targetGuid = "carry-unsupported-parked-same-guid";
    const commitGatePromise = gateNextRuntimeWorkerBodyCarryAdmissionSequence(
      rig.spy,
      [{ point: "request", admission: "commit", docGuidFilter: targetGuid }],
    );
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const initialSeed = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      922,
    );
    onTestFinished(() => initialSeed.destroy());
    deliverArtifactDoc(
      successor.firstLane,
      targetEpoch,
      targetGuid,
      initialSeed,
    );
    await successor.worker.flush();

    const commitGate = await commitGatePromise;
    let commitHeld = false;
    try {
      const parkedCommit = await commitGate.waitUntilHeld(0);
      commitHeld = true;
      expect(parkedCommit.admission).toBe("commit");
      expect(parkedCommit.docGuid).toBe(targetGuid);
      expect(parkedCommit.update).not.toBeNull();
      expect(successor.firstLane.updates).toHaveLength(0);
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
        rig.sourceHandle,
      );
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
      expect(
        successor.handle.store.getState().retainedUnsyncedEdits,
      ).not.toBeNull();
      expect(successor.handle.store.getState().unsyncedQueueSize).toBe(0);

      const visibleFragment = successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(visibleFragment, "expected the visible carried body");
      const visibleDoc = visibleFragment.doc;
      assertTestFixture(visibleDoc, "expected the visible carried Y.Doc");
      const visibleBefore = visibleFragment.toJSON();
      expect(artifactParagraphTexts(visibleFragment)).toEqual([
        "published words",
        "outage word",
      ]);

      reportBodyMoved(successor.firstLane, targetEpoch);
      await waitFor(() => expect(successor.session.bodyLanes).toHaveLength(2));
      const freshLane = successor.session.bodyLanes.at(1);
      assertTestFixture(freshLane, "expected the fresh same-GUID lane");
      const unsupportedSeed = bodyDocWithUnsupportedElement(
        rig.artifactId,
        ["published words", "fresh host paragraph"],
        "candidate must not replace the visible carried body",
        923,
      );
      onTestFinished(() => unsupportedSeed.destroy());
      const materializeReplyCount =
        commitGate.observedMaterializeReplies().length;
      deliverArtifactDoc(freshLane, targetEpoch, targetGuid, unsupportedSeed);
      await successor.worker.flush();
      expect(
        commitGate
          .observedMaterializeReplies()
          .slice(materializeReplyCount)
          .at(-1),
      ).toEqual({ docGuid: targetGuid });

      const currentFragment = successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      expect(currentFragment).toBe(visibleFragment);
      expect(currentFragment?.doc).toBe(visibleDoc);
      expect(currentFragment?.toJSON()).toEqual(visibleBefore);
      expect(JSON.stringify(currentFragment?.toJSON())).not.toContain(
        "unsupported_body_node",
      );
      expect(
        successor.session.bodyLanes.flatMap((lane) => lane.updates),
      ).toEqual([]);
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
        rig.sourceHandle,
      );
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
      expect(
        successor.handle.store.getState().retainedUnsyncedEdits,
      ).not.toBeNull();
      expect(successor.handle.store.getState().unsyncedQueueSize).toBe(0);
    } finally {
      if (commitHeld) {
        commitGate.release(0);
        await successor.worker.flush();
      }
    }
  });

  it("keeps the visible carried body when unsupported same-GUID materialize arrives before delayed coverage answer", async () => {
    const rig = await openDirtyComputerBodyRig({
      epicId: "epic-carry-unsupported-during-delayed-coverage",
      tabId: "tab-carry-unsupported-during-delayed-coverage",
      artifactId: "spec-carry-unsupported-during-delayed-coverage",
      sourceEpoch: "carry-unsupported-coverage-source-epoch",
      sourceGuid: "carry-unsupported-coverage-source-guid",
      sourceClientId: 931,
    });
    const targetEpoch = "carry-unsupported-coverage-target-epoch";
    const targetGuid = "carry-unsupported-coverage-same-guid";
    const admissionGatePromise = gateNextRuntimeWorkerBodyCarryAdmission(
      rig.spy,
      "reply",
      "commit",
      targetGuid,
    );
    const successor = await openPoolCarrySuccessor(rig, targetEpoch);
    const initialSeed = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      932,
    );
    onTestFinished(() => initialSeed.destroy());
    deliverArtifactDoc(
      successor.firstLane,
      targetEpoch,
      targetGuid,
      initialSeed,
    );
    await successor.worker.flush();

    const admissionGate = await admissionGatePromise;
    let coverageReplyHeld = false;
    try {
      await waitFor(() => expect(successor.firstLane.updates).toHaveLength(1));
      const acceptedCarry = successor.firstLane.updates.at(0);
      assertTestFixture(acceptedCarry, "expected the committed carry batch");
      expect(acceptedCarry.docGuid).toBe(targetGuid);

      const coveredHostDoc = new Y.Doc();
      Y.applyUpdate(coveredHostDoc, Y.encodeStateAsUpdate(initialSeed));
      Y.applyUpdate(coveredHostDoc, acceptedCarry.update);
      onTestFinished(() => coveredHostDoc.destroy());
      deliverArtifactDocAck(
        successor.firstLane,
        targetEpoch,
        targetGuid,
        encodeDocStateVectorBase64(coveredHostDoc),
      );
      await successor.worker.flush();
      const delayedCoverage = await admissionGate.waitUntilHeld(0);
      coverageReplyHeld = true;
      expect(delayedCoverage.admission).toBe("commit");
      expect(delayedCoverage.docGuid).toBe(targetGuid);
      expect(delayedCoverage.reply).toEqual({ covered: true });
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
        rig.sourceHandle,
      );
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
      expect(
        successor.handle.store.getState().retainedUnsyncedEdits,
      ).not.toBeNull();
      expect(successor.handle.store.getState().unsyncedQueueSize).toBe(0);

      const visibleFragment = successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(visibleFragment, "expected the covered visible body");
      const visibleDoc = visibleFragment.doc;
      assertTestFixture(visibleDoc, "expected the visible carried Y.Doc");
      const visibleBefore = visibleFragment.toJSON();
      expect(artifactParagraphTexts(visibleFragment)).toEqual([
        "published words",
        "outage word",
      ]);

      reportBodyMoved(successor.firstLane, targetEpoch);
      await waitFor(() => expect(successor.session.bodyLanes).toHaveLength(2));
      const freshLane = successor.session.bodyLanes.at(1);
      assertTestFixture(freshLane, "expected the fresh same-GUID lane");
      const unsupportedSeed = bodyDocWithUnsupportedElement(
        rig.artifactId,
        ["published words", "fresh host paragraph"],
        "candidate must not replace the covered visible body",
        933,
      );
      onTestFinished(() => unsupportedSeed.destroy());
      const materializeReplyCount =
        admissionGate.observedMaterializeReplies().length;
      deliverArtifactDoc(freshLane, targetEpoch, targetGuid, unsupportedSeed);
      await successor.worker.flush();
      expect(
        admissionGate
          .observedMaterializeReplies()
          .slice(materializeReplyCount)
          .at(-1),
      ).toEqual({ docGuid: targetGuid });

      const currentFragment = successor.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      expect(currentFragment).toBe(visibleFragment);
      assertTestFixture(
        currentFragment,
        "expected the carried document to remain visible",
      );
      expect(currentFragment.doc).toBe(visibleDoc);
      expect(currentFragment.toJSON()).toEqual(visibleBefore);
      expect(JSON.stringify(currentFragment.toJSON())).not.toContain(
        "unsupported_body_node",
      );
      expect(
        successor.session.bodyLanes.flatMap((lane) => lane.updates),
      ).toEqual([acceptedCarry]);
      expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
        rig.sourceHandle,
      );
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
    } finally {
      if (coverageReplyHeld) {
        admissionGate.release(0);
        await successor.worker.flush();
      }
    }
  });

  async function verifyPoolCarryTargetGuidReset(
    holdG2Request: boolean,
  ): Promise<void> {
    const EPIC_ID = "epic-pool-carry-target-guid-reset";
    const TAB_ID = "tab-pool-carry-target-guid-reset";
    const ARTIFACT_ID = "spec-pool-carry-target-guid-reset";
    const SOURCE_EPOCH = "pool-carry-source-epoch";
    const TARGET_EPOCH = "pool-carry-target-epoch";
    const G1_GUID = "pool-carry-target-g1";
    const G2_GUID = "pool-carry-target-g2";
    resetAuth("signed-in", "synthetic-user");
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    setTestEffectiveHost(POOL_HOST_ID, true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Pool carry task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const sourceSession = spy.sessions.at(0);
    assertPoolTaskLanes(sourceSession, "expected the source pool lanes");
    act(() => {
      sourceSession.status.onConnectionStatus("open", null, null, null);
      sourceSession.state.onConnectionStatus("open", null, null, null);
      sourceSession.status.onSnapshot(statusLaneSnapshot(SOURCE_EPOCH), true);
      sourceSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: SOURCE_EPOCH,
          title: "Pool carry task",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const sourceHandle = registry.peek(EPIC_ID);
    assertTestFixture(sourceHandle, "expected the source pool handle");
    const releaseSourceBody = sourceHandle.store
      .getState()
      .acquireArtifactBodyLease(ARTIFACT_ID);
    const unmountSourceBody = sourceHandle.observeMountedBody?.(
      ARTIFACT_ID,
      "spec",
    );
    assertTestFixture(unmountSourceBody, "expected the mounted pool source");
    onTestFinished(() => {
      unmountSourceBody();
      releaseSourceBody();
    });
    await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(1));
    const sourceLane = sourceSession.bodyLanes.at(0);
    assertTestFixture(sourceLane, "expected the source pool body lane");
    const sourceSeed = paragraphBodyDoc(ARTIFACT_ID, "published words", 851);
    onTestFinished(() => sourceSeed.destroy());
    deliverArtifactDoc(
      sourceLane,
      SOURCE_EPOCH,
      "pool-source-guid",
      sourceSeed,
    );
    const sourceWorker = spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the source pool worker");
    await sourceWorker.flush();
    await waitFor(() =>
      expect(
        sourceHandle.store.getState().getArtifactBodyAvailability(ARTIFACT_ID),
      ).toBe("ready"),
    );
    const sourceFragment = sourceHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(sourceFragment, "expected the source pool body");
    const sourceHandoff = registerRecordingBodyEditorHandoff(
      sourceHandle,
      ARTIFACT_ID,
      () => true,
    );
    onTestFinished(() => sourceHandoff.unregister());
    appendArtifactParagraph(sourceFragment, "outage word");
    await sourceWorker.flush();
    await waitFor(() => expect(sourceLane.updates).toHaveLength(1));
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);

    setTestEffectiveHost("host-b", true);
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const targetSession = spy.sessions.at(1);
    assertPoolTaskLanes(targetSession, "expected computer target lanes");
    const targetStatus = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: TARGET_EPOCH,
      securityEpoch: 1,
      permissionRole: "owner",
      cloudSyncStatus: "connected",
      durability: "cloud",
      dirty: false,
      migration: null,
      deletion: { state: "none" },
    });
    if (targetStatus.kind !== "snapshot") {
      throw new Error("expected target status snapshot");
    }
    act(() => {
      targetSession.status.onConnectionStatus("open", null, null, null);
      targetSession.state.onConnectionStatus("open", null, null, null);
      targetSession.status.onSnapshot(targetStatus, true);
      targetSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: TARGET_EPOCH,
          title: "Computer carry target",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const handle = registry.peek(EPIC_ID);
      expect(handle).not.toBeNull();
      expect(handle).not.toBe(sourceHandle);
    });
    const targetHandle = registry.peek(EPIC_ID);
    assertTestFixture(targetHandle, "expected the computer target handle");
    const releaseTargetBody = targetHandle.store
      .getState()
      .acquireArtifactBodyLease(ARTIFACT_ID);
    onTestFinished(releaseTargetBody);
    await waitFor(() =>
      expect(targetSession.bodyLanes.length).toBeGreaterThan(0),
    );
    const g1Lane = targetSession.bodyLanes.at(0);
    assertTestFixture(g1Lane, "expected the G1 target body lane");
    const targetWorker = spy.workers.at(1);
    assertTestFixture(targetWorker, "expected the computer target worker");
    const g1Seed = paragraphBodyDoc(ARTIFACT_ID, "published words", 852);
    onTestFinished(() => g1Seed.destroy());
    deliverArtifactDoc(g1Lane, TARGET_EPOCH, G1_GUID, g1Seed);
    await targetWorker.flush();
    await waitFor(() => expect(g1Lane.updates).toHaveLength(1));
    expect(registry.peek(EPIC_ID)).toBe(targetHandle);
    expect(registry.bodyCarrySources(EPIC_ID)).toContain(sourceHandle);
    expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    const g1Update = g1Lane.updates.at(0);
    assertTestFixture(g1Update, "expected the G1 carry update");
    expect(g1Update.docGuid).toBe(G1_GUID);

    reportBodyMoved(g1Lane, TARGET_EPOCH);
    await waitFor(() => expect(targetSession.bodyLanes).toHaveLength(2));
    const fencedG2Lane = targetSession.bodyLanes.at(1);
    assertTestFixture(fencedG2Lane, "expected the fenced G2 body lane");
    const g2Seed = paragraphBodyDoc(ARTIFACT_ID, "published words", 853);
    onTestFinished(() => g2Seed.destroy());
    const g2SeedUpdate = Y.encodeStateAsUpdate(g2Seed);
    const previousSessionCount = spy.sessions.length;
    deliverArtifactDoc(fencedG2Lane, TARGET_EPOCH, G2_GUID, g2Seed);
    await targetWorker.flush();
    expect(targetSession.bodyLanes.flatMap((lane) => lane.updates)).toEqual([
      g1Update,
    ]);

    const freshTask = await openFreshCarrySuccessorTask(
      {
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        additionalArtifacts: undefined,
        registry,
        spy,
      },
      {
        outgoingHandle: targetHandle,
        previousSessionCount,
        authorityEpoch: TARGET_EPOCH,
        title: "Computer carry target",
      },
    );
    const g2Lane = freshTask.firstLane;
    const heldUpdate = Promise.withResolvers<Uint8Array>();
    const releaseHeldUpdate = holdG2Request
      ? freshTask.worker.holdMainFramesFrom((message) => {
          if (
            !isMainToWorkerFrame(message) ||
            message.frame !== "call" ||
            message.call.kind !== "body/accept-carry"
          )
            return false;
          const request = message.call.request;
          if (
            request.docGuid !== G2_GUID ||
            request.admission !== "commit" ||
            request.update === null
          )
            return false;
          heldUpdate.resolve(request.update);
          return true;
        })
      : null;
    deliverArtifactDoc(g2Lane, TARGET_EPOCH, G2_GUID, g2Seed);
    await freshTask.worker.flush();
    let g2UpdateBytes: Uint8Array;
    if (releaseHeldUpdate !== null) {
      g2UpdateBytes = await heldUpdate.promise;
      expect(g2Lane.updates).toHaveLength(0);
    } else {
      await waitFor(() => expect(g2Lane.updates).toHaveLength(1));
      const g2Update = g2Lane.updates.at(0);
      assertTestFixture(g2Update, "expected the fresh G2 write");
      expect(g2Update.docGuid).toBe(G2_GUID);
      g2UpdateBytes = g2Update.update;
    }
    const g2RendererBody = freshTask.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(g2RendererBody, "expected the G2 renderer body");
    expect(artifactParagraphTexts(g2RendererBody)).toEqual([
      "published words",
      "outage word",
    ]);
    expect(targetSession.bodyLanes.flatMap((lane) => lane.updates)).toEqual([
      g1Update,
    ]);
    expect(
      freshTask.session.bodyLanes.flatMap((lane) => lane.updates),
    ).toHaveLength(releaseHeldUpdate === null ? 1 : 0);
    if (releaseHeldUpdate === null) {
      const g2Host = new Y.Doc();
      onTestFinished(() => g2Host.destroy());
      Y.applyUpdate(g2Host, g2SeedUpdate);
      Y.applyUpdate(g2Host, g2UpdateBytes);
      const g2HostBody = g2Host.getXmlFragment(
        artifactBodyFragmentName(ARTIFACT_ID),
      );
      expect(artifactParagraphTexts(g2HostBody)).toEqual([
        "published words",
        "outage word",
      ]);
    }
    expect(registry.retainedCountForTests(EPIC_ID)).toBeGreaterThan(0);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

    reportBodyMoved(g2Lane, TARGET_EPOCH);
    await waitFor(() => expect(freshTask.session.bodyLanes).toHaveLength(2));
    const resetLane = freshTask.session.bodyLanes.at(1);
    assertTestFixture(resetLane, "expected the G2 reset body lane");
    const resetSeed = new Y.Doc();
    onTestFinished(() => resetSeed.destroy());
    Y.applyUpdate(resetSeed, g2SeedUpdate);
    expect(encodeDocStateVectorBase64(resetSeed)).toBe(
      encodeDocStateVectorBase64(g2Seed),
    );
    deliverArtifactDoc(resetLane, TARGET_EPOCH, G2_GUID, resetSeed);
    await freshTask.worker.flush();
    if (releaseHeldUpdate !== null) {
      // The reset's commit is issued behind the held original on the one
      // port, so nothing is answered until the release.
      expect(resetLane.updates).toHaveLength(0);
      releaseHeldUpdate();
      await freshTask.worker.flush();
    }
    await waitFor(() => expect(resetLane.updates).toHaveLength(1));
    expect(registry.peek(EPIC_ID)).toBe(freshTask.handle);
    expect(targetSession.bodyLanes.flatMap((lane) => lane.updates)).toEqual([
      g1Update,
    ]);
    if (releaseHeldUpdate !== null) {
      expect(g2Lane.updates).toHaveLength(0);
    }
    const resetUpdate = resetLane.updates.at(0);
    assertTestFixture(resetUpdate, "expected the G2 reset carry update");
    expect(resetUpdate.docGuid).toBe(G2_GUID);
    expect(Array.from(resetUpdate.update)).toEqual(Array.from(g2UpdateBytes));
    expect(
      freshTask.session.bodyLanes.flatMap((lane) => lane.updates),
    ).toHaveLength(releaseHeldUpdate === null ? 2 : 1);
    Y.applyUpdate(resetSeed, resetUpdate.update);
    const resetHostBody = resetSeed.getXmlFragment(
      artifactBodyFragmentName(ARTIFACT_ID),
    );
    expect(artifactParagraphTexts(resetHostBody)).toEqual([
      "published words",
      "outage word",
    ]);
    const resetFragment = freshTask.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(resetFragment, "expected the reset renderer body");
    expect(artifactParagraphTexts(resetFragment)).toEqual(
      artifactParagraphTexts(resetHostBody),
    );
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    expect(registry.retainedCountForTests(EPIC_ID)).toBeGreaterThan(0);

    const resetStateVector = encodeDocStateVectorBase64(resetSeed);
    const g1AckDoc = new Y.Doc();
    onTestFinished(() => g1AckDoc.destroy());
    Y.applyUpdate(g1AckDoc, Y.encodeStateAsUpdate(g1Seed));
    Y.applyUpdate(g1AckDoc, g1Update.update);
    await act(async () => {
      deliverArtifactDocAck(
        g1Lane,
        TARGET_EPOCH,
        G1_GUID,
        encodeDocStateVectorBase64(g1AckDoc),
      );
      await targetWorker.flush();
    });
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    expect(registry.retainedCountForTests(EPIC_ID)).toBeGreaterThan(0);
    await act(async () => {
      deliverArtifactDocAck(g2Lane, TARGET_EPOCH, G2_GUID, resetStateVector);
      await freshTask.worker.flush();
    });
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    expect(registry.retainedCountForTests(EPIC_ID)).toBeGreaterThan(0);
    await act(async () => {
      deliverArtifactDocAck(resetLane, TARGET_EPOCH, G2_GUID, resetStateVector);
      await freshTask.worker.flush();
    });
    await waitFor(() => {
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
      expect(registry.retainedCountForTests(EPIC_ID)).toBe(0);
      expect(freshTask.handle.store.getState().isDirty).toBe(false);
    });
    expect(registry.peek(EPIC_ID)).toBe(freshTask.handle);
    expect(targetSession.bodyLanes.flatMap((lane) => lane.updates)).toEqual([
      g1Update,
    ]);
    expect(resetLane.updates).toEqual([resetUpdate]);
  }

  it("retains a pool carry across target GUID replacement and same-GUID reset until the current ACK", async () =>
    verifyPoolCarryTargetGuidReset(false));

  it("answers a held G2 carry commit and the same-GUID reset commit behind it in issue order, applies the carry once and ends on the current ACK", async () =>
    verifyPoolCarryTargetGuidReset(true));

  it.each(generateCarryEventSchedules())(
    "retains authored body edits through a computer-pool-computer move with event order $label",
    async ({
      seed: scheduleSeed,
      beforeSupersession,
      afterSupersession,
      events,
    }) => {
      expect(events).toHaveLength(6);
      expect(new Set(events).size).toBe(6);
      const seed = `computer-pool-computer-${scheduleSeed}`;
      const rig = await openDirtyComputerBodyRig({
        epicId: `epic-progress-witness-${seed}`,
        tabId: `tab-progress-witness-${seed}`,
        artifactId: "spec-progress-witness",
        sourceEpoch: "progress-witness-source-epoch",
        sourceGuid: "progress-witness-source-guid",
        sourceClientId: 911,
        sourceEdit: null,
      });
      const registry = rig.registry;
      const sourceSession = rig.spy.sessions.at(0);
      assertPoolTaskLanes(sourceSession, "expected the original source lanes");
      const sourceFragment = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(sourceFragment, "expected the source editor document");
      const sourceDoc = sourceFragment.doc;
      assertTestFixture(sourceDoc, "expected the source editor Y.Doc");
      const publishedBase = Y.encodeStateAsUpdate(sourceDoc);
      const oracleDoc = new Y.Doc();
      onTestFinished(() => oracleDoc.destroy());
      Y.applyUpdate(oracleDoc, Y.encodeStateAsUpdate(sourceDoc));
      const owed = new Map<
        string,
        { update: Uint8Array; coverage: Uint8Array }
      >();
      let firstWordCoverage: string | null = null;
      const cutPins: Array<{
        readonly controller: AbortController;
        readonly pin: OpenEpicBodyCarryPin;
      }> = [];
      let latestSourceCuts: readonly {
        readonly sourceDocGuid: string;
        readonly baseUpdate: Uint8Array;
        readonly localUpdate: Uint8Array;
        readonly includedLocalSequence: number;
        readonly cutId: string;
        readonly binding: string;
        readonly ref: RendererBodyCutRef;
      }[] = [];
      const event = (name: string): string => `seed=${seed} event=${name}`;
      const recordPublicEdit = (name: string): void => {
        // This next public edit advances beyond the last immutable production
        // cut. Keep its edit bytes in the independent ledger until the next
        // worker cut is captured; do not mistake a stale cut for new coverage.
        latestSourceCuts = [];
        const before = Y.encodeStateVector(sourceDoc);
        appendArtifactParagraph(sourceFragment, name);
        const bytes = Y.encodeStateAsUpdate(sourceDoc, before);
        owed.set(name, {
          update: bytes,
          coverage: Y.encodeStateVector(sourceDoc),
        });
        Y.applyUpdate(oracleDoc, bytes);
        if (name === "first typed words") {
          firstWordCoverage = encodeDocStateVectorBase64(sourceDoc);
        }
        expect(
          artifactParagraphTexts(
            oracleDoc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
          ),
        ).toContain(name);
      };
      // This fixture checks completeness, source order, identities, and reconstruction together.
      // eslint-disable-next-line complexity
      const pinCurrentPublicCut = async (at: string): Promise<void> => {
        const controller = new AbortController();
        const cuts = rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId) ?? [];
        if (cuts.length === 0) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=no owed source cuts available for the held prefix`,
          );
        }
        const pin = rig.sourceHandle.pinBodyCarry?.(controller.signal, {
          artifactId: rig.artifactId,
          cuts,
          heldPrefix: true,
        });
        assertTestFixture(
          pin,
          `[progress witness] ${event(at)} invariant=production source cut pin unavailable`,
        );
        cutPins.push({ controller, pin });
        onTestFinished(() => controller.abort());
        let manifest: Awaited<typeof pin.manifest>;
        try {
          manifest = await pin.manifest;
        } catch (cause) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=production source cut capture failed`,
            { cause },
          );
        }
        const ordered = manifest.bodies
          .filter((body) => body.artifactId === rig.artifactId)
          .sort(
            (left, right) =>
              left.source.includedLocalSequence -
              right.source.includedLocalSequence,
          );
        const rendererOrder = cuts.map((cut) => [cut.sequence, cut.cutId]);
        const expectedCount = at.startsWith("second") ? 2 : 1;
        if (
          !manifest.complete ||
          ordered.length !== expectedCount ||
          ordered.some((body) => body.cutId === undefined) ||
          new Set(ordered.map((body) => body.cutId)).size !== expectedCount ||
          ordered.some(
            (body) =>
              body.source.sourceDocGuid !== "progress-witness-source-guid",
          ) ||
          ordered.some((body) => body.source.includedLocalSequence < 1) ||
          ordered
            .map((body) => body.source.includedLocalSequence)
            .some(
              (sequence, index, positions) =>
                index > 0 && sequence <= (positions[index - 1] ?? 0),
            ) ||
          !pin.isBindingCurrent() ||
          !pin.isCurrent() ||
          rig.sourceHandle.getBodyWriteBinding?.() !== pin.binding
        ) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=production returns distinct ordered worker owners with exact identities, complete history, and the current source binding`,
          );
        }
        const cutIdentities = ordered.map((body) => [
          body.source.includedLocalSequence,
          body.cutId,
        ]);
        const rendererIdentities = cuts.map((cut) => [cut.sequence, cut.cutId]);
        if (
          rendererOrder.length !== expectedCount ||
          cutIdentities.some(
            ([position, id], index) =>
              position !== rendererIdentities[index]?.[0] ||
              id !== rendererIdentities[index]?.[1],
          )
        ) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=worker owner IDs and positions do not match the exact authored source order`,
          );
        }
        const cutPeer = new Y.Doc();
        Y.applyUpdate(
          cutPeer,
          ordered[0]?.source.baseUpdate ?? new Uint8Array(),
        );
        for (const body of ordered)
          Y.applyUpdate(cutPeer, body.source.localUpdate);
        const cutJson = JSON.stringify(
          cutPeer
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        );
        const oracleJson = JSON.stringify(
          oracleDoc
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        );
        cutPeer.destroy();
        if (cutJson !== oracleJson) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=ordered distinct worker owner inputs do not reconstruct the independent authored oracle (cut=${cutJson}; oracle=${oracleJson})`,
          );
        }
        latestSourceCuts = ordered.map((body) => {
          const ref = cuts.find((cut) => cut.cutId === body.cutId);
          assertTestFixture(
            ref,
            "expected the renderer ref matching the worker owner",
          );
          return {
            ...body.source,
            cutId: body.cutId ?? "",
            binding: pin.binding,
            ref,
          };
        });
      };
      const assertPinnedSourceCut = (at: string): void => {
        if (latestSourceCuts.length === 0) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=no production source cuts retain authored bases and local updates`,
          );
        }
        const recovered = new Y.Doc();
        const first = latestSourceCuts[0];
        assertTestFixture(first, "expected first ordered source cut");
        Y.applyUpdate(recovered, first.baseUpdate);
        for (const cut of latestSourceCuts)
          Y.applyUpdate(recovered, cut.localUpdate);
        const recoveredJson = JSON.stringify(
          recovered
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        );
        recovered.destroy();
        const oracleJson = JSON.stringify(
          oracleDoc
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        );
        if (recoveredJson !== oracleJson) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=ordered worker source inputs no longer reconstruct every outstanding edit`,
          );
        }
      };

      const assertCurrentDestinationTarget = (
        current: OpenEpicStoreHandle,
        docGuid: string,
        at: string,
      ): void => {
        const target = current.getBodyTarget?.(rig.artifactId);
        if (
          target === null ||
          target === undefined ||
          target.docGuid !== docGuid ||
          target.attachment.length === 0 ||
          current !== registry.peek(rig.epicId)
        ) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=current host has no exact body target attachment for ${docGuid}`,
          );
        }
      };
      const assertCurrentDemand = (
        at: string,
        current: OpenEpicStoreHandle,
        session: CapturedPoolTaskSession,
        expectedEpoch: string,
      ): void => {
        const detail = event(at);
        const activeLane = session.bodyLanes.find(
          (lane) =>
            lane.artifactId === rig.artifactId &&
            lane.authorityEpoch === expectedEpoch &&
            !lane.closed,
        );
        if (
          registry.peek(rig.epicId) !== current ||
          activeLane === undefined ||
          !session.bodyLanes.includes(activeLane) ||
          typeof activeLane.callbacks.onDoc !== "function" ||
          typeof activeLane.callbacks.onDocAck !== "function"
        ) {
          throw new Error(
            `[progress witness] ${detail} invariant=current eligible handle has no live body demand or target-specific wake-up for epoch ${expectedEpoch} before reading body state`,
          );
        }
      };
      const registeredCustodyOwners = (
        at: string,
        current: OpenEpicStoreHandle,
      ): Map<OpenEpicStoreHandle, string> => {
        const detail = event(at);
        const heldBody = registry.heldArtifactBody(rig.epicId, rig.artifactId);
        const carriedSources = registry.bodyCarrySources(rig.epicId);
        if (
          current !== rig.sourceHandle &&
          !carriedSources.includes(rig.sourceHandle) &&
          heldBody?.source !== rig.sourceHandle
        ) {
          throw new Error(
            `[progress witness] ${detail} invariant=original source cut owner was released before attributable destination coverage`,
          );
        }
        const custodyOwners = new Map<OpenEpicStoreHandle, string>([
          [current, "current handle"],
          ...carriedSources.map(
            (owner, index) =>
              [owner, `registered carry source ${index}`] as const,
          ),
          ...(heldBody === null
            ? []
            : [[heldBody.source, "registered held body source"] as const]),
        ]);
        if (custodyOwners.size === 0) {
          throw new Error(
            `[progress witness] ${detail} invariant=no live owner for outstanding edit`,
          );
        }
        return custodyOwners;
      };
      const assertOwedBytesHaveRegisteredOwner = (
        at: string,
        custodyOwners: Map<OpenEpicStoreHandle, string>,
      ): void => {
        const detail = event(at);
        const ownerDocs = Array.from(custodyOwners.entries()).flatMap(
          ([handle, ownerLabel]) => {
            const fragment = handle.store
              .getState()
              .getArtifactFragment(rig.artifactId);
            return fragment === null
              ? []
              : [
                  {
                    ownerLabel,
                    body: fragment,
                    doc: fragment.doc,
                  },
                ];
          },
        );
        const oracleText = JSON.stringify(
          oracleDoc
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        );
        const oracleParagraphs = artifactParagraphTexts(
          oracleDoc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        );
        const recoveredDoc = new Y.Doc();
        Y.applyUpdate(recoveredDoc, publishedBase);
        for (const owedEdit of owed.values()) {
          Y.applyUpdate(recoveredDoc, owedEdit.update);
        }
        const exactOwners = ownerDocs.flatMap(({ body, ownerLabel }) => {
          if (JSON.stringify(body.toJSON()) === oracleText) {
            return [ownerLabel];
          }
          return [];
        });
        const recoveredParagraphs = artifactParagraphTexts(
          recoveredDoc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        );
        if (
          JSON.stringify(recoveredParagraphs) !==
            JSON.stringify(oracleParagraphs) ||
          JSON.stringify(
            recoveredDoc
              .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
              .toJSON(),
          ) !== oracleText
        ) {
          recoveredDoc.destroy();
          throw new Error(
            `[progress witness] ${detail} invariant=exact outstanding update bytes cannot reconstruct the independent oracle`,
          );
        }
        recoveredDoc.destroy();
        for (const word of owed.keys()) {
          if (
            !oracleParagraphs.includes(word) ||
            !oracleText.includes(word) ||
            exactOwners.length === 0
          ) {
            throw new Error(
              `[progress witness] ${detail} invariant=outstanding edit bytes absent from a single registered owner: ${word}`,
            );
          }
        }
      };
      const assertProgress = (
        at: string,
        current: OpenEpicStoreHandle,
        session: CapturedPoolTaskSession,
        expectedEpoch: string,
      ): void => {
        assertCurrentDemand(at, current, session, expectedEpoch);
        const owners = registeredCustodyOwners(at, current);
        assertOwedBytesHaveRegisteredOwner(at, owners);
        if (latestSourceCuts.length > 0) assertPinnedSourceCut(at);
      };

      const assertRegisteredOwedBytesBeforeDrain = (
        at: string,
        current: OpenEpicStoreHandle,
      ): void => {
        if (registry.peek(rig.epicId) !== current) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=current handle changed before callback drain`,
          );
        }
        const expected = artifactParagraphTexts(
          oracleDoc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        );
        const expectedBodyJson = JSON.stringify(
          oracleDoc
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        );
        const heldBody = registry.heldArtifactBody(rig.epicId, rig.artifactId);
        const registeredOwners = new Map<OpenEpicStoreHandle, string>([
          [current, "current handle"],
          ...registry
            .bodyCarrySources(rig.epicId)
            .map((owner) => [owner, "registered carry source"] as const),
          ...(heldBody === null
            ? []
            : [[heldBody.source, "registered held body source"] as const]),
        ]);
        const exactOwners: string[] = [];
        for (const [owner, label] of registeredOwners) {
          const body = owner.store
            .getState()
            .getArtifactFragment(rig.artifactId);
          if (body === null) continue;
          if (
            JSON.stringify(artifactParagraphTexts(body)) ===
              JSON.stringify(expected) &&
            JSON.stringify(body.toJSON()) === expectedBodyJson
          ) {
            exactOwners.push(label);
          }
        }
        if (exactOwners.length === 0) {
          throw new Error(
            `[progress witness] ${event(at)} invariant=no registered owner contains the authored outstanding body before callback drain`,
          );
        }
        assertPinnedSourceCut(at);
      };

      recordPublicEdit("first typed words");
      assertProgress(
        "first public edit before worker drain",
        rig.sourceHandle,
        sourceSession,
        "progress-witness-source-epoch",
      );
      const sourceWorker = rig.spy.workers.at(0);
      assertTestFixture(sourceWorker, "expected the source worker");
      await sourceWorker.flush();
      await waitFor(() => expect(rig.sourceLane.updates).toHaveLength(1));
      await pinCurrentPublicCut("first authored cut pinned");
      recordPublicEdit("more words before pool proof");
      assertProgress(
        "second public edit before worker drain",
        rig.sourceHandle,
        sourceSession,
        "progress-witness-source-epoch",
      );
      await sourceWorker.flush();
      await pinCurrentPublicCut("second authored cut pinned");
      assertProgress(
        "computer edits before pool reservation",
        rig.sourceHandle,
        sourceSession,
        "progress-witness-source-epoch",
      );
      const firstSourceUpdate = rig.sourceLane.updates.at(0);
      assertTestFixture(firstSourceUpdate, "expected the first source write");
      const firstSourceGuid = firstSourceUpdate.docGuid;
      assertTestFixture(
        firstSourceGuid,
        "expected the first source write GUID",
      );
      const sourceCoverage = firstWordCoverage;
      assertTestFixture(sourceCoverage, "expected first-word coverage");

      const poolGuid = "progress-witness-pool-guid";
      const poolGrantPromise = gateNextRuntimeWorkerBodyCarryAdmission(
        rig.spy,
        "reply",
        "prepare",
        poolGuid,
      );
      const pool = await openPoolCarrySuccessorWithDemand(
        rig,
        "progress-witness-pool-epoch",
        false,
        event("pool target-specific wake-up"),
      );
      const releasePoolBody = pool.handle.store
        .getState()
        .acquireArtifactBodyLease(rig.artifactId);
      onTestFinished(releasePoolBody);
      assertProgress(
        "pool demand installed before proof read",
        pool.handle,
        pool.session,
        "progress-witness-pool-epoch",
      );

      const poolSeed = new Y.Doc();
      Y.applyUpdate(poolSeed, publishedBase);
      onTestFinished(() => poolSeed.destroy());
      deliverArtifactDoc(
        pool.firstLane,
        "progress-witness-pool-epoch",
        poolGuid,
        poolSeed,
      );
      await pool.worker.flush();
      const poolGrantGate = await poolGrantPromise;
      if (
        !poolGrantGate
          .observedRequests()
          .some(
            (request) =>
              request.admission === "prepare" && request.docGuid === poolGuid,
          )
      ) {
        throw new Error(
          `[progress witness] ${event("pool proof read after worker drain")} invariant=real pool worker emitted no exact-GUID prepared carry admission`,
        );
      }
      if (poolGrantGate.heldEvidence(0) === null) {
        throw new Error(
          `[progress witness] ${event("pool prepare reply after worker drain")} invariant=exact prepared carry reply was not held after the controlled worker drain`,
        );
      }
      const supersededPoolPrepare = await poolGrantGate.waitUntilHeld(0);
      expect(supersededPoolPrepare.admission).toBe("prepare");
      expect(supersededPoolPrepare.docGuid).toBe(poolGuid);
      assertTestFixture(
        supersededPoolPrepare.update,
        "expected the prepared pool carry bytes",
      );
      expect(
        supersededPoolPrepare.reply,
        event("pool prepare reply held before supersession"),
      ).toEqual({ covered: false, admitted: true });
      const preparedPeer = new Y.Doc();
      Y.applyUpdate(preparedPeer, publishedBase);
      Y.applyUpdate(preparedPeer, supersededPoolPrepare.update);
      expect(
        artifactParagraphTexts(
          preparedPeer.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
        event("prepared pool carry payload"),
      ).toEqual(
        artifactParagraphTexts(
          oracleDoc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      );
      preparedPeer.destroy();
      if (pool.firstLane.updates.length !== 0) {
        throw new Error(
          `[progress witness] ${event("pool proof before grant refusal")} invariant=prepared carry was placed before its superseded grant was refused`,
        );
      }
      assertProgress(
        "pool proof while prepared grant is held",
        pool.handle,
        pool.session,
        "progress-witness-pool-epoch",
      );
      const processBeforeSupersessionEvents = async (): Promise<void> => {
        for (const eventName of beforeSupersession) {
          if (eventName === "proof withdrawal") {
            reportBodyMoved(pool.firstLane, "progress-witness-pool-epoch");
            assertRegisteredOwedBytesBeforeDrain(
              "proof withdrawal before worker drain",
              pool.handle,
            );
            if (
              supersededPoolPrepare.admission !== "prepare" ||
              supersededPoolPrepare.reply?.admitted !== true ||
              supersededPoolPrepare.reply.covered
            ) {
              throw new Error(
                `[progress witness] ${event("proof withdrawal before worker drain")} invariant=specific prepared carry reply is no longer the outstanding operation`,
              );
            }
            await pool.worker.flush();
            await waitFor(() => {
              if (pool.session.bodyLanes.at(1) === undefined) {
                throw new Error(
                  `[progress witness] ${event("proof withdrawal after worker drain")} invariant=withdrawal did not open a replacement body lane`,
                );
              }
            });
            const replacementLane = pool.session.bodyLanes.find(
              (lane) =>
                lane !== pool.firstLane &&
                lane.artifactId === rig.artifactId &&
                lane.authorityEpoch === "progress-witness-pool-epoch" &&
                !lane.closed,
            );
            assertTestFixture(
              replacementLane,
              `[progress witness] ${event("proof withdrawal after worker drain")} invariant=exact live replacement lane absent`,
            );
            if (
              replacementLane === pool.firstLane ||
              replacementLane.closed ||
              replacementLane.artifactId !== rig.artifactId ||
              replacementLane.authorityEpoch !==
                "progress-witness-pool-epoch" ||
              typeof replacementLane.callbacks.onDoc !== "function"
            ) {
              throw new Error(
                `[progress witness] ${event("proof withdrawal")} invariant=withdrawal did not install the exact replacement lane and wake-up`,
              );
            }
            assertProgress(
              "pool proof withdrawn before computer supersession",
              pool.handle,
              pool.session,
              "progress-witness-pool-epoch",
            );
          } else {
            assertTestFixture(
              rig.releaseSourceBody,
              "expected the outgoing source lease",
            );
            rig.releaseSourceBody();
            assertProgress(
              "outgoing lease release before worker drain",
              pool.handle,
              pool.session,
              "progress-witness-pool-epoch",
            );
            await Promise.all([sourceWorker.flush(), pool.worker.flush()]);
            assertProgress(
              "outgoing lease released while pool demand remains",
              pool.handle,
              pool.session,
              "progress-witness-pool-epoch",
            );
          }
        }
      };
      await processBeforeSupersessionEvents();

      const prepareFirstComputerReturn = async (): Promise<{
        readonly computerSession: CapturedPoolTaskSession;
        readonly computerHandle: OpenEpicStoreHandle;
        readonly firstComputerLane: CapturedPoolBodyLane;
      }> => {
        setTestEffectiveHost("host-b", true);
        await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
        const computerSession = rig.spy.sessions.at(2);
        assertPoolTaskLanes(
          computerSession,
          "expected the returning computer lanes",
        );
        await failPoolTask(pool.session, pool.handle);
        act(() => {
          computerSession.status.onConnectionStatus("open", null, null, null);
          computerSession.state.onConnectionStatus("open", null, null, null);
          computerSession.status.onSnapshot(
            statusLaneSnapshot("progress-witness-computer-epoch"),
            true,
          );
          computerSession.state.onSnapshot(
            poolStateSnapshotWithArtifact({
              authorityEpoch: "progress-witness-computer-epoch",
              title: "Body carry race successor",
              artifactId: rig.artifactId,
              artifactKind: undefined,
              includeParent: undefined,
            }),
          );
        });
        const currentAfterComputerSnapshot = registry.peek(rig.epicId);
        if (currentAfterComputerSnapshot === null) {
          throw new Error(
            `[progress witness] ${event("first computer snapshot applied")} invariant=no current handle immediately after target snapshot`,
          );
        }
        assertRegisteredOwedBytesBeforeDrain(
          "first computer snapshot before handle wait",
          currentAfterComputerSnapshot,
        );
        await waitFor(() => {
          const current = registry.peek(rig.epicId);
          if (current === null || current === pool.handle) {
            throw new Error(
              `[progress witness] ${event("first computer handle eligible")} invariant=host supersession did not install the returning computer handle`,
            );
          }
        });
        const computerHandle = registry.peek(rig.epicId);
        assertTestFixture(
          computerHandle,
          "expected the returning computer handle",
        );
        expect(
          computerHandle.hostId,
          event("first computer eligibility host"),
        ).toBe("host-b");
        assertRegisteredOwedBytesBeforeDrain(
          "first computer handle eligible before view lease",
          computerHandle,
        );
        const releaseComputerBody = computerHandle.store
          .getState()
          .acquireArtifactBodyLease(rig.artifactId);
        onTestFinished(releaseComputerBody);
        await waitFor(() => {
          const lane = computerSession.bodyLanes.find(
            (candidate) =>
              candidate.artifactId === rig.artifactId &&
              candidate.authorityEpoch === "progress-witness-computer-epoch" &&
              !candidate.closed,
          );
          if (lane === undefined) {
            throw new Error(
              `[progress witness] ${event("first computer body demand")} invariant=no exact live body lane/wake-up at the current host`,
            );
          }
        });
        const firstComputerLane = computerSession.bodyLanes.find(
          (candidate) =>
            candidate.artifactId === rig.artifactId &&
            candidate.authorityEpoch === "progress-witness-computer-epoch" &&
            !candidate.closed,
        );
        assertTestFixture(
          firstComputerLane,
          `[progress witness] ${event("first computer body demand")} invariant=exact live lane absent`,
        );
        assertProgress(
          "returning computer demand installed before proof read",
          computerHandle,
          computerSession,
          "progress-witness-computer-epoch",
        );
        const hasFirstFrameWakeup =
          computerSession.bodyLanes.includes(firstComputerLane) &&
          !firstComputerLane.closed &&
          firstComputerLane.artifactId === rig.artifactId &&
          typeof firstComputerLane.callbacks.onDoc === "function";
        if (!hasFirstFrameWakeup) {
          throw new Error(
            `[progress witness] ${event("first returned computer frame withheld")} invariant=no live target-specific body wake-up installed before reading body state`,
          );
        }
        return { computerSession, computerHandle, firstComputerLane };
      };
      const { computerSession, computerHandle, firstComputerLane } =
        await prepareFirstComputerReturn();
      const owedWords = Array.from(owed.keys());
      const deliverTargetReady =
        async (): Promise<FirstComputerFrameResult> => {
          const waitingState = computerHandle.store.getState();
          const waitingAvailability = waitingState.getArtifactBodyAvailability(
            rig.artifactId,
          );
          const waitingFragment = waitingState.getArtifactFragment(
            rig.artifactId,
          );
          if (
            waitingAvailability !== "unavailable" ||
            waitingFragment !== null
          ) {
            throw new Error(
              "[progress witness] " +
                event("first returned computer frame withheld") +
                " invariant=body state is not truthful while the real first frame is withheld (state=" +
                waitingAvailability +
                ", fragment=" +
                (waitingFragment === null ? "absent" : "present") +
                ")",
            );
          }
          expect(
            registry.hasUnsyncedEdits(rig.epicId),
            event("withheld frame dirty state"),
          ).toBe(true);
          const { result: syncPill } = renderHook(
            () => useEpicSyncPillState(),
            {
              wrapper: ({ children }) => (
                <EpicSessionContext.Provider value={computerHandle}>
                  {children}
                </EpicSessionContext.Provider>
              ),
            },
          );
          expect(syncPill.current, event("withheld frame sync indicator")).toBe(
            "reconnecting",
          );
          assertProgress(
            "first returned computer frame withheld",
            computerHandle,
            computerSession,
            "progress-witness-computer-epoch",
          );
          expect(
            firstComputerLane.updates,
            event("first returned computer frame withheld"),
          ).toHaveLength(0);

          const computerSeed = new Y.Doc();
          Y.applyUpdate(computerSeed, publishedBase);
          onTestFinished(() => computerSeed.destroy());
          const computerGuid = "progress-witness-computer-guid";
          const firstPlacementBaseline = firstComputerLane.updates.length;
          deliverArtifactDoc(
            firstComputerLane,
            "progress-witness-computer-epoch",
            computerGuid,
            computerSeed,
          );
          assertProgress(
            "first target-ready callback before worker drain",
            computerHandle,
            computerSession,
            "progress-witness-computer-epoch",
          );
          expect(
            firstComputerLane.updates.length,
            event("first target-ready callback before worker drain"),
          ).toBe(firstPlacementBaseline);
          const computerWorker = rig.spy.workers.at(2);
          assertTestFixture(
            computerWorker,
            "expected the returning computer worker",
          );
          await computerWorker.flush();
          const firstFramePlacements = firstComputerLane.updates.slice(
            firstPlacementBaseline,
          );
          if (firstFramePlacements.length === 0) {
            throw new Error(
              "[progress witness] " +
                event("first computer frame delivered") +
                " invariant=real frame produced no newly captured placement for uncovered bytes",
            );
          }
          for (const placement of firstFramePlacements) {
            if (placement.docGuid !== computerGuid) {
              throw new Error(
                "[progress witness] " +
                  event("first computer frame delivered") +
                  " invariant=placement belongs to unexpected docGuid " +
                  placement.docGuid,
              );
            }
          }
          assertCurrentDestinationTarget(
            computerHandle,
            computerGuid,
            "first computer host-bound placement",
          );
          assertProgress(
            "first computer proof delivered before replay drain",
            computerHandle,
            computerSession,
            "progress-witness-computer-epoch",
          );
          const targetFragment = computerHandle.store
            .getState()
            .getArtifactFragment(rig.artifactId);
          assertTestFixture(
            targetFragment,
            "expected the delivered computer body",
          );
          const targetParagraphs = artifactParagraphTexts(targetFragment);
          const firstAttemptPeer = new Y.Doc();
          Y.applyUpdate(firstAttemptPeer, publishedBase);
          onTestFinished(() => firstAttemptPeer.destroy());
          const firstAttemptPeerBody = firstAttemptPeer.getXmlFragment(
            artifactBodyFragmentName(rig.artifactId),
          );
          for (const placement of firstFramePlacements) {
            Y.applyUpdate(firstAttemptPeer, placement.update);
          }
          const firstAttemptPeerText =
            artifactParagraphTexts(firstAttemptPeerBody);
          expect(targetParagraphs, event("computer target body")).toEqual([
            "published words",
            ...owedWords,
          ]);
          expect(
            firstAttemptPeerText,
            event("first attempt peer drain"),
          ).toEqual(["published words", ...owedWords]);
          for (const word of owedWords) {
            expect(
              firstAttemptPeerText.filter((paragraph) => paragraph === word),
              event("first attempt peer word count"),
            ).toHaveLength(1);
          }
          expect(
            JSON.stringify(targetParagraphs),
            event("computer target semantic result"),
          ).toBe(JSON.stringify(["published words", ...owedWords]));
          const firstComputerUpdate = firstFramePlacements.at(0);
          assertTestFixture(
            firstComputerUpdate,
            "expected first computer write",
          );
          expect(
            registry.hasUnsyncedEdits(rig.epicId),
            event("first placement before ACK"),
          ).toBe(true);
          return {
            firstComputerUpdate,
            firstComputerCoverage: encodeDocStateVectorBase64(firstAttemptPeer),
          };
        };

      const processAfterSupersessionEvents =
        async (): Promise<FirstComputerFrameResult> => {
          let firstFrame: FirstComputerFrameResult | null = null;
          for (const eventName of afterSupersession) {
            if (eventName === "refused capture") {
              poolGrantGate.release(0);
              if (registry.peek(rig.epicId) !== computerHandle) {
                throw new Error(
                  "[progress witness] " +
                    event("superseded pool grant refused") +
                    " invariant=old prepared grant displaced the current computer handle",
                );
              }
              expect(
                pool.firstLane.updates,
                event("superseded pool grant before worker drain"),
              ).toHaveLength(0);
              assertProgress(
                "superseded pool grant released before worker drain",
                computerHandle,
                computerSession,
                "progress-witness-computer-epoch",
              );
              await pool.worker.flush();
              expect(
                pool.firstLane.updates,
                event("superseded pool refusal after worker drain"),
              ).toHaveLength(0);
              assertProgress(
                "superseded pool grant refusal after worker drain",
                computerHandle,
                computerSession,
                "progress-witness-computer-epoch",
              );
            } else if (eventName === "stale ACK") {
              act(() => {
                deliverArtifactDocAck(
                  rig.sourceLane,
                  "progress-witness-source-epoch",
                  firstSourceGuid,
                  sourceCoverage,
                );
              });
              assertProgress(
                "stale source ACK before worker drain",
                computerHandle,
                computerSession,
                "progress-witness-computer-epoch",
              );
              await act(async () => sourceWorker.flush());
              const [firstCut, secondCut] = latestSourceCuts;
              assertTestFixture(firstCut, "expected first authored worker cut");
              assertTestFixture(
                secondCut,
                "expected second authored worker cut",
              );
              expect(secondCut.ref.isOwed()).toBe(true);
              const stillOwed =
                rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId) ?? [];
              expect(stillOwed).toContain(secondCut.ref);
            } else {
              if (firstFrame !== null) {
                throw new Error(
                  "[progress witness] " +
                    event("target-ready") +
                    " invariant=generated schedule delivered the target frame twice",
                );
              }
              firstFrame = await deliverTargetReady();
            }
            assertProgress(
              AFTER_SUPERSESSION_PROGRESS_EVENT[eventName],
              computerHandle,
              computerSession,
              "progress-witness-computer-epoch",
            );
          }
          if (firstFrame === null) {
            throw new Error(
              "[progress witness] " +
                event("target-ready") +
                " invariant=generated schedule omitted the target-ready event",
            );
          }
          return firstFrame;
        };
      const firstFrame = await processAfterSupersessionEvents();
      const { firstComputerUpdate, firstComputerCoverage } = firstFrame;
      const firstComputerGuid = firstComputerUpdate.docGuid;
      assertTestFixture(
        firstComputerGuid,
        "expected the first returning computer update GUID",
      );
      const computerWorker = rig.spy.workers.at(2);
      assertTestFixture(
        computerWorker,
        "expected the first returning computer worker",
      );

      const runSecondRestartAndAckSequence = async (): Promise<void> => {
        // A second serving-host restart loses the first computer attachment
        // before its ACK. The next reader starts from the published base.
        setTestEffectiveHost("host-a", true);
        assertRegisteredOwedBytesBeforeDrain(
          "second restart requested before callback drain",
          computerHandle,
        );
        await waitFor(() => expect(rig.spy.sessions).toHaveLength(4));
        const secondComputerSession = rig.spy.sessions.at(3);
        assertPoolTaskLanes(
          secondComputerSession,
          "expected the second returning computer lanes",
        );
        act(() => {
          secondComputerSession.status.onConnectionStatus(
            "open",
            null,
            null,
            null,
          );
          secondComputerSession.state.onConnectionStatus(
            "open",
            null,
            null,
            null,
          );
          secondComputerSession.status.onSnapshot(
            statusLaneSnapshot("progress-witness-computer-return-2-epoch"),
            true,
          );
          secondComputerSession.state.onSnapshot(
            poolStateSnapshotWithArtifact({
              authorityEpoch: "progress-witness-computer-return-2-epoch",
              title: "Body carry race successor",
              artifactId: rig.artifactId,
              artifactKind: undefined,
              includeParent: undefined,
            }),
          );
        });
        const currentAfterSecondSnapshot = registry.peek(rig.epicId);
        if (currentAfterSecondSnapshot === null) {
          throw new Error(
            `[progress witness] ${event("second restart snapshot applied")} invariant=no current handle immediately after target snapshot`,
          );
        }
        assertRegisteredOwedBytesBeforeDrain(
          "second restart snapshot before handle wait",
          currentAfterSecondSnapshot,
        );
        await waitFor(() => {
          const current = registry.peek(rig.epicId);
          if (current === null || current === computerHandle) {
            throw new Error(
              `[progress witness] ${event("second computer handle eligible")} invariant=second host restart did not install a new serving handle`,
            );
          }
        });
        const secondComputerHandle = registry.peek(rig.epicId);
        assertTestFixture(
          secondComputerHandle,
          "expected the second returning computer handle",
        );
        const heldAtSecondRestart = registry.heldArtifactBody(
          rig.epicId,
          rig.artifactId,
        );
        assertTestFixture(heldAtSecondRestart, "expected the held display");
        expect(
          heldAtSecondRestart.source,
          event("second restart holds the displayed source"),
        ).toBe(computerHandle);
        const sourceMountedBodies = computerHandle.mountedBodyIds;
        const successorMountedBodies = secondComputerHandle.mountedBodyIds;
        assertTestFixture(
          sourceMountedBodies,
          "expected the source mount reader",
        );
        assertTestFixture(
          successorMountedBodies,
          "expected the successor mount reader",
        );
        expect(
          sourceMountedBodies(),
          event("displayed source remains mounted before the second seed"),
        ).toContain(rig.artifactId);
        expect(
          secondComputerHandle.hostId,
          event("second computer eligibility host"),
        ).toBe("host-a");
        assertRegisteredOwedBytesBeforeDrain(
          "second computer handle eligible before view lease",
          secondComputerHandle,
        );
        const releaseSecondComputerBody = secondComputerHandle.store
          .getState()
          .acquireArtifactBodyLease(rig.artifactId);
        onTestFinished(releaseSecondComputerBody);
        await waitFor(() => {
          const lane = secondComputerSession.bodyLanes.find(
            (candidate) =>
              candidate.artifactId === rig.artifactId &&
              candidate.authorityEpoch ===
                "progress-witness-computer-return-2-epoch" &&
              !candidate.closed,
          );
          if (lane === undefined) {
            throw new Error(
              `[progress witness] ${event("second restart body demand")} invariant=no exact live body lane/wake-up at the current host`,
            );
          }
        });
        const secondComputerLane = secondComputerSession.bodyLanes.find(
          (candidate) =>
            candidate.artifactId === rig.artifactId &&
            candidate.authorityEpoch ===
              "progress-witness-computer-return-2-epoch" &&
            !candidate.closed,
        );
        assertTestFixture(
          secondComputerLane,
          `[progress witness] ${event("second restart body demand")} invariant=exact live lane absent`,
        );
        assertProgress(
          "second restart demand installed before proof read",
          secondComputerHandle,
          secondComputerSession,
          "progress-witness-computer-return-2-epoch",
        );
        const firstComputerWorker = rig.spy.workers.at(2);
        assertTestFixture(
          firstComputerWorker,
          "expected the first returning computer worker",
        );
        act(() => {
          deliverArtifactDocAck(
            firstComputerLane,
            "progress-witness-computer-epoch",
            firstComputerGuid,
            firstComputerCoverage,
          );
        });
        expect(
          registry.hasUnsyncedEdits(rig.epicId),
          event("stale first computer ACK before worker drain"),
        ).toBe(true);
        assertRegisteredOwedBytesBeforeDrain(
          "stale first computer ACK before worker drain",
          secondComputerHandle,
        );
        await act(async () => firstComputerWorker.flush());
        expect(
          registry.hasUnsyncedEdits(rig.epicId),
          event("stale first computer ACK after worker drain"),
        ).toBe(true);
        assertProgress(
          "stale first computer ACK after second restart",
          secondComputerHandle,
          secondComputerSession,
          "progress-witness-computer-return-2-epoch",
        );

        // This second reader starts from the published base again. It must
        // receive the uncovered edits as a new placement from this attachment;
        // the first reader's already-updated peer cannot satisfy this check.
        const secondStablePeer = new Y.Doc();
        Y.applyUpdate(secondStablePeer, publishedBase);
        onTestFinished(() => secondStablePeer.destroy());
        const secondComputerSeed = new Y.Doc();
        Y.applyUpdate(secondComputerSeed, publishedBase);
        onTestFinished(() => secondComputerSeed.destroy());
        const secondComputerGuid = "progress-witness-computer-return-2-guid";
        const secondComputerWakeup =
          !secondComputerLane.closed &&
          secondComputerLane.artifactId === rig.artifactId &&
          typeof secondComputerLane.callbacks.onDoc === "function";
        if (!secondComputerWakeup) {
          throw new Error(
            `[progress witness] ${event("second restart frame withheld")} invariant=no target-specific wake-up installed before reading body state`,
          );
        }
        const secondWaitingState = secondComputerHandle.store.getState();
        const secondWaitingAvailability =
          secondWaitingState.getArtifactBodyAvailability(rig.artifactId);
        const secondWaitingFragment = secondWaitingState.getArtifactFragment(
          rig.artifactId,
        );
        if (
          secondWaitingAvailability !== "unavailable" ||
          secondWaitingFragment !== null
        ) {
          throw new Error(
            `[progress witness] ${event("second restart frame withheld")} invariant=body state is not truthful before its first frame (state=${secondWaitingAvailability}, fragment=${secondWaitingFragment === null ? "absent" : "present"})`,
          );
        }
        const secondPlacementBaseline = secondComputerLane.updates.length;
        if (secondPlacementBaseline !== 0) {
          throw new Error(
            `[progress witness] ${event("second restart frame withheld")} invariant=lane placed an update before the real restart frame`,
          );
        }
        deliverArtifactDoc(
          secondComputerLane,
          "progress-witness-computer-return-2-epoch",
          secondComputerGuid,
          secondComputerSeed,
        );
        assertRegisteredOwedBytesBeforeDrain(
          "second target-ready callback before worker drain",
          secondComputerHandle,
        );
        if (secondComputerLane.updates.length !== secondPlacementBaseline) {
          throw new Error(
            `[progress witness] ${event("second target-ready before worker drain")} invariant=placement appeared before the genuine frame's worker operation was drained`,
          );
        }
        const secondComputerWorker = rig.spy.workers.at(3);
        assertTestFixture(
          secondComputerWorker,
          "expected the second returning computer worker",
        );
        await secondComputerWorker.flush();
        const secondFramePlacements = secondComputerLane.updates.slice(
          secondPlacementBaseline,
        );
        if (secondFramePlacements.length === 0) {
          throw new Error(
            `[progress witness] ${event("second restart frame delivered")} invariant=current restart produced no newly captured placement for the uncovered edit bytes`,
          );
        }
        for (const placement of secondFramePlacements) {
          if (placement.docGuid !== secondComputerGuid) {
            throw new Error(
              `[progress witness] ${event("second restart frame delivered")} invariant=placement belongs to unexpected docGuid ${placement.docGuid}`,
            );
          }
        }
        assertCurrentDestinationTarget(
          secondComputerHandle,
          secondComputerGuid,
          "second computer host-bound placement",
        );
        assertProgress(
          "second restart exact placement before body read",
          secondComputerHandle,
          secondComputerSession,
          "progress-witness-computer-return-2-epoch",
        );
        const secondTargetFragment = secondComputerHandle.store
          .getState()
          .getArtifactFragment(rig.artifactId);
        assertTestFixture(
          secondTargetFragment,
          "expected the second delivered computer body",
        );
        const secondTargetParagraphs =
          artifactParagraphTexts(secondTargetFragment);
        const secondStablePeerBody = secondStablePeer.getXmlFragment(
          artifactBodyFragmentName(rig.artifactId),
        );
        for (const placement of secondFramePlacements) {
          Y.applyUpdate(secondStablePeer, placement.update);
        }
        const finalPeerText = artifactParagraphTexts(secondStablePeerBody);
        expect(secondTargetParagraphs, event("second target body")).toEqual([
          "published words",
          ...owedWords,
        ]);
        expect(
          finalPeerText,
          event("second computer stable peer drain"),
        ).toEqual(["published words", ...owedWords]);
        for (const word of owedWords) {
          expect(
            finalPeerText.filter((paragraph) => paragraph === word),
            event("second peer word count"),
          ).toHaveLength(1);
        }
        expect(
          JSON.stringify(secondTargetParagraphs),
          event("second target semantic result"),
        ).toBe(JSON.stringify(["published words", ...owedWords]));
        expect(
          secondFramePlacements.length,
          event("new attachment replay count"),
        ).toBeGreaterThan(0);
        expect(
          registry.hasUnsyncedEdits(rig.epicId),
          event("second placement before ACK"),
        ).toBe(true);
        assertProgress(
          "second computer placement before current ACK",
          secondComputerHandle,
          secondComputerSession,
          "progress-witness-computer-return-2-epoch",
        );
        const currentCoverage = encodeDocStateVectorBase64(secondStablePeer);
        const allBodyLanes = () =>
          rig.spy.sessions.flatMap((session) => session.bodyLanes);
        const placementCountsBeforeStaleAcks = new Map(
          allBodyLanes().map((lane) => [lane, lane.updates.length] as const),
        );
        await act(async () => {
          deliverArtifactDocAck(
            rig.sourceLane,
            "progress-witness-source-epoch",
            firstSourceGuid,
            sourceCoverage,
          );
          deliverArtifactDocAck(
            pool.firstLane,
            "progress-witness-pool-epoch",
            poolGuid,
            firstComputerCoverage,
          );
          deliverArtifactDocAck(
            firstComputerLane,
            "progress-witness-computer-epoch",
            firstComputerGuid,
            firstComputerCoverage,
          );
          await Promise.all([
            sourceWorker.flush(),
            pool.worker.flush(),
            computerWorker.flush(),
          ]);
        });
        expect(
          registry.hasUnsyncedEdits(rig.epicId),
          event("stale coverage while second placement is pending"),
        ).toBe(true);
        for (const [lane, count] of placementCountsBeforeStaleAcks) {
          expect(
            lane.updates.length,
            event(`stale coverage placement count ${lane.authorityEpoch}`),
          ).toBe(count);
        }
        await act(async () => {
          deliverArtifactDocAck(
            secondComputerLane,
            "progress-witness-computer-return-2-epoch",
            secondComputerGuid,
            currentCoverage,
          );
          await secondComputerWorker.flush();
        });
        await waitFor(() => {
          expect(
            registry.hasUnsyncedEdits(rig.epicId),
            event("attributed current attachment ACK"),
          ).toBe(false);
        });
        expect(
          sourceMountedBodies(),
          event("retired source no longer owns the mounted editor"),
        ).not.toContain(rig.artifactId);
        expect(
          successorMountedBodies(),
          event("current successor owns the mounted editor"),
        ).toContain(rig.artifactId);
        owed.clear();
        const placementCountsAfterCurrentAck = new Map(
          allBodyLanes().map((lane) => [lane, lane.updates.length] as const),
        );
        const replayOldAndDuplicateAcks = async (): Promise<void> => {
          await act(async () => {
            deliverArtifactDocAck(
              rig.sourceLane,
              "progress-witness-source-epoch",
              firstSourceGuid,
              sourceCoverage,
            );
            deliverArtifactDocAck(
              pool.firstLane,
              "progress-witness-pool-epoch",
              poolGuid,
              currentCoverage,
            );
            deliverArtifactDocAck(
              firstComputerLane,
              "progress-witness-computer-epoch",
              firstComputerGuid,
              currentCoverage,
            );
            deliverArtifactDocAck(
              secondComputerLane,
              "progress-witness-computer-return-2-epoch",
              secondComputerGuid,
              currentCoverage,
            );
            await Promise.all([
              sourceWorker.flush(),
              pool.worker.flush(),
              computerWorker.flush(),
              secondComputerWorker.flush(),
            ]);
          });
          for (const [lane, count] of placementCountsAfterCurrentAck) {
            expect(
              lane.updates.length,
              event(
                `old and duplicate ACK replay placement count ${lane.authorityEpoch}`,
              ),
            ).toBe(count);
          }
          expect(registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
        };
        await replayOldAndDuplicateAcks();
      };
      await runSecondRestartAndAckSequence();
    },
  );

  it("keeps an edit across a held prepare refusal before capture with a mounted source body", async () => {
    const seed = "prepare-refusal-mounted-true";
    const rig = await openDirtyComputerBodyRig({
      epicId: `epic-progress-witness-${seed}`,
      tabId: `tab-progress-witness-${seed}`,
      artifactId: `spec-progress-witness-${seed}`,
      sourceEpoch: `source-epoch-${seed}`,
      sourceGuid: `source-guid-${seed}`,
      sourceClientId: 925,
      sourceEdit: null,
      mountedSourceHold: true,
    });
    const sourceFragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(sourceFragment, "expected the source editor body");
    const sourceDoc = sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected the source editor Y.Doc");
    const publishedBase = Y.encodeStateAsUpdate(sourceDoc);
    const before = Y.encodeStateVector(sourceDoc);
    appendArtifactParagraph(sourceFragment, "prepare-refusal word");
    const owedBytes = Y.encodeStateAsUpdate(sourceDoc, before);
    const oracle = new Y.Doc();
    onTestFinished(() => oracle.destroy());
    Y.applyUpdate(oracle, publishedBase);
    Y.applyUpdate(oracle, owedBytes);
    const detail = (eventName: string): string =>
      `seed=${seed} event=${eventName}`;
    const sourceSession = rig.spy.sessions.at(0);
    assertPoolTaskLanes(sourceSession, "expected the original source lanes");
    const assertRefusalProgress = (
      eventName: string,
      current: OpenEpicStoreHandle,
      session: CapturedPoolTaskSession,
      authorityEpoch: string,
    ): void => {
      const lane = session.bodyLanes.find(
        (candidate) =>
          candidate.artifactId === rig.artifactId &&
          candidate.authorityEpoch === authorityEpoch &&
          !candidate.closed,
      );
      if (
        rig.registry.peek(rig.epicId) !== current ||
        lane === undefined ||
        typeof lane.callbacks.onDoc !== "function"
      ) {
        throw new Error(
          `[progress witness] ${detail(eventName)} invariant=current handle has no exact live demand and frame wake-up before reading body state`,
        );
      }
      const held = rig.registry.heldArtifactBody(rig.epicId, rig.artifactId);
      const owners = new Set<OpenEpicStoreHandle>([
        current,
        ...rig.registry.bodyCarrySources(rig.epicId),
        ...(held === null ? [] : [held.source]),
      ]);
      const ownerHasBytes = Array.from(owners).some((handle) => {
        const body = handle.store
          .getState()
          .getArtifactFragment(rig.artifactId);
        if (body === null) return false;
        return (
          JSON.stringify(body.toJSON()) ===
          JSON.stringify(
            oracle
              .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
              .toJSON(),
          )
        );
      });
      const reconstructed = new Y.Doc();
      Y.applyUpdate(reconstructed, publishedBase);
      Y.applyUpdate(reconstructed, owedBytes);
      const reconstructedParagraphs = artifactParagraphTexts(
        reconstructed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      );
      reconstructed.destroy();
      const oracleParagraphs = artifactParagraphTexts(
        oracle.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      );
      if (
        !ownerHasBytes ||
        JSON.stringify(reconstructedParagraphs) !==
          JSON.stringify(oracleParagraphs)
      ) {
        throw new Error(
          `[progress witness] ${detail(eventName)} invariant=exact owed bytes have no registered live owner or cannot reconstruct the independent oracle`,
        );
      }
    };
    assertRefusalProgress(
      "public edit before prepare capture",
      rig.sourceHandle,
      sourceSession,
      `source-epoch-${seed}`,
    );

    const poolGuid = `pool-guid-${seed}`;
    const prepareRequestPromise = gateNextRuntimeWorkerBodyCarryAdmission(
      rig.spy,
      "request",
      "prepare",
      poolGuid,
    );
    const pool = await openPoolCarrySuccessorWithDemand(
      rig,
      `pool-epoch-${seed}`,
      true,
      undefined,
    );
    const prepareRequestGate = await prepareRequestPromise;
    const staleSeed = new Y.Doc();
    Y.applyUpdate(staleSeed, publishedBase);
    onTestFinished(() => staleSeed.destroy());
    deliverArtifactDoc(
      pool.firstLane,
      `pool-epoch-${seed}`,
      poolGuid,
      staleSeed,
    );
    await pool.worker.flush();
    if (
      rig.registry.peek(rig.epicId) !== pool.handle ||
      pool.firstLane.closed ||
      typeof pool.firstLane.callbacks.onDoc !== "function"
    ) {
      throw new Error(
        `[progress witness] ${detail("prepare capture attempt")} invariant=pool current handle has no live demand and target-specific frame wake-up`,
      );
    }
    assertRefusalProgress(
      "prepare capture attempt",
      pool.handle,
      pool.session,
      `pool-epoch-${seed}`,
    );
    const observedPrepare = prepareRequestGate
      .observedRequests()
      .find(
        (request) =>
          request.admission === "prepare" && request.docGuid === poolGuid,
      );
    assertTestFixture(
      observedPrepare,
      `[progress witness] ${detail("prepare capture before refusal")} invariant=real host-bound prepare was not observed for the owed bytes`,
    );
    const heldPrepare = await prepareRequestGate.waitUntilHeld(0);
    expect(heldPrepare.admission).toBe("prepare");
    expect(heldPrepare.docGuid).toBe(poolGuid);
    assertTestFixture(heldPrepare.update, "expected the owed prepare bytes");
    assertRefusalProgress(
      "prepare request held before supersession",
      pool.handle,
      pool.session,
      `pool-epoch-${seed}`,
    );
    const capturedPreparePeer = new Y.Doc();
    Y.applyUpdate(capturedPreparePeer, publishedBase);
    Y.applyUpdate(capturedPreparePeer, heldPrepare.update);
    expect(
      artifactParagraphTexts(
        capturedPreparePeer.getXmlFragment(
          artifactBodyFragmentName(rig.artifactId),
        ),
      ),
      detail("held prepare payload bytes"),
    ).toEqual(
      artifactParagraphTexts(
        oracle.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      ),
    );
    capturedPreparePeer.destroy();
    const preRefusalPlacements = pool.firstLane.updates.length;

    setTestEffectiveHost("host-b", true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
    const computerSession = rig.spy.sessions.at(2);
    assertPoolTaskLanes(computerSession, "expected the serving computer lanes");
    const computerEpoch = `computer-epoch-${seed}`;
    act(() => {
      computerSession.status.onConnectionStatus("open", null, null, null);
      computerSession.state.onConnectionStatus("open", null, null, null);
      computerSession.status.onSnapshot(
        statusLaneSnapshot(computerEpoch),
        true,
      );
      computerSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: computerEpoch,
          title: "Prepare refusal successor",
          artifactId: rig.artifactId,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => {
      const current = rig.registry.peek(rig.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(pool.handle);
    });
    const computerHandle = rig.registry.peek(rig.epicId);
    assertTestFixture(computerHandle, "expected the current computer handle");
    const releaseComputerBody = computerHandle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    onTestFinished(releaseComputerBody);
    await waitFor(() => expect(computerSession.bodyLanes).toHaveLength(1));
    const computerLane = computerSession.bodyLanes.at(0);
    assertTestFixture(computerLane, "expected the current computer body lane");
    assertRefusalProgress(
      "computer supersession while prepare held",
      computerHandle,
      computerSession,
      computerEpoch,
    );

    // Let the real registry evaluate the held prepare against the superseded
    // attachment. No test-generated host reply or body frame is involved.
    prepareRequestGate.release(0);
    expect(pool.firstLane.updates.length).toBe(preRefusalPlacements);
    await pool.worker.flush();
    if (
      prepareRequestGate
        .observedRequests()
        .some(
          (request) =>
            request.admission === "commit" && request.docGuid === poolGuid,
        )
    ) {
      throw new Error(
        `[progress witness] ${detail("stale prepare refusal before capture")} invariant=refused prepare reached pool commit`,
      );
    }
    if (
      rig.registry.peek(rig.epicId) !== computerHandle ||
      computerLane.closed ||
      computerLane.authorityEpoch !== computerEpoch ||
      typeof computerLane.callbacks.onDoc !== "function"
    ) {
      throw new Error(
        `[progress witness] ${detail("stale prepare refusal before capture")} invariant=current eligible handle has no exact live demand or frame wake-up`,
      );
    }
    assertRefusalProgress(
      "stale prepare refused before capture",
      computerHandle,
      computerSession,
      computerEpoch,
    );

    const recovered = new Y.Doc();
    Y.applyUpdate(recovered, publishedBase);
    Y.applyUpdate(recovered, owedBytes);
    const recoveredParagraphs = artifactParagraphTexts(
      recovered.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
    );
    recovered.destroy();
    expect(
      recoveredParagraphs,
      detail("prepare refusal exact recoverable bytes"),
    ).toEqual(
      artifactParagraphTexts(
        oracle.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      ),
    );
    const computerSeed = new Y.Doc();
    Y.applyUpdate(computerSeed, publishedBase);
    onTestFinished(() => computerSeed.destroy());
    const computerGuid = `computer-guid-${seed}`;
    const placementBaseline = computerLane.updates.length;
    if (placementBaseline !== 0) {
      throw new Error(
        `[progress witness] ${detail("computer frame withheld after refusal")} invariant=computer lane placed bytes before its genuine first frame`,
      );
    }
    deliverArtifactDoc(computerLane, computerEpoch, computerGuid, computerSeed);
    const computerWorker = rig.spy.workers.at(2);
    assertTestFixture(computerWorker, "expected the current computer worker");
    await computerWorker.flush();
    const placements = computerLane.updates.slice(placementBaseline);
    if (
      placements.length === 0 ||
      placements.some((placement) => placement.docGuid !== computerGuid)
    ) {
      throw new Error(
        `[progress witness] ${detail("genuine computer frame delivered")} invariant=current frame produced no exact-GUID placement for the refused bytes`,
      );
    }
    const servingPeer = new Y.Doc();
    Y.applyUpdate(servingPeer, publishedBase);
    onTestFinished(() => servingPeer.destroy());
    for (const placement of placements) {
      Y.applyUpdate(servingPeer, placement.update);
    }
    const peerParagraphs = artifactParagraphTexts(
      servingPeer.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
    );
    expect(peerParagraphs, detail("serving peer after refusal")).toEqual([
      "published words",
      "prepare-refusal word",
    ]);
    const currentCoverage = encodeDocStateVectorBase64(servingPeer);
    await act(async () => {
      deliverArtifactDocAck(
        computerLane,
        computerEpoch,
        computerGuid,
        currentCoverage,
      );
      await computerWorker.flush();
    });
    await waitFor(() =>
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false),
    );
  });

  it.each([true, false] as const)(
    "keeps an ordinary source body/update refused before capture with mounted hold=%s",
    async (mountedSourceHold) => {
      const seed = "ordinary-update-refused-mounted-" + mountedSourceHold;
      const updateGate: { current: OrdinaryBodyUpdateCallGate | null } = {
        current: null,
      };
      const sourceFault: { exit: (() => void) | null } = { exit: null };
      const rig = await openDirtyComputerBodyRig({
        epicId: "epic-progress-witness-" + seed,
        tabId: "tab-progress-witness-" + seed,
        artifactId: "spec-progress-witness-" + seed,
        sourceEpoch: "source-epoch-" + seed,
        sourceGuid: "source-guid-" + seed,
        sourceClientId: mountedSourceHold ? 931 : 932,
        sourceEdit: null,
        mountedSourceHold,
        wrapSourceWorker: (worker) => {
          updateGate.current = gateNextOrdinaryBodyUpdateCall(worker);
          return {
            ...worker,
            onWorkerFault: (listener) => {
              sourceFault.exit = () =>
                listener("source worker exited after refusal");
            },
          };
        },
      });
      const sourceFragment = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(sourceFragment, "expected the source editor body");
      const sourceWorker = rig.spy.workers.at(0);
      assertTestFixture(sourceWorker, "expected the authorized source worker");
      const sourceUpdateGate = updateGate.current;
      assertTestFixture(
        sourceUpdateGate,
        "expected the source body/update gate",
      );
      const sourceDoc = sourceFragment.doc;
      assertTestFixture(sourceDoc, "expected the source document");
      const publishedBase = Y.encodeStateAsUpdate(sourceDoc);
      const oracle = new Y.Doc();
      onTestFinished(() => oracle.destroy());
      Y.applyUpdate(oracle, publishedBase);
      const detail = (at: string): string => "seed=" + seed + " event=" + at;
      const poolEpoch = "pool-epoch-" + seed;
      const poolGuid = "pool-guid-" + seed;
      const getSourceBinding = rig.sourceHandle.getBodyWriteBinding;
      const getSourceTarget = rig.sourceHandle.getBodyTarget;
      assertTestFixture(
        getSourceBinding,
        "expected the source body binding reader",
      );
      assertTestFixture(
        getSourceTarget,
        "expected the source body target reader",
      );
      const sourceWriteBinding = getSourceBinding();
      const sourceBodyTarget = getSourceTarget(rig.artifactId);
      assertTestFixture(
        sourceBodyTarget,
        "expected the exact source body target",
      );
      const publishedCoverage = encodeDocStateVectorBase64(sourceDoc);
      const before = Y.encodeStateVector(sourceDoc);
      // This edit is made through the original authorized editor while its
      // worker and attachment are still serving. The bridge gate holds the
      // actual ordinary body/update before the task changes hosts.
      appendArtifactParagraph(sourceFragment, "ordinary refused word");
      const owedBytes = Y.encodeStateAsUpdate(sourceDoc, before);
      Y.applyUpdate(oracle, owedBytes);
      const oracleParagraphs = artifactParagraphTexts(
        oracle.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      );
      const cutPeer = new Y.Doc();
      Y.applyUpdate(cutPeer, publishedBase);
      Y.applyUpdate(cutPeer, owedBytes);
      expect(
        artifactParagraphTexts(
          cutPeer.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
        detail("public edit cut bytes"),
      ).toEqual(oracleParagraphs);
      cutPeer.destroy();

      await sourceWorker.flush();
      if (!sourceUpdateGate.hasHeldRequest()) {
        throw new Error(
          "[progress witness] " +
            detail("public edit before source capture") +
            " invariant=the real source worker did not post an ordinary body/update",
        );
      }
      const heldUpdate = await sourceUpdateGate.held;
      expect(
        heldUpdate.request.docKey,
        detail("ordinary update captured"),
      ).toBe(rig.artifactId);
      expect(
        heldUpdate.request.docGuid,
        detail("ordinary update captured"),
      ).toBe(sourceBodyTarget.docGuid);
      expect(heldUpdate.request.attachment).toBe(sourceBodyTarget.attachment);
      expect(heldUpdate.request.binding).toBe(sourceWriteBinding);
      expect(heldUpdate.request.completion).toBeUndefined();
      expect(
        heldUpdate.request.update,
        detail("ordinary update exact bytes"),
      ).toEqual(owedBytes);
      expect(
        rig.sourceLane.updates,
        detail("source placement before refusal"),
      ).toHaveLength(0);

      const sourceSession = rig.spy.sessions.at(0);
      assertPoolTaskLanes(
        sourceSession,
        "expected the original source session",
      );
      const refusedCut = rig.sourceHandle
        .readOwedBodyCuts?.(rig.artifactId)
        .find((cut) => cut.attachment === sourceBodyTarget.attachment);
      assertTestFixture(
        refusedCut,
        "expected the renderer cut from the refused ordinary edit",
      );
      const assertOwedOwner = (
        at: string,
        current: OpenEpicStoreHandle,
      ): void => {
        if (rig.registry.peek(rig.epicId) !== current) {
          throw new Error(
            "[progress witness] " +
              detail(at) +
              " invariant=current registry handle changed before owner inspection",
          );
        }
        if (!mountedSourceHold && current !== rig.sourceHandle) {
          expect(
            rig.registry.hasBodyProgress(rig.epicId, rig.artifactId),
            detail(at),
          ).toBe(true);
          expect(refusedCut.isOwed(), detail(at)).toBe(true);
          expect(refusedCut.capture()?.rawUpdate, detail(at)).toEqual(
            owedBytes,
          );
          return;
        }
        const held = rig.registry.heldArtifactBody(rig.epicId, rig.artifactId);
        const carriedSources = rig.registry.bodyCarrySources(rig.epicId);
        if (
          current !== rig.sourceHandle &&
          !carriedSources.includes(rig.sourceHandle) &&
          held?.source !== rig.sourceHandle
        ) {
          throw new Error(
            `[progress witness] ${detail(at)} invariant=original refused-edit owner was released before destination coverage`,
          );
        }
        const oracleBodyJson = JSON.stringify(
          oracle
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        );
        const registeredOwners = new Map<OpenEpicStoreHandle, string>([
          [current, "current handle"],
          ...rig.registry
            .bodyCarrySources(rig.epicId)
            .map((owner) => [owner, "registered carry source"] as const),
          ...(held === null
            ? []
            : [[held.source, "registered held body source"] as const]),
        ]);
        const exactOwners: string[] = [];
        for (const [owner, ownerLabel] of registeredOwners) {
          const body = owner.store
            .getState()
            .getArtifactFragment(rig.artifactId);
          if (body === null) continue;
          if (
            JSON.stringify(artifactParagraphTexts(body)) ===
              JSON.stringify(oracleParagraphs) &&
            JSON.stringify(body.toJSON()) === oracleBodyJson
          ) {
            exactOwners.push(ownerLabel);
          }
        }
        if (exactOwners.length === 0) {
          throw new Error(
            "[progress witness] " +
              detail(at) +
              " invariant=no registered owner contains the exact owed cut bytes",
          );
        }
      };
      assertOwedOwner(
        "public source edit before worker drain",
        rig.sourceHandle,
      );
      expect(sourceSession.bodyLanes).toEqual([rig.sourceLane]);
      expect(rig.sourceLane.closed).toBe(false);
      expect(rig.sourceLane.authorityEpoch).toBe("source-epoch-" + seed);
      expect(typeof rig.sourceLane.callbacks.onDoc).toBe("function");

      const refuseSourceUpdateAfterProofWithdrawal = async (
        heldCall: HeldOrdinaryBodyUpdateCall,
      ): Promise<void> => {
        // A server bodyMoved frame withdraws the source attachment while its
        // ordinary update is held at the renderer/worker bridge. The worker's
        // real response to that stale attachment is the refusal boundary.
        reportBodyMoved(rig.sourceLane, "source-epoch-" + seed);
        assertOwedOwner(
          "source proof withdrawal before worker drain",
          rig.sourceHandle,
        );
        expect(
          heldCall.request.update,
          detail("in-flight refused source operation"),
        ).toEqual(owedBytes);
        await sourceWorker.flush();
        assertOwedOwner(
          "source proof withdrawn before refusal",
          rig.sourceHandle,
        );
        heldCall.release();
        await sourceWorker.flush();
        if (!sourceUpdateGate.hasObservedResponse()) {
          throw new Error(
            "[progress witness] " +
              detail("source update refusal after worker drain") +
              " invariant=the real worker did not answer the held ordinary body/update",
          );
        }
        const refusal = await sourceUpdateGate.response;
        expect(
          refusal.value,
          detail("actual ordinary body/update refusal"),
        ).toMatchObject({
          outcome: { kind: "dropped" },
          admission: { kind: "refused" },
        });
        assertOwedOwner(
          "real source refusal before successor capture",
          rig.sourceHandle,
        );
        const refusalCallbackApplied = Promise.withResolvers<void>();
        const unsubscribeRefusalObserver = rig.sourceHandle.store.subscribe(
          () => {
            unsubscribeRefusalObserver();
            refusalCallbackApplied.resolve();
          },
        );
        onTestFinished(unsubscribeRefusalObserver);
        refusal.deliver();
        await refusalCallbackApplied.promise;
        assertOwedOwner(
          "source refusal callback before successor capture",
          rig.sourceHandle,
        );
        if (!mountedSourceHold) {
          assertTestFixture(
            rig.releaseSourceBody,
            "expected the last source view lease release",
          );
          rig.releaseSourceBody();
          await sourceWorker.flush();
          assertOwedOwner(
            "last source view lease released before supersession",
            rig.sourceHandle,
          );
          assertTestFixture(
            sourceFault.exit,
            "expected the source worker fault listener",
          );
          act(sourceFault.exit);
          expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
        }
      };
      await refuseSourceUpdateAfterProofWithdrawal(heldUpdate);

      const successorTask = await openPoolCarrySuccessorTask(
        rig,
        poolEpoch,
        false,
      );
      const successorWorker = rig.spy.workers.at(1);
      assertTestFixture(successorWorker, "expected the real successor worker");
      assertOwedOwner(
        "pool handle eligible before runnable work drain",
        successorTask.handle,
      );
      expect(successorTask.handle.hostId, detail("pool eligibility host")).toBe(
        POOL_HOST_ID,
      );
      // Drain all work already runnable on the real worker before deciding
      // that a missing lane is a liveness failure.
      await successorWorker.flush();
      const firstPoolLane = successorTask.session.bodyLanes.find(
        (lane) =>
          lane.artifactId === rig.artifactId &&
          lane.authorityEpoch === poolEpoch &&
          !lane.closed,
      );
      if (firstPoolLane === undefined) {
        throw new Error(
          "[progress witness] " +
            detail("successor eligible before first frame") +
            " invariant=current eligible pool handle has no live artifact/epoch body demand or installed frame wake-up without a successor view lease",
        );
      }
      expect(successorTask.handle.hostId, detail("pool eligibility host")).toBe(
        POOL_HOST_ID,
      );
      const pool: PoolCarrySuccessorRig = {
        ...successorTask,
        firstLane: firstPoolLane,
      };
      const poolSeed = new Y.Doc();
      Y.applyUpdate(poolSeed, publishedBase);
      onTestFinished(() => poolSeed.destroy());
      if (
        pool.firstLane.closed ||
        pool.firstLane.artifactId !== rig.artifactId ||
        pool.firstLane.authorityEpoch !== poolEpoch ||
        !pool.session.bodyLanes.includes(pool.firstLane) ||
        typeof pool.firstLane.callbacks.onDoc !== "function" ||
        typeof pool.firstLane.callbacks.onDocAck !== "function"
      ) {
        throw new Error(
          "[progress witness] " +
            detail("pool demand before first frame") +
            " invariant=current eligible handle has no exact artifact/epoch lane wait installed",
        );
      }
      assertOwedOwner("pool eligible before first frame", pool.handle);
      expect(
        pool.firstLane.updates,
        detail("placement before genuine frame"),
      ).toHaveLength(0);

      const placementBaseline = pool.firstLane.updates.length;
      deliverArtifactDoc(pool.firstLane, poolEpoch, poolGuid, poolSeed);
      assertOwedOwner(
        "pool target-ready callback before worker drain",
        pool.handle,
      );
      expect(
        pool.firstLane.updates.length,
        detail("pool target-ready before worker drain"),
      ).toBe(placementBaseline);
      await pool.worker.flush();
      const placements = pool.firstLane.updates.slice(placementBaseline);
      expect(
        placements.map((placement) => placement.docGuid),
        detail("one current attachment write"),
      ).toEqual([poolGuid]);
      const currentPoolTarget = pool.handle.getBodyTarget?.(rig.artifactId);
      assertTestFixture(
        currentPoolTarget,
        `[progress witness] ${detail("genuine pool frame current body target")} invariant=current destination attachment absent`,
      );
      expect(currentPoolTarget.docGuid, detail("current pool docGuid")).toBe(
        poolGuid,
      );
      expect(
        currentPoolTarget.attachment.length,
        detail("current pool attachment"),
      ).toBeGreaterThan(0);
      const stablePeer = new Y.Doc();
      Y.applyUpdate(stablePeer, publishedBase);
      onTestFinished(() => stablePeer.destroy());
      for (const placement of placements) {
        Y.applyUpdate(stablePeer, placement.update);
      }
      const peerParagraphs = artifactParagraphTexts(
        stablePeer.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      );
      expect(peerParagraphs, detail("host-bound placement")).toEqual(
        oracleParagraphs,
      );
      expect(
        JSON.stringify(
          stablePeer
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        ),
        detail("host-bound semantic body"),
      ).toBe(
        JSON.stringify(
          oracle
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        ),
      );
      const currentPoolBody = pool.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(currentPoolBody, "expected the materialized pool body");
      expect(
        JSON.stringify(currentPoolBody.toJSON()),
        detail("pool materialized semantic body"),
      ).toBe(
        JSON.stringify(
          oracle
            .getXmlFragment(artifactBodyFragmentName(rig.artifactId))
            .toJSON(),
        ),
      );
      expect(
        peerParagraphs.filter(
          (paragraph) => paragraph === "ordinary refused word",
        ),
        detail("host-bound word count"),
      ).toHaveLength(1);
      expect(
        rig.registry.hasUnsyncedEdits(rig.epicId),
        detail("placement before attributable ACK"),
      ).toBe(true);
      const allBodyLanes = () =>
        rig.spy.sessions.flatMap((session) => session.bodyLanes);
      const placementCountsBeforeStaleAck = new Map(
        allBodyLanes().map((lane) => [lane, lane.updates.length] as const),
      );
      const coverage = encodeDocStateVectorBase64(stablePeer);
      await act(async () => {
        deliverArtifactDocAck(
          rig.sourceLane,
          "source-epoch-" + seed,
          sourceBodyTarget.docGuid,
          publishedCoverage,
        );
        await sourceWorker.flush();
      });
      expect(
        rig.registry.hasUnsyncedEdits(rig.epicId),
        detail("stale source coverage while pool placement is pending"),
      ).toBe(true);
      for (const [lane, count] of placementCountsBeforeStaleAck) {
        expect(
          lane.updates.length,
          detail("stale source ACK placement count " + lane.authorityEpoch),
        ).toBe(count);
      }
      await act(async () => {
        deliverArtifactDocAck(pool.firstLane, poolEpoch, poolGuid, coverage);
        await pool.worker.flush();
      });
      expect(
        rig.registry.hasUnsyncedEdits(rig.epicId),
        detail("current pool ACK attributed to placement"),
      ).toBe(false);

      expect(
        refusedCut.isOwed(),
        detail("current ACK retires the renderer cut"),
      ).toBe(false);
      const placementCountsAfterCurrentAck = new Map(
        allBodyLanes().map((lane) => [lane, lane.updates.length] as const),
      );
      await act(async () => {
        deliverArtifactDocAck(
          rig.sourceLane,
          "source-epoch-" + seed,
          sourceBodyTarget.docGuid,
          publishedCoverage,
        );
        deliverArtifactDocAck(pool.firstLane, poolEpoch, poolGuid, coverage);
        await Promise.all([sourceWorker.flush(), pool.worker.flush()]);
      });
      for (const [lane, count] of placementCountsAfterCurrentAck) {
        expect(
          lane.updates.length,
          detail(
            "old and duplicate ACK replay placement count " +
              lane.authorityEpoch,
          ),
        ).toBe(count);
      }
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    },
  );

  it("keeps a snapshot artifact demand-free until an editor mount observer and body lease are acquired", async () => {
    const EPIC_ID = "epic-progress-inactive-tile-demand";
    const TAB_ID = "tab-progress-inactive-tile-demand";
    const ARTIFACT_ID = "spec-progress-inactive-tile-demand";
    const EPOCH = "inactive-tile-demand-epoch";
    resetAuth("signed-in", "synthetic-user");
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    setTestEffectiveHost("host-a", true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Inactive artifact tile task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    assertPoolTaskLanes(session, "expected the current serving task lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(statusLaneSnapshot(EPOCH), true);
      session.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: EPOCH,
          title: "Inactive artifact tile task",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
        }),
      );
    });
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const worker = spy.workers.at(0);
    assertTestFixture(worker, "expected the serving worker");
    await worker.flush();
    const handle = registry.peek(EPIC_ID);
    assertTestFixture(handle, "expected the current serving handle");
    expect(handle.hostId).toBe("host-a");
    expect(registry.peek(EPIC_ID)).toBe(handle);

    // The artifact is present in the task snapshot, but no tile is selected.
    expect(handle.store.getState().artifacts.byId[ARTIFACT_ID]).toBeDefined();
    expect(session.bodyLanes).toHaveLength(0);
    expect(handle.store.getState().getArtifactFragment(ARTIFACT_ID)).toBeNull();

    const stopMountedBody = observeArtifactBodyEditorMount(
      ARTIFACT_ID,
      "spec",
      handle,
      undefined,
    );
    assertTestFixture(stopMountedBody, "expected the selected body mount");
    const releaseBody = handle.store
      .getState()
      .acquireArtifactBodyLease(ARTIFACT_ID);
    onTestFinished(() => {
      stopMountedBody();
      releaseBody();
    });
    await waitFor(() => expect(session.bodyLanes).toHaveLength(1));
    const selectedLane = session.bodyLanes.at(0);
    assertTestFixture(selectedLane, "expected the selected body subscription");
    expect(selectedLane.artifactId).toBe(ARTIFACT_ID);
    expect(selectedLane.authorityEpoch).toBe(EPOCH);
    expect(selectedLane.closed).toBe(false);
    expect(selectedLane.callbacks.onDoc).toEqual(expect.any(Function));
    expect(spy.sessions).toHaveLength(1);

    const selectedSeed = paragraphBodyDoc(
      ARTIFACT_ID,
      "selected artifact body",
      931,
    );
    onTestFinished(() => selectedSeed.destroy());
    deliverArtifactDoc(selectedLane, EPOCH, "selected-body-guid", selectedSeed);
    await worker.flush();
    await waitFor(() =>
      expect(
        handle.store.getState().getArtifactBodyAvailability(ARTIFACT_ID),
      ).toBe("ready"),
    );
    expect(session.bodyLanes).toEqual([selectedLane]);
    expect(
      handle.store.getState().getArtifactFragment(ARTIFACT_ID)?.toJSON(),
    ).toContain("selected artifact body");
  });

  it("a named hidden tab at restore stays suspended and builds nothing", () => {
    const EPIC_ID = "epic-named-hidden-suspended";
    const TAB_ID = "tab-named-hidden-suspended";
    const controller = getEpicSessionController();

    openTestEpicTab(TAB_ID, EPIC_ID, "My real title");

    expect(constructionCount).toBe(0);
    expect(fakeDurableStreamTransports().records).toHaveLength(0);
    expect(__getOpenEpicRegistryForTests().size()).toBe(0);

    const status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status).not.toBeNull();
    expect(status?.hasSession).toBe(false);
    expect(status?.suspended).toBe(true);
  });

  it("eight named restored tabs for eight epics construct zero sessions", () => {
    for (let i = 0; i < 8; i += 1) {
      openTestEpicTab(`tab-restored-${i}`, `epic-restored-${i}`, `Epic ${i}`);
    }

    expect(constructionCount).toBe(0);
    expect(fakeDurableStreamTransports().records).toHaveLength(0);
    expect(__getOpenEpicRegistryForTests().size()).toBe(0);
  });

  it.each(["", "Untitled task", "Untitled", "   "])(
    "a hidden tab named %j of an existing task waits for a pane",
    (name) => {
      const EPIC_ID = "epic-existing-unnamed";
      const TAB_ID = "tab-existing-unnamed";
      const controller = getEpicSessionController();
      useEpicCanvasStore.setState((state) => ({
        tabsById: {
          ...state.tabsById,
          [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name },
        },
        openTabOrder: [...state.openTabOrder, TAB_ID],
      }));
      __syncEpicParkingOpenTabsForTests();

      expect(fakeDurableStreamTransports().records).toHaveLength(0);
      expect(controller.readEntryStatusForTests(EPIC_ID)?.suspended).toBe(true);

      const detach = controller.attachSurface(EPIC_ID, TAB_ID);
      expect(controller.readEntryStatusForTests(EPIC_ID)?.hasSession).toBe(
        true,
      );
      detach();
    },
  );

  it("the front task of a window that starts hidden opens when the window is shown", () => {
    const EPIC_ID = "epic-front-of-hidden-window";
    const TAB_ID = "tab-front-of-hidden-window";
    const controller = getEpicSessionController();
    __setBrowserDocumentHiddenForTests(true);
    try {
      openTestEpicTab(TAB_ID, EPIC_ID, "Front task");
      const detach = controller.attachSurface(EPIC_ID, TAB_ID);
      // An input that moves meanwhile must not open the task either.
      act(() => resetAuth("signed-in", "user-late"));
      expect(fakeDurableStreamTransports().records).toHaveLength(0);
      expect(controller.readEntryStatusForTests(EPIC_ID)?.hasSession).toBe(
        false,
      );

      act(() => __setBrowserDocumentHiddenForTests(false));
      expect(controller.readEntryStatusForTests(EPIC_ID)?.hasSession).toBe(
        true,
      );
      detach();
    } finally {
      __setBrowserDocumentHiddenForTests(false);
    }
  });

  it("the hold ends when a real title is observed, the session stays warm, and the tab record is renamed", async () => {
    const EPIC_ID = "epic-metadata-hold-real-title";
    const TAB_ID = "tab-metadata-hold-real-title";
    const controller = getEpicSessionController();
    const streams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(streams);

    openTestEpicTab(TAB_ID, EPIC_ID, "");

    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected an acquired handle");
    expect(controller.readEntryStatusForTests(EPIC_ID)?.metadataHold).toBe(
      true,
    );

    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });
    const stream = streams.at(0);
    if (stream === undefined) throw new Error("expected a stream");
    act(() => serveTestLaneEpicTask(stream));

    act(() => renameOnLane(stream, "A Generated Title"));

    await waitFor(
      () => {
        const status = controller.readEntryStatusForTests(EPIC_ID);
        expect(status?.metadataHold).toBe(false);
      },
      { timeout: 5000 },
    );
    const status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.demandHeld).toBe(false);
    expect(status?.suspended).toBe(true);

    // Still warm in the registry - the demand unit was handed back, not the
    // session itself.
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();

    // The tab record now carries the observed title, with no surface ever
    // mounted for it.
    expect(useEpicCanvasStore.getState().tabsById[TAB_ID]?.name).toBe(
      "A Generated Title",
    );
  });

  it("the host's own Untitled placeholder, delivered as the session's whole starting snapshot, does not end the hold or rename the tab", async () => {
    const EPIC_ID = "epic-metadata-hold-host-placeholder";
    const TAB_ID = "tab-metadata-hold-host-placeholder";
    const controller = getEpicSessionController();
    const streams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(streams);

    openTestEpicTab(TAB_ID, EPIC_ID, "");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected an acquired handle");

    await waitFor(() => expect(streams).toHaveLength(1));
    const stream = streams.at(0);
    if (stream === undefined) throw new Error("expected a stream");

    act(() => {
      stream.serve(laneTask({ title: "Untitled", permissionRole: "editor" }));
    });

    await waitFor(
      () => {
        expect(handle.store.getState().epic.title).toBe("Untitled");
      },
      { timeout: 5000 },
    );
    expect(controller.readEntryStatusForTests(EPIC_ID)?.metadataHold).toBe(
      true,
    );
    expect(useEpicCanvasStore.getState().tabsById[TAB_ID]?.name).toBe("");
  });

  it("a second controller boot over that persisted record constructs nothing", async () => {
    const EPIC_ID = "epic-metadata-hold-reboot";
    const TAB_ID = "tab-metadata-hold-reboot";
    const streams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(streams);

    openTestEpicTab(TAB_ID, EPIC_ID, "");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected an acquired handle");
    await waitFor(() => expect(streams).toHaveLength(1));
    const stream = streams.at(0);
    if (stream === undefined) throw new Error("expected a stream");
    act(() => {
      serveTestLaneEpicTask(stream);
      renameOnLane(stream, "Reboot Title");
    });
    await waitFor(
      () => {
        expect(
          getEpicSessionController().readEntryStatusForTests(EPIC_ID)
            ?.metadataHold,
        ).toBe(false);
      },
      { timeout: 5000 },
    );
    expect(useEpicCanvasStore.getState().tabsById[TAB_ID]?.name).toBe(
      "Reboot Title",
    );

    // Boot a fresh controller over the persisted (now-named) tab record.
    __resetEpicSessionControllerForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    resetFakeDurableStreamTransports();
    __setEpicRuntimeWorkerFactoryForTests(() => {
      throw new Error("no construction should be attempted on reboot");
    });
    __syncEpicParkingOpenTabsForTests();

    expect(fakeDurableStreamTransports().records).toHaveLength(0);
    const status = getEpicSessionController().readEntryStatusForTests(EPIC_ID);
    expect(status).not.toBeNull();
    expect(status?.hasSession).toBe(false);
    expect(status?.suspended).toBe(true);
  });

  it("a record with a real name is mirrored over by the observed session title", async () => {
    // The tab record is a MIRROR of the session's title, not an independent
    // name of its own: nothing renames a tab record directly. The strip's
    // inline rename enqueues `update-epic-title` on the session, so there the
    // session's title already is the user's name.
    //
    // That does NOT make the session's title the user's latest name in
    // general: a rename from History goes straight to the `epic.updateTitle`
    // RPC and patches the Query caches, bypassing this store, so a session
    // can be the stale party. The mirror is therefore authoritative only for
    // a LIVE session (snapshot loaded, host transport open) - which this one
    // is - and a session that is not live writes nothing; see "a session that
    // is not live never reverts a History rename, and writes what changed
    // once it is live again".
    //
    // Within that, it overwrites unconditionally, as the mounted `renameTab`
    // effect it replaces did for the one tab it could see, once a real title
    // landed. Stage 3 widens that to every open tab record of the epic, named
    // or not.
    const EPIC_ID = "epic-metadata-hold-mixed-names";
    const TAB_UNNAMED = "tab-metadata-hold-mixed-unnamed";
    const TAB_NAMED = "tab-metadata-hold-mixed-named";
    const streams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(streams);

    openTestEpicTab(TAB_UNNAMED, EPIC_ID, "");
    openTestEpicTab(TAB_NAMED, EPIC_ID, "My own name");

    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected an acquired handle");
    await waitFor(() => expect(streams).toHaveLength(1));
    const stream = streams.at(0);
    if (stream === undefined) throw new Error("expected a stream");
    act(() => {
      serveTestLaneEpicTask(stream);
      renameOnLane(stream, "Observed Title");
    });

    await waitFor(
      () => {
        expect(useEpicCanvasStore.getState().tabsById[TAB_UNNAMED]?.name).toBe(
          "Observed Title",
        );
      },
      { timeout: 5000 },
    );
    expect(useEpicCanvasStore.getState().tabsById[TAB_NAMED]?.name).toBe(
      "Observed Title",
    );
  });

  it("metadata hold expires to ordinary residency, and further pokes construct nothing new", () => {
    vi.useFakeTimers();
    const EPIC_ID = "epic-metadata-hold-timeout";
    const TAB_ID = "tab-metadata-hold-timeout";
    const controller = getEpicSessionController();

    openTestEpicTab(TAB_ID, EPIC_ID, "");
    expect(controller.readEntryStatusForTests(EPIC_ID)?.metadataHold).toBe(
      true,
    );
    expect(constructionCount).toBe(1);

    vi.advanceTimersByTime(TITLE_GENERATION_PENDING_TIMEOUT_MS);

    const status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.metadataHold).toBe(false);
    expect(status?.demandHeld).toBe(false);
    expect(status?.suspended).toBe(true);
    // Warm, not gone: the release was to the cap/parking, not a teardown.
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();

    vi.advanceTimersByTime(TITLE_GENERATION_PENDING_TIMEOUT_MS * 10);
    pokeCanvasStoreNoOp();
    pokeSelectionAuthority();

    expect(constructionCount).toBe(1);
  });

  it("close during construction is fenced on membership: a claim that resolves after close builds nothing and is released", async () => {
    const EPIC_ID = "epic-close-during-claim";
    const TAB_ID = "tab-close-during-claim";
    const controller = getEpicSessionController();

    const capturedClaimResolvers: Array<
      (result: DesktopOwnershipClaimResult) => void
    > = [];
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(
      calls,
      () =>
        new Promise<DesktopOwnershipClaimResult>((resolve) => {
          capturedClaimResolvers.push(resolve);
        }),
    );
    setDesktopEpicOwnershipBridge(bridge);

    openTestEpicTab(TAB_ID, EPIC_ID, "");

    // Membership must exist and be unnamed for the claim to have started, but
    // no session may exist yet - the claim has not resolved.
    expect(calls.claims).toEqual([{ tabId: TAB_ID, epicId: EPIC_ID }]);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBeNull();
    expect(constructionCount).toBe(0);

    closeTestEpicTab(TAB_ID);
    // The tab record must actually be gone from the controller before the
    // claim resolves, or this pin proves nothing.
    expect(controller.readEntryStatusForTests(EPIC_ID)).toBeNull();

    const settle = capturedClaimResolvers.at(0);
    if (settle === undefined) {
      throw new Error("expected a captured claim resolver");
    }
    settle({ ok: true });

    await waitFor(() => {
      expect(calls.releases).toContain(TAB_ID);
    });
    expect(constructionCount).toBe(0);
    expect(__getOpenEpicRegistryForTests().size()).toBe(0);
    expect(controller.readEntryStatusForTests(EPIC_ID)).toBeNull();
  });

  it("claimRestoredTab claims a named restored tab nothing demands, once, and publishes the claim with no session handle", async () => {
    const EPIC_ID = "epic-restored-claim";
    const TAB_ID = "tab-restored-claim";
    const controller = getEpicSessionController();

    const grants: Array<(result: DesktopOwnershipClaimResult) => void> = [];
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    setDesktopEpicOwnershipBridge(
      createTestDesktopBridge(
        calls,
        () =>
          new Promise<DesktopOwnershipClaimResult>((resolve) => {
            grants.push(resolve);
          }),
      ),
    );
    resetAuth("signed-in", "restored-claim@example.com");
    // No usable host target: the claim must not wait for one.
    setTestEffectiveHost(null, false);

    openTestEpicTab(TAB_ID, EPIC_ID, "Named restored tab");
    // The ordinary demand pass sees a named, unsurfaced tab and claims nothing,
    // however often it runs.
    pokeCanvasStoreNoOp();
    expect(calls.claims).toEqual([]);
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID)).toMatchObject({
      desktopOwnershipClaimed: false,
      handle: null,
    });

    controller.claimRestoredTab(EPIC_ID, TAB_ID);
    controller.claimRestoredTab(EPIC_ID, TAB_ID);

    expect(calls.claims).toEqual([{ tabId: TAB_ID, epicId: EPIC_ID }]);
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID)).toMatchObject({
      desktopOwnershipClaimed: false,
      handle: null,
    });

    const grant = grants.at(0);
    if (grant === undefined) throw new Error("expected a pending claim");
    grant({ ok: true });

    await waitFor(() => {
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).desktopOwnershipClaimed,
      ).toBe(true);
    });
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).handle).toBeNull();
    expect(calls.claims).toHaveLength(1);
    expect(calls.releases).toEqual([]);
  });

  it("two windows, same epic: per-tab ownership discards the denied tab and keeps the granted one's session", async () => {
    const EPIC_ID = "epic-two-window-ownership";
    const TAB_GRANTED = "tab-two-window-granted";
    const TAB_DENIED = "tab-two-window-denied";
    const controller = getEpicSessionController();

    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(calls, (tabId) => {
      if (tabId === TAB_GRANTED) return Promise.resolve({ ok: true });
      return Promise.resolve({ ok: false, currentOwner: "window-other" });
    });
    setDesktopEpicOwnershipBridge(bridge);

    openTestEpicTab(TAB_GRANTED, EPIC_ID, "Tab One");
    openTestEpicTab(TAB_DENIED, EPIC_ID, "Tab Two");
    // Both named, so nothing has demanded a session yet - only surfaces will.
    expect(controller.readEntryStatusForTests(EPIC_ID)?.suspended).toBe(true);

    const denied: Array<{ epicId: string; tabId: string }> = [];
    const unsubscribeDenied = controller.subscribeOwnershipDenied(
      (epicId, tabId) => {
        denied.push({ epicId, tabId });
      },
    );
    try {
      controller.attachSurface(EPIC_ID, TAB_GRANTED);
      controller.attachSurface(EPIC_ID, TAB_DENIED);

      await waitFor(() => {
        expect(
          useEpicCanvasStore.getState().tabsById[TAB_DENIED],
        ).toBeUndefined();
      });
      expect(denied).toEqual([{ epicId: EPIC_ID, tabId: TAB_DENIED }]);
      expect(calls.focusRequests).toContain("window-other");

      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_GRANTED).handle,
        ).not.toBeNull();
      });
      expect(calls.releases).not.toContain(TAB_GRANTED);
    } finally {
      unsubscribeDenied();
    }
  });

  /** Main applies an admission to this window, as its landing snapshot does. */
  function applyLandingAdmission(admission: number): void {
    observeDesktopLandingRoute({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      landingAdmissionId: admission,
    });
  }

  it("keeps a tab whose claim main refused for want of an admission, and claims it again once one is applied", async () => {
    const EPIC_ID = "epic-unadmitted-claim";
    const TAB_ID = "tab-unadmitted-claim";
    const controller = getEpicSessionController();
    let admitted = false;
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    setDesktopEpicOwnershipBridge(
      createTestDesktopBridge(calls, () =>
        Promise.resolve(
          admitted ? { ok: true } : { ok: false, unadmitted: true },
        ),
      ),
    );
    openTestEpicTab(TAB_ID, EPIC_ID, "Named tab");
    const denied: string[] = [];
    const unsubscribeDenied = controller.subscribeOwnershipDenied(
      (_epicId, tabId) => {
        denied.push(tabId);
      },
    );
    try {
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(calls.claims.length).toBeGreaterThan(0);
      });

      admitted = true;
      applyLandingAdmission(1);
      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).handle,
        ).not.toBeNull();
      });
      expect(calls.claims.length).toBeGreaterThan(1);
      expect(denied).toEqual([]);
      expect(calls.focusRequests).toEqual([]);
      expect(useEpicCanvasStore.getState().tabsById[TAB_ID]).toBeDefined();
    } finally {
      unsubscribeDenied();
      clearDesktopTabsPersistence();
    }
  });

  it("claims again a tab whose unadmitted refusal lands after the admission was applied", async () => {
    const EPIC_ID = "epic-late-unadmitted-claim";
    const TAB_ID = "tab-late-unadmitted-claim";
    const controller = getEpicSessionController();
    let admitted = false;
    const refusals: Array<(result: DesktopOwnershipClaimResult) => void> = [];
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    setDesktopEpicOwnershipBridge(
      createTestDesktopBridge(calls, () =>
        admitted
          ? Promise.resolve({ ok: true })
          : new Promise<DesktopOwnershipClaimResult>((resolve) => {
              refusals.push(resolve);
            }),
      ),
    );
    openTestEpicTab(TAB_ID, EPIC_ID, "Named tab");
    try {
      controller.attachSurface(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(refusals).toHaveLength(1);
      });

      admitted = true;
      applyLandingAdmission(1);
      const refuse = refusals.at(0);
      if (refuse === undefined) throw new Error("expected a pending claim");
      refuse({ ok: false, unadmitted: true });

      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).handle,
        ).not.toBeNull();
      });
      expect(calls.focusRequests).toEqual([]);
    } finally {
      clearDesktopTabsPersistence();
    }
  });

  it("sends a release main refused for want of an admission again, under the admission applied next", async () => {
    const EPIC_ID = "epic-refused-release";
    const TAB_ID = "tab-refused-release";
    const controller = getEpicSessionController();
    let admitted = false;
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(calls, () =>
      Promise.resolve({ ok: true }),
    );
    const sentWith: Array<number | undefined> = [];
    setDesktopEpicOwnershipBridge({
      ...bridge,
      ownership: {
        ...bridge.ownership,
        // As main: a release without the window's admission is refused.
        release: (tabId, admission) => {
          sentWith.push(admission);
          return bridge.ownership
            .release(tabId, admission)
            .then(() => ({ released: admission !== undefined }));
        },
      },
    });
    setOwnershipAdmission(() => (admitted ? 7 : undefined));
    resetAuth("signed-in", "refused-release@example.com");
    setTestEffectiveHost(null, false);
    openTestEpicTab(TAB_ID, EPIC_ID, "Named restored tab");
    try {
      controller.claimRestoredTab(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).desktopOwnershipClaimed,
        ).toBe(true);
      });
      closeTestEpicTab(TAB_ID);
      await waitFor(() => {
        expect(sentWith).toEqual([undefined]);
      });

      admitted = true;
      applyLandingAdmission(7);
      await waitFor(() => {
        expect(sentWith).toEqual([undefined, 7]);
      });
      expect(calls.releases).toEqual([TAB_ID, TAB_ID]);
    } finally {
      clearDesktopTabsPersistence();
    }
  });

  it("re-claims an unadmitted restored tab automatically once landing admission arrives", async () => {
    const EPIC_ID = "epic-unadmitted-restored-claim";
    const TAB_ID = "tab-unadmitted-restored-claim";
    const controller = getEpicSessionController();
    let admitted = false;
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    setDesktopEpicOwnershipBridge(
      createTestDesktopBridge(calls, () =>
        Promise.resolve(
          admitted ? { ok: true } : { ok: false, unadmitted: true },
        ),
      ),
    );
    resetAuth("signed-in", "unadmitted-restored@example.com");
    setTestEffectiveHost(null, false);
    openTestEpicTab(TAB_ID, EPIC_ID, "Named restored tab");
    try {
      controller.claimRestoredTab(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(calls.claims).toHaveLength(1);
      });
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).desktopOwnershipClaimed,
      ).toBe(false);

      admitted = true;
      applyLandingAdmission(1);

      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).desktopOwnershipClaimed,
        ).toBe(true);
      });
      expect(calls.claims).toHaveLength(2);
    } finally {
      clearDesktopTabsPersistence();
      __resetEpicSessionControllerForTests();
    }
  });

  it("retries a refused release immediately when a newer admission is already applied, and removes the grant once accepted", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-stale-admission-release";
    const TAB_ID = "tab-stale-admission-release";
    const controller = getEpicSessionController();
    let currentAdmission = 1;
    let acceptReleases = false;
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(calls, () =>
      Promise.resolve({ ok: true }),
    );
    const sentWith: Array<number | undefined> = [];
    setDesktopEpicOwnershipBridge({
      ...bridge,
      ownership: {
        ...bridge.ownership,
        release: (tabId, admission) => {
          sentWith.push(admission);
          if (!acceptReleases) return Promise.resolve({ released: false });
          return bridge.ownership
            .release(tabId, admission)
            .then(() => ({ released: true }));
        },
      },
    });
    setOwnershipAdmission(() => currentAdmission);
    applyLandingAdmission(1);
    resetAuth("signed-in", "stale-admission@example.com");
    setTestEffectiveHost(null, false);
    openTestEpicTab(TAB_ID, EPIC_ID, "Named restored tab");
    try {
      controller.claimRestoredTab(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).desktopOwnershipClaimed,
        ).toBe(true);
      });

      currentAdmission = 2;
      applyLandingAdmission(2);
      closeTestEpicTab(TAB_ID);

      await waitFor(() => {
        expect(sentWith).toEqual([1, 2]);
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(sentWith).toEqual([1, 2]);
      expect(calls.releases).toEqual([]);
      expect(await bridge.ownership.snapshot(undefined)).toEqual([
        { tabId: TAB_ID, epicId: EPIC_ID, windowId: "window-under-test" },
      ]);

      acceptReleases = true;
      currentAdmission = 3;
      applyLandingAdmission(3);

      await waitFor(() => {
        expect(sentWith).toEqual([1, 2, 3]);
      });
      expect(calls.releases).toEqual([TAB_ID]);
      expect(await bridge.ownership.snapshot(undefined)).toEqual([]);
    } finally {
      vi.useRealTimers();
      clearDesktopTabsPersistence();
      __resetEpicSessionControllerForTests();
    }
  });

  it("removes the ownership grant immediately when the retried release under the newer admission is accepted", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-stale-admission-release-accepted";
    const TAB_ID = "tab-stale-admission-release-accepted";
    const controller = getEpicSessionController();
    let currentAdmission = 1;
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(calls, () =>
      Promise.resolve({ ok: true }),
    );
    const sentWith: Array<number | undefined> = [];
    setDesktopEpicOwnershipBridge({
      ...bridge,
      ownership: {
        ...bridge.ownership,
        release: (tabId, admission) => {
          sentWith.push(admission);
          if (admission !== 2) return Promise.resolve({ released: false });
          return bridge.ownership
            .release(tabId, admission)
            .then(() => ({ released: true }));
        },
      },
    });
    setOwnershipAdmission(() => currentAdmission);
    applyLandingAdmission(1);
    resetAuth("signed-in", "stale-admission-accepted@example.com");
    setTestEffectiveHost(null, false);
    openTestEpicTab(TAB_ID, EPIC_ID, "Named restored tab");
    try {
      controller.claimRestoredTab(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).desktopOwnershipClaimed,
        ).toBe(true);
      });

      currentAdmission = 2;
      applyLandingAdmission(2);
      closeTestEpicTab(TAB_ID);

      await waitFor(() => {
        expect(sentWith).toEqual([1, 2]);
      });
      await waitFor(() => {
        expect(calls.releases).toEqual([TAB_ID]);
      });
      expect(await bridge.ownership.snapshot(undefined)).toEqual([]);
    } finally {
      vi.useRealTimers();
      clearDesktopTabsPersistence();
      __resetEpicSessionControllerForTests();
    }
  });

  it("skips the immediate retry of a refused release when the tab was claimed again before refusal", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-held-again-release";
    const TAB_ID = "tab-held-again-release";
    const controller = getEpicSessionController();
    let currentAdmission = 1;
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(calls, () =>
      Promise.resolve({ ok: true }),
    );
    const sentWith: Array<number | undefined> = [];
    let resolveFirstRelease:
      | ((result: DesktopOwnershipReleaseResult) => void)
      | undefined;
    setDesktopEpicOwnershipBridge({
      ...bridge,
      ownership: {
        ...bridge.ownership,
        release: (tabId, admission) => {
          sentWith.push(admission);
          if (sentWith.length === 1) {
            return new Promise<DesktopOwnershipReleaseResult>((resolve) => {
              resolveFirstRelease = resolve;
            });
          }
          return bridge.ownership
            .release(tabId, admission)
            .then(() => ({ released: true }));
        },
      },
    });
    setOwnershipAdmission(() => currentAdmission);
    applyLandingAdmission(1);
    resetAuth("signed-in", "held-again@example.com");
    setTestEffectiveHost(null, false);
    openTestEpicTab(TAB_ID, EPIC_ID, "Named restored tab");
    try {
      controller.claimRestoredTab(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).desktopOwnershipClaimed,
        ).toBe(true);
      });

      currentAdmission = 2;
      applyLandingAdmission(2);
      closeTestEpicTab(TAB_ID);
      await waitFor(() => {
        expect(sentWith).toEqual([1]);
      });
      expect(calls.releases).toEqual([]);
      expect(await bridge.ownership.snapshot(undefined)).toEqual([
        { tabId: TAB_ID, epicId: EPIC_ID, windowId: "window-under-test" },
      ]);

      openTestEpicTab(TAB_ID, EPIC_ID, "Named restored tab");
      controller.claimRestoredTab(EPIC_ID, TAB_ID);
      await waitFor(() => {
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).desktopOwnershipClaimed,
        ).toBe(true);
      });

      if (resolveFirstRelease === undefined) {
        throw new Error("expected first release to be pending");
      }
      resolveFirstRelease({ released: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(sentWith).toEqual([1]);
      expect(calls.releases).toEqual([]);
      expect(await bridge.ownership.snapshot(undefined)).toEqual([
        { tabId: TAB_ID, epicId: EPIC_ID, windowId: "window-under-test" },
      ]);
    } finally {
      vi.useRealTimers();
      clearDesktopTabsPersistence();
      __resetEpicSessionControllerForTests();
    }
  });

  it("park is not undone by the controller, and reacquires only on a fresh attach", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-park-not-undone";
    const TAB_ID = "tab-park-not-undone";
    const controller = getEpicSessionController();

    openTestEpicTab(TAB_ID, EPIC_ID, "Named tab");
    setEpicSurfaceVisibility(EPIC_ID, TAB_ID, true);
    const detach = controller.attachSurface(EPIC_ID, TAB_ID);

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    expect(constructionCount).toBe(1);

    act(() => {
      setEpicSurfaceVisibility(EPIC_ID, TAB_ID, false);
      detach();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
    });

    expect(isEpicParked(EPIC_ID)).toBe(true);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBeNull();
    let status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.hasSession).toBe(false);
    expect(status?.suspended).toBe(true);

    // Poke every input the controller listens to - none of it resurrects the
    // parked epic or builds anything for it.
    pokeSelectionAuthority();
    pokeCanvasStoreNoOp();
    openTestEpicTab(
      "tab-park-not-undone-other-epic",
      "epic-park-not-undone-other",
      "",
    );
    expect(constructionCount).toBe(2); // only the other epic's own acquisition
    expect(isEpicParked(EPIC_ID)).toBe(true);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBeNull();

    // Showing it again and attaching a surface acquires a fresh session.
    act(() => {
      setEpicSurfaceVisibility(EPIC_ID, TAB_ID, true);
      controller.attachSurface(EPIC_ID, TAB_ID);
    });
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.hasSession).toBe(true);
    expect(status?.suspended).toBe(false);
  });

  it("sign-out mid-hold does not resurrect the session", () => {
    vi.useFakeTimers();
    const EPIC_ID = "epic-signout-mid-hold";
    const TAB_ID = "tab-signout-mid-hold";
    const controller = getEpicSessionController();

    resetAuth("signed-in", "alice@example.com");
    openTestEpicTab(TAB_ID, EPIC_ID, "");
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    expect(constructionCount).toBe(1);

    disposeAllOpenEpicSessions();
    resetAuth("signed-out", null);

    vi.advanceTimersByTime(TITLE_GENERATION_PENDING_TIMEOUT_MS * 2);

    expect(__getOpenEpicRegistryForTests().size()).toBe(0);
    expect(constructionCount).toBe(1);
    const status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.hasSession).toBe(false);
    expect(status?.metadataHold).toBe(false);
    expect(status?.suspended).toBe(true);
  });

  it("failed construction is observable and retryable with no React involved", () => {
    vi.useFakeTimers();
    const EPIC_ID = "epic-failed-construction";
    const TAB_ID = "tab-failed-construction";
    const controller = getEpicSessionController();

    let shouldFail = true;
    let calls = 0;
    const workerFactory = previousWorkerFactory;
    __setEpicRuntimeWorkerFactoryForTests(() => {
      calls += 1;
      if (shouldFail) throw new Error("Worker construction blocked by CSP");
      if (workerFactory === null) {
        throw new Error("expected the setup worker factory");
      }
      return workerFactory();
    });

    openTestEpicTab(TAB_ID, EPIC_ID, "");

    let status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.constructionFailed).toBe(true);
    expect(status?.hasSession).toBe(false);
    expect(status?.presentation.kind).toBe("failed");
    expect(status?.presentation).toMatchObject({
      targetHostId: "host-a",
      originalHostId: null,
    });
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBeNull();
    expect(calls).toBe(1);

    pokeCanvasStoreNoOp();
    pokeSelectionAuthorityNoOp();
    expect(calls).toBe(1);

    shouldFail = false;
    vi.advanceTimersByTime(SESSION_REBUILD_INITIAL_BACKOFF_MS);

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.constructionFailed).toBe(false);
    expect(status?.hasSession).toBe(true);
    expect(status?.presentation.targetHostId).toBe("host-a");
  });

  // As the app does, the transport refuses a host the directory does not list.
  function installUnlistedHostEnvironment(): { listed: boolean } {
    const directory = { listed: false };
    const environment = defaultTestEpicSessionEnvironment();
    installTestEpicSessionEnvironment({
      ...environment,
      hostListed: () => directory.listed,
      openTransport: (hostId) => {
        if (hostId !== POOL_HOST_ID && !directory.listed) {
          throw new Error("The host directory does not list this host");
        }
        return environment.openTransport(hostId);
      },
    });
    return directory;
  }

  function setHostLease(status: "connecting" | "ready"): void {
    useSelectionAuthorityStore.setState({
      leases: [{ hostId: "host-a", status, dead: null }],
    });
  }

  it("stays loading while a connecting host is unlisted, then opens once it is listed and ready", () => {
    const EPIC_ID = "epic-awaits-host-listing";
    const controller = getEpicSessionController();
    const directory = installUnlistedHostEnvironment();
    setHostLease("connecting");

    openTestEpicTab("tab-awaits-host-listing", EPIC_ID, "");

    let status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.presentation).toMatchObject({
      kind: "establishing",
      targetHostId: "host-a",
    });
    expect(status?.hasSession).toBe(false);
    expect(status?.constructionFailed).toBe(false);
    expect(constructionCount).toBe(0);

    directory.listed = true;
    setHostLease("ready");

    status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.hasSession).toBe(true);
    expect(status?.presentation.targetHostId).toBe("host-a");
    expect(constructionCount).toBe(1);
  });

  it("returns a failed open to loading when its unlisted host starts connecting again", () => {
    const EPIC_ID = "epic-failed-then-connecting";
    const controller = getEpicSessionController();
    installUnlistedHostEnvironment();

    openTestEpicTab("tab-failed-then-connecting", EPIC_ID, "");
    expect(controller.readEntryStatusForTests(EPIC_ID)?.presentation.kind).toBe(
      "failed",
    );

    setHostLease("connecting");

    expect(
      controller.readEntryStatusForTests(EPIC_ID)?.presentation,
    ).toMatchObject({ kind: "establishing", targetHostId: "host-a" });
  });

  it("opens on the pool when the window moves there before the connecting host is listed", async () => {
    const EPIC_ID = "epic-awaits-listing-then-pool";
    const controller = getEpicSessionController();
    const streams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(streams);
    installUnlistedHostEnvironment();
    setHostLease("connecting");
    openTestEpicTab("tab-awaits-listing-then-pool", EPIC_ID, "");
    expect(controller.readEntryStatusForTests(EPIC_ID)?.presentation.kind).toBe(
      "establishing",
    );
    expect(streams).toHaveLength(0);

    setTestEffectiveHost(POOL_HOST_ID, true);
    await waitFor(() => expect(streams).toHaveLength(1));
    act(() => serveTestLaneEpicTask(streams[0]));

    await waitFor(() =>
      expect(
        controller.readEntryStatusForTests(EPIC_ID)?.presentation,
      ).toMatchObject({ kind: "ready", targetHostId: POOL_HOST_ID }),
    );
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
  });

  it("opens at once on a listed host that is still connecting", () => {
    const EPIC_ID = "epic-listed-connecting-host";
    setHostLease("connecting");

    openTestEpicTab("tab-listed-connecting-host", EPIC_ID, "");

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    expect(constructionCount).toBe(1);
  });

  it("presents a failure for an unlisted host whose lease is dead", () => {
    const EPIC_ID = "epic-unlisted-dead-host";
    const controller = getEpicSessionController();
    installUnlistedHostEnvironment();
    useSelectionAuthorityStore.setState({
      leases: [
        { hostId: "host-a", status: "dead", dead: { reason: "offline" } },
      ],
    });

    openTestEpicTab("tab-unlisted-dead-host", EPIC_ID, "");

    expect(
      controller.readEntryStatusForTests(EPIC_ID)?.presentation,
    ).toMatchObject({ kind: "failed", targetHostId: "host-a" });
  });

  it("a provider mounted later sees the failed presentation, and its retry rebuilds once the factory is fixed", async () => {
    const EPIC_ID = "epic-failed-then-mounted-retry";
    const TAB_ID = "tab-failed-then-mounted-retry";

    let shouldFail = true;
    let calls = 0;
    const workerFactory = previousWorkerFactory;
    __setEpicRuntimeWorkerFactoryForTests(() => {
      calls += 1;
      if (shouldFail) throw new Error("Worker construction blocked by CSP");
      if (workerFactory === null) {
        throw new Error("expected the setup worker factory");
      }
      return workerFactory();
    });

    openTestEpicTab(TAB_ID, EPIC_ID, "");
    expect(
      getEpicSessionController().readEntryStatusForTests(EPIC_ID)
        ?.constructionFailed,
    ).toBe(true);
    expect(calls).toBe(1);

    const presentations: Array<EpicSessionPresentation | null> = [];
    render(
      <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
        <PresentationProbe
          onPresentation={(presentation) => presentations.push(presentation)}
        />
      </TestEpicSessionTab>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(presentations.at(-1)?.kind).toBe("failed");

    shouldFail = false;
    act(() => {
      presentations.at(-1)?.retry();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
    await waitFor(() => {
      expect(presentations.at(-1)?.kind).toBe("ready");
    });
  });

  it("a person's retry of a failed open redials the computer the failure names", () => {
    const EPIC_ID = "epic-failed-retry-redial";
    __setEpicRuntimeWorkerFactoryForTests(() => {
      throw new Error("Worker construction blocked by CSP");
    });
    openTestEpicTab("tab-failed-retry-redial", EPIC_ID, "");
    const controller = getEpicSessionController();
    const presentation =
      controller.readEntryStatusForTests(EPIC_ID)?.presentation;
    expect(presentation?.kind).toBe("failed");
    const failedHostId = presentation?.targetHostId ?? null;
    expect(failedHostId).not.toBeNull();
    redialRemoteSessionsFor.mockClear();

    controller.retry(EPIC_ID);

    expect(redialRemoteSessionsFor).toHaveBeenCalledExactlyOnceWith(
      failedHostId,
      "user-retry",
    );
  });

  it("a claim pending across sign-out builds nothing, arms no backoff, and is released", async () => {
    const EPIC_ID = "epic-claim-across-signout";
    const TAB_ID = "tab-claim-across-signout";

    const capturedClaimResolvers: Array<
      (result: DesktopOwnershipClaimResult) => void
    > = [];
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(
      calls,
      () =>
        new Promise<DesktopOwnershipClaimResult>((resolve) => {
          capturedClaimResolvers.push(resolve);
        }),
    );
    setDesktopEpicOwnershipBridge(bridge);

    try {
      resetAuth("signed-in", "alice@example.com");
      markEpicCreatedThisSession(EPIC_ID, "host-create");

      openTestEpicTab(TAB_ID, EPIC_ID, "");
      expect(calls.claims).toEqual([{ tabId: TAB_ID, epicId: EPIC_ID }]);
      expect(constructionCount).toBe(0);

      resetAuth("signed-out", null);
      disposeAllOpenEpicSessions();

      // Counted separately from `constructionCount`: this factory replaces
      // the counting one and THROWS, so a call that failed still shows up
      // here even though it built nothing - which is exactly what "no
      // construction was ever attempted" has to distinguish from "an attempt
      // failed".
      let throwingFactoryCalls = 0;
      __setEpicRuntimeWorkerFactoryForTests(() => {
        throwingFactoryCalls += 1;
        throw new Error(
          "no construction should be attempted for a claim resolved after sign-out",
        );
      });

      const settle = capturedClaimResolvers.at(0);
      if (settle === undefined) {
        throw new Error("expected a captured claim resolver");
      }
      settle({ ok: true });

      await waitFor(() => {
        expect(calls.releases).toContain(TAB_ID);
      });
      expect(constructionCount).toBe(0);
      expect(throwingFactoryCalls).toBe(0);
      expect(__getOpenEpicRegistryForTests().size()).toBe(0);

      // No backoff was armed by any of this: advancing all the way past the
      // ladder's own maximum rung produces zero further construction
      // attempts, because `signedOutFence` keeps every run key `null` until
      // the next sign-in - there is no rung to fire in the first place.
      vi.useFakeTimers();
      try {
        vi.advanceTimersByTime(SESSION_REBUILD_MAX_BACKOFF_MS);
      } finally {
        vi.useRealTimers();
      }
      expect(throwingFactoryCalls).toBe(0);
      expect(constructionCount).toBe(0);
    } finally {
      clearSessionCreatedEpics();
    }
  });

  it("cap eviction hands the claim back, and a re-shown tab re-claims and honours another window's denial", async () => {
    const EPIC_X = "epic-cap-evict-x";
    const TAB_T = "tab-cap-evict-t";
    const controller = getEpicSessionController();

    let denyT = false;
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(calls, (tabId) => {
      if (tabId === TAB_T && denyT) {
        return Promise.resolve({
          ok: false,
          currentOwner: "window-other",
        });
      }
      return Promise.resolve({ ok: true });
    });
    setDesktopEpicOwnershipBridge(bridge);

    openTestEpicTab(TAB_T, EPIC_X, "Epic X");
    const detachX = controller.attachSurface(EPIC_X, TAB_T);
    await waitFor(() => {
      expect(controller.readTabSnapshot(EPIC_X, TAB_T).handle).not.toBeNull();
    });
    expect(calls.claims).toEqual([{ tabId: TAB_T, epicId: EPIC_X }]);

    // Warm: demand drops to zero and the entry suspends, but the session and
    // its desktop claim stay held - exactly what a backgrounded pane looks
    // like before the cap ever touches it.
    detachX();
    expect(__getOpenEpicRegistryForTests().peek(EPIC_X)).not.toBeNull();

    // Five OTHER epics, surfaces attached and left attached (a mounted entry
    // is never a prune candidate), so X - the only warm, demand-free entry -
    // is what the cap picks once the sixth entry crosses `maxLiveEpics` (5).
    for (let i = 0; i < 5; i += 1) {
      const otherTab = `tab-cap-evict-other-${i}`;
      const otherEpic = `epic-cap-evict-other-${i}`;
      openTestEpicTab(otherTab, otherEpic, `Other ${i}`);
      controller.attachSurface(otherEpic, otherTab);
      await waitFor(() => {
        expect(__getOpenEpicRegistryForTests().peek(otherEpic)).not.toBeNull();
      });
    }

    await waitFor(() => {
      expect(__getOpenEpicRegistryForTests().peek(EPIC_X)).toBeNull();
    });
    await waitFor(() => {
      expect(calls.releases).toContain(TAB_T);
    });

    // The tab is still open with no surface attached. Re-showing it must
    // re-claim from scratch rather than trust the ownership the cap just
    // handed back, and this window now loses that claim to another one.
    denyT = true;
    const denied: Array<{ epicId: string; tabId: string }> = [];
    const unsubscribeDenied = controller.subscribeOwnershipDenied(
      (epicId, tabId) => {
        denied.push({ epicId, tabId });
      },
    );
    try {
      controller.attachSurface(EPIC_X, TAB_T);
      // Filtered by tab id: the loop above issued its own claim per OTHER
      // epic on this same bridge, so the raw call list is not T's alone.
      const claimsForT = calls.claims.filter((call) => call.tabId === TAB_T);
      expect(claimsForT).toHaveLength(2);
      expect(claimsForT.at(-1)).toEqual({ tabId: TAB_T, epicId: EPIC_X });

      await waitFor(() => {
        expect(useEpicCanvasStore.getState().tabsById[TAB_T]).toBeUndefined();
      });
      expect(denied).toEqual([{ epicId: EPIC_X, tabId: TAB_T }]);
      await waitFor(() => {
        expect(calls.focusRequests).toContain("window-other");
      });

      expect(controller.readTabSnapshot(EPIC_X, TAB_T).handle).toBeNull();
      expect(__getOpenEpicRegistryForTests().peek(EPIC_X)).toBeNull();
    } finally {
      unsubscribeDenied();
    }
  });

  it("a stale claim reply cannot touch a tab reopened under the same id", async () => {
    const EPIC_E = "epic-stale-claim-reply";
    const TAB_S = "tab-stale-claim-sibling";
    const TAB_T = "tab-stale-claim-reopened";
    const controller = getEpicSessionController();

    const capturedClaimResolvers: Array<
      (result: DesktopOwnershipClaimResult) => void
    > = [];
    const calls: TestDesktopBridgeCalls = {
      claims: [],
      releases: [],
      focusRequests: [],
    };
    const bridge = createTestDesktopBridge(calls, (tabId) => {
      if (tabId === TAB_S) return Promise.resolve({ ok: true });
      return new Promise<DesktopOwnershipClaimResult>((resolve) => {
        capturedClaimResolvers.push(resolve);
      });
    });
    setDesktopEpicOwnershipBridge(bridge);

    openTestEpicTab(TAB_S, EPIC_E, "Sibling S");
    const detachS = controller.attachSurface(EPIC_E, TAB_S);
    await waitFor(() => {
      expect(controller.readTabSnapshot(EPIC_E, TAB_S).handle).not.toBeNull();
    });

    openTestEpicTab(TAB_T, EPIC_E, "Tab T");
    const detachT1 = controller.attachSurface(EPIC_E, TAB_T);
    expect(capturedClaimResolvers).toHaveLength(1);

    // T closes and reopens under the SAME id before its claim ever answers -
    // a new membership object, per the module's identity fence.
    detachT1();
    closeTestEpicTab(TAB_T);
    openTestEpicTab(TAB_T, EPIC_E, "Tab T");
    const detachT2 = controller.attachSurface(EPIC_E, TAB_T);
    expect(capturedClaimResolvers).toHaveLength(2);

    const denied: Array<{ epicId: string; tabId: string }> = [];
    const unsubscribeDenied = controller.subscribeOwnershipDenied(
      (epicId, tabId) => {
        denied.push({ epicId, tabId });
      },
    );
    try {
      const settleFirst = capturedClaimResolvers.at(0);
      const settleSecond = capturedClaimResolvers.at(1);
      if (settleFirst === undefined || settleSecond === undefined) {
        throw new Error("expected two captured claim resolvers");
      }
      // The STALE reply: denied, for the tab id's now-abandoned FIRST
      // membership. Nothing about the reopened tab may react to it.
      settleFirst({ ok: false, currentOwner: "window-other" });
      // The live reply: granted, for the reopened tab's own membership.
      settleSecond({ ok: true });

      await waitFor(() => {
        expect(controller.readTabSnapshot(EPIC_E, TAB_T).handle).not.toBeNull();
      });
      expect(useEpicCanvasStore.getState().openTabOrder).toContain(TAB_T);
      expect(denied).toEqual([]);
      expect(calls.focusRequests).toEqual([]);
    } finally {
      unsubscribeDenied();
      detachS();
      detachT2();
    }
  });

  it("acquired with a surface attached, detached before the title: the hold keeps the session until the title lands and renames the tab", async () => {
    const EPIC_ID = "epic-hold-survives-surface-detach";
    const TAB_ID = "tab-hold-survives-surface-detach";
    const controller = getEpicSessionController();
    const streams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(streams);

    // The surface attaches FIRST, so the acquisition below happens with a
    // surface present - the metadata hold must not depend on that surface
    // once it exists, which is exactly what detaching before the title lands
    // proves.
    const detach = controller.attachSurface(EPIC_ID, TAB_ID);
    openTestEpicTab(TAB_ID, EPIC_ID, "");

    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected an acquired handle");
    let status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.hasSession).toBe(true);
    expect(status?.metadataHold).toBe(true);

    detach();

    status = controller.readEntryStatusForTests(EPIC_ID);
    expect(status?.hasSession).toBe(true);
    expect(status?.demandHeld).toBe(true);
    expect(status?.metadataHold).toBe(true);
    expect(status?.suspended).toBe(false);

    await waitFor(() => {
      expect(streams).toHaveLength(1);
    });
    const stream = streams.at(0);
    if (stream === undefined) throw new Error("expected a stream");
    act(() => {
      serveTestLaneEpicTask(stream);
      renameOnLane(stream, "Detached Hold Title");
    });

    await waitFor(
      () => {
        expect(controller.readEntryStatusForTests(EPIC_ID)?.metadataHold).toBe(
          false,
        );
      },
      { timeout: 5000 },
    );
    const finalStatus = controller.readEntryStatusForTests(EPIC_ID);
    expect(finalStatus?.demandHeld).toBe(false);
    expect(finalStatus?.suspended).toBe(true);
    expect(useEpicCanvasStore.getState().tabsById[TAB_ID]?.name).toBe(
      "Detached Hold Title",
    );
  });
  async function retireTwoAuthoredCutsFromSameGuidReturnSeed(
    body: PublishedBody,
  ): Promise<void> {
    // Undeclared content arrives with the return seed only: the first
    // takeover reads a plain body and places both cuts.
    const sourceBody: PublishedBody = body === "undeclared" ? "plain" : body;
    const PUBLISHED = publishedText(sourceBody);
    const EPIC_ID = "epic-two-cut-same-guid-return-receipt";
    const TAB_ID = "tab-two-cut-same-guid-return-receipt";
    const ARTIFACT_ID = "spec-two-cut-same-guid-return-receipt";
    const SOURCE_EPOCH = "two-cut-source-epoch";
    const SOURCE_GUID = "two-cut-source-guid";
    const POOL_EPOCH = "two-cut-pool-epoch";
    const POOL_GUID = "two-cut-pool-guid";
    const P1 = "first authored word";
    const P2 = "second authored word";
    const returnMatcher: {
      docGuid: string | null;
      priorAttachment: string | null;
      binding: string | null;
      generation: number | null;
    } = {
      docGuid: null,
      priorAttachment: null,
      binding: null,
      generation: null,
    };

    async function createSource() {
      const updateGateRef: {
        current: OrdinaryBodyUpdateCallGateSequence | null;
      } = { current: null };
      const sourceCutsCoveredGateRef: {
        current: BodyCutsCoveredGate | null;
      } = { current: null };
      const rig = await openDirtyComputerBodyRig({
        epicId: EPIC_ID,
        tabId: TAB_ID,
        artifactId: ARTIFACT_ID,
        sourceEpoch: SOURCE_EPOCH,
        sourceGuid: SOURCE_GUID,
        sourceClientId: 961,
        sourceEdit: null,
        sourceBody,
        wrapSourceWorker: (worker) => {
          const cutsCoveredGate = createBodyCutsCoveredGate(
            worker,
            ARTIFACT_ID,
          );
          sourceCutsCoveredGateRef.current = cutsCoveredGate;
          updateGateRef.current = gateNextOrdinaryBodyUpdateCalls(
            cutsCoveredGate.worker,
            2,
          );
          return cutsCoveredGate.worker;
        },
      });
      const sourceWorker = rig.spy.workers.at(0);
      assertTestFixture(sourceWorker, "expected the source runtime worker");
      const updateGate = updateGateRef.current;
      assertTestFixture(updateGate, "expected the source update gates");
      const sourceCutsCoveredGate = sourceCutsCoveredGateRef.current;
      assertTestFixture(
        sourceCutsCoveredGate,
        "expected the parked source cut-retirement gate",
      );
      const readOwedCuts = (artifactId: string) => {
        const read = rig.sourceHandle.readOwedBodyCuts;
        assertTestFixture(read, "expected owed body cut reader");
        return read.call(rig.sourceHandle, artifactId);
      };
      const initialSourceFragment = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(
        initialSourceFragment,
        "expected the initial source body",
      );
      const initialSourceDoc = initialSourceFragment.doc;
      assertTestFixture(initialSourceDoc, "expected the initial source Y.Doc");
      deliverArtifactDocWithCoverage(rig.sourceLane, SOURCE_EPOCH, {
        docGuid: SOURCE_GUID,
        doc: initialSourceDoc,
        seedCoverage: snapshotCoverage(SOURCE_GUID, initialSourceDoc),
      });
      await act(async () => {
        await sourceWorker.flush();
      });
      await waitFor(() =>
        expect(
          rig.sourceHandle.store
            .getState()
            .getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready"),
      );
      const sourceFragment = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(ARTIFACT_ID);
      assertTestFixture(sourceFragment, "expected the source editor body");
      const sourceDoc = sourceFragment.doc;
      assertTestFixture(sourceDoc, "expected the source editor Y.Doc");
      const sourceBase = Y.encodeStateAsUpdate(sourceDoc);
      const authorityPeer = new Y.Doc();
      Y.applyUpdate(authorityPeer, sourceBase);
      onTestFinished(() => authorityPeer.destroy());

      const owedEvents = new Set<string>();
      const coveredEvents = new Map<string, number>();
      const unobserve = rig.sourceHandle.observeBodyCuts?.((event) => {
        if (event.kind === "owed") owedEvents.add(event.cut.cutId);
        if (event.kind === "covered") {
          coveredEvents.set(
            event.cut.cutId,
            (coveredEvents.get(event.cut.cutId) ?? 0) + 1,
          );
        }
      });
      assertTestFixture(unobserve, "expected the source cut observer");
      onTestFinished(unobserve);

      async function recordEdit(
        index: number,
        text: string,
        expectedTexts: readonly string[],
      ) {
        const editFragment = rig.sourceHandle.store
          .getState()
          .getArtifactFragment(ARTIFACT_ID);
        assertTestFixture(editFragment, "expected source editor body for edit");
        const editWorker = rig.spy.workers.at(0);
        assertTestFixture(editWorker, "expected source worker for edit");
        const editGate = updateGateRef.current;
        assertTestFixture(editGate, "expected source update gate for edit");
        appendArtifactParagraph(editFragment, text);
        const held = await editGate.held(index);
        expect(held.request.docKey).toBe(ARTIFACT_ID);
        expect(held.request.docGuid).toBe(SOURCE_GUID);
        held.release();
        await editWorker.flush();
        const response = await editGate.response(index);
        expect(response.value.admission).toMatchObject({
          kind: "worker-owned",
        });
        await act(async () => {
          response.deliver();
          await editWorker.flush();
        });

        const cuts = readOwedCuts(ARTIFACT_ID);
        expect(cuts).toHaveLength(expectedTexts.length - 1);
        const cut = cuts.at(-1);
        assertTestFixture(cut, "expected the newest exact authored cut");
        expect(cut.sequence).toBe(held.request.localSequence);
        expect(cut.state()).toBe("worker-owned");
        expect(owedEvents.has(cut.cutId)).toBe(true);

        const capture = cut.capture();
        assertTestFixture(capture, "expected captured authored cut bytes");
        expect(capture.sourceDocGuid).toBe(SOURCE_GUID);
        expect(capture.includedLocalSequence).toBe(cut.sequence);
        const reconstructed = new Y.Doc();
        Y.applyUpdate(reconstructed, capture.baseUpdate);
        Y.applyUpdate(reconstructed, capture.localUpdate);
        expect(
          artifactParagraphTexts(
            reconstructed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
          ),
        ).toEqual(expectedTexts);
        reconstructed.destroy();
        return cut;
      }

      const firstCut = await recordEdit(0, P1, [PUBLISHED, P1]);
      await waitFor(() => expect(rig.sourceLane.updates).toHaveLength(1));
      const firstSourceWrite = rig.sourceLane.updates.at(0);
      assertTestFixture(
        firstSourceWrite,
        "expected the first source host write",
      );
      Y.applyUpdate(authorityPeer, firstSourceWrite.update);
      expect(
        artifactParagraphTexts(
          authorityPeer.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
        ),
      ).toEqual([PUBLISHED, P1]);
      await act(async () => {
        deliverArtifactDocAck(
          rig.sourceLane,
          SOURCE_EPOCH,
          SOURCE_GUID,
          encodeDocStateVectorBase64(authorityPeer),
        );
        await sourceWorker.flush();
      });
      const firstSourceCoverage = await sourceCutsCoveredGate.waitUntilHeld();
      expect(firstSourceCoverage.event.docKey).toBe(ARTIFACT_ID);
      expect(firstSourceCoverage.event.sequences).toContain(firstCut.sequence);
      expect(firstCut.state()).toBe("worker-owned");
      expect(coveredEvents.has(firstCut.cutId)).toBe(false);
      expect(readOwedCuts(ARTIFACT_ID).map((cut) => cut.cutId)).toEqual([
        firstCut.cutId,
      ]);

      const secondCut = await recordEdit(1, P2, [PUBLISHED, P1, P2]);
      await waitFor(() => expect(rig.sourceLane.updates).toHaveLength(2));
      expect(firstCut).not.toBe(secondCut);
      expect(firstCut.cutId).not.toBe(secondCut.cutId);
      expect(secondCut.sequence).toBeGreaterThan(firstCut.sequence);
      expect(secondCut.binding).toBe(firstCut.binding);
      expect(secondCut.attachment).toBe(firstCut.attachment);
      expect(rig.sourceLane.updates.length).toBeGreaterThan(0);
      onTestFinished(async () => {
        sourceCutsCoveredGate.release();
        await sourceWorker.flush();
      });
      return {
        rig,
        sourceWorker,
        sourceCutsCoveredGate,
        readOwedCuts,
        authorityPeer,
        coveredEvents,
        firstCut,
        secondCut,
      };
    }

    const source = await createSource();

    async function placeFirstPoolCarry() {
      const { rig, sourceWorker, readOwedCuts, authorityPeer, coveredEvents } =
        source;
      const carryGatePromise = gateNextRuntimeWorkerBodyCarryAdmissionSequence(
        rig.spy,
        [
          {
            point: "reply",
            admission: "commit",
            docGuidFilter: POOL_GUID,
          },
          {
            point: "reply",
            admission: undefined,
            docGuidFilter: POOL_GUID,
            matches: (request) => {
              const actualTarget = request.target;
              return (
                returnMatcher.docGuid !== null &&
                returnMatcher.priorAttachment !== null &&
                returnMatcher.binding !== null &&
                returnMatcher.generation !== null &&
                request.admission === undefined &&
                request.attemptId === undefined &&
                request.binding === returnMatcher.binding &&
                request.generation > returnMatcher.generation &&
                request.docGuid === returnMatcher.docGuid &&
                isBodyCarryAdmissionRecord(actualTarget) &&
                actualTarget.docGuid === returnMatcher.docGuid &&
                actualTarget.attachment !== returnMatcher.priorAttachment
              );
            },
          },
        ],
      );
      const pool = await openPoolCarrySuccessor(rig, POOL_EPOCH);
      const carryGate = await carryGatePromise;
      const firstLane = pool.firstLane;
      assertHeldBodyAtTakeover(rig);
      deliverArtifactDocWithCoverage(firstLane, POOL_EPOCH, {
        docGuid: POOL_GUID,
        doc: authorityPeer,
        seedCoverage: snapshotCoverage(SOURCE_GUID, authorityPeer),
      });
      await pool.worker.flush();
      await waitFor(() =>
        expect(
          pool.handle.store.getState().getArtifactBodyAvailability(ARTIFACT_ID),
        ).toBe("ready"),
      );
      const readPoolTarget = pool.handle.getBodyTarget;
      assertTestFixture(readPoolTarget, "expected pool target reader");
      const getPoolTarget = () => readPoolTarget.call(pool.handle, ARTIFACT_ID);
      const readPoolBinding = pool.handle.getBodyWriteBinding;
      assertTestFixture(readPoolBinding, "expected pool binding reader");
      const getPoolBinding = () => readPoolBinding.call(pool.handle);
      const firstTarget = getPoolTarget();
      assertTestFixture(firstTarget, "expected the first exact pool target");
      const firstBinding = getPoolBinding();
      const firstGeneration =
        pool.handle.store.getState().artifactRooms.bodyGenerationByArtifactId?.[
          ARTIFACT_ID
        ];
      assertTestFixture(
        firstGeneration,
        "expected the first pool body generation",
      );
      returnMatcher.docGuid = firstTarget.docGuid;
      returnMatcher.priorAttachment = firstTarget.attachment;
      returnMatcher.binding = firstBinding;
      returnMatcher.generation = firstGeneration;
      onTestFinished(async () => {
        if (carryGate.heldEvidence(1) !== null) carryGate.release(1);
        if (carryGate.heldEvidence(0) !== null) carryGate.release(0);
        await Promise.all([pool.worker.flush(), sourceWorker.flush()]);
      });
      await waitFor(() => expect(firstLane.updates).toHaveLength(1));

      const firstWrite = firstLane.updates.at(0);
      assertTestFixture(firstWrite, "expected the first target's P2 write");
      expect(firstWrite.docGuid).toBe(POOL_GUID);
      Y.applyUpdate(authorityPeer, firstWrite.update);
      const authorityTexts = () =>
        artifactParagraphTexts(
          authorityPeer.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
        );
      expect(authorityTexts()).toEqual([PUBLISHED, P1, P2]);
      if (body === "reference") {
        expectHostReference(
          authorityPeer.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
        );
      }
      expect(authorityTexts().filter((text) => text === P1)).toHaveLength(1);
      expect(authorityTexts().filter((text) => text === P2)).toHaveLength(1);

      await act(async () => {
        deliverArtifactDocAck(
          firstLane,
          POOL_EPOCH,
          POOL_GUID,
          encodeDocStateVectorBase64(authorityPeer),
        );
        await pool.worker.flush();
      });
      const firstReceipt = await carryGate.waitUntilHeld(0);
      expect(firstReceipt.admission).toBe("commit");
      expect(firstReceipt.target).toEqual(firstTarget);
      expect(firstReceipt.binding).toBe(getPoolBinding());
      expect(firstReceipt.attemptId).toEqual(expect.any(String));
      expect(firstReceipt.reply?.covered).toBe(true);
      expect(coveredEvents.has(source.firstCut.cutId)).toBe(false);
      expect(coveredEvents.has(source.secondCut.cutId)).toBe(false);
      expect(readOwedCuts(ARTIFACT_ID).map((cut) => cut.cutId)).toEqual([
        source.firstCut.cutId,
        source.secondCut.cutId,
      ]);
      expect(rig.registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull();
      return {
        ...source,
        pool,
        carryGate,
        firstLane,
        firstTarget,
        firstGeneration,
        authorityTexts,
      };
    }

    const first = await placeFirstPoolCarry();

    async function receiveReturnSeed() {
      const { pool, firstLane, firstTarget } = first;
      const authorityReturnBytes = Y.encodeStateAsUpdate(first.authorityPeer);
      // The pool's body as it returns. For an undeclared body the pool has
      // also written content no contract declares since the first seed.
      const returnSeed = new Y.Doc();
      onTestFinished(() => returnSeed.destroy());
      Y.applyUpdate(returnSeed, authorityReturnBytes);
      if (body === "undeclared") {
        returnSeed.clientID = 977;
        const widget = new Y.XmlElement("hostWidget");
        widget.setAttribute("id", "widget-1");
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText("See "), widget]);
        returnSeed
          .getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID))
          .insert(0, [paragraph]);
      }
      reportBodyMoved(firstLane, POOL_EPOCH);
      await act(async () => {
        await pool.worker.flush();
      });
      await waitFor(() =>
        expect(
          pool.session.bodyLanes.some(
            (lane) => lane !== firstLane && !lane.closed,
          ),
        ).toBe(true),
      );
      const secondLane = pool.session.bodyLanes.findLast(
        (lane) => lane !== firstLane && !lane.closed,
      );
      assertTestFixture(secondLane, "expected the second pool attachment");
      expect(secondLane.closed).toBe(false);
      expect(
        first.rig.registry.bodyProgressForTests(EPIC_ID, ARTIFACT_ID),
      ).toMatchObject({ observing: true, hasDemand: true });
      const writesBeforeReturn = secondLane.updates.length;
      deliverArtifactDoc(secondLane, POOL_EPOCH, POOL_GUID, returnSeed);
      await pool.worker.flush();
      await waitFor(() => {
        const state = pool.handle.store.getState();
        expect(
          state.artifactRooms.bodyGenerationByArtifactId?.[ARTIFACT_ID] ?? 0,
        ).toBeGreaterThan(first.firstGeneration);
        expect(state.getArtifactBodyAvailability(ARTIFACT_ID)).toBe("ready");
      });
      if (body === "undeclared") {
        await expectUnreadableHold(
          first.rig,
          ARTIFACT_ID,
          { firstLane: secondLane, worker: pool.worker },
          writesBeforeReturn,
        );
        expect(first.rig.registry.bodyCarrySources(EPIC_ID)).toContain(
          first.rig.sourceHandle,
        );
        return null;
      }
      expect(Array.from(Y.encodeStateAsUpdate(first.authorityPeer))).toEqual(
        Array.from(authorityReturnBytes),
      );
      const readPoolTarget = pool.handle.getBodyTarget;
      assertTestFixture(readPoolTarget, "expected return target reader");
      const secondTarget = readPoolTarget.call(pool.handle, ARTIFACT_ID);
      assertTestFixture(secondTarget, "expected the second exact pool target");
      expect(secondTarget.docGuid).toBe(firstTarget.docGuid);
      expect(secondTarget.attachment).not.toBe(firstTarget.attachment);
      expect(
        first.rig.registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID),
      ).toBeNull();
      const secondGeneration =
        pool.handle.store.getState().artifactRooms.bodyGenerationByArtifactId?.[
          ARTIFACT_ID
        ];
      assertTestFixture(
        secondGeneration,
        "expected the return body generation",
      );
      const secondBinding = pool.handle.getBodyWriteBinding?.();
      assertTestFixture(secondBinding, "expected the second pool binding");
      return {
        ...first,
        secondLane,
        secondTarget,
        secondGeneration,
        secondBinding,
      };
    }

    const returned = await receiveReturnSeed();
    if (returned === null) return;
    const second = returned;

    async function awaitSecondPoolCarryReceipt() {
      const { pool, carryGate, secondLane, secondTarget, secondBinding } =
        second;
      await pool.worker.flush();

      await waitFor(() => {
        if (secondLane.updates.length > 0 || carryGate.heldEvidence(1) !== null)
          return;
        throw new Error("waiting for second-target placement or receipt");
      });
      expect(secondLane.updates).toHaveLength(0);
      const secondReceipt = await carryGate.waitUntilHeld(1);
      expect(secondReceipt.admission).toBeUndefined();
      expect(secondReceipt.docGuid).toBe(POOL_GUID);
      expect(secondReceipt.generation).toBe(second.secondGeneration);
      if (secondReceipt.update !== null) {
        expect(
          Y.snapshotContainsUpdate(
            Y.snapshot(second.authorityPeer),
            secondReceipt.update,
          ),
        ).toBe(true);
      }
      expect(secondReceipt.target).toEqual(secondTarget);
      expect(secondReceipt.binding).toBe(secondBinding);
      expect(secondReceipt.attemptId).toBeUndefined();
      expect(secondReceipt.reply?.covered).toBe(true);
      expect(second.readOwedCuts(ARTIFACT_ID).map((cut) => cut.cutId)).toEqual([
        second.firstCut.cutId,
        second.secondCut.cutId,
      ]);
      expect(second.coveredEvents.has(second.firstCut.cutId)).toBe(false);
      expect(second.coveredEvents.has(second.secondCut.cutId)).toBe(false);

      try {
        carryGate.release(1);
        await pool.worker.flush();
        await pool.worker.flush();
        await waitFor(() => {
          expect(second.readOwedCuts(ARTIFACT_ID)).toEqual([]);
          expect(second.coveredEvents.get(second.firstCut.cutId)).toBe(1);
          expect(second.coveredEvents.get(second.secondCut.cutId)).toBe(1);
        });
        expect(
          second.rig.registry
            .bodyCarrySources(EPIC_ID)
            .includes(second.rig.sourceHandle),
        ).toBe(false);
        expect(second.rig.registry.retainedCountForTests(EPIC_ID)).toBe(0);
        expect(secondLane.updates).toHaveLength(0);

        carryGate.release(0);
        await pool.worker.flush();
        expect(second.coveredEvents.get(second.firstCut.cutId)).toBe(1);
        expect(second.coveredEvents.get(second.secondCut.cutId)).toBe(1);
        expect(secondLane.updates).toHaveLength(0);
        const shown = pool.handle.store
          .getState()
          .getArtifactFragment(ARTIFACT_ID);
        assertTestFixture(shown, "expected the successor body");
        expect(artifactParagraphTexts(shown)).toEqual([PUBLISHED, P1, P2]);
        expect(second.authorityTexts()).toEqual([PUBLISHED, P1, P2]);
        expect(second.rig.registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
      } finally {
        if (carryGate.heldEvidence(1) !== null) carryGate.release(1);
        if (carryGate.heldEvidence(0) !== null) carryGate.release(0);
        second.sourceCutsCoveredGate.release();
        await Promise.all([pool.worker.flush(), second.sourceWorker.flush()]);
      }
    }

    await awaitSecondPoolCarryReceipt();
    if (body === "reference") {
      expectHostReference(
        second.authorityPeer.getXmlFragment(
          artifactBodyFragmentName(ARTIFACT_ID),
        ),
      );
    }
  }

  it("retires two exact authored cuts from a same-GUID pool return seed", async () => {
    await retireTwoAuthoredCutsFromSameGuidReturnSeed("plain");
  });

  it("retires two exact authored cuts from a same-GUID pool return seed beside a host reference", async () => {
    await retireTwoAuthoredCutsFromSameGuidReturnSeed("reference");
  });

  it("holds two authored cuts as unreadable when the same-GUID pool return seed holds content no contract declares", async () => {
    await retireTwoAuthoredCutsFromSameGuidReturnSeed("undeclared");
  });

  it("keeps worker-only custody when the last renderer cut retires", async () => {
    const EPIC_ID = "epic-mixed-origin-managed-legacy-handback";
    const TAB_ID = "tab-mixed-origin-managed-legacy-handback";
    const ARTIFACT_ID = "spec-mixed-origin-managed-legacy-handback";
    const A_EPOCH = "mixed-origin-a-epoch";
    const A_GUID = "mixed-origin-a-guid";
    const B_EPOCH = "mixed-origin-b-epoch";
    const B_GUID = "mixed-origin-b-guid";
    const C_EPOCH = "mixed-origin-c-epoch";
    const C_GUID = "mixed-origin-c-guid";
    const A_CLIENT_ID = 941;
    const B_WORKER_CLIENT_ID = 942;
    const B_ONLY_TEXT = "B worker-only delta";

    const aCutsGateRef: { current: BodyCutsCoveredGate | null } = {
      current: null,
    };
    let aCutsEventReplayed = false;
    const rig = await openDirtyComputerBodyRig({
      epicId: EPIC_ID,
      tabId: TAB_ID,
      artifactId: ARTIFACT_ID,
      sourceEpoch: A_EPOCH,
      sourceGuid: A_GUID,
      sourceClientId: A_CLIENT_ID,
      sourceEdit: "A renderer-owned edit",
      wrapSourceWorker: (worker) => {
        const gate = createBodyCutsCoveredGate(worker, ARTIFACT_ID);
        aCutsGateRef.current = gate;
        return gate.worker;
      },
    });
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected A's real worker");
    const sourceFragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(sourceFragment, "expected A's renderer body");
    const sourceDoc = sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected A's renderer Y.Doc");
    const sourceCutsGate = aCutsGateRef.current;
    assertTestFixture(sourceCutsGate, "expected A's body/cuts-covered gate");
    onTestFinished(() => {
      if (!aCutsEventReplayed) sourceCutsGate.release();
    });

    const aPinController = new AbortController();
    onTestFinished(() => aPinController.abort());
    const aCuts = rig.sourceHandle.readOwedBodyCuts?.(ARTIFACT_ID) ?? [];
    expect(aCuts.length).toBeGreaterThan(0);
    const aPin = rig.sourceHandle.pinBodyCarry?.(aPinController.signal, {
      artifactId: ARTIFACT_ID,
      cuts: aCuts,
      heldPrefix: true,
    });
    assertTestFixture(aPin, "expected A's pinned renderer cut");
    const aManifest = await aPin.manifest;
    const aItem = aManifest.bodies.find(
      (body) => body.artifactId === ARTIFACT_ID,
    );
    assertTestFixture(aItem, "expected A's renderer cut item");
    expect(aItem.rendererCuts?.length).toBeGreaterThan(0);
    const aSequence = aItem.source.includedLocalSequence;
    aPinController.abort();

    // This is a real A-lane ACK while A is attached. Park only the exact worker
    // event that retires A's renderer cut; replay it after C opens its watch.
    deliverArtifactDocAck(
      rig.sourceLane,
      A_EPOCH,
      A_GUID,
      encodeDocStateVectorBase64(sourceDoc),
    );
    await sourceWorker.flush();
    const parkedACoverage = await sourceCutsGate.waitUntilHeld();
    expect(parkedACoverage.event).toMatchObject({
      docKey: ARTIFACT_ID,
      binding: aPin.binding,
    });
    expect(parkedACoverage.event.sequences).toContain(aSequence);

    const bBridgeGatePromise = gateNextRuntimeWorkerBodyLifecycle(
      rig.spy,
      [],
      [],
    );
    const b = await openPoolCarrySuccessor(rig, B_EPOCH);
    const bBridgeGate = await bBridgeGatePromise;
    assertHeldBodyAtTakeover(rig);
    const bSeed = paragraphBodyDoc(ARTIFACT_ID, "published words", A_CLIENT_ID);
    onTestFinished(() => bSeed.destroy());
    deliverArtifactDoc(b.firstLane, B_EPOCH, B_GUID, bSeed);
    await b.worker.flush();
    await waitFor(() => {
      expect(
        b.handle.store.getState().artifactRooms.docGuidByArtifactId?.[
          ARTIFACT_ID
        ],
      ).toBe(B_GUID);
      expect(
        b.handle.store.getState().getArtifactBodyAvailability(ARTIFACT_ID),
      ).toBe("ready");
    });

    const bTarget = b.handle.getBodyTarget?.(ARTIFACT_ID);
    assertTestFixture(bTarget, "expected B's named body target");
    const bBinding = b.handle.getBodyWriteBinding?.();
    assertTestFixture(bBinding, "expected B's write binding");
    const bResidentFragment = b.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(bResidentFragment, "expected B's installed seed");
    const bResident = bResidentFragment.doc;
    assertTestFixture(bResident, "expected B's resident Y.Doc");

    // Create the B-only delta in a detached clone. The B renderer document is
    // only read to copy its seed and is never edited by this unary.
    const bWorkerUpdateDoc = new Y.Doc();
    bWorkerUpdateDoc.clientID = B_WORKER_CLIENT_ID;
    Y.applyUpdate(bWorkerUpdateDoc, Y.encodeStateAsUpdate(bResident));
    onTestFinished(() => bWorkerUpdateDoc.destroy());
    const bBeforeEdit = Y.encodeStateVector(bWorkerUpdateDoc);
    appendArtifactParagraph(
      bWorkerUpdateDoc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      B_ONLY_TEXT,
    );
    const bOnlyUpdate = Y.encodeStateAsUpdate(bWorkerUpdateDoc, bBeforeEdit);
    expect(b.firstLane.updates).toHaveLength(1);
    const firstWrite = b.firstLane.updates.at(0);
    assertTestFixture(firstWrite, "expected A's unacknowledged carry on B");
    Y.applyUpdate(bSeed, firstWrite.update);
    expect(
      artifactParagraphTexts(
        bSeed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ),
    ).toEqual(["published words", "A renderer-owned edit"]);
    const bUpdateReply = await postBodyUpdateToWorker(
      bBridgeGate.worker,
      () => b.worker.flush(),
      {
        docKey: ARTIFACT_ID,
        docGuid: bTarget.docGuid,
        attachment: bTarget.attachment,
        binding: bBinding,
        localSequence: 31_001,
        update: bOnlyUpdate,
      },
      9_870_001,
    );
    assertTestFixture(
      bUpdateReply.admission,
      "expected a classified worker update admission",
    );
    expect(bUpdateReply.admission.kind).toBe("worker-owned");
    await b.worker.flush();
    expect(b.firstLane.updates).toHaveLength(1);

    const bPinController = new AbortController();
    onTestFinished(() => bPinController.abort());
    const bPin = b.handle.pinBodyCarry?.(bPinController.signal, {
      artifactId: ARTIFACT_ID,
      cuts: [],
      heldPrefix: true,
    });
    assertTestFixture(bPin, "expected B's worker-only pin");
    const bManifest = await bPin.manifest;
    const bItem = bManifest.bodies.find(
      (body) => body.artifactId === ARTIFACT_ID,
    );
    assertTestFixture(bItem, "expected B's worker-owned manifest item");
    expect(bItem.rendererCuts ?? []).toEqual([]);
    const bItemDoc = new Y.Doc();
    Y.applyUpdate(bItemDoc, bItem.source.baseUpdate);
    Y.applyUpdate(bItemDoc, bItem.source.localUpdate);
    expect(
      artifactParagraphTexts(
        bItemDoc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ),
    ).toContain(B_ONLY_TEXT);
    bItemDoc.destroy();
    bPinController.abort();

    // Install C as the destination and observe/gate its real takeover-seed
    // calls. Both managed and legacy watches must use this successor worker.
    const cCarryAdmissionGatePromise =
      gateNextRuntimeWorkerBodyCarryAdmissionSequence(rig.spy, [
        {
          point: "reply",
          admission: "coverage",
          docGuidFilter: C_GUID,
          matches: (request) => request.update !== null,
        },
      ]);
    const cLifecycleGatePromise = gateNextRuntimeWorkerBodyLifecycle(
      rig.spy,
      [],
      ["body/takeover-seed"],
    );
    setTestEffectiveHost("host-b", true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
    const cSession = rig.spy.sessions.at(2);
    assertPoolTaskLanes(cSession, "expected C's task lanes");
    act(() => {
      cSession.status.onConnectionStatus("open", null, null, null);
      cSession.state.onConnectionStatus("open", null, null, null);
      cSession.status.onSnapshot(statusLaneSnapshot(C_EPOCH), true);
      cSession.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: C_EPOCH,
          title: "Mixed origin hand-back",
          artifactId: ARTIFACT_ID,
          artifactKind: undefined,
          includeParent: undefined,
          additionalArtifacts: rig.additionalArtifacts,
        }),
      );
    });
    await waitFor(() => {
      const current = rig.registry.peek(EPIC_ID);
      expect(current).not.toBeNull();
      expect(current).not.toBe(b.handle);
    });
    const cHandle = rig.registry.peek(EPIC_ID);
    assertTestFixture(cHandle, "expected C's current handle");
    const releaseCBody = cHandle.store
      .getState()
      .acquireArtifactBodyLease(ARTIFACT_ID);
    onTestFinished(releaseCBody);
    await waitFor(() => {
      expect(
        cSession.bodyLanes.some(
          (lane) =>
            lane.artifactId === ARTIFACT_ID &&
            lane.authorityEpoch === C_EPOCH &&
            !lane.closed,
        ),
      ).toBe(true);
    });
    const cLane = cSession.bodyLanes.find(
      (lane) =>
        lane.artifactId === ARTIFACT_ID &&
        lane.authorityEpoch === C_EPOCH &&
        !lane.closed,
    );
    assertTestFixture(cLane, "expected C's exact body lane");
    const cWorker = rig.spy.workers.at(2);
    assertTestFixture(cWorker, "expected C's real worker");
    const cLifecycleGate = await cLifecycleGatePromise;
    const cCarryAdmissionGate = await cCarryAdmissionGatePromise;
    const takeoverCalls = (): readonly BodyLifecycleGateEvidence[] =>
      cLifecycleGate
        .observedCalls()
        .filter((call) => call.kind === "body/takeover-seed");
    const cursorFor = (
      call: BodyLifecycleGateEvidence,
    ): number | null | "release" | undefined =>
      bodyTakeoverSeedCursor(call.request);
    await waitFor(() => {
      expect(
        takeoverCalls().filter((call) => cursorFor(call) === null),
      ).toHaveLength(1);
    });
    expect(cLane.updates).toHaveLength(0);

    // Retire A's last renderer cut while C is still waiting on its first proof.
    sourceCutsGate.release();
    aCutsEventReplayed = true;
    await sourceWorker.flush();
    await cWorker.flush();
    expect(
      takeoverCalls().filter((call) => cursorFor(call) === null),
    ).toHaveLength(1);
    expect(takeoverCalls().some((call) => cursorFor(call) === "release")).toBe(
      false,
    );
    expect(
      rig.registry.bodyProgressForTests(EPIC_ID, ARTIFACT_ID),
    ).toMatchObject({
      hasDemand: true,
      observing: true,
      awaiting: "proof",
    });
    expect(rig.registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).not.toBeNull();
    expect(rig.registry.bodyCarrySources(EPIC_ID)).toContain(b.handle);
    expect(rig.registry.retainedCountForTests(EPIC_ID)).toBeGreaterThan(0);
    expect(cLane.updates).toHaveLength(0);

    const coveredA = new Y.Doc();
    Y.applyUpdate(coveredA, Y.encodeStateAsUpdate(sourceDoc));
    onTestFinished(() => coveredA.destroy());
    expect(takeoverCalls().some((call) => cursorFor(call) === "release")).toBe(
      false,
    );
    const cWritesBeforeQualification = cLane.updates.length;
    deliverArtifactDocWithCoverage(cLane, C_EPOCH, {
      docGuid: C_GUID,
      doc: coveredA,
      seedCoverage: snapshotCoverage(A_GUID, coveredA),
    });
    await cWorker.flush();
    await waitFor(() =>
      expect(cLane.updates.length).toBeGreaterThan(cWritesBeforeQualification),
    );

    const cWrites = cLane.updates.slice(cWritesBeforeQualification);
    const bAttributedWrites = cWrites.filter((write) => {
      if (write.docGuid !== C_GUID) return false;
      const probe = new Y.Doc();
      Y.applyUpdate(probe, Y.encodeStateAsUpdate(coveredA));
      Y.applyUpdate(probe, write.update);
      const containsB = artifactParagraphTexts(
        probe.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ).includes(B_ONLY_TEXT);
      probe.destroy();
      return containsB;
    });
    expect(bAttributedWrites).toHaveLength(1);
    const bAttributedWrite = bAttributedWrites.at(0);
    assertTestFixture(bAttributedWrite, "expected B's exact destination write");
    const coveredC = new Y.Doc();
    Y.applyUpdate(coveredC, Y.encodeStateAsUpdate(coveredA));
    for (const write of cWrites) {
      expect(write.docGuid).toBe(C_GUID);
      Y.applyUpdate(coveredC, write.update);
    }
    onTestFinished(() => coveredC.destroy());
    const finalText = artifactParagraphTexts(
      coveredC.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
    );
    expect(finalText).toContain("A renderer-owned edit");
    expect(finalText.filter((text) => text === B_ONLY_TEXT)).toHaveLength(1);
    expect(rig.registry.bodyCarrySources(EPIC_ID)).toContain(b.handle);

    // Only the C authority ACK covers B's worker-only sequence. A's exact
    // parked cuts-covered event was replayed before this placement.
    deliverArtifactDocAck(
      cLane,
      C_EPOCH,
      C_GUID,
      encodeDocStateVectorBase64(coveredC),
    );
    await cWorker.flush();
    const cCoveredCommit = await cCarryAdmissionGate.waitUntilHeld(0);
    assertTestFixture(cCoveredCommit.update, "expected the covered update");
    expect([...cCoveredCommit.update]).toEqual([...bAttributedWrite.update]);
    expect(cCoveredCommit.docGuid).toBe(C_GUID);
    const cTargetAtAck = cHandle.getBodyTarget?.(ARTIFACT_ID);
    const cBindingAtAck = cHandle.getBodyWriteBinding?.();
    expect(cCoveredCommit.reply?.covered).toBe(true);
    expect(cCoveredCommit.target).toEqual(cTargetAtAck);
    expect(cCoveredCommit.binding).toBe(cBindingAtAck);
    const heldAtCoveredReply = rig.registry.heldArtifactBody(
      EPIC_ID,
      ARTIFACT_ID,
    );
    expect(heldAtCoveredReply).toBeNull();
    const bPostAckPinController = new AbortController();
    onTestFinished(() => bPostAckPinController.abort());
    const bPostAckPin = b.handle.pinBodyCarry?.(bPostAckPinController.signal, {
      artifactId: ARTIFACT_ID,
      cuts: [],
    });
    assertTestFixture(bPostAckPin, "expected B's post-ACK full pin");
    const bPostAckManifest = await bPostAckPin.manifest;
    bPostAckPinController.abort();
    expect(bPostAckManifest.complete).toBe(true);
    expect(bPostAckManifest.bodyComplete).toBe(true);
    const bPostAckItem = bPostAckManifest.bodies.find(
      (body) => body.artifactId === ARTIFACT_ID,
    );
    assertTestFixture(bPostAckItem, "expected B's full post-ACK body item");
    expect(bPostAckItem.source.sourceDocGuid).toBe(B_GUID);
    expect(bPostAckItem.source.includedLocalSequence).toBe(
      bItem.source.includedLocalSequence,
    );
    expect(bPostAckItem.cutId).toBe(bItem.cutId);
    const bPostAckDoc = new Y.Doc();
    Y.applyUpdate(bPostAckDoc, bPostAckItem.source.baseUpdate);
    Y.applyUpdate(bPostAckDoc, bPostAckItem.source.localUpdate);
    expect(
      artifactParagraphTexts(
        bPostAckDoc.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      ),
    ).toContain(B_ONLY_TEXT);
    onTestFinished(() => bPostAckDoc.destroy());
    expect(rig.registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)).toBeNull();
    cCarryAdmissionGate.release(0);
    await cWorker.flush();
    await b.worker.flush();
    await waitFor(() => {
      expect(rig.registry.bodyCarrySources(EPIC_ID)).not.toContain(b.handle);
    });
  });

  it("defers replacement reentry during the handoff notification flush and carries B's correction", async () => {
    const EPIC_ID = "epic-reentrant-body-handoff-controller-candidate";
    const TAB_ID = "tab-reentrant-body-handoff-controller-candidate";
    const ARTIFACT_ID = "spec-reentrant-body-handoff-controller-candidate";
    const A_EPOCH = "reentrant-body-handoff-a-epoch";
    const A_GUID = "reentrant-body-handoff-a-guid";
    const B_EPOCH = "reentrant-body-handoff-b-epoch";
    const B_GUID = "reentrant-body-handoff-b-guid";
    const C_EPOCH = "reentrant-body-handoff-c-epoch";
    const C_GUID = "reentrant-body-handoff-c-guid";
    const rig = await openDirtyComputerBodyRig({
      epicId: EPIC_ID,
      tabId: TAB_ID,
      artifactId: ARTIFACT_ID,
      sourceEpoch: A_EPOCH,
      sourceGuid: A_GUID,
      sourceClientId: 951,
      sourceEdit: "A renderer-owned edit",
      recordMountedSourceEditor: false,
    });
    const sourceState = rig.sourceHandle.store.getState();
    const sourceFragment = sourceState.getArtifactFragment(ARTIFACT_ID);
    assertTestFixture(sourceFragment, "expected A's mounted body");
    const sourceDoc = sourceFragment.doc;
    assertTestFixture(sourceDoc, "expected A's renderer document");
    const sourceAwareness = sourceState.getArtifactBodyAwareness(ARTIFACT_ID);
    assertTestFixture(sourceAwareness, "expected A's body awareness");
    const outgoing: BodyEditorBinding = {
      doc: sourceDoc,
      fragment: sourceFragment,
      awareness: sourceAwareness,
    };
    let currentBinding = outgoing;
    let installCount = 0;
    let candidateReady = false;
    let installCallbackActive = false;
    let bDrainCount = 0;
    let bRegistrationUnsubscribe: (() => void) | null = null;
    const bHandoff: { current: RecordingBodyEditorHandoff | null } = {
      current: null,
    };
    let bInstalledFragment: Y.XmlFragment | null = null;
    let b: PoolCarrySuccessorRig | null = null;
    let cSession: CapturedPoolTaskSession | null = null;
    const controller = getEpicSessionController();
    const duringInstallCallback = (install: () => void): void => {
      installCallbackActive = true;
      try {
        install();
      } finally {
        installCallbackActive = false;
      }
    };
    const outgoingHandoff: BodyEditorHandoff = {
      drain: () => true,
      composing: () => false,
      onInputSettled: () => () => undefined,
      ownsBinding: (binding) =>
        binding.doc === currentBinding.doc &&
        binding.fragment === currentBinding.fragment &&
        binding.awareness === currentBinding.awareness,
      prepareInstall: (binding): PreparedBodyEditorInstall => ({
        install: () =>
          duringInstallCallback(() => {
            currentBinding = binding;
            installCount += 1;
            if (installCount !== 1) return;
            const successor = b;
            assertTestFixture(successor, "expected B before A's install");
            const installedFragment = successor.handle.store
              .getState()
              .getArtifactFragment(ARTIFACT_ID);
            assertTestFixture(installedFragment, "expected B's resident body");
            const unmountB = successor.handle.observeMountedBody?.(
              ARTIFACT_ID,
              "spec",
            );
            assertTestFixture(unmountB, "expected B's mounted editor");
            onTestFinished(unmountB);
            bInstalledFragment = installedFragment;
            expect(installedFragment.doc).toBe(binding.doc);
            bHandoff.current = registerRecordingBodyEditorHandoff(
              successor.handle,
              ARTIFACT_ID,
              () => {
                bDrainCount += 1;
                if (bDrainCount !== 1) return true;
                const paragraphs = artifactParagraphTexts(installedFragment);
                const aParagraph = paragraphs.indexOf("A renderer-owned edit");
                assertTestFixture(
                  aParagraph >= 0,
                  "expected B's installed prefix to contain A's edit",
                );
                const paragraph: unknown = installedFragment.get(aParagraph);
                if (!(paragraph instanceof Y.XmlElement)) {
                  throw new Error("expected A's installed paragraph");
                }
                const line: unknown = paragraph.get(0);
                if (!(line instanceof Y.XmlText)) {
                  throw new Error("expected A's installed paragraph text");
                }
                line.delete(0, line.length);
                line.insert(0, "A renderer-owned edit corrected by B");
                return false;
              },
            );
            bRegistrationUnsubscribe = () => bHandoff.current?.unregister();
            onTestFinished(() => bHandoff.current?.unregister());
          }),
        fallback: (error) => {
          throw error;
        },
        dispose: () => undefined,
      }),
    };
    const unregisterSource = rig.sourceHandle.registerBodyEditorInstall?.(
      ARTIFACT_ID,
      outgoingHandoff,
    );
    assertTestFixture(
      unregisterSource,
      "expected A's body handoff registration",
    );
    onTestFinished(() => unregisterSource());
    onTestFinished(() => bRegistrationUnsubscribe?.());

    b = await openPoolCarrySuccessor(rig, B_EPOCH);
    expect(rig.registry.peek(EPIC_ID)).toBe(b.handle);
    setTestEffectiveHost("host-b", true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
    cSession = rig.spy.sessions.at(2) ?? null;
    assertTestFixture(cSession, "expected C's pending controller session");
    const cWorker = rig.spy.workers.at(2);
    assertTestFixture(cWorker, "expected C's real worker");
    const candidate = cSession;
    assertPoolTaskLanes(candidate, "expected the third controller session");
    const cInstallTransitions: OpenEpicStoreHandle[] = [];
    const cInstalled = Promise.withResolvers<void>();
    const deferredPending = Promise.withResolvers<void>();
    const pendingSuccessor = () =>
      controller.readEntryStatusForTests(EPIC_ID)?.hasPendingSuccessor;
    const observations: Array<{ point: string; pending: boolean | undefined }> =
      [];
    let flushWasOutsideInstall = false;
    let reentryKeptB = false;
    let failedDuringReentry = false;
    let replacementWasOutsideInstall = false;
    expect(pendingSuccessor()).toBe(true);
    let previous = rig.registry.peek(EPIC_ID);
    const stopRegistry = rig.registry.subscribe(() => {
      const current = rig.registry.peek(EPIC_ID);
      if (installCount === 1 && !candidateReady) {
        const cancelGuardProbe = rig.registry.onBodyHandoffReleased(
          EPIC_ID,
          () => {},
        );
        if (cancelGuardProbe !== null) {
          cancelGuardProbe();
          flushWasOutsideInstall = !installCallbackActive;
          observations.push({ point: "flush", pending: pendingSuccessor() });
          candidateReady = true;
          queueMicrotask(() => {
            observations.push({
              point: "deferred",
              pending: pendingSuccessor(),
            });
            deferredPending.resolve();
          });
          candidate.status.onConnectionStatus("open", null, null, null);
          candidate.state.onConnectionStatus("open", null, null, null);
          candidate.status.onSnapshot(statusLaneSnapshot(C_EPOCH), true);
          candidate.state.onSnapshot(
            poolStateSnapshotWithArtifact({
              authorityEpoch: C_EPOCH,
              title: "Reentrant body handoff",
              artifactId: ARTIFACT_ID,
              artifactKind: undefined,
              includeParent: undefined,
              additionalArtifacts: rig.additionalArtifacts,
            }),
          );
          reentryKeptB = rig.registry.peek(EPIC_ID) === b.handle;
          failedDuringReentry =
            controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind ===
            "failed";
          observations.push({ point: "reentry", pending: pendingSuccessor() });
        }
      }
      if (current !== previous && current?.hostId === "host-b") {
        replacementWasOutsideInstall = !installCallbackActive;
        observations.push({
          point: "replacement",
          pending: pendingSuccessor(),
        });
        cInstallTransitions.push(current);
        cInstalled.resolve();
      }
      previous = current;
    });
    onTestFinished(() => stopRegistry());

    const bSeed = paragraphBodyDoc(ARTIFACT_ID, "published words", 952);
    onTestFinished(() => bSeed.destroy());
    deliverArtifactDoc(b.firstLane, B_EPOCH, B_GUID, bSeed);
    await act(async () => {
      await b.worker.flush();
    });
    await waitFor(() => expect(candidateReady).toBe(true));
    await deferredPending.promise;
    await cInstalled.promise;
    expect({
      flushWasOutsideInstall,
      reentryKeptB,
      failedDuringReentry,
      replacementWasOutsideInstall,
    }).toEqual({
      flushWasOutsideInstall: true,
      reentryKeptB: true,
      failedDuringReentry: false,
      replacementWasOutsideInstall: true,
    });
    expect(observations).toEqual([
      { point: "flush", pending: true },
      { point: "reentry", pending: true },
      { point: "deferred", pending: true },
      { point: "replacement", pending: true },
    ]);
    expect(pendingSuccessor()).toBe(false);
    expect(installCount).toBe(1);
    expect(rig.registry.peek(EPIC_ID)?.hostId).toBe("host-b");
    expect(cInstallTransitions).toHaveLength(1);
    const cHandle = rig.registry.peek(EPIC_ID);
    assertTestFixture(cHandle, "expected the third controller candidate");
    expect(cHandle).not.toBe(b.handle);
    expect(rig.registry.heldArtifactBody(EPIC_ID, ARTIFACT_ID)?.source).toBe(
      b.handle,
    );
    expect(
      controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
    ).not.toBe("failed");

    await waitFor(() => {
      expect(
        cSession.bodyLanes.some(
          (lane) =>
            lane.artifactId === ARTIFACT_ID &&
            lane.authorityEpoch === C_EPOCH &&
            !lane.closed,
        ),
      ).toBe(true);
    });
    const cLane = cSession.bodyLanes.find(
      (lane) =>
        lane.artifactId === ARTIFACT_ID &&
        lane.authorityEpoch === C_EPOCH &&
        !lane.closed,
    );
    assertTestFixture(cLane, "expected C's active body lane");
    const bInstalledDoc = b.handle.store
      .getState()
      .getArtifactFragment(ARTIFACT_ID)?.doc;
    assertTestFixture(bInstalledDoc, "expected B's installed document");
    const cSeed = new Y.Doc();
    cSeed.clientID = 953;
    Y.applyUpdate(cSeed, Y.encodeStateAsUpdate(bInstalledDoc));
    appendArtifactParagraph(
      cSeed.getXmlFragment(artifactBodyFragmentName(ARTIFACT_ID)),
      "C peer insertion",
    );
    onTestFinished(() => cSeed.destroy());
    deliverArtifactDocWithCoverage(cLane, C_EPOCH, {
      docGuid: C_GUID,
      doc: cSeed,
      seedCoverage: snapshotCoverage(B_GUID, bInstalledDoc),
    });
    await act(async () => {
      await cWorker.flush();
    });
    await waitFor(() => {
      expect(bDrainCount).toBeGreaterThan(0);
      assertTestFixture(bInstalledFragment, "expected B's installed body");
      expect(artifactParagraphTexts(bInstalledFragment)).toContain(
        "A renderer-owned edit corrected by B",
      );
    });
    assertTestFixture(bHandoff.current, "expected B's recorded handoff");
    bHandoff.current.notifyInputSettled();
    await act(async () => {
      await cWorker.flush();
    });
    await waitFor(() => expect(cLane.updates.length).toBeGreaterThan(0));
    for (const write of cLane.updates) Y.applyUpdate(cSeed, write.update);
    const finalBody = cSeed.getXmlFragment(
      artifactBodyFragmentName(ARTIFACT_ID),
    );
    expect(artifactParagraphTexts(finalBody)).toContain(
      "A renderer-owned edit corrected by B",
    );
    expect(artifactParagraphTexts(finalBody)).toContain("C peer insertion");
    expect(
      artifactParagraphTexts(finalBody).filter(
        (paragraph) => paragraph === "A renderer-owned edit corrected by B",
      ),
    ).toHaveLength(1);
    expect(artifactParagraphTexts(finalBody)).not.toContain(
      "A renderer-owned edit",
    );
    expect(
      artifactParagraphTexts(finalBody).filter(
        (paragraph) => paragraph === "C peer insertion",
      ),
    ).toHaveLength(1);
    expect(bDrainCount).toBeGreaterThan(1);

    await act(async () => {
      deliverArtifactDocAck(
        cLane,
        C_EPOCH,
        C_GUID,
        encodeDocStateVectorBase64(cSeed),
      );
      await cWorker.flush();
    });
    await waitFor(() => {
      expect(rig.registry.bodyCarrySources(EPIC_ID)).not.toContain(
        rig.sourceHandle,
      );
      expect(rig.registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
    });
  });
});

describe("session-owned write-throughs", () => {
  /** Deliberately distinct from the outer describe's "host-a": scope.hostId
   * in the write-through cache functions is `null` (any host for the user),
   * so this literal never has to match the session's own host. */
  const WRITE_THROUGH_CACHE_HOST_ID = "host-write-through-cache";

  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    setTestEffectiveHost("host-a", true);
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    resetCanvasStore();
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    resetAuth("signed-out", null);
    vi.useRealTimers();
  });

  function makeWriteThroughHistoryTask(
    id: string,
    title: string,
    createdBy: string,
  ): TaskLight {
    return {
      epic: {
        light: {
          id,
          title,
          initialUserPrompt: "Investigate the write-through",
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

  function writeThroughHistoryQueryKey(userId: string): readonly unknown[] {
    return cloudEpicTasksQueryKey(
      WRITE_THROUGH_CACHE_HOST_ID,
      userId,
      LIST_CLOUD_TASKS_REQUEST,
    );
  }

  function readHistoryTitle(
    queryClient: QueryClient,
    queryKey: readonly unknown[],
  ): string | undefined {
    return queryClient.getQueryData<ListTasksResponse>(queryKey)?.tasks[0]?.epic
      ?.light?.title;
  }

  /**
   * Waits one real macrotask - long enough for any `notifyManager.schedule`
   * callback (a `setTimeout(0)`, per `@tanstack/query-core`) to run. The
   * write-throughs' Query-cache subscription reacts on that schedule, not
   * synchronously, so a "this must NOT react" pin has to let the queue drain
   * before it can trust a still-quiet cache.
   */
  async function flushQueryCacheNotifications(): Promise<void> {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }

  interface LiveWriteThroughSession {
    readonly epicId: string;
    readonly tabId: string;
    readonly userId: string;
    readonly queryClient: QueryClient;
    readonly queryKey: readonly unknown[];
    readonly handle: OpenEpicStoreHandle;
  }

  /**
   * A live, TITLED session with no surface ever attached: an unnamed tab
   * acquires for its metadata, then the store is written directly - the exact
   * observable `attachTabNameSync` / `attachTitleCacheSync` react to,
   * whichever pipeline produced it. The Yjs pipeline that actually generates a
   * title from a stream is pinned elsewhere in this file ("the hold ends when
   * a real title is observed…") and by test (a) below through the same
   * mechanism as every other "hold ends" test in this suite; these tests are
   * about the write-throughs the controller attaches around a title change,
   * not about how a title is generated.
   */
  function acquireLiveTitledSession(
    epicId: string,
    tabId: string,
    userId: string,
  ): LiveWriteThroughSession {
    const session = acquireLiveUntitledSession(epicId, tabId, userId);
    session.handle.store.setState((state) => ({
      epic: { ...state.epic, title: "First Title" },
    }));
    return session;
  }

  /**
   * The same session one step earlier: live, hidden, its tab unnamed and its
   * metadata hold still running, because no title has arrived yet.
   */
  function acquireLiveUntitledSession(
    epicId: string,
    tabId: string,
    userId: string,
  ): LiveWriteThroughSession {
    resetAuth("signed-in", userId);
    const queryClient = new QueryClient();
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      queryClient,
    });
    const queryKey = writeThroughHistoryQueryKey(userId);
    queryClient.setQueryData<ListTasksResponse>(queryKey, {
      tasks: [makeWriteThroughHistoryTask(epicId, "", userId)],
      hasMore: false,
    });

    openTestEpicTab(tabId, epicId, "");
    const handle = __getOpenEpicRegistryForTests().peek(epicId);
    if (handle === null) throw new Error("expected an acquired handle");

    handle.store.setState(LIVE_SESSION);

    return { epicId, tabId, userId, queryClient, queryKey, handle };
  }

  /**
   * Five OTHER epics, surfaces attached and left attached (a mounted entry is
   * never a prune candidate), so the registry sits at `maxLiveEpics` (5) with
   * the epic under test as its only clean idle candidate: the moment that
   * epic's demand is released, the cap takes it.
   */
  function fillRegistryToCap(label: string): void {
    const controller = getEpicSessionController();
    for (let i = 0; i < 5; i += 1) {
      const otherTab = `tab-${label}-other-${i}`;
      const otherEpic = `epic-${label}-other-${i}`;
      openTestEpicTab(otherTab, otherEpic, `Other ${i}`);
      controller.attachSurface(otherEpic, otherTab);
    }
  }

  function setDocumentTitle(handle: OpenEpicStoreHandle, title: string): void {
    handle.store.setState((state) => ({ epic: { ...state.epic, title } }));
  }

  function readTabName(tabId: string): string | undefined {
    return useEpicCanvasStore.getState().tabsById[tabId]?.name;
  }

  /**
   * Writes a NEW title through the CAPTURED (possibly stale) handle, and
   * simulates a late `epic.listTasks` fetch landing with the pre-generation
   * title - the two observables a teardown pin has to prove neither reaches.
   */
  function writeThroughOldHandle(session: LiveWriteThroughSession): void {
    // Forced LIVE in the same write: disposal may close the old handle's
    // transport, and a handle that is merely not live writes nothing either.
    // The teardown has to be the ONLY thing standing between this title and
    // the record, or these pins pass for the wrong reason.
    session.handle.store.setState((state) => ({
      ...LIVE_SESSION,
      epic: { ...state.epic, title: "Second Title" },
    }));
    session.queryClient.setQueryData<ListTasksResponse>(session.queryKey, {
      tasks: [makeWriteThroughHistoryTask(session.epicId, "", session.userId)],
      hasMore: false,
    });
  }

  /** Both subscriptions the write-through owns are gone: neither observable moved. */
  async function expectDetachedWriteThroughs(
    session: LiveWriteThroughSession,
  ): Promise<void> {
    await flushQueryCacheNotifications();
    expect(useEpicCanvasStore.getState().tabsById[session.tabId]?.name).toBe(
      "First Title",
    );
    expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe("");
  }

  interface FatalWorkerRig {
    fatal(): void;
  }

  /**
   * A worker that answers the handshake and can then die ON COMMAND - the
   * same rig the provider suite's `installWorkerWithFatalOnFirstSpawn` uses
   * for its own Retry pins, reused here with no React mounted at all: the
   * controller reaches `failConstruction` from a session a metadata hold
   * held, with no surface ever involved.
   */
  function installFatalWorkerRig(): FatalWorkerRig {
    let deliverFatal: (() => void) | null = null;
    __setEpicRuntimeWorkerFactoryForTests(() => {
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
    };
  }

  it("never-activated tab: a generated title reaches the tab record and the cached History row with no surface ever attached", () => {
    const session = acquireLiveTitledSession(
      "epic-write-through-never-activated",
      "tab-write-through-never-activated",
      "alice@example.com",
    );

    expect(useEpicCanvasStore.getState().tabsById[session.tabId]?.name).toBe(
      "First Title",
    );
    expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
      "First Title",
    );
  });

  it("a late epic.listTasks result landing after the title is re-patched back to the generated title", async () => {
    const session = acquireLiveTitledSession(
      "epic-write-through-late-list",
      "tab-write-through-late-list",
      "alice@example.com",
    );

    // What a late fetch answers: the pre-generation title, landing after the
    // session already patched the row.
    session.queryClient.setQueryData<ListTasksResponse>(session.queryKey, {
      tasks: [makeWriteThroughHistoryTask(session.epicId, "", session.userId)],
      hasMore: false,
    });

    await waitFor(() => {
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "First Title",
      );
    });
  });

  describe("the per-host pin reading (Current tasks local rows) takes the same title write-through", () => {
    function pinReadingKey(
      session: LiveWriteThroughSession,
    ): readonly unknown[] {
      return cloudQueryKeys.epicPinReading(
        WRITE_THROUGH_CACHE_HOST_ID,
        session.userId,
        LIST_CLOUD_TASKS_REQUEST,
        [session.epicId],
      );
    }

    function fillPinReading(
      session: LiveWriteThroughSession,
      title: string,
    ): void {
      session.queryClient.setQueryData<ListTasksResponse>(
        pinReadingKey(session),
        {
          tasks: [
            {
              ...makeWriteThroughHistoryTask(
                session.epicId,
                title,
                session.userId,
              ),
              home: "local",
            },
          ],
          hasMore: false,
        },
      );
    }

    function readPinReadingTitle(
      session: LiveWriteThroughSession,
    ): string | undefined {
      return readHistoryTitle(session.queryClient, pinReadingKey(session));
    }

    it("a title generated AFTER the reading was filled is patched into it", () => {
      const session = acquireLiveUntitledSession(
        "epic-write-through-pin-reading-fill",
        "tab-write-through-pin-reading-fill",
        "alice@example.com",
      );
      fillPinReading(session, "");

      session.handle.store.setState((state) => ({
        epic: { ...state.epic, title: "First Title" },
      }));

      expect(readPinReadingTitle(session)).toBe("First Title");
    });

    it("a stale pin reading delivered AFTER the live title is re-patched back to it", async () => {
      const session = acquireLiveTitledSession(
        "epic-write-through-late-derived",
        "tab-write-through-late-derived",
        "alice@example.com",
      );
      const key = pinReadingKey(session);

      session.queryClient.setQueryData<ListTasksResponse>(key, {
        tasks: [
          makeWriteThroughHistoryTask(session.epicId, "", session.userId),
        ],
        hasMore: false,
      });

      await waitFor(() => {
        expect(readHistoryTitle(session.queryClient, key)).toBe("First Title");
      });
    });
  });

  it("a warm, suspended session keeps writing after its metadata hold ends", () => {
    const session = acquireLiveTitledSession(
      "epic-write-through-warm-suspended",
      "tab-write-through-warm-suspended",
      "alice@example.com",
    );
    const status = getEpicSessionController().readEntryStatusForTests(
      session.epicId,
    );
    expect(status?.metadataHold).toBe(false);
    expect(status?.suspended).toBe(true);
    // Still warm in the registry - only the demand unit was handed back.
    expect(__getOpenEpicRegistryForTests().peek(session.epicId)).not.toBeNull();

    session.handle.store.setState((state) => ({
      epic: { ...state.epic, title: "Second Title" },
    }));

    expect(useEpicCanvasStore.getState().tabsById[session.tabId]?.name).toBe(
      "Second Title",
    );
    expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
      "Second Title",
    );
  });

  it("sibling seeding: a tab opened later for an already-titled epic is seeded at once", () => {
    const session = acquireLiveTitledSession(
      "epic-write-through-sibling-seed",
      "tab-write-through-sibling-seed-t1",
      "alice@example.com",
    );
    const TAB_T2 = "tab-write-through-sibling-seed-t2";

    openTestEpicTab(TAB_T2, session.epicId, "");

    expect(useEpicCanvasStore.getState().tabsById[TAB_T2]?.name).toBe(
      "First Title",
    );
  });

  describe("a session is an authority only while it is live", () => {
    it("a session that is not live never reverts a History rename, and writes what changed once it is live again", async () => {
      const session = acquireLiveTitledSession(
        "epic-write-through-stale-rename",
        "tab-write-through-stale-rename",
        "alice@example.com",
      );
      // Warm and unmounted - and now its host goes away. The session keeps
      // "First Title"; it is the stale party from here on.
      session.handle.store.setState({ hostTransportStatus: "reconnecting" });

      // The History rename, exactly as `useEpicUpdateTitle` applies it on RPC
      // success: straight into the caches, never through this session's store.
      updateEpicTitleInCloudTaskCaches(
        session.queryClient,
        { hostId: null, userId: session.userId },
        session.epicId,
        "Renamed From History",
      );
      // That patch IS a Query-cache `updated` event, which is the half that
      // re-applies the session's title over any differing row.
      await flushQueryCacheNotifications();
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "Renamed From History",
      );

      // Nor does the stale session's own title moving write anything.
      setDocumentTitle(session.handle, "Stale Title");
      await flushQueryCacheNotifications();
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "Renamed From History",
      );
      expect(readTabName(session.tabId)).toBe("First Title");

      // The host comes back and the document has caught up: what changed
      // while the gate was closed is written, to both.
      session.handle.store.setState((state) => ({
        hostTransportStatus: "open",
        epic: { ...state.epic, title: "Caught Up Title" },
      }));
      expect(readTabName(session.tabId)).toBe("Caught Up Title");
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "Caught Up Title",
      );
    });

    it("a title that changed while the session was not live is written when it is live again", () => {
      const session = acquireLiveTitledSession(
        "epic-write-through-reopen-changed",
        "tab-write-through-reopen-changed",
        "alice@example.com",
      );
      session.handle.store.setState({ hostTransportStatus: "reconnecting" });
      setDocumentTitle(session.handle, "Changed While Away");
      expect(readTabName(session.tabId)).toBe("First Title");
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "First Title",
      );

      // Reopening alone - no further title change - is what flushes it.
      session.handle.store.setState({ hostTransportStatus: "open" });

      expect(readTabName(session.tabId)).toBe("Changed While Away");
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "Changed While Away",
      );
    });

    it("a title that did NOT change while the session was not live is not re-written over a newer History rename when it is live again", async () => {
      const session = acquireLiveTitledSession(
        "epic-write-through-reopen-unchanged",
        "tab-write-through-reopen-unchanged",
        "alice@example.com",
      );
      session.handle.store.setState({ hostTransportStatus: "reconnecting" });
      updateEpicTitleInCloudTaskCaches(
        session.queryClient,
        { hostId: null, userId: session.userId },
        session.epicId,
        "Renamed From History",
      );
      await flushQueryCacheNotifications();
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "Renamed From History",
      );

      // Live again, its document still reading "First Title" - the title it
      // already wrote once. Reopening flushes what CHANGED, and nothing did.
      session.handle.store.setState({ hostTransportStatus: "open" });

      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "Renamed From History",
      );
      await flushQueryCacheNotifications();
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "Renamed From History",
      );
    });

    it("a snapshot that has not loaded writes nothing, whatever the transport says", () => {
      const session = acquireLiveUntitledSession(
        "epic-write-through-no-snapshot",
        "tab-write-through-no-snapshot",
        "alice@example.com",
      );
      session.handle.store.setState((state) => ({
        snapshotLoaded: false,
        epic: { ...state.epic, title: "Too Early" },
      }));

      expect(readTabName(session.tabId)).toBe("");
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe("");
    });
  });

  describe("the metadata hold ends when every title writer has written", () => {
    it("an early workspace-context title names the tab but does not end the hold; the document title does, and reaches History", () => {
      const session = acquireLiveUntitledSession(
        "epic-write-through-early-meta",
        "tab-write-through-early-meta",
        "alice@example.com",
      );
      const controller = getEpicSessionController();

      // `epic.getWorkspaceContext` answers before the records snapshot
      // (`applyEarlyMeta`): a real title on the LIGHT, none on the document.
      session.handle.store.setState({
        snapshotMeta: {
          ...snapshotMeta("room-write-through-early-meta"),
          epicLight: {
            id: session.epicId,
            title: "Early Meta Title",
            initialUserPrompt: "Investigate the write-through",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "draft",
            createdAt: 1,
            updatedAt: 1,
            createdBy: session.userId,
            version: "1",
          },
        },
      });

      // The tab writer takes the fallback and names the tab early...
      expect(readTabName(session.tabId)).toBe("Early Meta Title");
      // ...but the History writer is fed by the document title alone, so the
      // hold is NOT done, and its demand keeps the session through the cap.
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe("");
      expect(controller.readEntryStatusForTests(session.epicId)).toMatchObject({
        metadataHold: true,
        demandHeld: true,
      });
      fillRegistryToCap("write-through-early-meta");
      expect(
        __getOpenEpicRegistryForTests().peek(session.epicId),
      ).not.toBeNull();

      setDocumentTitle(session.handle, "Document Title");

      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe(
        "Document Title",
      );
      expect(readTabName(session.tabId)).toBe("Document Title");
      expect(
        controller.readEntryStatusForTests(session.epicId)?.metadataHold,
      ).toBe(false);
      // And only now does the cap get it.
      expect(__getOpenEpicRegistryForTests().peek(session.epicId)).toBeNull();
    });

    it("hold end flushes the write-throughs before releasing demand, whatever the subscriber order", () => {
      const session = acquireLiveUntitledSession(
        "epic-write-through-flush-order",
        "tab-write-through-flush-order",
        "alice@example.com",
      );
      const controller = getEpicSessionController();
      const TAB_SIBLING = "tab-write-through-flush-order-sibling";

      // Force the write-throughs to RE-ATTACH while the hold is running: a new
      // Query client is a new target, so they are detached and attached again
      // - which puts their store subscription AFTER the hold's. The hold's
      // callback now runs first on a title, and what it does is release the
      // demand that the cap is waiting on.
      const secondQueryClient = new QueryClient();
      secondQueryClient.setQueryData<ListTasksResponse>(session.queryKey, {
        tasks: [
          makeWriteThroughHistoryTask(session.epicId, "", session.userId),
        ],
        hasMore: false,
      });
      installTestEpicSessionEnvironment({
        ...defaultTestEpicSessionEnvironment(),
        queryClient: secondQueryClient,
      });
      openTestEpicTab(TAB_SIBLING, session.epicId, "");
      expect(
        controller.readEntryStatusForTests(session.epicId)?.metadataHold,
      ).toBe(true);
      fillRegistryToCap("write-through-flush-order");
      expect(
        __getOpenEpicRegistryForTests().peek(session.epicId),
      ).not.toBeNull();

      setDocumentTitle(session.handle, "Title Under Cap Pressure");

      // The release really happened inside that one notification...
      expect(
        controller.readEntryStatusForTests(session.epicId)?.metadataHold,
      ).toBe(false);
      expect(__getOpenEpicRegistryForTests().peek(session.epicId)).toBeNull();
      // ...and every writer had already run: the re-attached cache writer
      // (the second client, not the first) and both tab records.
      expect(readHistoryTitle(secondQueryClient, session.queryKey)).toBe(
        "Title Under Cap Pressure",
      );
      expect(readTabName(session.tabId)).toBe("Title Under Cap Pressure");
      expect(readTabName(TAB_SIBLING)).toBe("Title Under Cap Pressure");
    });

    it("the backstop ending a hold on a session that is not live writes nothing", () => {
      vi.useFakeTimers();
      const session = acquireLiveUntitledSession(
        "epic-write-through-backstop-not-live",
        "tab-write-through-backstop-not-live",
        "alice@example.com",
      );
      const controller = getEpicSessionController();

      // A real document title, on a session whose host went away: nothing a
      // writer may write, so the hold is not done either.
      session.handle.store.setState((state) => ({
        hostTransportStatus: "reconnecting",
        epic: { ...state.epic, title: "Offline Title" },
      }));
      expect(
        controller.readEntryStatusForTests(session.epicId)?.metadataHold,
      ).toBe(true);

      vi.advanceTimersByTime(TITLE_GENERATION_PENDING_TIMEOUT_MS);

      // The backstop ends it all the same, and its flush goes through the
      // same gate as every other write: a timeout does not force a stale one.
      expect(
        controller.readEntryStatusForTests(session.epicId)?.metadataHold,
      ).toBe(false);
      expect(readTabName(session.tabId)).toBe("");
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe("");
    });
  });

  describe("teardown detaches the write-throughs", () => {
    it("park: the old handle writes nothing afterward", async () => {
      // Fake timers FIRST, before the tab ever opens: the park window is
      // armed off `Date.now()` / `window.setTimeout` at tab-open, and a real
      // timer scheduled before fake timers install is invisible to
      // `vi.advanceTimersByTimeAsync` - it is a native timer the fake clock
      // never took over.
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const session = acquireLiveTitledSession(
        "epic-write-through-teardown-park",
        "tab-write-through-teardown-park",
        "alice@example.com",
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
      });

      expect(isEpicParked(session.epicId)).toBe(true);
      expect(__getOpenEpicRegistryForTests().peek(session.epicId)).toBeNull();

      vi.useRealTimers();
      writeThroughOldHandle(session);
      await expectDetachedWriteThroughs(session);
    });

    it("cap eviction: the old handle writes nothing afterward", async () => {
      const session = acquireLiveTitledSession(
        "epic-write-through-teardown-cap-eviction",
        "tab-write-through-teardown-cap-eviction",
        "alice@example.com",
      );
      const controller = getEpicSessionController();

      // Five OTHER epics, surfaces attached and left attached (a mounted
      // entry is never a prune candidate), so the epic under test - the only
      // warm, demand-free entry - is what the cap picks once the sixth entry
      // crosses `maxLiveEpics` (5).
      for (let i = 0; i < 5; i += 1) {
        const otherTab = `tab-write-through-evict-other-${i}`;
        const otherEpic = `epic-write-through-evict-other-${i}`;
        openTestEpicTab(otherTab, otherEpic, `Other ${i}`);
        controller.attachSurface(otherEpic, otherTab);
      }

      expect(__getOpenEpicRegistryForTests().peek(session.epicId)).toBeNull();

      writeThroughOldHandle(session);
      await expectDetachedWriteThroughs(session);
    });

    it("sign-out: the old handle writes nothing afterward, and a late list result after sign-out is not re-patched", async () => {
      const session = acquireLiveTitledSession(
        "epic-write-through-teardown-signout",
        "tab-write-through-teardown-signout",
        "alice@example.com",
      );

      disposeAllOpenEpicSessions();
      resetAuth("signed-out", null);

      expect(__getOpenEpicRegistryForTests().size()).toBe(0);

      writeThroughOldHandle(session);
      await expectDetachedWriteThroughs(session);
    });

    it("user switch without sign-out: the old handle writes nothing into the new user's caches", async () => {
      const session = acquireLiveTitledSession(
        "epic-write-through-teardown-user-switch",
        "tab-write-through-teardown-user-switch",
        "alice@example.com",
      );
      const otherUserQueryKey = writeThroughHistoryQueryKey("bob@example.com");
      session.queryClient.setQueryData<ListTasksResponse>(otherUserQueryKey, {
        tasks: [
          makeWriteThroughHistoryTask(session.epicId, "", "bob@example.com"),
        ],
        hasMore: false,
      });

      resetAuth("signed-in", "bob@example.com");

      writeThroughOldHandle(session);
      await flushQueryCacheNotifications();

      expect(useEpicCanvasStore.getState().tabsById[session.tabId]?.name).toBe(
        "First Title",
      );
      expect(readHistoryTitle(session.queryClient, session.queryKey)).toBe("");
      expect(readHistoryTitle(session.queryClient, otherUserQueryKey)).toBe("");
    });

    it("last tab close: the record is kept in tabsById, and the old handle writes nothing afterward", async () => {
      const session = acquireLiveTitledSession(
        "epic-write-through-teardown-last-tab-close",
        "tab-write-through-teardown-last-tab-close",
        "alice@example.com",
      );

      closeTestEpicTab(session.tabId);

      expect(
        getEpicSessionController().readEntryStatusForTests(session.epicId),
      ).toBeNull();
      expect(
        useEpicCanvasStore.getState().tabsById[session.tabId],
      ).not.toBeUndefined();

      writeThroughOldHandle(session);
      await expectDetachedWriteThroughs(session);
    });

    it("failed construction: the old handle writes nothing after a retry that fails to rebuild", async () => {
      const rig = installFatalWorkerRig();
      const session = acquireLiveTitledSession(
        "epic-write-through-teardown-failed-construction",
        "tab-write-through-teardown-failed-construction",
        "alice@example.com",
      );

      // Kill the live worker so the next reconcile treats the held handle as
      // a corpse - the same liveness cell `onRuntimeFatal` writes in
      // production - then force the rebuild attempt to fail.
      rig.fatal();
      __setEpicRuntimeWorkerFactoryForTests(() => {
        throw new Error("Worker construction blocked by CSP");
      });
      getEpicSessionController().retry(session.epicId);

      const status = getEpicSessionController().readEntryStatusForTests(
        session.epicId,
      );
      expect(status?.constructionFailed).toBe(true);
      expect(status?.hasSession).toBe(false);

      writeThroughOldHandle(session);
      await expectDetachedWriteThroughs(session);
    });
  });
});

describe("EpicSessionController: automatic return from the pool to a computer", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    setTestEffectiveHost("host-a", true);
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    remoteReadiness.override = null;
  });

  afterEach(() => {
    remoteReadiness.override = null;
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    resetCanvasStore();
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    resetAuth("signed-out", null);
    vi.useRealTimers();
  });

  function openLanes(session: CapturedPoolTaskSession, epoch: string): void {
    assertPoolTaskLanes(session, "expected the task lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(statusLaneSnapshot(epoch), true);
    });
  }

  function deliverTaskSnapshot(
    session: CapturedPoolTaskSession,
    epoch: string,
    title: string,
  ): void {
    assertPoolTaskLanes(session, "expected the task lanes");
    act(() => {
      session.state.onSnapshot(stateLaneSnapshot(epoch, title));
    });
  }

  function waitForRegistryState(
    registry: OpenEpicSessionRegistry,
    predicate: () => boolean,
  ): Promise<void> {
    if (predicate()) return Promise.resolve();
    return new Promise((resolve) => {
      let unsubscribe = (): void => undefined;
      unsubscribe = registry.subscribe(() => {
        if (!predicate()) return;
        unsubscribe();
        resolve();
      });
    });
  }

  async function prepareRestartWithHeldChatRead(
    epicId: string,
    elapsedBeforeCandidateReady: number,
  ) {
    const tabId = `tab-${epicId}`;
    const controller = getEpicSessionController();
    const rig = await openCleanMountedComputerBodyRig({
      epicId,
      tabId,
      artifactId: `${epicId}-artifact`,
      sourceEpoch: `${epicId}-source-epoch`,
      sourceGuid: `${epicId}-source-guid`,
      sourceClientId: 997,
      threadId: `${epicId}-thread`,
    });
    const registry = rig.registry;
    const spy = rig.spy;
    const outgoing = spy.sessions.at(0);
    assertPoolTaskLanes(outgoing, "expected the outgoing computer lanes");
    const original = rig.sourceHandle;
    expect(original.mountedBodyIds?.()).toContain(rig.artifactId);
    const writerSamples = [
      original.store.getState().displayedWriterByArtifactId[rig.artifactId],
    ];
    const stopWriterSampling = original.store.subscribe((state) => {
      writerSamples.push(state.displayedWriterByArtifactId[rig.artifactId]);
    });
    onTestFinished(stopWriterSampling);
    expect(
      original.store.getState().displayedWriterByArtifactId[rig.artifactId],
    ).toBe("writable");

    act(() => {
      beginPendingChatCreation(epicId, {
        chatId: `${epicId}-chat`,
        hostId: "host-a",
        parentChatId: null,
        title: "",
        ownerUserId: "synthetic-user",
      });
    });
    await vi.waitFor(() =>
      expect(original.store.getState().holdsPendingChatCreations).toBe(true),
    );
    const outgoingWorker = spy.workers.at(0);
    assertTestFixture(outgoingWorker, "expected the outgoing worker");
    let readSent = false;
    const releaseRead = outgoingWorker.holdMainFramesFrom((message) => {
      if (typeof message !== "object" || message === null) return false;
      const frame: unknown = Reflect.get(message, "frame");
      const call: unknown = Reflect.get(message, "call");
      const isRead =
        frame === "call" &&
        typeof call === "object" &&
        call !== null &&
        Reflect.get(call, "kind") === "chat-creations/read";
      if (isRead) readSent = true;
      return isRead;
    });
    onTestFinished(releaseRead);

    const restartTriggeredAt = Date.now();
    const createdHandles: OpenEpicStoreHandle[] = [];
    const createHandle = epicSessionHandleFactory.createEpicSessionHandle;
    const handleFactorySpy = vi
      .spyOn(epicSessionHandleFactory, "createEpicSessionHandle")
      .mockImplementation((spec) => {
        const handle = createHandle(spec);
        createdHandles.push(handle);
        return handle;
      });
    onTestFinished(() => handleFactorySpy.mockRestore());
    act(() => {
      outgoing.status.onSnapshot(
        statusLaneSnapshot("restart-next-epoch"),
        true,
      );
    });
    await vi.waitFor(() =>
      expect(original.store.getState().poolTaskStatus).toBe("replace"),
    );
    await vi.waitFor(() => expect(spy.sessions).toHaveLength(2));
    const candidate = spy.sessions.at(1);
    const candidateHandle = createdHandles.at(-1);
    assertTestFixture(candidateHandle, "expected the candidate store handle");
    assertPoolTaskLanes(candidate, "expected the restart candidate");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(elapsedBeforeCandidateReady);
    });
    openLanes(candidate, "restart-next-epoch");
    deliverTaskSnapshot(candidate, "restart-next-epoch", "Restart task");
    await vi.waitFor(() => expect(readSent).toBe(true));
    return {
      candidate,
      candidateHandle,
      artifactId: rig.artifactId,
      controller,
      epicId,
      outgoingWorker,
      original,
      readSent: () => readSent,
      registry,
      releaseRead,
      restartTriggeredAt,
      spy,
      tabId,
      writerSamples,
      createdHandles,
    };
  }

  /** A task opened on host-a, then served by the pool: the starting point of
   * every automatic return. */
  async function openPoolServedTask(epicId: string, tabId: string) {
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    setTestEffectiveHost("host-a", true);
    openTestEpicTab(tabId, epicId, "Return task");
    const computerSessionReady = spy.waitForSession(0);
    controller.attachSurface(epicId, tabId);
    const computerSession = await computerSessionReady;
    const computerInstalled = waitForRegistryState(
      registry,
      () => registry.peek(epicId) !== null,
    );
    openLanes(computerSession, "return-computer-epoch");
    deliverTaskSnapshot(
      computerSession,
      "return-computer-epoch",
      "Return task",
    );
    await computerInstalled;
    const computerHandle = registry.peek(epicId);
    assertTestFixture(computerHandle, "expected the computer handle");

    const poolSessionReady = spy.waitForSession(1);
    setTestEffectiveHost(POOL_HOST_ID, true);
    const poolSession = await poolSessionReady;
    const poolInstalled = waitForRegistryState(registry, () => {
      const current = registry.peek(epicId);
      return current !== null && current !== computerHandle;
    });
    openLanes(poolSession, "return-pool-epoch");
    deliverTaskSnapshot(poolSession, "return-pool-epoch", "Pool task");
    await poolInstalled;
    const poolHandle = registry.peek(epicId);
    assertTestFixture(poolHandle, "expected the pool handle");
    expect(controller.readTabSnapshot(epicId, tabId).sessionHostId).toBe(
      POOL_HOST_ID,
    );
    return { controller, registry, spy, poolHandle, poolSession };
  }

  function installLocalAutomaticReturnTarget(
    hostId: string,
    openTransport: TestEpicSessionEnvironment["openTransport"] | undefined,
  ): void {
    const client = createTestHostClient({
      hostId,
      taskCalls: [],
      writeCalls: [],
      writeHandlers: successfulPoolWriteHandlers,
    });
    const environment = defaultTestEpicSessionEnvironment();
    installTestEpicSessionEnvironment({
      ...environment,
      openTransport: openTransport ?? environment.openTransport,
      resolveHostClient: (candidateHostId) =>
        candidateHostId === hostId ? client : null,
    });
  }

  it.each(["idle", "running"] as const)(
    "keeps the existing session and stops retries when the same-computer rebuild refuses during migration %s",
    async (migration) => {
      vi.useFakeTimers();
      const epicId = "epic-restart-incompatible-lanes";
      const tabId = "tab-restart-incompatible-lanes";
      const controller = getEpicSessionController();
      const rig = await openCleanMountedComputerBodyRig({
        epicId,
        tabId,
        artifactId: "restart-incompatible-body",
        sourceEpoch: "restart-source",
        sourceGuid: "restart-source-body",
        sourceClientId: 997,
        threadId: "restart-source-thread",
      });
      const { spy, registry, sourceHandle } = rig;
      const outgoing = spy.sessions.at(0);
      assertPoolTaskLanes(outgoing, "expected the outgoing computer lanes");

      act(() =>
        appendArtifactParagraph(rig.sourceFragment, "unacknowledged edit"),
      );
      expect(registry.hasUnsyncedEdits(epicId)).toBe(true);

      const candidateReady = spy.waitForSession(1);
      act(() =>
        outgoing.status.onSnapshot(statusLaneSnapshot("restart-new"), true),
      );
      const candidate = await candidateReady;
      assertPoolTaskLanes(candidate, "expected the restart candidate");
      if (migration === "running") {
        act(() => {
          candidate.status.onConnectionStatus("open", null, null, null);
          candidate.status.onSnapshot(
            {
              ...statusLaneSnapshot("restart-new"),
              migration: { state: "running", progress: null },
            },
            true,
          );
        });
      }
      act(() => refuseComputerTaskLane(candidate.status));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 15_000);
      });
      expect(spy.sessions).toHaveLength(2);
      expect(registry.peek(epicId)).toBe(sourceHandle);
      expect(sourceHandle.mountedBodyIds?.()).toContain(rig.artifactId);
      expect(registry.hasUnsyncedEdits(epicId)).toBe(true);
      expect(
        sourceHandle.store
          .getState()
          .getArtifactFragment(rig.artifactId)
          ?.toJSON(),
      ).toContain("unacknowledged edit");
      expect(
        controller.readTabSnapshot(epicId, tabId).presentation,
      ).toMatchObject({
        kind: "failed",
        targetHostId: "host-a",
      });
    },
  );

  it.each(["writable", "read-only"] as const)(
    "keeps the serving pool and stops automatic retries when its computer refuses with a %s body",
    async (bodyMode) => {
      vi.useFakeTimers();
      const epicId = "epic-return-incompatible-lanes";
      const tabId = "tab-return-incompatible-lanes";
      const { controller, registry, spy, poolHandle, poolSession } =
        await openPoolServedTask(epicId, tabId);
      const artifactId = "return-refusal-pool-body";
      const epoch = "return-pool-epoch";
      const guid = "return-refusal-pool-guid";
      assertPoolTaskLanes(poolSession, "expected the serving pool lanes");
      act(() =>
        poolSession.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: epoch,
            title: "Pool task",
            artifactId,
            artifactKind: undefined,
            includeParent: undefined,
          }),
        ),
      );
      const poolBody = spy.waitForBodyLane(1, artifactId, undefined);
      const release = poolHandle.store
        .getState()
        .acquireArtifactBodyLease(artifactId);
      onTestFinished(release);
      const lane = await poolBody;
      const doc = paragraphBodyDoc(artifactId, "Pool draft", 999);
      onTestFinished(() => doc.destroy());
      act(() => deliverArtifactDoc(lane, epoch, guid, doc));
      await vi.waitFor(() =>
        expect(
          poolHandle.store.getState().getArtifactBodyAvailability(artifactId),
        ).toBe("ready"),
      );
      const stopMount = poolHandle.observeMountedBody?.(artifactId, "spec");
      assertTestFixture(stopMount, "expected the mounted pool body");
      onTestFinished(stopMount);

      installLocalAutomaticReturnTarget("host-a", undefined);
      const candidateReady = spy.waitForSession(2);
      setTestEffectiveHost("host-a", true);
      const candidate = await candidateReady;
      assertPoolTaskLanes(candidate, "expected the returning computer");
      expect(
        controller.readEntryStatusForTests(epicId)?.hasPendingSuccessor,
      ).toBe(true);
      if (bodyMode === "read-only") {
        act(() => deliverReadOnlyArtifactDoc(lane, epoch, guid, doc));
        await vi.waitFor(() =>
          expect(
            poolHandle.store.getState().artifactRooms.readOnlyByArtifactId?.[
              artifactId
            ],
          ).toBe(true),
        );
        expect(
          poolHandle.store.getState().displayedWriterByArtifactId[artifactId],
        ).toBe("writable");
      }
      act(() => refuseComputerTaskLane(candidate.status));

      await vi.waitFor(() =>
        expect(
          controller.readEntryStatusForTests(epicId)?.hasPendingSuccessor,
        ).toBe(false),
      );
      expect(
        poolHandle.store.getState().displayedWriterByArtifactId[artifactId],
      ).toBe(bodyMode === "read-only" ? "lost" : "writable");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 15_000);
      });
      expect(spy.sessions).toHaveLength(3);
      expect(registry.peek(epicId)).toBe(poolHandle);
      expect(poolHandle.store.getState().permissionRole).toBe("owner");
      expect(
        controller.readTabSnapshot(epicId, tabId).presentation,
      ).toMatchObject({
        kind: "ready",
        targetHostId: POOL_HOST_ID,
      });
      if (bodyMode === "read-only") return;
      const fragment = poolHandle.store
        .getState()
        .getArtifactFragment(artifactId);
      assertTestFixture(fragment, "expected the live pool editor");
      const updateArrived = spy.waitForBodyUpdates(1, artifactId, 1);
      act(() => appendArtifactParagraph(fragment, "typed after refusal"));
      await updateArrived;
      const update = lane.updates[0];
      Y.applyUpdate(doc, update.update);
      expect(
        doc.getXmlFragment(artifactBodyFragmentName(artifactId)).toJSON(),
      ).toContain("typed after refusal");
    },
  );

  it.each(["transient endpoint", "typed version", "dead worker"] as const)(
    "automatically returns from the pool after a refused direct computer recovers from %s",
    async (scenario) => {
      vi.useFakeTimers();
      resetStreamMethodSupportMemo();
      onTestFinished(resetStreamMethodSupportMemo);
      const epicId = "epic-refused-direct-return";
      const tabId = "tab-refused-direct-return";
      const { controller, registry, poolHandle } = await openPoolServedTask(
        epicId,
        tabId,
      );
      const hostId = "host-a";
      let endpoint = { ...mockLocalHostEntry, hostId, version: "2.0.0" };
      const directoryListeners = new Set<() => void>();
      const { factory, sockets } = makeStubSocketFactory();
      const urls: string[] = [];
      const clients: WsStreamClient<HostStreamRpcRegistry>[] = [];
      const reconnects: Array<{
        readonly url: string | null;
        readonly kind: string;
      }> = [];
      const runnerHost = new MockRunnerHost({
        signInUrl: "https://example.com",
        authnBaseUrl: "https://example.com",
        localHost: null,
        hosts: [],
        workspaceFolderPickerPaths: undefined,
        hasLocalHost: undefined,
        traycerCli: undefined,
      });
      const openTransport = vi.fn(() => {
        const client = makeStubSocketStreamClientAtEndpoint(
          {
            create: (url, priority) => {
              urls.push(url);
              return factory.create(url, priority);
            },
          },
          () => endpoint,
        );
        clients.push(client);
        const reconnectAll = client.reconnectAll.bind(client);
        vi.spyOn(client, "reconnectAll").mockImplementation(
          (reason, options) => {
            reconnects.push({ url: endpoint.websocketUrl, kind: reason });
            reconnectAll(reason, options);
          },
        );
        const noteRestart = client.noteHostMayHaveRestarted.bind(client);
        vi.spyOn(client, "noteHostMayHaveRestarted").mockImplementation(
          (reason) => {
            reconnects.push({ url: endpoint.websocketUrl, kind: reason });
            noteRestart(reason);
          },
        );
        const builder = vi
          .spyOn(hostStreamBuilder, "buildHostStreamClient")
          .mockReturnValue(client);
        try {
          return openDurableStreamTransport({
            target: endpoint,
            userId: "owner",
            endpoint: () => endpoint,
            hostVersion: () => endpoint.version,
            bearer: () => null,
            auth: { revalidateForReconnect: () => Promise.resolve("rotated") },
            runnerHost,
            subscribeBearerRotation: () => () => {},
            subscribeCloudVerdictChange: () => () => {},
            subscribeEndpointChange: (listener) => {
              directoryListeners.add(listener);
              return () => {
                directoryListeners.delete(listener);
              };
            },
            notifyRecoveredForNamedHost: () => {},
          });
        } finally {
          builder.mockRestore();
        }
      });
      installLocalAutomaticReturnTarget(hostId, openTransport);
      const faults: Array<() => void> = [];
      const workerTargets: RuntimeWorkerLike[] = [];
      __setEpicRuntimeWorkerFactoryForTests(() => {
        const worker = createProxiedInProcessEpicRuntimeWorker().createWorker();
        const target: RuntimeWorkerLike = {
          ...worker,
          onWorkerFault: (listener) => {
            faults.push(() => listener("the refused computer worker died"));
            worker.onWorkerFault(listener);
          },
        };
        workerTargets.push(target);
        return target;
      });

      const createHandle = epicSessionHandleFactory.createEpicSessionHandle;
      const captured: OpenEpicStoreHandle[] = [];
      const handleFactory = vi
        .spyOn(epicSessionHandleFactory, "createEpicSessionHandle")
        .mockImplementation((spec) => {
          const handle = createHandle(spec);
          captured.push(handle);
          return handle;
        });
      onTestFinished(() => handleFactory.mockRestore());
      onTestFinished(() => {
        for (const client of clients) client.close("test finished");
      });
      act(() => setTestEffectiveHost(hostId, true));
      const advance = (ms: number) =>
        act(async () => vi.advanceTimersByTimeAsync(ms));
      const atSocketCount = async (count: number): Promise<void> => {
        await advance(1);
        expect(sockets).toHaveLength(count);
      };
      const notifyDirectory = (): void => {
        for (const listener of directoryListeners) listener();
      };
      const expectServingPool = (): void => {
        expect(registry.peek(epicId)).toBe(poolHandle);
        expect(poolHandle.store.getState().permissionRole).toBe("owner");
        expect(
          controller.readTabSnapshot(epicId, tabId).presentation,
        ).toMatchObject({
          kind: "ready",
          targetHostId: POOL_HOST_ID,
        });
      };
      const refuse = async (
        socket: StubStreamWebSocket,
        typed: boolean,
      ): Promise<void> => {
        const close = vi.spyOn(socket, "close");
        act(() => {
          if (typed) {
            completeHandshake(socket);
            return;
          }
          socket.fireOpen();
          socket.fireText({
            kind: "openAck",
            manifest: {
              "epic.status.subscribe": { major: 1, minor: 3 },
              "epic.state.subscribe": { major: 1, minor: 1 },
            },
          });
        });
        if (typed) {
          await advance(0);
          act(() =>
            socket.fireText({
              kind: "fatalError",
              details: {
                code: "INCOMPATIBLE",
                reason: "This peer refused the task status subscription",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            }),
          );
        }
        await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      };
      await atSocketCount(1);
      const typed = scenario === "typed version";
      const initial = captured[0];
      assertTestFixture(initial, "expected the returning computer");
      const receiveInitial = sockets[0].onmessage;
      await refuse(sockets[0], typed);
      expect(sockets).toHaveLength(typed ? 2 : 1);
      expect(initial.store.getState().snapshotFetchError?.code).toBe(
        "INCOMPATIBLE",
      );
      if (typed) {
        expect(clients[0].getMethodSupport("epic.status.subscribe")).toBe(
          "supported",
        );
        expect(clients[0].getMethodSupport("epic.state.subscribe")).toBe(
          "supported",
        );
        expect(clients[0].getMethodSupport("artifact.subscribe")).toBe(
          "supported",
        );
      }
      expectServingPool();

      let candidate = initial;
      const beforeDeath = sockets.length;
      if (scenario === "dead worker") {
        const fail = faults[0];
        assertTestFixture(
          fail,
          "expected a fault listener for the refused worker",
        );
        act(fail);
        await atSocketCount(beforeDeath + 1);
        candidate = captured[1];
        assertTestFixture(candidate, "expected a live replacement");
        await refuse(sockets[beforeDeath], false);
        expect(clients[0].isClosed()).toBe(true);
        act(() =>
          receiveInitial?.({
            type: "text",
            data: JSON.stringify(statusLaneSnapshot("retired-worker-epoch")),
          }),
        );
        expectServingPool();
      }
      const refusal = candidate.store.getState().snapshotFetchError;
      expect(refusal?.code).toBe("INCOMPATIBLE");
      const transportCount = scenario === "dead worker" ? 2 : 1;
      let socketCount = sockets.length;
      act(notifyDirectory);
      await advance(ESTABLISHING_DEADLINE_MS + 15_000);
      expect(sockets).toHaveLength(socketCount);
      expect(openTransport).toHaveBeenCalledTimes(transportCount);
      expect(reconnects).toEqual([]);

      const changeEndpoint = async (
        value: typeof endpoint,
      ): Promise<StubStreamWebSocket> => {
        endpoint = value;
        act(notifyDirectory);
        socketCount += 1;
        await atSocketCount(socketCount);
        return sockets[socketCount - 1];
      };
      let probe = await changeEndpoint(
        scenario === "transient endpoint"
          ? { ...endpoint, websocketUrl: "ws://127.0.0.1:4321/rpc" }
          : { ...endpoint, version: "2.0.1" },
      );
      expect(reconnects).toEqual([
        {
          kind:
            scenario === "transient endpoint"
              ? "host-endpoint-change"
              : "host-version-change",
          url: endpoint.websocketUrl,
        },
      ]);
      expect(candidate.store.getState().snapshotFetchError).toBe(refusal);
      expectServingPool();

      if (scenario === "transient endpoint") {
        act(() => probe.fireClose(1006, "dropped before handshake"));
        await advance(9);
        expect(sockets).toHaveLength(socketCount);
        await advance(1);
        socketCount += 1;
        await atSocketCount(socketCount);
        probe = sockets[socketCount - 1];
        expect(urls.at(-1)).toBe("ws://127.0.0.1:4321/stream");
        expect(reconnects).toHaveLength(1);
        expectServingPool();
      } else if (typed) {
        await refuse(probe, true);
        act(notifyDirectory);
        await advance(ESTABLISHING_DEADLINE_MS + 15_000);
        expect(sockets).toHaveLength(socketCount);
        expect(candidate.store.getState().snapshotFetchError).toBe(refusal);

        const worker = workerTargets[0];
        assertTestFixture(worker, "expected the returning task worker");
        const proxyEvents: WorkerToMainEvent[] = [];
        const observeProxy = (message: BridgeMessageEventLike): void => {
          const frame = message.data;
          if (isWorkerToMainFrame(frame) && frame.frame === "event")
            proxyEvents.push(frame.event);
        };
        worker.addEventListener("message", observeProxy);
        onTestFinished(() =>
          worker.removeEventListener("message", observeProxy),
        );

        const superseded = await changeEndpoint({
          ...endpoint,
          version: "2.0.2",
        });
        act(() => completeHandshake(superseded));
        await advance(1);
        expect(subscribeFrame(superseded).method).toBe("epic.status.subscribe");
        const [opened] = proxyEvents.filter(
          (event) => event.kind === "stream/open",
        );
        assertTestFixture(opened, "expected the probe's worker subscription");
        expect(opened.open.method).toBe("epic.status.subscribe");
        const { streamId } = opened.open;

        const retiredLead = {
          ...statusLaneSnapshot("retired-probe-epoch"),
          artifactPair: "state1",
        };
        const deliverToWorker = worker.postMessage.bind(worker);
        const heldLeads: Array<() => void> = [];
        const workerPost = vi
          .spyOn(worker, "postMessage")
          .mockImplementation((message, transfer) => {
            if (
              isMainToWorkerFrame(message) &&
              message.frame === "event" &&
              message.event.kind === "stream/frame" &&
              message.event.frame.envelope.authorityEpoch ===
                retiredLead.authorityEpoch
            ) {
              expect(message.event.frame).toMatchObject({
                streamId,
                envelope: retiredLead,
                binaryPayload: null,
              });
              heldLeads.push(() => deliverToWorker(message, transfer));
              return;
            }
            deliverToWorker(message, transfer);
          });
        onTestFinished(() => workerPost.mockRestore());
        act(() => superseded.fireText(retiredLead));
        expect(heldLeads).toHaveLength(1);
        const [releaseLead] = heldLeads;
        assertTestFixture(
          releaseLead,
          "expected a lead at the worker boundary",
        );
        expect(sockets).toHaveLength(socketCount);
        expectServingPool();

        const receiveRetired = superseded.onmessage;
        assertTestFixture(
          receiveRetired,
          "expected the negotiated probe callback",
        );
        const retiredClose = vi.spyOn(superseded, "close");
        probe = await changeEndpoint({ ...endpoint, version: "2.0.3" });
        expect(retiredClose).toHaveBeenCalledOnce();
        expect(proxyEvents).toContainEqual({
          kind: "stream/close",
          stream: { streamId },
        });
        act(releaseLead);
        await advance(1);
        expect(sockets).toHaveLength(socketCount);
        expect(
          proxyEvents.filter((event) => event.kind === "stream/open"),
        ).toHaveLength(2);
        expect(candidate.store.getState().snapshotFetchError).toBe(refusal);
        expectServingPool();

        act(() => {
          receiveRetired({
            type: "text",
            data: JSON.stringify({
              kind: "fatalError",
              details: {
                code: "FORBIDDEN",
                reason: "Retired probe cannot serve this task",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            }),
          });
        });
        await advance(0);
        expect(sockets).toHaveLength(socketCount);
        expect(candidate.store.getState().snapshotFetchError).toBe(refusal);
      }

      const epoch = "return-after-local-upgrade";
      const lead = { ...statusLaneSnapshot(epoch), artifactPair: "state1" };
      act(() => completeHandshake(probe));
      await advance(0);
      expect(sockets).toHaveLength(socketCount);
      expect(candidate.store.getState().snapshotFetchError).toBe(refusal);
      expectServingPool();

      act(() => probe.fireText(lead));
      await atSocketCount(socketCount + 2);
      const freshSockets = sockets.slice(socketCount);
      act(() => {
        for (const socket of freshSockets) completeHandshake(socket);
      });
      const status = freshSockets.find(
        (socket) => subscribeFrame(socket).method === "epic.status.subscribe",
      );
      const records = freshSockets.find(
        (socket) => subscribeFrame(socket).method === "epic.state.subscribe",
      );
      assertTestFixture(status, "expected the fresh status lane");
      assertTestFixture(records, "expected the fresh records lane");
      act(() => status.fireText(lead));
      await vi.waitFor(() =>
        expect(candidate.store.getState().hostTransportStatus).toBe("open"),
      );
      act(() => candidate.requestFreshSnapshot());
      await advance(0);
      expect(sockets).toHaveLength(socketCount + 2);
      expect(candidate.store.getState()).toMatchObject({
        permissionRole: null,
        snapshotFetchError: refusal,
      });
      expectServingPool();

      act(() =>
        records.fireText(
          poolStateSnapshotWithArtifact({
            authorityEpoch: epoch,
            title: "Upgraded task",
            artifactId: "upgraded-task-artifact",
            artifactKind: undefined,
            includeParent: undefined,
          }),
        ),
      );
      await vi.waitFor(() => expect(registry.peek(epicId)).toBe(candidate));
      expect(candidate.store.getState()).toMatchObject({
        snapshotFetchError: null,
        permissionRole: "owner",
        epic: { title: "Upgraded task" },
      });
      expect(
        controller.readTabSnapshot(epicId, tabId).presentation,
      ).toMatchObject({
        kind: "ready",
        targetHostId: hostId,
      });
      expect(openTransport).toHaveBeenCalledTimes(transportCount);
    },
  );

  it("waits for fresh joined leads and the current pending-chat read after a restart refusal", async () => {
    vi.useFakeTimers();
    const held = await prepareRestartWithHeldChatRead(
      "epic-restart-refusal-during-pending-chat-read",
      0,
    );
    const { candidate, candidateHandle, epicId, original, registry, spy } =
      held;
    const oldStatus = candidate.status;
    const oldRecords = candidate.state;
    const read = original.store.getState().readPendingChatCreations;
    const currentRead = Promise.withResolvers<void>();
    const releaseCurrentRead = Promise.withResolvers<void>();
    let readCount = 0;
    original.store.setState({
      readPendingChatCreations: async () => {
        readCount += 1;
        currentRead.resolve();
        const result = await read();
        await releaseCurrentRead.promise;
        return result;
      },
    });
    onTestFinished(() => releaseCurrentRead.resolve());

    act(() => refuseComputerTaskLane(oldStatus));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    const candidateWorker = spy.workers.at(1);
    assertTestFixture(candidateWorker, "expected the candidate worker");
    act(() => candidateHandle.requestFreshSnapshot());
    await waitForWorkerOutcome(Promise.resolve(), candidateWorker);
    expect(candidate.status).not.toBe(oldStatus);
    expect(candidate.state).not.toBe(oldRecords);
    act(() => {
      candidate.status.onConnectionStatus("open", null, null, null);
      candidate.state.onConnectionStatus("open", null, null, null);
    });
    expect(candidateHandle.store.getState()).toMatchObject({
      hostTransportStatus: "open",
      snapshotLoaded: true,
      permissionRole: null,
    });
    expect(readCount).toBe(0);
    expect(registry.peek(epicId)).toBe(original);

    act(() =>
      candidate.status.onSnapshot(
        statusLaneSnapshot("restart-next-epoch"),
        true,
      ),
    );
    expect(readCount).toBe(0);
    deliverTaskSnapshot(candidate, "restart-next-epoch", "Restart task");
    await currentRead.promise;
    expect(readCount).toBe(1);

    act(held.releaseRead);
    await waitForWorkerOutcome(Promise.resolve(), held.outgoingWorker);
    expect(registry.peek(epicId)).toBe(original);

    const installed = waitForRegistryState(
      registry,
      () => registry.peek(epicId) === candidateHandle,
    );
    await act(async () => {
      releaseCurrentRead.resolve();
      await installed;
    });
    expect(registry.peek(epicId)).toBe(candidateHandle);
    const adopted = await waitForWorkerOutcome(
      candidateHandle.store.getState().readPendingChatCreations(),
      candidateWorker,
    );
    expect(adopted).toMatchObject({
      creations: [{ pending: { chatId: `${epicId}-chat`, hostId: "host-a" } }],
    });
  });

  it("does not strand a same-computer restart when its ready candidate reconnects during the pending-chat read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await prepareRestartWithHeldChatRead(
      "epic-restart-reconnecting-during-pending-chat-read",
      ESTABLISHING_DEADLINE_MS - 500,
    );
    const {
      candidate,
      candidateHandle,
      artifactId,
      epicId,
      original,
      registry,
      releaseRead,
      restartTriggeredAt,
      spy,
      writerSamples,
    } = held;
    act(() => {
      candidate.status.onConnectionStatus("reconnecting", null, null, null);
    });
    const reconnecting = candidateHandle.store.getState();
    expect(candidate.statusClosed).toBe(false);
    expect(candidate.stateClosed).toBe(false);
    expect(reconnecting.hostTransportStatus).toBe("reconnecting");
    expect(reconnecting.poolTaskStatus).toBe("status-ready");
    expect(reconnecting.snapshotLoaded).toBe(true);
    expect(registry.peek(epicId)).toBe(original);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(Date.now()).toBeGreaterThanOrEqual(
      restartTriggeredAt + ESTABLISHING_DEADLINE_MS,
    );
    expect(candidate.statusClosed).toBe(false);
    expect(candidate.stateClosed).toBe(false);
    expect(candidateHandle.store.getState().hostTransportStatus).toBe(
      "reconnecting",
    );
    expect(registry.peek(epicId)).toBe(original);
    expect(spy.sessions).toHaveLength(2);

    await act(async () => {
      releaseRead();
      await held.outgoingWorker.flush();
      await Promise.resolve();
    });
    expect(held.readSent()).toBe(true);
    expect(candidate.statusClosed).toBe(true);
    expect(candidate.stateClosed).toBe(true);
    expect(registry.peek(epicId)).toBe(original);
    expect(original.mountedBodyIds?.()).toContain(artifactId);
    expect(
      original.store.getState().displayedWriterByArtifactId[artifactId],
    ).toBe("writable");
    expect(writerSamples.every((sample) => sample === "writable")).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    const retryCandidate = spy.sessions.at(2);
    assertPoolTaskLanes(retryCandidate, "expected the next restart attempt");
    openLanes(retryCandidate, "restart-retry-epoch");
    expect(registry.peek(epicId)).toBe(original);
    expect(original.mountedBodyIds?.()).toContain(artifactId);
    expect(
      original.store.getState().displayedWriterByArtifactId[artifactId],
    ).toBe("writable");
    expect(writerSamples.every((sample) => sample === "writable")).toBe(true);
    deliverTaskSnapshot(retryCandidate, "restart-retry-epoch", "Restart task");
    await waitFor(() => expect(registry.peek(epicId)).not.toBe(original));
    const installed = registry.peek(epicId);
    assertTestFixture(installed, "expected the retry to install");
    expect(installed.hostId).toBe("host-a");
  });

  it("waits only until the original deadline when the chat read returns before it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await prepareRestartWithHeldChatRead(
      "epic-restart-read-before-deadline",
      ESTABLISHING_DEADLINE_MS - 500,
    );
    const {
      artifactId,
      candidate,
      candidateHandle,
      epicId,
      original,
      registry,
      releaseRead,
      restartTriggeredAt,
      spy,
      writerSamples,
    } = held;
    act(() => {
      candidate.status.onConnectionStatus("reconnecting", null, null, null);
    });
    await act(async () => {
      releaseRead();
      await held.outgoingWorker.flush();
      await Promise.resolve();
    });
    expect(Date.now()).toBeLessThan(
      restartTriggeredAt + ESTABLISHING_DEADLINE_MS,
    );
    expect(registry.peek(epicId)).toBe(original);
    expect(candidate.statusClosed).toBe(false);
    expect(candidateHandle.store.getState().hostTransportStatus).toBe(
      "reconnecting",
    );
    expect(spy.sessions).toHaveLength(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(Date.now()).toBeGreaterThanOrEqual(
      restartTriggeredAt + ESTABLISHING_DEADLINE_MS,
    );
    expect(candidate.statusClosed).toBe(true);
    expect(registry.peek(epicId)).toBe(original);
    expect(original.mountedBodyIds?.()).toContain(artifactId);
    expect(
      original.store.getState().displayedWriterByArtifactId[artifactId],
    ).toBe("writable");
    expect(writerSamples.every((sample) => sample === "writable")).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    const retryCandidate = spy.sessions.at(2);
    assertPoolTaskLanes(retryCandidate, "expected the next restart attempt");
    openLanes(retryCandidate, "restart-retry-epoch");
    expect(registry.peek(epicId)).toBe(original);
    expect(original.mountedBodyIds?.()).toContain(artifactId);
    expect(
      original.store.getState().displayedWriterByArtifactId[artifactId],
    ).toBe("writable");
    expect(writerSamples.every((sample) => sample === "writable")).toBe(true);
    deliverTaskSnapshot(retryCandidate, "restart-retry-epoch", "Restart task");
    await waitFor(() => expect(registry.peek(epicId)).not.toBe(original));
    const installed = registry.peek(epicId);
    assertTestFixture(installed, "expected the retry to install");
    expect(installed.hostId).toBe("host-a");
  });

  it("keeps the existing lost-computer path when the candidate closes before the chat read returns", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await prepareRestartWithHeldChatRead(
      "epic-restart-candidate-closes-during-read",
      ESTABLISHING_DEADLINE_MS - 500,
    );
    const {
      candidate,
      candidateHandle,
      epicId,
      original,
      registry,
      releaseRead,
      spy,
    } = held;
    act(() => {
      candidate.status.onConnectionStatus("closed", null, null, null);
      candidate.state.onConnectionStatus("closed", null, null, null);
    });
    expect(candidate.statusClosed).toBe(false);
    expect(candidate.stateClosed).toBe(false);
    expect(candidateHandle.store.getState().hostTransportStatus).toBe("closed");
    await act(async () => {
      releaseRead();
      await held.outgoingWorker.flush();
      await Promise.resolve();
    });
    expect(candidate.statusClosed).toBe(true);
    expect(candidate.stateClosed).toBe(true);
    expect(registry.peek(epicId)).toBe(original);
    expect(spy.sessions).toHaveLength(2);
  });

  it("starts one new attempt when the candidate closes during a chat read that spans the deadline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await prepareRestartWithHeldChatRead(
      "epic-restart-candidate-closes-past-deadline",
      ESTABLISHING_DEADLINE_MS - 500,
    );
    const {
      artifactId,
      candidate,
      epicId,
      original,
      registry,
      releaseRead,
      restartTriggeredAt,
      spy,
      writerSamples,
    } = held;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(Date.now()).toBeGreaterThanOrEqual(
      restartTriggeredAt + ESTABLISHING_DEADLINE_MS,
    );
    act(() => {
      candidate.status.onConnectionStatus("closed", null, null, null);
      candidate.state.onConnectionStatus("closed", null, null, null);
    });
    await act(async () => {
      releaseRead();
      await held.outgoingWorker.flush();
      await Promise.resolve();
    });
    expect(candidate.statusClosed).toBe(true);
    expect(registry.peek(epicId)).toBe(original);
    expect(spy.sessions).toHaveLength(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(spy.sessions).toHaveLength(3);
    expect(registry.peek(epicId)).toBe(original);
    expect(
      original.store.getState().displayedWriterByArtifactId[artifactId],
    ).toBe("writable");
    expect(writerSamples.every((sample) => sample === "writable")).toBe(true);
  });

  it("installs normally when the restart candidate reconnects before the deadline", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await prepareRestartWithHeldChatRead(
      "epic-restart-candidate-recovers-during-read",
      ESTABLISHING_DEADLINE_MS - 500,
    );
    const {
      candidate,
      candidateHandle,
      epicId,
      original,
      registry,
      releaseRead,
      restartTriggeredAt,
      spy,
    } = held;
    act(() => {
      candidate.status.onConnectionStatus("reconnecting", null, null, null);
      candidate.status.onConnectionStatus("open", null, null, null);
    });
    expect(candidateHandle.store.getState().hostTransportStatus).toBe("open");
    expect(candidateHandle.store.getState().permissionRole).toBeNull();
    expect(registry.peek(epicId)).toBe(original);
    act(() =>
      candidate.status.onSnapshot(
        statusLaneSnapshot("restart-next-epoch"),
        true,
      ),
    );
    await act(async () => {
      releaseRead();
      await held.outgoingWorker.flush();
      await Promise.resolve();
    });
    await waitFor(() => expect(registry.peek(epicId)).not.toBe(original));
    const installed = registry.peek(epicId);
    assertTestFixture(installed, "expected the computer candidate to install");
    expect(installed.hostId).toBe("host-a");
    expect(spy.sessions).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(Date.now()).toBeGreaterThanOrEqual(
      restartTriggeredAt + ESTABLISHING_DEADLINE_MS,
    );
    expect(registry.peek(epicId)).toBe(installed);
    expect(installed.hostId).toBe("host-a");
    expect(spy.sessions).toHaveLength(2);
  });

  it("keeps the remote candidate while its relay is down, then retries when the relay recovers", async () => {
    vi.useFakeTimers();
    const EPIC_ID = "epic-return-relay-down";
    const TAB_ID = "tab-return-relay-down";
    const { controller, registry, spy, poolHandle } = await openPoolServedTask(
      EPIC_ID,
      TAB_ID,
    );
    const read = () => controller.readTabSnapshot(EPIC_ID, TAB_ID);
    const readiness = { ready: false, listeners: new Set<() => void>() };
    remoteReadiness.override = readiness;

    const stalledReady = spy.waitForSession(2);
    setTestEffectiveHost("host-a", true);
    const stalled = await stalledReady;
    assertPoolTaskLanes(stalled, "expected the stalled candidate lanes");
    // The remote relay stays down: the candidate's lanes never open and the
    // ordinary deadline does not replace it while it remains unavailable.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);
    expect(readiness.listeners.size).toBeGreaterThan(0);
    expect(spy.sessions).toHaveLength(3);
    expect(stalled.statusClosed).toBe(false);

    const freshReady = spy.waitForSession(3);
    await act(async () => {
      readiness.ready = true;
      for (const listener of [...readiness.listeners]) listener();
      await vi.advanceTimersByTimeAsync(0);
    });
    const fresh = await freshReady;
    expect(spy.sessions).toHaveLength(4);
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    openLanes(fresh, "return-relay-epoch");
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    const returned = waitForRegistryState(
      registry,
      () => registry.peek(EPIC_ID) !== poolHandle,
    );
    deliverTaskSnapshot(fresh, "return-relay-epoch", "Return task");
    await returned;
    expect(read().sessionHostId).toBe("host-a");
  });

  it("keeps the failed card and does not loop when the computer candidate's runtime is refused and no pool serves", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-return-refused";
    const TAB_ID = "tab-return-refused";
    const controller = getEpicSessionController();
    const registry = __getOpenEpicRegistryForTests();
    const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
    // The third runtime worker (the returning candidate) can be killed.
    const constructWorker = getEpicRuntimeWorkerFactoryOverride();
    assertTestFixture(constructWorker, "expected the worker factory");
    let constructed = 0;
    let killCandidate: (() => void) | null = null;
    __setEpicRuntimeWorkerFactoryForTests(() => {
      const worker = constructWorker();
      constructed += 1;
      if (constructed !== 3) return worker;
      const listeners = new Set<(event: BridgeMessageEventLike) => void>();
      killCandidate = (): void => {
        for (const listener of [...listeners]) {
          listener({
            data: {
              frame: "event",
              event: {
                kind: "fatal",
                message: "the runtime worker died",
                stack: null,
              },
            },
          });
        }
      };
      return {
        ...worker,
        postMessage: (...args: Parameters<typeof worker.postMessage>) =>
          worker.postMessage(...args),
        addEventListener: (
          type: "message",
          listener: (event: BridgeMessageEventLike) => void,
        ): void => {
          listeners.add(listener);
          worker.addEventListener(type, listener);
        },
        removeEventListener: (
          type: "message",
          listener: (event: BridgeMessageEventLike) => void,
        ): void => {
          listeners.delete(listener);
          worker.removeEventListener(type, listener);
        },
      };
    });
    const readiness = { ready: false, listeners: new Set<() => void>() };
    remoteReadiness.override = readiness;
    setTestEffectiveHost("host-a", true);
    openTestEpicTab(TAB_ID, EPIC_ID, "Return task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const first = spy.sessions.at(0);
    assertTestFixture(first, "expected the computer session");
    openLanes(first, "refused-computer-epoch");
    deliverTaskSnapshot(first, "refused-computer-epoch", "Return task");
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const computerHandle = registry.peek(EPIC_ID);
    setTestEffectiveHost(POOL_HOST_ID, true);
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const poolSession = spy.sessions.at(1);
    assertTestFixture(poolSession, "expected the pool session");
    openLanes(poolSession, "refused-pool-epoch");
    deliverTaskSnapshot(poolSession, "refused-pool-epoch", "Pool task");
    await waitFor(() =>
      expect(registry.peek(EPIC_ID)).not.toBe(computerHandle),
    );
    const poolHandle = registry.peek(EPIC_ID);
    assertTestFixture(poolHandle, "expected the pool handle");

    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    expect(killCandidate).not.toBeNull();
    await failPoolTask(poolSession, poolHandle);
    act(() => {
      killCandidate?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    await waitFor(() =>
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation,
      ).toMatchObject({ kind: "failed", targetHostId: "host-a" }),
    );
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);

    readiness.ready = true;
    act(() => {
      for (const listener of [...readiness.listeners]) listener();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    expect(spy.sessions).toHaveLength(3);
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind).toBe(
      "failed",
    );
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);
  });

  it("presents failed for the computer at the deadline when the pool task failed during the return", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-return-pool-failed-before";
    const TAB_ID = "tab-return-pool-failed-before";
    const { controller, spy, poolHandle, poolSession } =
      await openPoolServedTask(EPIC_ID, TAB_ID);
    const read = () => controller.readTabSnapshot(EPIC_ID, TAB_ID);

    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    assertPoolTaskLanes(poolSession, "expected the pool lanes");
    act(() => {
      poolSession.status.onConnectionStatus(
        "closed",
        unauthorizedEpicClose(null),
        null,
        null,
      );
    });
    await waitFor(() =>
      expect(poolHandle.store.getState().poolTaskStatus).toBe("failed"),
    );
    // The pool watcher presents the pool failure at once (the presentation was
    // ready on the pool); it is never ready again.
    expect(read().presentation).toMatchObject({
      kind: "failed",
      targetHostId: POOL_HOST_ID,
      successorPending: true,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    expect(read().presentation).toMatchObject({
      kind: "failed",
      targetHostId: "host-a",
    });
  });

  it("keeps a failed pool successor pending until the outgoing pending-chat read completes", async () => {
    const EPIC_ID = "epic-return-pool-failed-pending-chat-read";
    const TAB_ID = "tab-return-pool-failed-pending-chat-read";
    const { controller, registry, spy, poolHandle, poolSession } =
      await openPoolServedTask(EPIC_ID, TAB_ID);
    const read = () => controller.readTabSnapshot(EPIC_ID, TAB_ID);

    act(() => {
      beginPendingChatCreation(EPIC_ID, {
        chatId: "synthetic-return-chat",
        hostId: POOL_HOST_ID,
        parentChatId: null,
        title: "",
        ownerUserId: "synthetic-user",
      });
    });
    await waitFor(() =>
      expect(poolHandle.store.getState().holdsPendingChatCreations).toBe(true),
    );
    const outgoingWorker = spy.workers.at(1);
    assertTestFixture(outgoingWorker, "expected the outgoing pool worker");
    const releasePendingRead = outgoingWorker.holdMainFramesFrom((message) => {
      if (typeof message !== "object" || message === null) return false;
      const frame: unknown = Reflect.get(message, "frame");
      const call: unknown = Reflect.get(message, "call");
      return (
        frame === "call" &&
        typeof call === "object" &&
        call !== null &&
        Reflect.get(call, "kind") === "chat-creations/read"
      );
    });

    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    const candidate = spy.sessions.at(2);
    assertTestFixture(candidate, "expected the returning computer candidate");
    openLanes(candidate, "return-pool-failed-pending-chat-read-epoch");
    deliverTaskSnapshot(
      candidate,
      "return-pool-failed-pending-chat-read-epoch",
      "Return task",
    );
    await waitFor(() => expect(read().presentation.kind).toBe("ready"));
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);

    await failPoolTask(poolSession, poolHandle);
    expect(read().presentation).toMatchObject({
      kind: "failed",
      successorPending: true,
    });
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);

    releasePendingRead();
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBe(poolHandle));
    const successor = registry.peek(EPIC_ID);
    assertTestFixture(successor, "expected the installed computer successor");
    expect(successor.hostId).toBe("host-a");
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: "host-a",
    });
  });

  it("leaves the pool in place while a handoff loses its computer proof during the pending-chat read", async () => {
    const epicId = "epic-return-lost-proof-during-pending-chat-read";
    const { registry, spy, poolHandle } = await openPoolServedTask(
      epicId,
      `tab-${epicId}`,
    );
    const addPendingChat = (chatId: string) =>
      beginPendingChatCreation(epicId, {
        chatId,
        hostId: POOL_HOST_ID,
        parentChatId: null,
        title: "",
        ownerUserId: "synthetic-user",
      });
    const firstChatId = "chat-before-proof-loss";
    const secondChatId = "chat-after-proof-loss";
    act(() => addPendingChat(firstChatId));
    await waitFor(() =>
      expect(poolHandle.store.getState().holdsPendingChatCreations).toBe(true),
    );
    const readPending = poolHandle.store.getState().readPendingChatCreations;
    const outgoingWorker = spy.workers.at(1);
    assertTestFixture(outgoingWorker, "expected the outgoing pool worker");
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const seenFirst = Promise.withResolvers<void>();
    const seenSecond = Promise.withResolvers<void>();
    const read = vi.fn(readPending);
    read.mockImplementationOnce(async () => {
      const result = await readPending();
      seenFirst.resolve();
      await first.promise;
      return result;
    });
    read.mockImplementationOnce(async () => {
      const result = await readPending();
      seenSecond.resolve();
      await second.promise;
      return result;
    });
    poolHandle.store.setState({ readPendingChatCreations: read });
    onTestFinished(() => {
      first.resolve();
      second.resolve();
    });

    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    const candidate = spy.sessions.at(2);
    assertPoolTaskLanes(candidate, "expected the returning computer lanes");
    const epoch = "return-pending-read-epoch";
    openLanes(candidate, epoch);
    deliverTaskSnapshot(candidate, epoch, "Return task");
    await seenFirst.promise;
    expect(registry.peek(epicId)).toBe(poolHandle);
    const candidateWorker = spy.workers.at(2);
    assertTestFixture(candidateWorker, "expected the candidate worker");

    act(() => {
      candidate.status.onConnectionStatus("reconnecting", null, null, null);
      candidate.state.onConnectionStatus("reconnecting", null, null, null);
      poolHandle.store.getState().clearPendingChatCreation(firstChatId);
      addPendingChat(secondChatId);
      candidate.status.onConnectionStatus("open", null, null, null);
      candidate.state.onConnectionStatus("open", null, null, null);
      candidate.status.onSnapshot(statusLaneSnapshot(epoch), true);
    });
    expect(read).toHaveBeenCalledOnce();
    expect(registry.peek(epicId)).toBe(poolHandle);
    deliverTaskSnapshot(candidate, epoch, "Return task");
    await seenSecond.promise;
    await act(async () => {
      first.resolve();
      await outgoingWorker.flush();
    });
    expect(registry.peek(epicId)).toBe(poolHandle);

    const installed = waitForRegistryState(
      registry,
      () => registry.peek(epicId) !== poolHandle,
    );
    await act(async () => {
      second.resolve();
      await installed;
    });
    const successor = registry.peek(epicId);
    assertTestFixture(successor, "expected the installed computer");
    expect(successor.hostId).toBe("host-a");
    const adopted = await waitForWorkerOutcome(
      successor.store.getState().readPendingChatCreations(),
      candidateWorker,
    );
    expect(adopted?.creations).toMatchObject([
      { pending: { chatId: secondChatId, hostId: POOL_HOST_ID } },
    ]);
  });

  it("presents failed for the pool when the pool task fails after the deadline held the return", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-return-pool-failed-after";
    const TAB_ID = "tab-return-pool-failed-after";
    const { controller, spy, poolHandle, poolSession } =
      await openPoolServedTask(EPIC_ID, TAB_ID);
    const read = () => controller.readTabSnapshot(EPIC_ID, TAB_ID);

    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    assertPoolTaskLanes(poolSession, "expected the pool lanes");
    act(() => {
      poolSession.status.onConnectionStatus(
        "closed",
        unauthorizedEpicClose(null),
        null,
        null,
      );
    });
    await waitFor(() =>
      expect(poolHandle.store.getState().poolTaskStatus).toBe("failed"),
    );
    await waitFor(() =>
      expect(read().presentation).toMatchObject({
        kind: "failed",
        targetHostId: POOL_HOST_ID,
      }),
    );
  });

  it("restarts at the deadline when the relay recovered before it, holding the pool as ready throughout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-return-relay-early";
    const TAB_ID = "tab-return-relay-early";
    const { controller, registry, spy, poolHandle } = await openPoolServedTask(
      EPIC_ID,
      TAB_ID,
    );
    const read = () => controller.readTabSnapshot(EPIC_ID, TAB_ID);
    const readiness = { ready: false, listeners: new Set<() => void>() };
    remoteReadiness.override = readiness;

    setTestEffectiveHost("host-a", true);
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    const stalled = spy.sessions.at(2);
    assertPoolTaskLanes(stalled, "expected the stalled candidate lanes");
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    readiness.ready = true;
    act(() => {
      for (const listener of [...readiness.listeners]) listener();
    });
    expect(spy.sessions).toHaveLength(3);
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS - 10_000);
    });
    await waitFor(() => expect(spy.sessions).toHaveLength(4), {
      timeout: 500,
    });
    const fresh = spy.sessions.at(3);
    assertTestFixture(fresh, "expected the restarted candidate");
    expect(fresh).not.toBe(stalled);
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);

    openLanes(fresh, "return-relay-early-epoch");
    expect(read().presentation.kind).toBe("ready");
    deliverTaskSnapshot(fresh, "return-relay-early-epoch", "Return task");
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBe(poolHandle));
    expect(read().sessionHostId).toBe("host-a");
  });

  it("never presents establishing or failed while a no-snapshot candidate is retried", async () => {
    vi.useFakeTimers();
    const EPIC_ID = "epic-return-never-inert";
    const TAB_ID = "tab-return-never-inert";
    installLocalAutomaticReturnTarget("host-a", undefined);
    const { controller, registry, spy, poolHandle } = await openPoolServedTask(
      EPIC_ID,
      TAB_ID,
    );
    const seen: string[] = [];
    const record = (): void => {
      const presentation = controller.readTabSnapshot(
        EPIC_ID,
        TAB_ID,
      ).presentation;
      seen.push(`${presentation.kind}:${presentation.targetHostId}`);
    };
    const unsubscribe = controller.subscribe(record);
    onTestFinished(unsubscribe);

    const candidateReady = spy.waitForSession(2);
    setTestEffectiveHost("host-a", true);
    record();
    const candidate = await candidateReady;
    record();
    openLanes(candidate, "return-never-inert-epoch");
    record();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    record();
    expect(candidate.statusClosed).toBe(true);
    expect(spy.sessions).toHaveLength(4);
    const retry = spy.sessions.at(3);
    assertTestFixture(retry, "expected the replacement candidate");
    const returned = waitForRegistryState(
      registry,
      () => registry.peek(EPIC_ID) !== poolHandle,
    );
    openLanes(retry, "return-never-inert-retry-epoch");
    deliverTaskSnapshot(retry, "return-never-inert-retry-epoch", "Return task");
    await returned;
    const returnedHandle = registry.peek(EPIC_ID);
    assertTestFixture(returnedHandle, "expected the returned computer handle");
    record();
    deliverTaskSnapshot(candidate, "return-never-inert-epoch", "Late task");
    expect(registry.peek(EPIC_ID)).toBe(returnedHandle);
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).sessionHostId).toBe(
      "host-a",
    );
    // Every sample, and every notification in between, is the pool as ready:
    // the shell's read-only rule (establishing or failed) never applies.
    expect(seen.length).toBeGreaterThan(0);
    for (const sample of seen) {
      expect(sample).not.toMatch(/^(establishing|failed):/);
    }
  });

  it("still presents establishing, read-only, for an explicit Open on original host when no pool serves", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-return-explicit-inert";
    const TAB_ID = "tab-return-explicit-inert";
    const { controller, spy, poolHandle, poolSession } =
      await openPoolServedTask(EPIC_ID, TAB_ID);
    const read = () => controller.readTabSnapshot(EPIC_ID, TAB_ID);
    expect(read().presentation.originalHostId).toBe("host-a");

    await failPoolTask(poolSession, poolHandle);
    controller.openOnOriginalHost(EPIC_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(3));
    expect(read().presentation).toMatchObject({
      kind: "establishing",
      targetHostId: "host-a",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS - 1_000);
    });
    expect(read().presentation.kind).toBe("establishing");
  });

  const MOMENTS_BEFORE_SWAP = [
    "i: as the return starts, before the candidate session exists",
    "ii: while the candidate is establishing with open lanes and no snapshot",
    "iv: just after the swap, into the computer body",
  ] as const;
  // A keystroke in the frame of the swap lands in the OUTGOING pool body,
  // whose session has ended. It arrives because the body is mounted: the swap
  // holds a mounted body and keeps the pool handle as a carry source, and the
  // carry places the word on the computer once. A keystroke only ever comes
  // from a mounted editor, so these moments are witnessed mounted only.
  const MOMENTS_IN_THE_SWAP_FRAME = [
    "iii-a: inside the registry notification of the swap, into the outgoing pool body",
    "iii-b: synchronously right after the snapshot delivery, into the outgoing pool body",
  ] as const;
  const wordAtMoment = async (
    moment:
      | (typeof MOMENTS_BEFORE_SWAP)[number]
      | (typeof MOMENTS_IN_THE_SWAP_FRAME)[number],
    mounted: boolean,
  ): Promise<void> => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const slug = moment.split(":")[0] ?? "x";
    const WORD = `typed at ${slug}`;
    const rig = await openDirtyComputerBodyRig({
      epicId: `epic-return-moment-${slug}`,
      tabId: `tab-return-moment-${slug}`,
      artifactId: `spec-return-moment-${slug}`,
      sourceEpoch: `moment-${slug}-source-epoch`,
      sourceGuid: `moment-${slug}-source-guid`,
      sourceClientId: 980,
      sourceEdit: null,
    });
    const controller = getEpicSessionController();
    const pool = await openPoolCarrySuccessor(rig, `moment-${slug}-pool`);
    const releasePoolBody = pool.handle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    onTestFinished(releasePoolBody);
    const poolSeed = paragraphBodyDoc(rig.artifactId, "published words", 981);
    onTestFinished(() => poolSeed.destroy());
    deliverArtifactDoc(
      pool.firstLane,
      `moment-${slug}-pool`,
      `moment-${slug}-pool-guid`,
      poolSeed,
    );
    await pool.worker.flush();
    await waitFor(() =>
      expect(
        pool.handle.store
          .getState()
          .getArtifactBodyAvailability(rig.artifactId),
      ).toBe("ready"),
    );
    const poolFragment = pool.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(poolFragment, "expected the pool body");
    // A tile editor mounts its body through `observeMountedBody`; the stop
    // function is kept until the move has settled.
    const stopPoolMount = mounted
      ? pool.handle.observeMountedBody?.(rig.artifactId, "spec")
      : undefined;
    if (mounted) {
      assertTestFixture(stopPoolMount, "expected the mounted pool body");
      onTestFinished(stopPoolMount);
    }
    const typeInPool = (): void => {
      appendArtifactParagraph(poolFragment, WORD);
      expect(
        artifactParagraphTexts(poolFragment).filter((text) => text === WORD),
      ).toHaveLength(1);
    };
    const computerEpoch = `moment-${slug}-computer`;
    const computerSnapshot = () =>
      poolStateSnapshotWithArtifact({
        authorityEpoch: computerEpoch,
        title: "Body carry race successor",
        artifactId: rig.artifactId,
        artifactKind: undefined,
        includeParent: undefined,
        additionalArtifacts: undefined,
      });

    setTestEffectiveHost("host-b", true);
    if (moment.startsWith("i:")) typeInPool();
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
    const candidate = rig.spy.sessions.at(2);
    assertTestFixture(candidate, "expected the returning candidate");
    assertPoolTaskLanes(candidate, "expected the candidate task lanes");
    openLanes(candidate, computerEpoch);
    expect(
      controller.readTabSnapshot(rig.epicId, `tab-return-moment-${slug}`)
        .presentation,
    ).toMatchObject({ kind: "ready", targetHostId: POOL_HOST_ID });
    if (moment.startsWith("ii:")) typeInPool();

    let typedInSubscription = false;
    const unsubscribeRegistry = rig.registry.subscribe(() => {
      if (typedInSubscription || !moment.startsWith("iii-a:")) return;
      const current = rig.registry.peek(rig.epicId);
      if (current === null || current === pool.handle) return;
      typedInSubscription = true;
      typeInPool();
    });
    onTestFinished(unsubscribeRegistry);
    act(() => {
      candidate.state.onSnapshot(computerSnapshot());
    });
    if (moment.startsWith("iii-b:")) {
      // Same synchronous block: nothing has awaited since the delivery.
      typeInPool();
    }
    await waitFor(() => {
      const current = rig.registry.peek(rig.epicId);
      expect(current).not.toBeNull();
      expect(current).not.toBe(pool.handle);
    });
    if (moment.startsWith("iii-a:")) expect(typedInSubscription).toBe(true);
    if (moment.startsWith("iii-")) {
      // The outgoing session's worker drains the keystroke after the swap.
      await act(async () => {
        await pool.worker.flush();
      });
    }
    const computerHandle = rig.registry.peek(rig.epicId);
    assertTestFixture(computerHandle, "expected the computer handle");
    expect(computerHandle.hostId).toBe("host-b");
    if (mounted) {
      // The hold keeps the outgoing pool handle as the carry source and
      // leaves the display on its body until the successor's seed covers it.
      const held = rig.registry.heldArtifactBodies(rig.epicId);
      expect(held.map((body) => body.artifactId)).toEqual([rig.artifactId]);
      expect(held.every((body) => body.source === pool.handle)).toBe(true);
      expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([pool.handle]);
    }
    const releaseComputerBody = computerHandle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    onTestFinished(releaseComputerBody);
    await waitFor(() =>
      expect(
        candidate.bodyLanes.some(
          (lane) =>
            lane.artifactId === rig.artifactId &&
            lane.authorityEpoch === computerEpoch &&
            !lane.closed,
        ),
      ).toBe(true),
    );
    const computerLane = candidate.bodyLanes.find(
      (lane) =>
        lane.artifactId === rig.artifactId &&
        lane.authorityEpoch === computerEpoch &&
        !lane.closed,
    );
    assertTestFixture(computerLane, "expected the computer body lane");
    const computerSeed = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      982,
    );
    onTestFinished(() => computerSeed.destroy());
    deliverArtifactDoc(
      computerLane,
      computerEpoch,
      `moment-${slug}-computer-guid`,
      computerSeed,
    );
    const computerWorker = rig.spy.workers.at(2);
    assertTestFixture(computerWorker, "expected the computer worker");
    await act(async () => {
      await computerWorker.flush();
    });
    if (moment.startsWith("iv:")) {
      await waitFor(() =>
        expect(
          computerHandle.store
            .getState()
            .getArtifactBodyAvailability(rig.artifactId),
        ).toBe("ready"),
      );
      if (mounted) {
        const stopComputerMount = computerHandle.observeMountedBody?.(
          rig.artifactId,
          "spec",
        );
        assertTestFixture(stopComputerMount, "expected the computer mount");
        onTestFinished(stopComputerMount);
      }
      const computerFragment = computerHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(computerFragment, "expected the computer body");
      appendArtifactParagraph(computerFragment, WORD);
      await act(async () => {
        await computerWorker.flush();
      });
    }
    if (mounted) {
      await act(async () => {
        await Promise.all([pool.worker.flush(), computerWorker.flush()]);
      });
      expect(rig.registry.heldArtifactBodies(rig.epicId)).toHaveLength(0);
    }
    await waitFor(() => {
      const fragment = computerHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(fragment, "expected the computer body");
      expect(artifactParagraphTexts(fragment)).toEqual([
        "published words",
        WORD,
      ]);
    });
    const placed = new Y.Doc();
    onTestFinished(() => placed.destroy());
    Y.applyUpdate(placed, Y.encodeStateAsUpdate(computerSeed));
    for (const update of computerLane.updates) {
      Y.applyUpdate(placed, update.update);
    }
    const placedBody = artifactParagraphTexts(
      placed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
    );
    expect(placedBody.filter((text) => text === WORD)).toHaveLength(1);
    expect(placedBody).toContain("published words");
  };

  it.each(MOMENTS_BEFORE_SWAP)(
    "a word typed at moment %s is in the computer body exactly once",
    (moment) => wordAtMoment(moment, false),
  );

  it.each([...MOMENTS_BEFORE_SWAP, ...MOMENTS_IN_THE_SWAP_FRAME])(
    "mounted editor: a word typed at moment %s is in the computer body exactly once",
    (moment) => wordAtMoment(moment, true),
  );

  it("never presents a pool fenced for replace as serving: establishing, then failed for the computer at the deadline, and the late computer snapshot still swaps in", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const EPIC_ID = "epic-return-pool-replace";
    const TAB_ID = "tab-return-pool-replace";
    const writeCalls: string[] = [];
    const poolClient = createTestHostClient({
      hostId: POOL_HOST_ID,
      taskCalls: [],
      writeCalls,
      writeHandlers: successfulPoolWriteHandlers,
    });
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      resolveHostClient: (hostId) =>
        hostId === POOL_HOST_ID ? poolClient : null,
    });
    const { controller, registry, spy, poolHandle, poolSession } =
      await openPoolServedTask(EPIC_ID, TAB_ID);
    const read = () => controller.readTabSnapshot(EPIC_ID, TAB_ID);

    const stalledReady = spy.waitForSession(2);
    setTestEffectiveHost("host-a", true);
    await stalledReady;
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });

    // The pool's authority moves to a new epoch: the runtime fences the task
    // for a replacement (interrupts writes, detaches the transport).
    const fencedPresentations: string[] = [];
    const unsubscribe = controller.subscribe(() => {
      if (poolHandle.store.getState().poolTaskStatus !== "replace") return;
      const presentation = read().presentation;
      fencedPresentations.push(
        `${presentation.kind}:${presentation.targetHostId}`,
      );
    });
    onTestFinished(unsubscribe);
    assertPoolTaskLanes(poolSession, "expected the pool lanes");
    act(() => {
      poolSession.status.onSnapshot(
        statusLaneSnapshot("return-pool-epoch-2"),
        true,
      );
    });
    await waitFor(() =>
      expect(poolHandle.store.getState().poolTaskStatus).toBe("replace"),
    );
    await waitFor(() =>
      expect(read().presentation).toMatchObject({
        kind: "establishing",
        targetHostId: "host-a",
      }),
    );

    // A write attempted on the fenced pool is refused at the store (no
    // command id) and nothing is sent on the pool lane.
    const commandId = await poolHandle.store.getState().enqueueWriteCommand({
      kind: "update-epic-title",
      title: "typed on a fenced pool",
      updatedAt: 5000,
    });
    expect(commandId).toBeNull();
    const poolWorker = spy.workers.at(1);
    assertTestFixture(poolWorker, "expected the pool worker");
    await act(async () => {
      await poolWorker.flush();
    });
    expect(writeCalls).toEqual([]);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS - 1_000);
    });
    expect(read().presentation.kind).toBe("establishing");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(read().presentation).toMatchObject({
      kind: "failed",
      targetHostId: "host-a",
    });
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);

    // The candidate was kept: its snapshot, however late, moves the window.
    const candidate = spy.sessions.at(-1);
    assertTestFixture(candidate, "expected the live computer candidate");
    openLanes(candidate, "return-replace-computer-epoch");
    deliverTaskSnapshot(
      candidate,
      "return-replace-computer-epoch",
      "Return task",
    );
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBe(poolHandle));
    expect(read().sessionHostId).toBe("host-a");
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: "host-a",
    });
    expect(writeCalls).toEqual([]);
    expect(fencedPresentations.length).toBeGreaterThan(0);
    for (const sample of fencedPresentations) {
      expect(sample).not.toBe(`ready:${POOL_HOST_ID}`);
    }
  });

  it("keeps a pre-deadline remote relay edge through a flap and retries on a later ready edge", async () => {
    vi.useFakeTimers();
    const EPIC_ID = "epic-return-relay-flap";
    const TAB_ID = "tab-return-relay-flap";
    const { controller, registry, spy, poolHandle } = await openPoolServedTask(
      EPIC_ID,
      TAB_ID,
    );
    const read = () => controller.readTabSnapshot(EPIC_ID, TAB_ID);
    const readiness = { ready: false, listeners: new Set<() => void>() };
    remoteReadiness.override = readiness;
    const fire = (ready: boolean): void => {
      readiness.ready = ready;
      for (const listener of [...readiness.listeners]) listener();
    };

    const stalledReady = spy.waitForSession(2);
    setTestEffectiveHost("host-a", true);
    await stalledReady;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await act(async () => {
      fire(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(spy.sessions).toHaveLength(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await act(async () => {
      fire(false);
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(spy.sessions).toHaveLength(3);
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);

    const nextReady = spy.waitForSession(3);
    await act(async () => {
      fire(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    await nextReady;
    expect(spy.sessions).toHaveLength(4);
    expect(read().presentation).toMatchObject({
      kind: "ready",
      targetHostId: POOL_HOST_ID,
    });
    expect(registry.peek(EPIC_ID)).toBe(poolHandle);
  });

  it("carries a word typed in the pool-served window after the deadline into the computer body exactly once", async () => {
    vi.useFakeTimers();
    installLocalAutomaticReturnTarget("host-b", undefined);
    const rig = await openDirtyComputerBodyRigSignalDriven({
      epicId: "epic-return-typed-word",
      tabId: "tab-return-typed-word",
      artifactId: "spec-return-typed-word",
      sourceEpoch: "typed-source-epoch",
      sourceGuid: "typed-source-guid",
      sourceClientId: 971,
      sourceEdit: null,
    });
    const controller = getEpicSessionController();
    const pool = await openPoolCarrySuccessorSignalDriven(
      rig,
      "typed-pool-epoch",
    );
    const releasePoolBody = pool.handle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    onTestFinished(releasePoolBody);
    const poolSeed = paragraphBodyDoc(rig.artifactId, "published words", 972);
    onTestFinished(() => poolSeed.destroy());
    deliverArtifactDoc(
      pool.firstLane,
      "typed-pool-epoch",
      "typed-pool-guid",
      poolSeed,
    );
    await waitForWorkerOutcome(
      waitForStoreState(
        pool.handle,
        () =>
          pool.handle.store
            .getState()
            .getArtifactBodyAvailability(rig.artifactId) === "ready",
      ),
      pool.worker,
    );

    const candidateReady = rig.spy.waitForSession(2);
    setTestEffectiveHost("host-b", true);
    const candidate = await waitForWorkerOutcome(candidateReady, pool.worker);
    assertTestFixture(candidate, "expected the returning candidate");
    openLanes(candidate, "typed-computer-epoch");
    assertPoolTaskLanes(candidate, "expected the candidate task lanes");
    const replacementReady = rig.spy.waitForSession(3);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    expect(candidate.statusClosed).toBe(true);
    const replacement = await replacementReady;
    assertPoolTaskLanes(replacement, "expected replacement task lanes");
    openLanes(replacement, "typed-computer-retry-epoch");
    expect(
      controller.readTabSnapshot(rig.epicId, "tab-return-typed-word")
        .presentation,
    ).toMatchObject({ kind: "ready", targetHostId: POOL_HOST_ID });

    // Typed into the pool-served window after the deadline, before the move.
    const poolFragment = pool.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(poolFragment, "expected the pool body");
    appendArtifactParagraph(poolFragment, "typed after deadline");
    await waitForWorkerOutcome(
      rig.spy.waitForBodyUpdates(1, rig.artifactId, 1),
      pool.worker,
    );
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
    expect(
      artifactParagraphTexts(poolFragment).filter(
        (text) => text === "typed after deadline",
      ),
    ).toHaveLength(1);

    const moved = waitForRegistryState(
      rig.registry,
      () => rig.registry.peek(rig.epicId) !== pool.handle,
    );
    act(() => {
      replacement.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: "typed-computer-retry-epoch",
          title: "Body carry race successor",
          artifactId: rig.artifactId,
          artifactKind: undefined,
          includeParent: undefined,
          additionalArtifacts: undefined,
        }),
      );
    });
    await moved;
    const computerHandle = rig.registry.peek(rig.epicId);
    assertTestFixture(computerHandle, "expected the computer handle");
    expect(computerHandle.hostId).toBe("host-b");
    const releaseComputerBody = computerHandle.store
      .getState()
      .acquireArtifactBodyLease(rig.artifactId);
    onTestFinished(releaseComputerBody);
    const computerLane = await rig.spy.waitForBodyLane(
      3,
      rig.artifactId,
      (lane) =>
        lane.authorityEpoch === "typed-computer-retry-epoch" && !lane.closed,
    );
    const computerBodyReady = waitForStoreState(computerHandle, () => {
      const fragment = computerHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      return (
        fragment !== null &&
        artifactParagraphTexts(fragment).join("\u0000") ===
          "published words\u0000typed after deadline"
      );
    });
    const computerSeed = paragraphBodyDoc(
      rig.artifactId,
      "published words",
      973,
    );
    onTestFinished(() => computerSeed.destroy());
    deliverArtifactDoc(
      computerLane,
      "typed-computer-retry-epoch",
      "typed-computer-guid",
      computerSeed,
    );
    const computerWorker = rig.spy.workers.at(3);
    assertTestFixture(computerWorker, "expected the computer worker");
    await waitForWorkerOutcome(computerBodyReady, computerWorker);
    const placed = new Y.Doc();
    onTestFinished(() => placed.destroy());
    Y.applyUpdate(placed, Y.encodeStateAsUpdate(computerSeed));
    for (const update of computerLane.updates) {
      Y.applyUpdate(placed, update.update);
    }
    const placedBody = artifactParagraphTexts(
      placed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
    );
    expect(
      placedBody.filter((text) => text === "typed after deadline"),
    ).toHaveLength(1);
  });
});

describe("EpicSessionController: a clean display held through the swap is released at the first seed", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    poolReplacementDisposition.current = null;
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    setTestEffectiveHost("host-a", true);
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    resetCanvasStore();
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    resetAuth("signed-out", null);
    vi.useRealTimers();
  });

  function epicWrapper(handle: OpenEpicStoreHandle) {
    return ({ children }: { readonly children: ReactNode }) => (
      <EpicSessionContext.Provider value={handle}>
        {children}
      </EpicSessionContext.Provider>
    );
  }

  /** The window's sync pill, as the tile's header reads it. */
  function readSyncPill(handle: OpenEpicStoreHandle) {
    return renderHook(() => useEpicSyncPillState(), {
      wrapper: epicWrapper(handle),
    }).result;
  }

  /** What the tile shows for the body: the held body's fragment while one is
   * held, the handle's own fragment otherwise. */
  function readTile(handle: OpenEpicStoreHandle, artifactId: string) {
    return renderHook(
      () => {
        const held = useHeldEpicArtifactBody(artifactId);
        return {
          heldSource: held?.source,
          fragment: useEpicArtifactFragment(artifactId, held?.source),
        };
      },
      { wrapper: epicWrapper(handle) },
    ).result;
  }

  function liveBodyLane(
    session: CapturedPoolTaskSession,
    artifactId: string,
    epoch: string,
  ): CapturedPoolBodyLane | undefined {
    return session.bodyLanes.find(
      (lane) =>
        lane.artifactId === artifactId &&
        lane.authorityEpoch === epoch &&
        !lane.closed,
    );
  }

  /**
   * A clean mounted computer editor, taken over by the pool, with the pool's
   * lanes open and its status snapshot delivered but not its task snapshot:
   * the swap has not happened.
   */
  async function openCleanTakeoverBeforeSwap(name: string) {
    const epicId = `epic-${name}`;
    const tabId = `tab-${name}`;
    const artifactId = `spec-${name}`;
    const rig = await openCleanMountedComputerBodyRig({
      epicId,
      tabId,
      artifactId,
      sourceEpoch: `${name}-source-epoch`,
      sourceGuid: `${name}-source-guid`,
      sourceClientId: 1101,
      threadId: `${name}-thread`,
    });
    const epoch = `${name}-pool-epoch`;
    setTestEffectiveHost(POOL_HOST_ID, true);
    await waitFor(() => expect(rig.spy.sessions).toHaveLength(2));
    const session = rig.spy.sessions.at(1);
    assertPoolTaskLanes(session, "expected the successor task lanes");
    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(statusLaneSnapshot(epoch), true);
    });
    const worker = rig.spy.workers.at(1);
    assertTestFixture(worker, "expected the successor worker");
    const snapshot = () =>
      session.state.onSnapshot(
        poolStateSnapshotWithArtifact({
          authorityEpoch: epoch,
          title: "Body carry race successor",
          artifactId,
          artifactKind: undefined,
          includeParent: undefined,
          additionalArtifacts: undefined,
        }),
      );
    const servedSeed = (clientId: number): Y.Doc => {
      const doc = paragraphBodyDoc(artifactId, "published words", clientId);
      onTestFinished(() => doc.destroy());
      return doc;
    };
    return {
      rig,
      tabId,
      artifactId,
      epicId,
      epoch,
      session,
      worker,
      snapshot,
      servedSeed,
    };
  }

  /** The held body's source and its carry sources, as the registry reads them. */
  function expectHeldFrom(
    rig: DirtyComputerBodyRig,
    source: OpenEpicStoreHandle,
  ): void {
    const held = rig.registry.heldArtifactBody(rig.epicId, rig.artifactId);
    assertTestFixture(held, "expected the display to be held");
    expect(held.source).toBe(source);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([source]);
  }

  async function expectSyncedAfter(
    handle: OpenEpicStoreHandle,
    rig: DirtyComputerBodyRig,
    session: CapturedPoolTaskSession,
    epoch: string,
  ): Promise<void> {
    act(() => {
      session.status?.onSnapshot(cloudDurableStatusLaneSnapshot(epoch), true);
    });
    const pill = readSyncPill(handle);
    await waitFor(() => expect(pill.current).toBe("synced"));
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).toBeNull();
    expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([]);
    expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
  }

  describe("requirement 2: a successor that never seeds", () => {
    it("holds the old text and reads reconnecting while no seed arrives, then releases and reads synced when one comes", async () => {
      const t = await openCleanTakeoverBeforeSwap("never-seeds");
      const controller = getEpicSessionController();
      const outgoingText = artifactParagraphTexts(t.rig.sourceFragment);
      act(() => t.snapshot());
      const handle = t.rig.registry.peek(t.epicId);
      assertTestFixture(handle, "expected the successor handle");
      expect(handle).not.toBe(t.rig.sourceHandle);
      // Every other leg is green: the cloud and durability status are in.
      act(() => {
        t.session.status.onSnapshot(
          cloudDurableStatusLaneSnapshot(t.epoch),
          true,
        );
      });
      const pill = readSyncPill(handle);
      const tile = readTile(handle, t.artifactId);
      for (let pass = 0; pass < 4; pass += 1)
        await act(async () => {
          await t.worker.flush();
        });

      // No seed has come. The window reads as served by the pool, the pill
      // is not synced, and the tile keeps showing the outgoing body's text.
      expect(
        controller.readTabSnapshot(t.epicId, t.tabId).presentation,
      ).toEqual({
        kind: "ready",
        targetHostId: POOL_HOST_ID,
        originalHostId: "host-a",
      });
      expect(pill.current).toBe("reconnecting");
      expect(pill.current).not.toBe("synced");
      expect(
        handle.store.getState().getArtifactBodyAvailability(t.artifactId),
      ).toBe("unavailable");
      expect(
        handle.store.getState().getArtifactFragment(t.artifactId),
      ).toBeNull();
      expectHeldFrom(t.rig, t.rig.sourceHandle);
      expect(tile.current.heldSource).toBe(t.rig.sourceHandle);
      expect(tile.current.fragment).toBe(t.rig.sourceFragment);
      assertTestFixture(tile.current.fragment, "expected the tile's body");
      expect(artifactParagraphTexts(tile.current.fragment)).toEqual(
        outgoingText,
      );
      expect(outgoingText).toHaveLength(1);

      // The seed comes later: the display is released and reads synced.
      const lane = liveBodyLane(t.session, t.artifactId, t.epoch);
      assertTestFixture(lane, "expected the successor body lane");
      deliverArtifactDoc(lane, t.epoch, "never-seeds-guid", t.servedSeed(1106));
      await act(async () => {
        await t.worker.flush();
      });
      await expectReleasedAtFirstSeed(t.rig);
      await waitFor(() => expect(pill.current).toBe("synced"));
      await waitFor(() => expect(tile.current.heldSource).toBeUndefined());
      expect(tile.current.fragment).toBe(
        handle.store.getState().getArtifactFragment(t.artifactId),
      );
      assertTestFixture(tile.current.fragment, "expected the successor body");
      expect(artifactParagraphTexts(tile.current.fragment)).toEqual([
        "published words",
      ]);
      expect(
        controller.readTabSnapshot(t.epicId, t.tabId).presentation,
      ).toEqual({
        kind: "ready",
        targetHostId: POOL_HOST_ID,
        originalHostId: "host-a",
      });
      expect(t.rig.registry.hasUnsyncedEdits(t.epicId)).toBe(false);
    });
  });

  describe("requirement 1: the order of the swap, the hold and the seed does not matter", () => {
    it("(a) a seed cannot reach the successor before the hold: its body lane exists only from the swap, where the hold is already taken", async () => {
      const t = await openCleanTakeoverBeforeSwap("order-a");
      // Lanes are open and the status snapshot is in, yet no body lane
      // exists: nothing demands the body before the swap installs the handle.
      await act(async () => {
        await t.worker.flush();
      });
      expect(t.session.bodyLanes).toEqual([]);
      let laneAtSwap = false;
      let heldAtSwap = false;
      const unsubscribe = t.rig.registry.subscribe(() => {
        if (t.rig.registry.peek(t.epicId) === t.rig.sourceHandle) return;
        laneAtSwap =
          liveBodyLane(t.session, t.artifactId, t.epoch) !== undefined;
        heldAtSwap =
          t.rig.registry.heldArtifactBody(t.epicId, t.artifactId) !== null;
      });
      onTestFinished(unsubscribe);
      act(() => t.snapshot());
      // In the swap's own notification the lane is there and the hold is
      // taken, so no seed can be delivered ahead of the hold.
      expect(laneAtSwap).toBe(true);
      expect(heldAtSwap).toBe(true);
      expectHeldFrom(t.rig, t.rig.sourceHandle);
    });

    it("(b) a seed delivered in the same tick as the swap releases the display at once", async () => {
      const t = await openCleanTakeoverBeforeSwap("order-b");
      const seed = t.servedSeed(1102);
      let delivered = false;
      const unsubscribe = t.rig.registry.subscribe(() => {
        if (delivered) return;
        if (t.rig.registry.peek(t.epicId) === t.rig.sourceHandle) return;
        const lane = liveBodyLane(t.session, t.artifactId, t.epoch);
        if (lane === undefined) return;
        delivered = true;
        deliverArtifactDoc(lane, t.epoch, "order-b-guid", seed);
      });
      onTestFinished(unsubscribe);
      act(() => t.snapshot());
      expect(delivered).toBe(true);
      await act(async () => {
        await t.worker.flush();
      });
      const handle = t.rig.registry.peek(t.epicId);
      assertTestFixture(handle, "expected the successor handle");
      expect(handle).not.toBe(t.rig.sourceHandle);
      await expectReleasedAtFirstSeed(t.rig);
      await expectSyncedAfter(handle, t.rig, t.session, t.epoch);
      const shown = handle.store.getState().getArtifactFragment(t.artifactId);
      assertTestFixture(shown, "expected the successor body");
      expect(artifactParagraphTexts(shown)).toEqual(["published words"]);
    });

    it("(c) a seed delivered after the swap releases the display at once", async () => {
      const t = await openCleanTakeoverBeforeSwap("order-c");
      act(() => t.snapshot());
      const handle = t.rig.registry.peek(t.epicId);
      assertTestFixture(handle, "expected the successor handle");
      expect(handle).not.toBe(t.rig.sourceHandle);
      expectHeldFrom(t.rig, t.rig.sourceHandle);
      await act(async () => {
        await t.worker.flush();
      });
      // Held, with the seed still to come.
      expectHeldFrom(t.rig, t.rig.sourceHandle);
      const lane = liveBodyLane(t.session, t.artifactId, t.epoch);
      assertTestFixture(lane, "expected the successor body lane");
      deliverArtifactDoc(lane, t.epoch, "order-c-guid", t.servedSeed(1103));
      await act(async () => {
        await t.worker.flush();
      });
      await expectReleasedAtFirstSeed(t.rig);
      await expectSyncedAfter(handle, t.rig, t.session, t.epoch);
    });

    it.each([
      "superseded B takeover request before C fresh seed",
      "C fresh seed before superseded B takeover request",
    ] as const)(
      "keeps the superseded B grant fenced when %s",
      async (arrivalOrder) => {
        const name = `order-stale-${arrivalOrder.startsWith("C") ? "c-first" : "b-first"}`;
        const epicId = `epic-${name}`;
        const tabId = `tab-${name}`;
        const artifactId = `spec-${name}`;
        const sourceEpoch = `${name}-source-epoch`;
        const rig = await openCleanMountedComputerBodyRig({
          epicId,
          tabId,
          artifactId,
          sourceEpoch,
          sourceGuid: `${name}-source-guid`,
          sourceClientId: 1101,
          threadId: `${name}-thread`,
        });
        const bEpoch = `${name}-b-epoch`;
        const bLifecycleGatePromise = gateNextRuntimeWorkerBodyLifecycle(
          rig.spy,
          [
            {
              point: "request",
              kind: "body/takeover-seed",
              artifactId,
              cursor: null,
            },
          ],
          ["body/takeover-seed"],
        );
        setTestEffectiveHost(POOL_HOST_ID, true);
        await waitFor(() => expect(rig.spy.sessions).toHaveLength(2));
        const bSession = rig.spy.sessions.at(1);
        assertPoolTaskLanes(bSession, "expected B's pool task lanes");
        act(() => {
          bSession.status.onConnectionStatus("open", null, null, null);
          bSession.state.onConnectionStatus("open", null, null, null);
          bSession.status.onSnapshot(statusLaneSnapshot(bEpoch), true);
        });
        const bWorker = rig.spy.workers.at(1);
        assertTestFixture(bWorker, "expected B's worker");
        const bSnapshot = () =>
          bSession.state.onSnapshot(
            poolStateSnapshotWithArtifact({
              authorityEpoch: bEpoch,
              title: "Body carry race successor",
              artifactId,
              artifactKind: undefined,
              includeParent: undefined,
              additionalArtifacts: undefined,
            }),
          );
        act(() => bSnapshot());
        await waitFor(() => expect(bSession.bodyLanes).toHaveLength(1));
        const bLane = liveBodyLane(bSession, artifactId, bEpoch);
        assertTestFixture(bLane, "expected B's body lane");
        const bHandle = rig.registry.peek(epicId);
        assertTestFixture(bHandle, "expected B's successor handle");
        const bLifecycleGate = await bLifecycleGatePromise;
        const staleGuid = `${name}-superseded-guid`;
        const staleSeed = paragraphBodyDoc(
          artifactId,
          "superseded words",
          1104,
        );
        onTestFinished(() => staleSeed.destroy());
        act(() => deliverArtifactDoc(bLane, bEpoch, staleGuid, staleSeed));
        const staleTakeover = await bLifecycleGate.waitUntilHeld(0);
        let staleRequestReleased = false;
        const releaseStaleRequest = (): void => {
          if (staleRequestReleased) return;
          staleRequestReleased = true;
          bLifecycleGate.release(0);
        };
        onTestFinished(releaseStaleRequest);
        expect(staleTakeover.kind).toBe("body/takeover-seed");
        expect(staleTakeover.request).toMatchObject({ artifactId });
        expectHeldFrom(rig, rig.sourceHandle);

        const bFreshGuid = `${name}-b-fresh-guid`;
        const bFreshSeed = paragraphBodyDoc(artifactId, "B fresh words", 1105);
        onTestFinished(() => bFreshSeed.destroy());
        act(() => deliverArtifactDoc(bLane, bEpoch, bFreshGuid, bFreshSeed));
        await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
        const cSession = rig.spy.sessions.at(2);
        assertPoolTaskLanes(cSession, "expected C's fresh task lanes");
        const cEpoch = `${name}-c-epoch`;
        act(() => {
          cSession.status.onConnectionStatus("open", null, null, null);
          cSession.state.onConnectionStatus("open", null, null, null);
          cSession.status.onSnapshot(statusLaneSnapshot(cEpoch), true);
          cSession.state.onSnapshot(
            poolStateSnapshotWithArtifact({
              authorityEpoch: cEpoch,
              title: "Body carry race fresh successor",
              artifactId,
              artifactKind: undefined,
              includeParent: undefined,
              additionalArtifacts: undefined,
            }),
          );
        });
        await waitFor(() => {
          const current = rig.registry.peek(epicId);
          expect(current).not.toBeNull();
          expect(current).not.toBe(bHandle);
        });
        const cHandle = rig.registry.peek(epicId);
        assertTestFixture(cHandle, "expected C's current handle");
        expectHeldFrom(rig, rig.sourceHandle);
        const cLease = cHandle.store
          .getState()
          .acquireArtifactBodyLease(artifactId);
        onTestFinished(cLease);
        await waitFor(() => expect(cSession.bodyLanes).toHaveLength(1));
        const cLane = liveBodyLane(cSession, artifactId, cEpoch);
        assertTestFixture(cLane, "expected C's fresh body lane");
        const cWorker = rig.spy.workers.at(2);
        assertTestFixture(cWorker, "expected C's worker");
        const freshGuid = `${name}-c-fresh-guid`;
        const freshSeed = paragraphBodyDoc(artifactId, "fresh words", 1106);
        onTestFinished(() => freshSeed.destroy());

        if (
          arrivalOrder === "superseded B takeover request before C fresh seed"
        ) {
          releaseStaleRequest();
          await act(async () => {
            await bWorker.flush();
          });
          expect(bLane.updates).toHaveLength(0);
          expectHeldFrom(rig, rig.sourceHandle);
          act(() => deliverArtifactDoc(cLane, cEpoch, freshGuid, freshSeed));
        } else {
          act(() => deliverArtifactDoc(cLane, cEpoch, freshGuid, freshSeed));
          await act(async () => {
            await cWorker.flush();
          });
          releaseStaleRequest();
          await act(async () => {
            await bWorker.flush();
          });
          const shownAfterStaleReply = cHandle.store
            .getState()
            .getArtifactFragment(artifactId);
          assertTestFixture(
            shownAfterStaleReply,
            "expected C's fresh body after the stale B takeover request",
          );
          expect(artifactParagraphTexts(shownAfterStaleReply)).toEqual([
            "fresh words",
          ]);
        }
        await act(async () => {
          await cWorker.flush();
        });
        await expectReleasedAtFirstSeed(rig);
        await waitFor(() => {
          expect(
            cHandle.store.getState().artifactRooms.docGuidByArtifactId?.[
              artifactId
            ],
          ).toBe(freshGuid);
        });
        const shown = cHandle.store.getState().getArtifactFragment(artifactId);
        assertTestFixture(shown, "expected C's shown body");
        expect(artifactParagraphTexts(shown)).toEqual(["fresh words"]);
        expect(bLane.updates).toHaveLength(0);
        expect(cLane.updates).toHaveLength(0);
        expect(rig.sourceLane.updates).toHaveLength(0);
        await expectSyncedAfter(cHandle, rig, cSession, cEpoch);
      },
    );
  });

  describe("requirement 3: a keystroke in the swap frame, in every order of keystroke, rebind and seed", () => {
    /** A clean pool editor, mounted, with its body seeded: the starting
     * point of the pool-return moments. */
    async function openMountedPoolEditor(
      slug: string,
    ): Promise<MountedPoolEditor> {
      const rig = await openDirtyComputerBodyRig({
        epicId: `epic-swap-word-${slug}`,
        tabId: `tab-swap-word-${slug}`,
        artifactId: `spec-swap-word-${slug}`,
        sourceEpoch: `swap-word-${slug}-source-epoch`,
        sourceGuid: `swap-word-${slug}-source-guid`,
        sourceClientId: 1200,
        sourceEdit: null,
      });
      const pool = await openPoolCarrySuccessor(rig, `swap-word-${slug}-pool`);
      const poolSeed = paragraphBodyDoc(
        rig.artifactId,
        "published words",
        1201,
      );
      onTestFinished(() => poolSeed.destroy());
      deliverArtifactDoc(
        pool.firstLane,
        `swap-word-${slug}-pool`,
        `swap-word-${slug}-pool-guid`,
        poolSeed,
      );
      await pool.worker.flush();
      await waitFor(() =>
        expect(
          pool.handle.store
            .getState()
            .getArtifactBodyAvailability(rig.artifactId),
        ).toBe("ready"),
      );
      const poolFragment = pool.handle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(poolFragment, "expected the pool body");
      const stopPoolMount = pool.handle.observeMountedBody?.(
        rig.artifactId,
        "spec",
      );
      assertTestFixture(stopPoolMount, "expected the mounted pool body");
      onTestFinished(stopPoolMount);
      return { rig, pool, poolFragment, stopPoolMount };
    }

    interface MountedPoolEditor {
      readonly rig: DirtyComputerBodyRig;
      readonly pool: PoolCarrySuccessorRig;
      readonly poolFragment: Y.XmlFragment;
      readonly stopPoolMount: () => void;
    }

    /**
     * The return to the computer: its candidate session opens and its task
     * snapshot swaps the handle in. `inSwapFrame` runs inside the registry's
     * notification of the swap; `afterSnapshot` runs synchronously after the
     * snapshot delivery, before anything has awaited.
     */
    async function swapToComputer(
      editor: MountedPoolEditor,
      slug: string,
      hooks: {
        readonly inSwapFrame?: () => void;
        readonly afterSnapshot?: () => void;
      },
    ): Promise<Returned> {
      const { rig, pool } = editor;
      const computerEpoch = `swap-word-${slug}-computer`;
      setTestEffectiveHost("host-b", true);
      await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
      const candidate = rig.spy.sessions.at(2);
      assertPoolTaskLanes(candidate, "expected the returning candidate");
      act(() => {
        candidate.status.onConnectionStatus("open", null, null, null);
        candidate.state.onConnectionStatus("open", null, null, null);
        candidate.status.onSnapshot(statusLaneSnapshot(computerEpoch), true);
      });
      let inFrame = false;
      const unsubscribe = rig.registry.subscribe(() => {
        if (inFrame || hooks.inSwapFrame === undefined) return;
        const current = rig.registry.peek(rig.epicId);
        if (current === null || current === pool.handle) return;
        inFrame = true;
        hooks.inSwapFrame();
      });
      onTestFinished(unsubscribe);
      act(() => {
        candidate.state.onSnapshot(
          poolStateSnapshotWithArtifact({
            authorityEpoch: computerEpoch,
            title: "Body carry race successor",
            artifactId: rig.artifactId,
            artifactKind: undefined,
            includeParent: undefined,
            additionalArtifacts: undefined,
          }),
        );
      });
      hooks.afterSnapshot?.();
      if (hooks.inSwapFrame !== undefined) expect(inFrame).toBe(true);
      const computerHandle = rig.registry.peek(rig.epicId);
      assertTestFixture(computerHandle, "expected the computer handle");
      expect(computerHandle).not.toBe(pool.handle);
      const computerWorker = rig.spy.workers.at(2);
      assertTestFixture(computerWorker, "expected the computer worker");
      const computerLane = liveBodyLane(
        candidate,
        rig.artifactId,
        computerEpoch,
      );
      assertTestFixture(computerLane, "expected the computer body lane");
      const computerSeed = paragraphBodyDoc(
        rig.artifactId,
        "published words",
        1202,
      );
      onTestFinished(() => computerSeed.destroy());
      return {
        candidate,
        computerEpoch,
        computerHandle,
        computerWorker,
        computerLane,
        computerSeed,
        computerGuid: `swap-word-${slug}-computer-guid`,
      };
    }

    interface Returned {
      readonly candidate: ReadyPoolTaskSession;
      readonly computerEpoch: string;
      readonly computerHandle: OpenEpicStoreHandle;
      readonly computerWorker: InProcessEpicRuntimeWorker;
      readonly computerLane: CapturedPoolBodyLane;
      readonly computerSeed: Y.Doc;
      readonly computerGuid: string;
    }

    async function serveComputerSeed(returned: Returned): Promise<void> {
      deliverArtifactDoc(
        returned.computerLane,
        returned.computerEpoch,
        returned.computerGuid,
        returned.computerSeed,
      );
      await act(async () => {
        await returned.computerWorker.flush();
      });
    }

    /**
     * The word is in the computer's body exactly once, in its placed
     * updates exactly once, nothing is held, and, once the host
     * acknowledges what it was given, the pill reads synced.
     */
    async function expectWordOnceThenSynced(
      editor: MountedPoolEditor,
      returned: Returned,
      word: string,
    ): Promise<void> {
      const { rig, pool } = editor;
      await act(async () => {
        await Promise.all([
          pool.worker.flush(),
          returned.computerWorker.flush(),
        ]);
      });
      await waitFor(() => {
        const fragment = returned.computerHandle.store
          .getState()
          .getArtifactFragment(rig.artifactId);
        assertTestFixture(fragment, "expected the computer body");
        expect(artifactParagraphTexts(fragment)).toEqual([
          "published words",
          word,
        ]);
      });
      const placed = new Y.Doc();
      onTestFinished(() => placed.destroy());
      Y.applyUpdate(placed, Y.encodeStateAsUpdate(returned.computerSeed));
      for (const update of returned.computerLane.updates)
        Y.applyUpdate(placed, update.update);
      const placedBody = artifactParagraphTexts(
        placed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      );
      expect(placedBody.filter((text) => text === word)).toHaveLength(1);
      expect(placedBody).toContain("published words");
      await act(async () => {
        deliverArtifactDocAck(
          returned.computerLane,
          returned.computerEpoch,
          returned.computerGuid,
          encodeDocStateVectorBase64(placed),
        );
        await returned.computerWorker.flush();
      });
      await waitFor(() => {
        expect(
          rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
        ).toBeNull();
        expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([]);
        expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      });
      await expectSyncedAfter(
        returned.computerHandle,
        rig,
        returned.candidate,
        returned.computerEpoch,
      );
      const finalFragment = returned.computerHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(finalFragment, "expected the computer body");
      expect(
        artifactParagraphTexts(finalFragment).filter((text) => text === word),
      ).toHaveLength(1);
    }

    it("(i) a word typed inside the registry notification of the swap, then the seed: the display owes work, and the word is placed once", async () => {
      const slug = "i";
      const word = "typed in the swap frame";
      const editor = await openMountedPoolEditor(slug);
      const { rig, pool, poolFragment } = editor;
      let owedAfterKeystroke: boolean | undefined;
      const returned = await swapToComputer(editor, slug, {
        inSwapFrame: () => {
          appendArtifactParagraph(poolFragment, word);
          owedAfterKeystroke = pool.handle.mountedBodyOwesWork?.(
            rig.artifactId,
          );
        },
      });
      expect(owedAfterKeystroke).toBe(true);
      expectHeldFrom(rig, pool.handle);
      await serveComputerSeed(returned);
      // The seed is not adopted without the word.
      const fragment = returned.computerHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(fragment, "expected the computer body");
      await waitFor(() =>
        expect(artifactParagraphTexts(fragment)).toContain(word),
      );
      await expectWordOnceThenSynced(editor, returned, word);
    });

    it("(ii) a word typed synchronously after the snapshot, then the seed: the display owes work, and the word is placed once", async () => {
      const slug = "ii";
      const word = "typed right after the snapshot";
      const editor = await openMountedPoolEditor(slug);
      const { rig, pool, poolFragment } = editor;
      let owedAfterKeystroke: boolean | undefined;
      const returned = await swapToComputer(editor, slug, {
        afterSnapshot: () => {
          appendArtifactParagraph(poolFragment, word);
          owedAfterKeystroke = pool.handle.mountedBodyOwesWork?.(
            rig.artifactId,
          );
        },
      });
      expect(owedAfterKeystroke).toBe(true);
      expectHeldFrom(rig, pool.handle);
      await serveComputerSeed(returned);
      const fragment = returned.computerHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(fragment, "expected the computer body");
      await waitFor(() =>
        expect(artifactParagraphTexts(fragment)).toContain(word),
      );
      await expectWordOnceThenSynced(editor, returned, word);
    });

    it.each([
      { order: "with the editor registered from before the swap", early: true },
      {
        order: "with the editor registered after discovery had its chance",
        early: false,
      },
    ])(
      "(iii) a delayed seed, then a word typed in the outgoing editor before it rebinds is carried once, $order",
      async ({ early }) => {
        const slug = early ? "iii-early" : "iii-late";
        const word = "typed before the rebind";
        const editor = await openMountedPoolEditor(slug);
        const { rig, pool, poolFragment } = editor;
        // The tile registers its editor as the body's writer and makes it
        // non-editable while suspended (`collab-tile-body.tsx`,
        // `registerBodyWriter` -> `editor.setEditable(!suspended)`).
        const suspensions: boolean[] = [];
        const registerWriter = () => {
          const stop = pool.handle.registerBodyWriter?.(
            rig.artifactId,
            (suspended) => suspensions.push(suspended),
          );
          assertTestFixture(stop, "expected the pool body writer");
          return stop;
        };
        let stopWriter = early ? registerWriter() : null;
        const returned = await swapToComputer(editor, slug, {});
        expectHeldFrom(rig, pool.handle);
        // The seed is late: the swap's carry discovery has every chance to
        // finish first.
        await act(async () => {
          await Promise.all([
            pool.worker.flush(),
            returned.computerWorker.flush(),
          ]);
        });
        stopWriter ??= registerWriter();
        await serveComputerSeed(returned);
        await waitFor(() =>
          expect(
            rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
          ).toBeNull(),
        );
        // A full retirement scan opportunity after the release: the outgoing
        // handle stays the carry source while its editor is registered.
        await act(async () => {
          await Promise.all([
            pool.worker.flush(),
            returned.computerWorker.flush(),
          ]);
        });
        expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([
          pool.handle,
        ]);
        // The editor still bound to the outgoing body is typeable: nothing
        // sealed it.
        expect(suspensions).not.toContain(true);
        appendArtifactParagraph(poolFragment, word);
        await pool.worker.flush();
        // The rebind: the editor leaves the outgoing body.
        stopWriter();
        await pool.worker.flush();
        await expectWordOnceThenSynced(editor, returned, word);
      },
    );

    it("(iv) a word typed after the rebind goes to the computer body directly", async () => {
      const slug = "iv";
      const word = "typed after the rebind";
      const editor = await openMountedPoolEditor(slug);
      const { rig, pool } = editor;
      const returned = await swapToComputer(editor, slug, {});
      expectHeldFrom(rig, pool.handle);
      await serveComputerSeed(returned);
      await expectReleasedAtFirstSeed(rig);
      const stopComputerMount = returned.computerHandle.observeMountedBody?.(
        rig.artifactId,
        "spec",
      );
      assertTestFixture(stopComputerMount, "expected the computer mount");
      onTestFinished(stopComputerMount);
      const computerFragment = returned.computerHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(computerFragment, "expected the computer body");
      appendArtifactParagraph(computerFragment, word);
      await expectWordOnceThenSynced(editor, returned, word);
    });
  });
});

// Design C, sentence 2: a word the outgoing server acknowledged in the
// revision at position p is settled for a successor seed at or past p. The
// rule is one more proof beside the receipt and structure proofs, local to
// the seed being qualified.
describe("EpicSessionController: an acknowledged word settled by its chain position", () => {
  const PUBLISHED = "published words";
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    poolReplacementDisposition.current = null;
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    setTestEffectiveHost("host-a", true);
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    poolReplacementDisposition.current = null;
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    resetCanvasStore();
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    resetAuth("signed-out", null);
    vi.useRealTimers();
  });

  /** The vector of the source's copy after it took the window's updates. */
  function sourceCopy(rig: DirtyComputerBodyRig, clientId: number): Y.Doc {
    const copy = paragraphBodyDoc(rig.artifactId, PUBLISHED, clientId);
    onTestFinished(() => copy.destroy());
    return copy;
  }

  /** Types `words` after the rig's first, and acknowledges each at its position. */
  async function acknowledgeWords(
    rig: DirtyComputerBodyRig,
    name: string,
    clientId: number,
    acknowledgements: readonly {
      readonly word: string | null;
      readonly publishedSeq: number | undefined;
    }[],
  ): Promise<Y.Doc> {
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the computer's worker");
    const fragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(fragment, "expected the shown body");
    for (const { word } of acknowledgements) {
      if (word === null) continue;
      appendArtifactParagraph(fragment, word);
      await act(async () => {
        await sourceWorker.flush();
      });
    }
    const copy = sourceCopy(rig, clientId);
    for (const [index, { publishedSeq }] of acknowledgements.entries()) {
      await waitFor(() =>
        expect(rig.sourceLane.updates.length).toBeGreaterThan(index),
      );
      const write = rig.sourceLane.updates[index];
      assertTestFixture(write, "expected the window's write");
      Y.applyUpdate(copy, write.update);
      await act(async () => {
        deliverPositionedDocAck(rig.sourceLane, `${name}-computer-epoch`, {
          docGuid: `${name}-computer-guid`,
          coverageStateVectorBase64: encodeDocStateVectorBase64(copy),
          publishedSeq,
        });
        await sourceWorker.flush();
      });
    }
    await waitFor(() =>
      expect(rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(
        0,
      ),
    );
    return copy;
  }

  /**
   * The window's source, unmounted at the swap: no display is held, and the
   * acknowledged archive alone keeps the source as a carry source, so the
   * successor's seed is qualified on the archive proof alone.
   */
  function openRig(name: string, clientId: number) {
    return openDirtyComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-computer-epoch`,
      sourceGuid: `${name}-computer-guid`,
      sourceClientId: clientId,
      sourceEdit: "tk1",
      mountedSourceHold: false,
    });
  }

  function archivedPositions(rig: DirtyComputerBodyRig) {
    return (
      rig.sourceHandle.readAcknowledgedBodyCarry?.(rig.artifactId) ?? []
    ).map((entry) => entry.publishedSeq);
  }

  async function flushSuccessor(successor: PoolCarrySuccessorRig) {
    for (let pass = 0; pass < 6; pass += 1)
      await act(async () => {
        await successor.worker.flush();
      });
  }

  /** Takes over onto a pool whose seed holds `words` at `publishedSeq`. */
  async function takeOver(
    rig: DirtyComputerBodyRig,
    name: string,
    {
      clientId,
      words,
      publishedSeq,
      afterDeliver,
      readOnly,
    }: {
      readonly clientId: number;
      readonly words:
        | readonly string[]
        | { readonly appendToSource: readonly string[] };
      readonly publishedSeq: number | undefined;
      readonly readOnly?: true;
      /** Runs synchronously after the seed is delivered, before any flush. */
      readonly afterDeliver?: () => void;
    },
  ) {
    const epoch = `${name}-pool-epoch`;
    const guid = `${name}-pool-guid`;
    rig.releaseSourceBody?.();
    const pool = await openPoolCarrySuccessor(rig, epoch);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    let seed: Y.Doc;
    if ("appendToSource" in words) {
      const source = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId)?.doc;
      assertTestFixture(source, "expected the acknowledged source document");
      seed = new Y.Doc();
      seed.clientID = clientId;
      Y.applyUpdate(seed, Y.encodeStateAsUpdate(source));
      for (const word of words.appendToSource)
        appendArtifactParagraph(
          seed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
          word,
        );
    } else {
      seed = paragraphBodyDoc(rig.artifactId, [PUBLISHED, ...words], clientId);
    }
    onTestFinished(() => seed.destroy());
    await act(async () => {
      deliverPositionedDoc(pool.firstLane, epoch, {
        docGuid: guid,
        doc: seed,
        publishedSeq,
        ...(readOnly === undefined ? {} : { readOnly }),
      });
      afterDeliver?.();
      await pool.worker.flush();
    });
    await flushSuccessor(pool);
    return { pool, epoch, guid, seed };
  }

  /** The acknowledged word settled: nothing kept, nothing sent, synced. */
  async function expectSettled(
    rig: DirtyComputerBodyRig,
    successor: PoolCarrySuccessorRig,
    guid: string,
  ): Promise<void> {
    await expectCarrySettled(rig);
    expect(
      successor.firstLane.updates.filter((update) => update.docGuid === guid),
    ).toHaveLength(0);
  }

  describe("coalescing", () => {
    it.each([
      {
        label: "a positioned then an unpositioned acknowledgement",
        first: 5,
        second: undefined,
      },
      {
        label: "an unpositioned then a positioned acknowledgement",
        first: undefined,
        second: 8,
      },
      {
        label: "two positioned acknowledgements",
        first: 8,
        second: 5,
      },
    ])("keeps two source entries for $label", async ({ first, second }) => {
      const name = `positioned-coalesce-${String(first)}-${String(second)}`;
      const rig = await openRig(name, 1111);
      await acknowledgeWords(rig, name, 1111, [
        { word: null, publishedSeq: first },
        { word: "tk2", publishedSeq: second },
      ]);
      expect(archivedPositions(rig)).toEqual([first ?? null, second ?? null]);
    });
  });

  // The word was typed on the first attachment and is acknowledged on the
  // next one. (A different document cannot reach the named bodies with the
  // same attachment: the tier drops an acknowledgement naming a superseded
  // document before it covers anything.)
  it("ignores an acknowledgement's position when the coverage's attachment differs from the edit's", async () => {
    const name = "positioned-other-attachment";
    const rig = await openRig(name, 1121);
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the computer's worker");
    const sourceSession = rig.spy.sessions[0];
    assertTestFixture(sourceSession, "expected source body lanes");
    const epoch = `${name}-computer-epoch`;
    const guid = `${name}-computer-guid`;
    reportBodyMoved(rig.sourceLane, epoch);
    await waitFor(() => expect(sourceSession.bodyLanes).toHaveLength(2));
    const renewed = sourceSession.bodyLanes[1];
    assertTestFixture(renewed, "expected the reattached lane");
    const copy = sourceCopy(rig, 1121);
    await act(async () => {
      deliverPositionedDoc(renewed, epoch, {
        docGuid: guid,
        doc: copy,
        publishedSeq: 4,
      });
      await sourceWorker.flush();
    });
    await waitFor(() => expect(renewed.updates.length).toBeGreaterThan(0));
    for (const write of renewed.updates) Y.applyUpdate(copy, write.update);
    await act(async () => {
      deliverPositionedDocAck(renewed, epoch, {
        docGuid: guid,
        coverageStateVectorBase64: encodeDocStateVectorBase64(copy),
        publishedSeq: 5,
      });
      await sourceWorker.flush();
    });
    await waitFor(() =>
      expect(rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(
        0,
      ),
    );
    expect(archivedPositions(rig)).toEqual([null]);
  });

  // The verdict a seed earns is for the archive it was proved against. An
  // acknowledgement landing after the capture moves the archive's revision,
  // and the capture then no longer owns the placement (`ownsPlacement` reads
  // `capture.isCurrent()`, which reads each origin's pin).
  it("voids a carry capture when an acknowledgement lands after it", async () => {
    const name = "positioned-late-ack";
    const rig = await openRig(name, 1211);
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the computer's worker");
    const pin = rig.sourceHandle.pinBodyCarry?.(new AbortController().signal, {
      artifactId: rig.artifactId,
    });
    assertTestFixture(pin, "expected the source's carry pin");
    const captured = await pin.manifest;
    expect(captured.bodies.some((body) => body.acknowledged === true)).toBe(
      false,
    );
    expect(pin.isCurrent()).toBe(true);
    const write = rig.sourceLane.updates.at(0);
    assertTestFixture(write, "expected the window's write");
    const copy = sourceCopy(rig, 1211);
    Y.applyUpdate(copy, write.update);
    await act(async () => {
      deliverPositionedDocAck(rig.sourceLane, `${name}-computer-epoch`, {
        docGuid: `${name}-computer-guid`,
        coverageStateVectorBase64: encodeDocStateVectorBase64(copy),
        publishedSeq: 5,
      });
      await sourceWorker.flush();
    });
    expect(archivedPositions(rig)).toEqual([5]);
    expect(pin.isCurrent()).toBe(false);
  });

  // Each confirmed write remains an independently identified archive entry;
  // replaying their ordered inputs reconstructs the complete acknowledged body.
  describe("reading the acknowledged archive again after more edits", () => {
    /** Reconstruct the archive from every independently owned acknowledged cut. */
    function archivedTexts(rig: DirtyComputerBodyRig): string[] {
      const entries =
        rig.sourceHandle.readAcknowledgedBodyCarry?.(rig.artifactId) ?? [];
      assertTestFixture(entries[0], "expected the first archive entry");
      expect(new Set(entries.map((entry) => entry.cutId)).size).toBe(
        entries.length,
      );
      expect(
        entries.map((entry) => entry.source.includedLocalSequence),
      ).toEqual(entries.map((_, index) => index + 1));
      const doc = new Y.Doc();
      onTestFinished(() => doc.destroy());
      const first = entries[0];
      assertTestFixture(first, "expected the first archive basis");
      Y.applyUpdate(doc, first.source.baseUpdate);
      for (const entry of entries) Y.applyUpdate(doc, entry.source.localUpdate);
      return artifactParagraphTexts(
        doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      );
    }

    function removeParagraphNamed(fragment: Y.XmlFragment, text: string) {
      const index = artifactParagraphTexts(fragment).indexOf(text);
      expect(index).toBeGreaterThanOrEqual(0);
      fragment.delete(index, 1);
    }

    it("reconstructs every independently acknowledged edit across groups of 32 and later deletion", async () => {
      const name = "positioned-reread";
      const rig = await openRig(name, 1181);
      const shownWorker = rig.spy.workers.at(0);
      assertTestFixture(shownWorker, "expected the computer's worker");
      const worker = shownWorker;
      const shownBody = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(shownBody, "expected the shown body");
      const windowBody = shownBody;
      const host = sourceCopy(rig, 1181);
      let acknowledged = 0;
      let position = 5;

      /** The host takes the window's next write and confirms it. */
      async function confirmNextWrite(): Promise<void> {
        await waitFor(() =>
          expect(rig.sourceLane.updates.length).toBeGreaterThan(acknowledged),
        );
        const write = rig.sourceLane.updates[acknowledged];
        assertTestFixture(write, "expected the window's write");
        acknowledged += 1;
        Y.applyUpdate(host, write.update);
        position += 1;
        await act(async () => {
          deliverPositionedDocAck(rig.sourceLane, `${name}-computer-epoch`, {
            docGuid: `${name}-computer-guid`,
            coverageStateVectorBase64: encodeDocStateVectorBase64(host),
            publishedSeq: position,
          });
          await worker.flush();
        });
      }
      /** Makes each edit in turn: one write for each, confirmed on its own. */
      async function confirm(
        edits: readonly ((fragment: Y.XmlFragment) => void)[],
      ): Promise<void> {
        for (const edit of edits) {
          edit(windowBody);
          await act(async () => {
            await worker.flush();
          });
          await confirmNextWrite();
        }
        await waitFor(() =>
          expect(
            rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId),
          ).toHaveLength(0),
        );
      }
      const add = (word: string) => (body: Y.XmlFragment) =>
        appendArtifactParagraph(body, word);

      // The window's first write is the rig's own word.
      await confirmNextWrite();
      // Several edits in a row, each with its own acknowledged entry.
      await confirm(["w1", "w2", "w3", "w4"].map(add));
      expect(archivedTexts(rig)).toEqual([
        PUBLISHED,
        "tk1",
        "w1",
        "w2",
        "w3",
        "w4",
      ]);

      // More independently acknowledged edits, then delete a previously read word.
      await confirm([
        add("x1"),
        (body) => removeParagraphNamed(body, "w2"),
        add("x2"),
      ]);
      expect(archivedTexts(rig)).toEqual([
        PUBLISHED,
        "tk1",
        "w1",
        "w3",
        "w4",
        "x1",
        "x2",
      ]);

      // More than 32 edits before a read, so a second group of updates.
      const many = Array.from({ length: 40 }, (_, at) => `y${String(at)}`);
      await confirm(many.map(add));
      expect(archivedTexts(rig)).toEqual([
        PUBLISHED,
        "tk1",
        "w1",
        "w3",
        "w4",
        "x1",
        "x2",
        ...many,
      ]);

      // A word confirmed in the last group and deleted, then a fourth read.
      await confirm([(body) => removeParagraphNamed(body, "y3"), add("z1")]);
      expect(archivedTexts(rig)).toEqual([
        PUBLISHED,
        "tk1",
        "w1",
        "w3",
        "w4",
        "x1",
        "x2",
        ...many.filter((word) => word !== "y3"),
        "z1",
      ]);
      expect(
        (
          rig.sourceHandle.readAcknowledgedBodyCarry?.(rig.artifactId) ?? []
        ).map((entry) => entry.publishedSeq),
      ).toEqual(Array.from({ length: position - 5 }, (_, index) => index + 6));
    });
  });

  function applySuccessorWrites(
    pool: PoolCarrySuccessorRig,
    guid: string,
    authority: Y.Doc,
  ) {
    const writes = pool.firstLane.updates.filter(
      (update) => update.docGuid === guid,
    );
    for (const write of writes) Y.applyUpdate(authority, write.update);
    return writes;
  }

  function expectSuccessorBody(
    rig: DirtyComputerBodyRig,
    pool: PoolCarrySuccessorRig,
    words: readonly string[],
  ) {
    const body = pool.handle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(body, "expected the successor's shown body");
    expect(artifactParagraphTexts(body)).toEqual(words);
  }

  async function acknowledgeSuccessor(
    pool: PoolCarrySuccessorRig,
    guid: string,
    authority: Y.Doc,
    publishedSeq: number | undefined,
  ) {
    await act(async () => {
      deliverPositionedDocAck(pool.firstLane, pool.firstLane.authorityEpoch, {
        docGuid: guid,
        coverageStateVectorBase64: encodeDocStateVectorBase64(authority),
        publishedSeq,
      });
      await pool.worker.flush();
    });
  }

  async function expectCarrySettled(rig: DirtyComputerBodyRig) {
    await waitFor(() => {
      expect(rig.registry.bodyCarrySources(rig.epicId)).not.toContain(
        rig.sourceHandle,
      );
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(0);
    });
  }

  describe("settlement", () => {
    it.each([
      { label: "at", seedSeq: 5 },
      { label: "past", seedSeq: 9 },
    ])(
      "settles a word acknowledged at 5 on a seed $label it that holds another writer's later word, with no reload",
      async ({ seedSeq }) => {
        const name = `positioned-settles-${String(seedSeq)}`;
        const rig = await openRig(name, 1131);
        await acknowledgeWords(rig, name, 1131, [
          { word: null, publishedSeq: 5 },
        ]);
        expect(archivedPositions(rig)).toEqual([5]);
        const { pool, guid } = await takeOver(rig, name, {
          clientId: 1132,
          words: ["tk1", "other window"],
          publishedSeq: seedSeq,
        });
        await expectSettled(rig, pool, guid);
        const shown = pool.handle.store
          .getState()
          .getArtifactFragment(rig.artifactId);
        assertTestFixture(shown, "expected the successor's body");
        expect(artifactParagraphTexts(shown)).toEqual([
          PUBLISHED,
          "tk1",
          "other window",
        ]);
      },
    );

    it("places the word missing from the seed at 4 and settles it on the covering ACK", async () => {
      const name = "positioned-behind";
      const rig = await openRig(name, 1141);
      await acknowledgeWords(rig, name, 1141, [
        { word: null, publishedSeq: 5 },
      ]);
      expect(archivedPositions(rig)).toEqual([5]);
      const {
        pool,
        guid,
        seed: poolSeed,
      } = await takeOver(rig, name, {
        clientId: 1142,
        words: ["other window"],
        publishedSeq: 4,
      });
      const writes = applySuccessorWrites(pool, guid, poolSeed);
      expect(writes).toHaveLength(1);
      expect(
        artifactParagraphTexts(
          poolSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "other window", "tk1"]);
      expectSuccessorBody(rig, pool, [PUBLISHED, "other window", "tk1"]);
      expect(archivedPositions(rig)).toEqual([5]);
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);

      // A write at the successor is safe, but the seed at 4 cannot retire
      // the source ACK at 5. Only the successor's current ACK can do that.
      await acknowledgeSuccessor(pool, guid, poolSeed, 5);
      await expectCarrySettled(rig);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
      expect(
        artifactParagraphTexts(
          poolSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "other window", "tk1"]);
    });

    it("retains the word at 8 until its placement on the seed at 5 is acknowledged", async () => {
      const name = "positioned-lower-of-two";
      const rig = await openRig(name, 1151);
      await acknowledgeWords(rig, name, 1151, [
        { word: null, publishedSeq: 5 },
        { word: "tk2", publishedSeq: 8 },
      ]);
      expect(archivedPositions(rig)).toEqual([5, 8]);
      const {
        pool,
        guid,
        seed: poolSeed,
      } = await takeOver(rig, name, {
        clientId: 1152,
        words: ["tk1", "other window"],
        publishedSeq: 5,
      });
      // An ACK at 6 whose state vector is still the seed cannot prove the
      // archived second word, even though its position advanced.
      await acknowledgeSuccessor(pool, guid, poolSeed, 6);
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);

      const writes = applySuccessorWrites(pool, guid, poolSeed);
      expect(writes).toHaveLength(1);
      expect(
        artifactParagraphTexts(
          poolSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "tk1", "other window", "tk2"]);
      expectSuccessorBody(rig, pool, [PUBLISHED, "tk1", "other window", "tk2"]);

      // The current ACK at 8 includes the placement bytes and retires the
      // remaining word without replaying a duplicate update.
      await acknowledgeSuccessor(pool, guid, poolSeed, 8);
      await expectCarrySettled(rig);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
    });

    it("writes nothing on an independent writable seed without positions that records the word", async () => {
      const name = "positioned-none";
      const rig = await openRig(name, 1161);
      const confirmed = await acknowledgeWords(rig, name, 1161, [
        { word: null, publishedSeq: undefined },
      ]);
      rig.spy.sessionRecords.set(
        `${name}-computer-guid`,
        Y.snapshot(confirmed),
      );
      expect(archivedPositions(rig)).toEqual([null]);
      const {
        pool,
        guid,
        seed: poolSeed,
      } = await takeOver(rig, name, {
        clientId: 1162,
        words: ["tk1", "other window"],
        publishedSeq: undefined,
      });
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(0);
      expect(
        artifactParagraphTexts(
          poolSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "tk1", "other window"]);
      expectSuccessorBody(rig, pool, [PUBLISHED, "tk1", "other window"]);
      await expectCarrySettled(rig);
    });

    it("places an unpositioned ACK exactly once when an independent seed lacks its content", async () => {
      const name = "positioned-none-missing";
      const rig = await openRig(name, 1163);
      await acknowledgeWords(rig, name, 1163, [
        { word: null, publishedSeq: undefined },
      ]);
      const { pool, guid, seed } = await takeOver(rig, name, {
        clientId: 1164,
        words: ["other window"],
        publishedSeq: undefined,
      });
      const writes = applySuccessorWrites(pool, guid, seed);
      expect(writes).toHaveLength(1);
      expect(
        artifactParagraphTexts(
          seed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "other window", "tk1"]);
      expectSuccessorBody(rig, pool, [PUBLISHED, "other window", "tk1"]);
      expect(archivedPositions(rig)).toEqual([null]);
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
      await acknowledgeSuccessor(pool, guid, seed, undefined);
      await expectCarrySettled(rig);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
    });

    it("writes nothing for an unpositioned acknowledgement on a positioned seed that records the word", async () => {
      const name = "positioned-seed-only";
      const rig = await openRig(name, 1171);
      const confirmed = await acknowledgeWords(rig, name, 1171, [
        { word: null, publishedSeq: undefined },
      ]);
      rig.spy.sessionRecords.set(
        `${name}-computer-guid`,
        Y.snapshot(confirmed),
      );
      expect(archivedPositions(rig)).toEqual([null]);
      const {
        pool,
        guid,
        seed: poolSeed,
      } = await takeOver(rig, name, {
        clientId: 1172,
        words: ["tk1", "other window"],
        publishedSeq: 99,
      });
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(0);
      expect(
        artifactParagraphTexts(
          poolSeed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "tk1", "other window"]);
      expectSuccessorBody(rig, pool, [PUBLISHED, "tk1", "other window"]);
      await expectCarrySettled(rig);
    });

    it("uses a positioned seed only after it receives an unpositioned ACK's bytes", async () => {
      const name = "positioned-seed-only-missing";
      const rig = await openRig(name, 1173);
      await acknowledgeWords(rig, name, 1173, [
        { word: null, publishedSeq: undefined },
      ]);
      const { pool, guid, seed } = await takeOver(rig, name, {
        clientId: 1174,
        words: ["other window"],
        publishedSeq: 99,
      });
      const writes = applySuccessorWrites(pool, guid, seed);
      expect(writes).toHaveLength(1);
      expect(
        artifactParagraphTexts(
          seed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "other window", "tk1"]);
      expectSuccessorBody(rig, pool, [PUBLISHED, "other window", "tk1"]);
      expect(archivedPositions(rig)).toEqual([null]);
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
      // Position 99 without the source bytes is insufficient; a current ACK
      // covering the placed Yjs state is sufficient.
      await acknowledgeSuccessor(pool, guid, seed, 100);
      await expectCarrySettled(rig);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
    });
  });

  describe("a refresh's position", () => {
    async function behindTakeover(name: string, clientId: number) {
      const rig = await openRig(name, clientId);
      await acknowledgeWords(rig, name, clientId, [
        { word: null, publishedSeq: 5 },
      ]);
      const served = await takeOver(rig, name, {
        clientId: clientId + 1,
        words: ["other window"],
        publishedSeq: 4,
      });
      return { rig, ...served };
    }

    function refreshedPosition(
      rig: DirtyComputerBodyRig,
      pool: PoolCarrySuccessorRig,
    ) {
      return pool.handle.store.getState().artifactRooms
        .bodyPublishedSeqByArtifactId?.[rig.artifactId];
    }

    it("keeps the placement owed through an empty refresh until its covering ACK", async () => {
      const { rig, pool, epoch, guid, seed } = await behindTakeover(
        "positioned-empty-refresh",
        1181,
      );
      const writes = applySuccessorWrites(pool, guid, seed);
      expect(writes).toHaveLength(1);
      expect(
        artifactParagraphTexts(
          seed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "other window", "tk1"]);
      expectSuccessorBody(rig, pool, [PUBLISHED, "other window", "tk1"]);
      expect(archivedPositions(rig)).toEqual([5]);
      expect(refreshedPosition(rig, pool)).toBe(4);
      const emptyRefresh = new Y.Doc();
      onTestFinished(() => emptyRefresh.destroy());
      await act(async () => {
        deliverPositionedDocUpdate(pool.firstLane, epoch, {
          docGuid: guid,
          update: Y.encodeStateAsUpdate(emptyRefresh),
          publishedSeq: 6,
        });
        await pool.worker.flush();
      });
      await flushSuccessor(pool);
      expect(refreshedPosition(rig, pool)).toBe(6);
      expect(archivedPositions(rig)).toEqual([5]);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
      await acknowledgeSuccessor(pool, guid, seed, 6);
      await expectCarrySettled(rig);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
    });

    it("keeps the placement owed through a peer refresh until its covering ACK", async () => {
      const { rig, pool, epoch, guid, seed } = await behindTakeover(
        "positioned-bytes-refresh",
        1191,
      );
      const writes = applySuccessorWrites(pool, guid, seed);
      expect(writes).toHaveLength(1);
      expect(
        artifactParagraphTexts(
          seed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "other window", "tk1"]);
      expect(archivedPositions(rig)).toEqual([5]);
      const before = Y.encodeStateVector(seed);
      appendArtifactParagraph(
        seed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        "third window",
      );
      await act(async () => {
        deliverPositionedDocUpdate(pool.firstLane, epoch, {
          docGuid: guid,
          update: Y.encodeStateAsUpdate(seed, before),
          publishedSeq: 5,
        });
        await pool.worker.flush();
      });
      await flushSuccessor(pool);
      expect(refreshedPosition(rig, pool)).toBe(5);
      expectSuccessorBody(rig, pool, [
        PUBLISHED,
        "other window",
        "tk1",
        "third window",
      ]);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
      expect(archivedPositions(rig)).toEqual([5]);
      await acknowledgeSuccessor(pool, guid, seed, 5);
      await expectCarrySettled(rig);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
    });

    it("keeps the word when a refresh names another document, or states a lower position", async () => {
      const { rig, pool, epoch, guid, seed } = await behindTakeover(
        "positioned-foreign-refresh",
        1201,
      );
      const writes = applySuccessorWrites(pool, guid, seed);
      expect(writes).toHaveLength(1);
      expect(
        artifactParagraphTexts(
          seed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      ).toEqual([PUBLISHED, "other window", "tk1"]);
      expect(archivedPositions(rig)).toEqual([5]);
      await act(async () => {
        deliverPositionedDocUpdate(pool.firstLane, epoch, {
          docGuid: `${guid}-superseded`,
          update: Y.encodeStateAsUpdate(new Y.Doc()),
          publishedSeq: 9,
        });
        deliverPositionedDocUpdate(pool.firstLane, epoch, {
          docGuid: guid,
          update: Y.encodeStateAsUpdate(new Y.Doc()),
          publishedSeq: 3,
        });
        await pool.worker.flush();
      });
      await flushSuccessor(pool);
      expect(refreshedPosition(rig, pool)).toBe(4);
      expect(archivedPositions(rig)).toEqual([5]);
      expect(
        pool.firstLane.updates.filter((write) => write.docGuid === guid),
      ).toHaveLength(1);
      await acknowledgeSuccessor(pool, guid, seed, 5);
      await expectCarrySettled(rig);
    });
  });

  // The window still shows the body it typed in, so the display is held
  // through the swap. Its only work is the acknowledged word, which the
  // seed's position proves; the outgoing body need not be proved by receipt
  // or equality, which fail across servers (design C §2, §7 row 3).
  describe("a mounted display whose only work is acknowledged words", () => {
    function openMountedRig(name: string, clientId: number) {
      return openDirtyComputerBodyRig({
        epicId: `epic-${name}`,
        tabId: `tab-${name}`,
        artifactId: `spec-${name}`,
        sourceEpoch: `${name}-computer-epoch`,
        sourceGuid: `${name}-computer-guid`,
        sourceClientId: clientId,
        sourceEdit: "tk1",
      });
    }

    function paragraphIdentity(
      doc: Y.Doc,
      artifactId: string,
      text: string,
    ): {
      readonly paragraph: { readonly client: number; readonly clock: number };
      readonly textType: { readonly client: number; readonly clock: number };
      readonly textItems: readonly {
        readonly client: number;
        readonly clock: number;
        readonly content: string;
      }[];
    } {
      const paragraph = doc
        .getXmlFragment(artifactBodyFragmentName(artifactId))
        .toArray()
        .find(
          (node) =>
            node instanceof Y.XmlElement &&
            node.get(0) instanceof Y.XmlText &&
            node.get(0).toJSON() === text,
        );
      if (!(paragraph instanceof Y.XmlElement) || paragraph._item === null) {
        throw new Error(`expected an identified paragraph containing ${text}`);
      }
      const textType = paragraph.get(0);
      if (!(textType instanceof Y.XmlText) || textType._item === null) {
        throw new Error(`expected identified text in paragraph ${text}`);
      }
      const textItems: {
        client: number;
        clock: number;
        content: string;
      }[] = [];
      for (let item = textType._start; item !== null; item = item.right) {
        if ("str" in item.content && typeof item.content.str === "string") {
          textItems.push({
            client: item.id.client,
            clock: item.id.clock,
            content: item.content.str,
          });
        }
      }
      return {
        paragraph: {
          client: paragraph._item.id.client,
          clock: paragraph._item.id.clock,
        },
        textType: {
          client: textType._item.id.client,
          clock: textType._item.id.clock,
        },
        textItems,
      };
    }

    function expectTranslatedOrderAndIdentity(
      rig: DirtyComputerBodyRig,
      served: {
        readonly pool: PoolCarrySuccessorRig;
        readonly guid: string;
        readonly seed: Y.Doc;
      },
      expectedBody: readonly string[],
    ): void {
      const { pool, guid, seed } = served;
      const writes = pool.firstLane.updates;
      expect(writes).toHaveLength(1);
      const replay = writes.at(0);
      assertTestFixture(replay, "expected one translated body frame");
      expect(replay.docGuid).toBe(guid);
      const peerIdentity = paragraphIdentity(
        seed,
        rig.artifactId,
        "other window",
      );
      const seedUpdate = Y.encodeStateAsUpdate(seed);
      const arrivalOrders = [
        [seedUpdate, replay.update],
        [replay.update, seedUpdate],
      ] as const;
      const mergedDocs = arrivalOrders.map((updates) => {
        const merged = new Y.Doc();
        onTestFinished(() => merged.destroy());
        for (const update of updates) Y.applyUpdate(merged, update);
        return merged;
      });
      const mergedBodies = mergedDocs.map((doc) =>
        artifactParagraphTexts(
          doc.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
        ),
      );
      expect(mergedBodies[0]).toEqual(mergedBodies[1]);
      expect(mergedBodies[0]).toEqual(expectedBody);
      expect(shownBy(pool.handle, rig.artifactId)).toEqual(mergedBodies[0]);
      for (const body of mergedBodies) {
        for (const text of expectedBody) {
          expect(body.filter((candidate) => candidate === text)).toHaveLength(
            1,
          );
        }
      }
      for (const doc of mergedDocs) {
        expect(paragraphIdentity(doc, rig.artifactId, "other window")).toEqual(
          peerIdentity,
        );
      }
    }

    function shownBy(
      handle: { store: PoolCarrySuccessorRig["handle"]["store"] },
      artifactId: string,
    ) {
      const shown = handle.store.getState().getArtifactFragment(artifactId);
      assertTestFixture(shown, "expected a shown body");
      return artifactParagraphTexts(shown);
    }

    it.each([
      { label: "at", seedSeq: 5 },
      { label: "past", seedSeq: 9 },
    ])(
      "reads synced on a seed $label the word that holds another writer's later word, with no reload",
      async ({ seedSeq }) => {
        const name = `positioned-mounted-settles-${String(seedSeq)}`;
        const rig = await openMountedRig(name, 1311);
        await acknowledgeWords(rig, name, 1311, [
          { word: null, publishedSeq: 5 },
        ]);
        expect(
          rig.sourceHandle.mountedBodyOwesUnacknowledgedWork?.(rig.artifactId),
        ).toBe(false);
        expect(rig.sourceHandle.mountedBodyOwesWork?.(rig.artifactId)).toBe(
          true,
        );
        const { pool, guid } = await takeOver(rig, name, {
          clientId: 1312,
          words: ["tk1", "other window"],
          publishedSeq: seedSeq,
        });
        await expectSettled(rig, pool, guid);
        expect(shownBy(pool.handle, rig.artifactId)).toEqual([
          PUBLISHED,
          "tk1",
          "other window",
        ]);
      },
    );

    it("places the acknowledged word on a writable seed at 4", async () => {
      const name = "positioned-mounted-behind";
      const rig = await openMountedRig(name, 1321);
      await acknowledgeWords(rig, name, 1321, [
        { word: null, publishedSeq: 5 },
      ]);
      const served = await takeOver(rig, name, {
        clientId: 1322,
        words: ["other window"],
        publishedSeq: 4,
      });
      await expectCarriedOnce(rig, served, "tk1");
      expectTranslatedOrderAndIdentity(rig, served, [
        PUBLISHED,
        "other window",
        "tk1",
      ]);
    });

    it("uses source history to settle an unpositioned acknowledgement without a write", async () => {
      const name = "positioned-mounted-none";
      const rig = await openMountedRig(name, 1331);
      await acknowledgeWords(rig, name, 1331, [
        { word: null, publishedSeq: undefined },
      ]);
      const { pool, guid } = await takeOver(rig, name, {
        clientId: 1332,
        words: { appendToSource: ["other window"] },
        publishedSeq: undefined,
      });
      await expectSettled(rig, pool, guid);
      expect(shownBy(pool.handle, rig.artifactId)).toEqual([
        PUBLISHED,
        "tk1",
        "other window",
      ]);
    });

    it("carries the unanswered word onto a copy past the confirmed position", async () => {
      const name = "positioned-mounted-owes";
      const rig = await openMountedRig(name, 1341);
      await acknowledgeWords(rig, name, 1341, [
        { word: null, publishedSeq: 5 },
      ]);
      const sourceWorker = rig.spy.workers.at(0);
      assertTestFixture(sourceWorker, "expected the computer's worker");
      const fragment = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(fragment, "expected the shown body");
      appendArtifactParagraph(fragment, "tk2");
      await act(async () => {
        await sourceWorker.flush();
      });
      expect(
        rig.sourceHandle.mountedBodyOwesUnacknowledgedWork?.(rig.artifactId),
      ).toBe(true);
      const served = await takeOver(rig, name, {
        clientId: 1342,
        words: ["tk1", "other window"],
        publishedSeq: 6,
      });
      const saved = await expectCarriedOnce(rig, served, "tk2");
      expect(saved).toContain("tk2");
      expectTranslatedOrderAndIdentity(rig, served, [
        PUBLISHED,
        "tk1",
        "other window",
        "tk2",
      ]);
    });

    /**
     * The word is in the successor's body once, sent on its lane once, and,
     * once the pool acknowledges what it was sent, nothing is kept or held.
     */
    async function expectCarriedOnce(
      rig: DirtyComputerBodyRig,
      served: {
        readonly pool: PoolCarrySuccessorRig;
        readonly epoch: string;
        readonly guid: string;
        readonly seed: Y.Doc;
      },
      word: string,
    ): Promise<string[]> {
      const { pool, epoch, guid, seed } = served;
      await flushSuccessor(pool);
      await waitFor(() =>
        expect(shownBy(pool.handle, rig.artifactId)).toContain(word),
      );
      const placed = new Y.Doc();
      onTestFinished(() => placed.destroy());
      Y.applyUpdate(placed, Y.encodeStateAsUpdate(seed));
      for (const update of pool.firstLane.updates)
        if (update.docGuid === guid) Y.applyUpdate(placed, update.update);
      const placedBody = artifactParagraphTexts(
        placed.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
      );
      expect(placedBody.filter((text) => text === word)).toHaveLength(1);
      await act(async () => {
        deliverPositionedDocAck(pool.firstLane, epoch, {
          docGuid: guid,
          coverageStateVectorBase64: encodeDocStateVectorBase64(placed),
          publishedSeq: 7,
        });
        await pool.worker.flush();
      });
      await flushSuccessor(pool);
      await waitFor(() => {
        expect(
          rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
        ).toBeNull();
        expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([]);
        expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
      });
      expect(
        shownBy(pool.handle, rig.artifactId).filter((text) => text === word),
      ).toHaveLength(1);
      return placedBody;
    }

    /** The tile's writer registration, recording each suspension. */
    function registerWriter(rig: DirtyComputerBodyRig) {
      const suspensions: boolean[] = [];
      const stop = rig.sourceHandle.registerBodyWriter?.(
        rig.artifactId,
        (suspended) => suspensions.push(suspended),
      );
      assertTestFixture(stop, "expected the source body writer");
      return { stop, suspensions };
    }

    // The word lands while the seed is being qualified: the display then owes
    // it, the position no longer releases the display, and the word is
    // carried as owed work onto a seed equal to what the window had.
    it("carries once a word typed while a positioned seed is qualified", async () => {
      const name = "positioned-mounted-qualifying";
      const word = "typed while qualifying";
      const rig = await openMountedRig(name, 1361);
      await acknowledgeWords(rig, name, 1361, [
        { word: null, publishedSeq: 5 },
      ]);
      const writer = registerWriter(rig);
      const fragment = rig.sourceHandle.store
        .getState()
        .getArtifactFragment(rig.artifactId);
      assertTestFixture(fragment, "expected the shown body");
      const served = await takeOver(rig, name, {
        clientId: 1362,
        words: ["tk1"],
        publishedSeq: 5,
        afterDeliver: () => appendArtifactParagraph(fragment, word),
      });
      const sourceWorker = rig.spy.workers.at(0);
      assertTestFixture(sourceWorker, "expected the computer's worker");
      await act(async () => {
        await sourceWorker.flush();
      });
      writer.stop();
      await expectCarriedOnce(rig, served, word);
    });

    // After the position releases the display, the editor is still bound to
    // the outgoing body until it rebinds. It stays typeable (never sealed),
    // the outgoing source outlives it, and its word is carried once.
    it.each([
      { order: "registered from before the swap", early: true },
      { order: "registered after the seed was qualified", early: false },
    ])(
      "carries once a word typed after a positioned release and before the rebind, with the editor $order",
      async ({ early }) => {
        const name = `positioned-mounted-rebind-${early ? "early" : "late"}`;
        const word = "typed before the rebind";
        const rig = await openMountedRig(name, 1371);
        await acknowledgeWords(rig, name, 1371, [
          { word: null, publishedSeq: 5 },
        ]);
        let writer = early ? registerWriter(rig) : null;
        const fragment = rig.sourceHandle.store
          .getState()
          .getArtifactFragment(rig.artifactId);
        assertTestFixture(fragment, "expected the shown body");
        const served = await takeOver(rig, name, {
          clientId: 1372,
          words: ["tk1", "other window"],
          publishedSeq: 6,
          afterDeliver: () => {
            writer ??= registerWriter(rig);
          },
        });
        assertTestFixture(writer, "expected the writer");
        await waitFor(() =>
          expect(
            rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
          ).toBeNull(),
        );
        // A full retirement scan opportunity after the release.
        await flushSuccessor(served.pool);
        expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
          rig.sourceHandle,
        );
        expect(writer.suspensions).not.toContain(true);
        appendArtifactParagraph(fragment, word);
        const sourceWorker = rig.spy.workers.at(0);
        assertTestFixture(sourceWorker, "expected the computer's worker");
        await act(async () => {
          await sourceWorker.flush();
        });
        writer.stop();
        await act(async () => {
          await sourceWorker.flush();
        });
        expect(writer.suspensions).not.toContain(true);
        await expectCarriedOnce(rig, served, word);
        expectTranslatedOrderAndIdentity(rig, served, [
          PUBLISHED,
          "tk1",
          "other window",
          word,
        ]);
      },
    );

    // An acknowledged archive settles with a read check, no write admission
    // (`creditArchiveByRead`), so the position releases the display onto a
    // read-only successor too. The window then shows the successor's copy,
    // the archive settles, and nothing is sent.
    it("settles with no write and follows a read-only seed past the word", async () => {
      const { rig, pool, guid } = await readOnlyTakeover(
        "positioned-mounted-read-only",
        1381,
      );
      expect(
        pool.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
          rig.artifactId
        ],
      ).toBe(true);
      await expectSettled(rig, pool, guid);
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull();
      expect(shownBy(pool.handle, rig.artifactId)).toEqual([
        PUBLISHED,
        "tk1",
        "other window",
      ]);
      expect(pool.firstLane.updates).toHaveLength(0);
    });

    /** A read-only successor at 6, past the word at 5. */
    async function readOnlyTakeover(name: string, clientId: number) {
      const rig = await openMountedRig(name, clientId);
      await acknowledgeWords(rig, name, clientId, [
        { word: null, publishedSeq: 5 },
      ]);
      const served = await takeOver(rig, name, {
        clientId: clientId + 1,
        words: ["tk1", "other window"],
        publishedSeq: 6,
        readOnly: true,
      });
      return { rig, ...served };
    }

    // A read-only successor behind the word keeps it: the position proves
    // nothing, nothing is retired and nothing is sent. The refresh that
    // brings the word raises the position on the same read-only document
    // (design C §8), and that alone releases and settles it, with no write.
    it("stays held on a read-only seed below the word, and a read-only refresh past it settles it with no write", async () => {
      const name = "positioned-mounted-read-only-behind";
      const rig = await openMountedRig(name, 1391);
      await acknowledgeWords(rig, name, 1391, [
        { word: null, publishedSeq: 5 },
      ]);
      const { pool, epoch, guid, seed } = await takeOver(rig, name, {
        clientId: 1392,
        words: [],
        publishedSeq: 4,
        readOnly: true,
      });
      await expectAcknowledgedWordReadOnly(rig, pool, guid);
      expect(archivedPositions(rig)).toEqual([5]);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).not.toBeNull();
      const before = Y.encodeStateVector(seed);
      const body = seed.getXmlFragment(
        artifactBodyFragmentName(rig.artifactId),
      );
      appendArtifactParagraph(body, "tk1");
      appendArtifactParagraph(body, "other window");
      await act(async () => {
        deliverPositionedDocUpdate(pool.firstLane, epoch, {
          docGuid: guid,
          update: Y.encodeStateAsUpdate(seed, before),
          publishedSeq: 6,
        });
        await pool.worker.flush();
      });
      await flushSuccessor(pool);
      expect(
        pool.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
          rig.artifactId
        ],
      ).toBe(true);
      await expectSettled(rig, pool, guid);
      expect(pool.firstLane.updates).toHaveLength(0);
      expect(shownBy(pool.handle, rig.artifactId)).toEqual([
        PUBLISHED,
        "tk1",
        "other window",
      ]);
    });

    it("is released and settled when a writable seed at the same position follows the read-only one", async () => {
      const { rig, pool, epoch, guid, seed } = await readOnlyTakeover(
        "positioned-mounted-reseeded",
        1395,
      );
      await act(async () => {
        deliverPositionedDoc(pool.firstLane, epoch, {
          docGuid: guid,
          doc: seed,
          publishedSeq: 6,
        });
        await pool.worker.flush();
      });
      await flushSuccessor(pool);
      await expectSettled(rig, pool, guid);
      expect(shownBy(pool.handle, rig.artifactId)).toEqual([
        PUBLISHED,
        "tk1",
        "other window",
      ]);
    });

    // A confirmed word with no position, proved by equality: the read-only
    // copy is exactly what the window had. The display takes the same
    // unsealed hand-off as one the position proves, never the sealed one.
    describe("an unpositioned confirmed word proved by equality, on a read-only successor", () => {
      function sourceFragment(rig: DirtyComputerBodyRig) {
        const fragment = rig.sourceHandle.store
          .getState()
          .getArtifactFragment(rig.artifactId);
        assertTestFixture(fragment, "expected the shown body");
        return fragment;
      }

      async function flushSource(rig: DirtyComputerBodyRig) {
        const sourceWorker = rig.spy.workers.at(0);
        assertTestFixture(sourceWorker, "expected the computer's worker");
        await act(async () => {
          await sourceWorker.flush();
        });
      }

      it("is released without sealing its writer and settled with no write", async () => {
        const name = "unpositioned-equal-read-only";
        const rig = await openMountedRig(name, 1411);
        const writer = registerWriter(rig);
        await acknowledgeWords(rig, name, 1411, [
          { word: null, publishedSeq: undefined },
        ]);
        const { pool, guid } = await takeOver(rig, name, {
          clientId: 1412,
          words: { appendToSource: [] },
          publishedSeq: undefined,
          readOnly: true,
        });
        await waitFor(() =>
          expect(
            rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
          ).toBeNull(),
        );
        expect(writer.suspensions).not.toContain(true);
        writer.stop();
        await flushSource(rig);
        await expectSettled(rig, pool, guid);
        expect(shownBy(pool.handle, rig.artifactId)).toEqual([
          PUBLISHED,
          "tk1",
        ]);
      });

      // After the release the editor is still bound to the outgoing body
      // until it rebinds. It stays typeable, and its word, which no read-only
      // copy can take, stays in the outgoing source's custody until a
      // writable copy arrives, then is carried once.
      it("keeps a word typed after the release and before the rebind until a writable copy takes it once", async () => {
        const name = "unpositioned-equal-read-only-rebind";
        const word = "typed before the rebind";
        const rig = await openMountedRig(name, 1421);
        const writer = registerWriter(rig);
        await acknowledgeWords(rig, name, 1421, [
          { word: null, publishedSeq: undefined },
        ]);
        const served = await takeOver(rig, name, {
          clientId: 1422,
          words: { appendToSource: [] },
          publishedSeq: undefined,
          readOnly: true,
        });
        const { pool, epoch, guid, seed } = served;
        await waitFor(() =>
          expect(
            rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
          ).toBeNull(),
        );
        await flushSuccessor(pool);
        expect(writer.suspensions).not.toContain(true);
        appendArtifactParagraph(sourceFragment(rig), word);
        await flushSource(rig);
        writer.stop();
        await flushSource(rig);
        await flushSuccessor(pool);
        // No read-only copy can take the word: it is kept, and nothing is sent.
        expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
          rig.sourceHandle,
        );
        expect(
          pool.firstLane.updates.filter((update) => update.docGuid === guid),
        ).toHaveLength(0);
        // The same copy, now writable: the word is carried once.
        await act(async () => {
          deliverPositionedDoc(pool.firstLane, epoch, {
            docGuid: guid,
            doc: seed,
            publishedSeq: undefined,
          });
          await pool.worker.flush();
        });
        await expectCarriedOnce(rig, served, word);
        expect(writer.suspensions).not.toContain(true);
      });

      // A word typed while the read-only seed is qualified: the display then
      // owes an unacknowledged word, so it is not released onto a copy that
      // cannot take it. It stays held with the word until a writable copy
      // carries it once.
      it("keeps a display that owes a word typed before the release held until a writable copy takes it once", async () => {
        const name = "unpositioned-equal-read-only-qualifying";
        const word = "typed while qualifying";
        const rig = await openMountedRig(name, 1431);
        await acknowledgeWords(rig, name, 1431, [
          { word: null, publishedSeq: undefined },
        ]);
        const fragment = sourceFragment(rig);
        const served = await takeOver(rig, name, {
          clientId: 1432,
          words: ["tk1"],
          publishedSeq: undefined,
          readOnly: true,
          afterDeliver: () => appendArtifactParagraph(fragment, word),
        });
        const { pool, epoch, guid, seed } = served;
        await flushSource(rig);
        await flushSuccessor(pool);
        expect(
          rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
        ).not.toBeNull();
        expect(
          pool.firstLane.updates.filter((update) => update.docGuid === guid),
        ).toHaveLength(0);
        await act(async () => {
          deliverPositionedDoc(pool.firstLane, epoch, {
            docGuid: guid,
            doc: seed,
            publishedSeq: undefined,
          });
          await pool.worker.flush();
        });
        await expectCarriedOnce(rig, served, word);
      });

      // Two carry sources, each holding a confirmed word with no position: A's
      // from its window, B's typed in B's editor and acknowledged by B's lane.
      // C's read-only copy holds what both had, A's also by A's receipt, so
      // both archives settle with no write and the display is released
      // without ever being sealed.
      describe("held by two carry sources", () => {
        const A_WORD = "tk1";
        const B_WORD = "tk1 by B";

        function shownDoc(
          handle: PoolCarrySuccessorRig["handle"],
          rig: DirtyComputerBodyRig,
        ) {
          const doc = handle.store
            .getState()
            .getArtifactFragment(rig.artifactId)?.doc;
          assertTestFixture(doc, "expected a shown Y.Doc");
          return doc;
        }

        function sentOnLane(pool: PoolCarrySuccessorRig, guid: string) {
          return pool.firstLane.updates.filter(
            (update) => update.docGuid === guid,
          );
        }

        interface TwoSources {
          readonly rig: DirtyComputerBodyRig;
          readonly writer: {
            readonly stop: () => void;
            readonly suspensions: boolean[];
          };
          readonly b: PoolCarrySuccessorRig;
          readonly aGuid: string;
          readonly bPosition: number | undefined;
        }

        /** A: tk1 confirmed, no position. B serves the base and confirms its own word. */
        async function openTwoSources(
          name: string,
          clientId: number,
          bPosition: number | undefined,
        ): Promise<TwoSources> {
          const rig = await openMountedRig(name, clientId);
          const writer = registerWriter(rig);
          await acknowledgeWords(rig, name, clientId, [
            { word: null, publishedSeq: undefined },
          ]);
          const aGuid = `${name}-computer-guid`;
          const bEpoch = `${name}-b-epoch`;
          const bGuid = `${name}-b-guid`;
          rig.releaseSourceBody?.();
          const b = await openPoolCarrySuccessor(rig, bEpoch);
          const bSeed = new Y.Doc();
          Y.applyUpdate(
            bSeed,
            Y.encodeStateAsUpdate(shownDoc(rig.sourceHandle, rig)),
          );
          onTestFinished(() => bSeed.destroy());
          await act(async () => {
            deliverPositionedDoc(b.firstLane, bEpoch, {
              docGuid: bGuid,
              doc: bSeed,
              publishedSeq: undefined,
            });
            await b.worker.flush();
          });
          await flushSuccessor(b);
          const bFragment = b.handle.store
            .getState()
            .getArtifactFragment(rig.artifactId);
          assertTestFixture(bFragment, "expected B's shown body");
          const bWritesBefore = sentOnLane(b, bGuid).length;
          appendArtifactParagraph(bFragment, B_WORD);
          await flushSuccessor(b);
          await waitFor(() =>
            expect(sentOnLane(b, bGuid).length).toBeGreaterThan(bWritesBefore),
          );
          const bCopy = new Y.Doc();
          onTestFinished(() => bCopy.destroy());
          Y.applyUpdate(bCopy, Y.encodeStateAsUpdate(bSeed));
          for (const write of sentOnLane(b, bGuid))
            Y.applyUpdate(bCopy, write.update);
          await act(async () => {
            deliverPositionedDocAck(b.firstLane, bEpoch, {
              docGuid: bGuid,
              coverageStateVectorBase64: encodeDocStateVectorBase64(bCopy),
              publishedSeq: bPosition,
            });
            await b.worker.flush();
          });
          await flushSuccessor(b);
          await waitFor(() =>
            expect(b.handle.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(0),
          );
          expect(
            b.handle.readAcknowledgedBodyCarry?.(rig.artifactId),
          ).toHaveLength(1);
          return { rig, writer, b, aGuid, bPosition };
        }

        /** C serves a read-only copy of both words, with A's receipt. */
        async function takeOverFromB(
          opened: TwoSources,
          name: string,
          lateWord: string | undefined,
        ) {
          const { rig, b, aGuid, bPosition } = opened;
          const epoch = `${name}-c-epoch`;
          const guid = `${name}-c-guid`;
          const seed = new Y.Doc();
          onTestFinished(() => seed.destroy());
          Y.applyUpdate(seed, Y.encodeStateAsUpdate(shownDoc(b.handle, rig)));
          const bGuid = `${name}-b-guid`;
          const writesBeforeTyping = b.firstLane.updates.length;
          if (lateWord !== undefined) {
            const fragment = b.handle.store
              .getState()
              .getArtifactFragment(rig.artifactId);
            assertTestFixture(fragment, "expected B's displayed body");
            appendArtifactParagraph(fragment, lateWord);
            await flushSuccessor(b);
            await waitFor(() =>
              expect(b.firstLane.updates).toHaveLength(writesBeforeTyping + 1),
            );
          }
          const receipt = snapshotCoverage(
            aGuid,
            shownDoc(rig.sourceHandle, rig),
          );
          setTestEffectiveHost("host-b", true);
          await waitFor(() => expect(rig.spy.sessions).toHaveLength(3));
          const session = rig.spy.sessions.at(2);
          assertPoolTaskLanes(session, "expected C's task lanes");
          act(() => {
            session.status.onConnectionStatus("open", null, null, null);
            session.state.onConnectionStatus("open", null, null, null);
            session.status.onSnapshot(statusLaneSnapshot(epoch), true);
            session.state.onSnapshot(
              poolStateSnapshotWithArtifact({
                authorityEpoch: epoch,
                title: "Two carry sources",
                artifactId: rig.artifactId,
                artifactKind: undefined,
                includeParent: undefined,
                additionalArtifacts: rig.additionalArtifacts,
              }),
            );
          });
          const liveLane = () =>
            session.bodyLanes.find(
              (lane) =>
                lane.artifactId === rig.artifactId &&
                lane.authorityEpoch === epoch &&
                !lane.closed,
            );
          await waitFor(() => expect(liveLane()).toBeDefined());
          const firstLane = liveLane();
          assertTestFixture(firstLane, "expected C's body lane");
          const worker = rig.spy.workers.at(2);
          assertTestFixture(worker, "expected C's worker");
          const serve = async (readOnly: boolean) => {
            const frame = artifactSubscribeServerFrameSchemaV15.parse({
              kind: "doc",
              hasBinaryPayload: true,
              authorityEpoch: epoch,
              artifactId: rig.artifactId,
              docGuid: guid,
              stateVectorBase64: encodeDocStateVectorBase64(seed),
              ...(readOnly ? { readOnly: true } : {}),
              ...(bPosition === undefined ? {} : { publishedSeq: bPosition }),
              seedCoverage: receipt,
            });
            if (frame.kind !== "doc") throw new Error("expected doc frame");
            await act(async () => {
              firstLane.callbacks.onDoc(frame, Y.encodeStateAsUpdate(seed));
              await worker.flush();
            });
          };
          await serve(true);
          if (lateWord !== undefined) {
            expect(firstLane.updates).toHaveLength(0);
            const write = b.firstLane.updates[writesBeforeTyping];
            assertTestFixture(write, "expected B's unacknowledged edit");
            expect(write.docGuid).toBe(bGuid);
            const saved = new Y.Doc();
            onTestFinished(() => saved.destroy());
            Y.applyUpdate(saved, Y.encodeStateAsUpdate(seed));
            Y.applyUpdate(saved, write.update);
            expect(
              artifactParagraphTexts(
                saved.getXmlFragment(artifactBodyFragmentName(rig.artifactId)),
              ),
            ).toEqual([PUBLISHED, A_WORD, B_WORD, lateWord]);
            expect(b.handle.readBodyDelivery?.(rig.artifactId).inFlight).toBe(
              true,
            );
            if (bPosition === undefined)
              throw new Error("expected B's earlier acknowledged position");
            // C's seed still names the earlier position when B answers for the late word.
            await act(async () => {
              deliverPositionedDocAck(b.firstLane, `${name}-b-epoch`, {
                docGuid: bGuid,
                coverageStateVectorBase64: encodeDocStateVectorBase64(saved),
                publishedSeq: bPosition + 1,
              });
              await b.worker.flush();
            });
          }
          await waitFor(() => {
            const current = rig.registry.peek(rig.epicId);
            expect(current).not.toBeNull();
            expect(current).not.toBe(b.handle);
          });
          const handle = rig.registry.peek(rig.epicId);
          assertTestFixture(handle, "expected C's handle");
          onTestFinished(
            handle.store.getState().acquireArtifactBodyLease(rig.artifactId),
          );
          const pool: PoolCarrySuccessorRig = {
            session,
            handle,
            worker,
            firstLane,
          };
          await flushSuccessor(pool);
          return { pool, epoch, guid, seed, serve };
        }

        it("is released without sealing its writer and both archives settle with no write", async () => {
          const name = "unpositioned-two-settle";
          const opened = await openTwoSources(name, 1441, undefined);
          const { rig, writer } = opened;
          const { pool, guid } = await takeOverFromB(opened, name, undefined);
          await waitFor(() =>
            expect(
              rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
            ).toBeNull(),
          );
          expect(writer.suspensions).not.toContain(true);
          writer.stop();
          await flushSource(rig);
          await expectSettled(rig, pool, guid);
          expect(shownBy(pool.handle, rig.artifactId)).toEqual([
            PUBLISHED,
            A_WORD,
            B_WORD,
          ]);
        });

        async function verifyLateWordOnWritableReturn(
          opened: TwoSources,
          name: string,
        ) {
          const timeouts = captureTimeouts([5_000], "store.ts");
          onTestFinished(timeouts.restore);
          const { rig, writer, b } = opened;
          const word = "typed before the rebind";
          const bWrites = b.firstLane.updates.length;
          const served = await takeOverFromB(opened, name, word);
          const { pool, guid } = served;
          writer.stop();
          await flushSource(rig);
          await flushSuccessor(pool);
          expect(sentOnLane(pool, guid)).toHaveLength(0);
          await served.serve(false);
          await waitFor(() => expect(timeouts.pending(5_000)).toBe(1));
          expect(timeouts.fire(5_000)).toBe(1);
          await flushSource(rig);
          await flushSuccessor(b);
          await flushSuccessor(pool);
          await waitFor(() => expect(sentOnLane(pool, guid)).toHaveLength(1));
          expect(timeouts.pending(5_000)).toBe(0);
          expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(true);
          expect(await expectCarriedOnce(rig, served, word)).toEqual([
            PUBLISHED,
            A_WORD,
            B_WORD,
            word,
          ]);
          // B sent the late word while serving and may not send again after handoff.
          expect(b.firstLane.updates).toHaveLength(bWrites + 1);
          expect(sentOnLane(pool, guid)).toHaveLength(1);
          expect(writer.suspensions).not.toContain(true);
        }

        it("keeps a word typed before a read-only handoff until a writable copy takes it once", async () => {
          const name = "unpositioned-two-rebind";
          const opened = await openTwoSources(name, 1451, 5);
          await verifyLateWordOnWritableReturn(opened, name);
        });

        /**
         * B's first writer-open pin (empty cuts) reads stale once, after its
         * manifest resolved and at the store's own freshness read, as a
         * keystroke or an acknowledgement landing mid-read would. The read
         * holds only proved work, so a stale read is no reason to seal.
         */
        function goStaleOnce(opened: TwoSources) {
          const { rig, b } = opened;
          const pinBodyCarry = b.handle.pinBodyCarry;
          assertTestFixture(pinBodyCarry, "expected B's carry pin");
          const seen = { writerOpenPins: 0, staleReads: 0 };
          let staleArmed = true;
          vi.spyOn(b.handle, "pinBodyCarry").mockImplementation(
            (signal, scope) => {
              const pin = pinBodyCarry(signal, scope);
              const writerOpen =
                scope?.artifactId === rig.artifactId &&
                scope.cuts?.length === 0;
              if (!writerOpen || !staleArmed) return pin;
              staleArmed = false;
              seen.writerOpenPins += 1;
              let reads = 0;
              return {
                ...pin,
                // Read 1 is the capture's own check; read 2 is the store's.
                isCurrent: () => {
                  reads += 1;
                  if (reads === 2) {
                    seen.staleReads += 1;
                    return false;
                  }
                  return pin.isCurrent();
                },
              };
            },
          );
          return seen;
        }

        function goStaleHeldSourceOnce(
          opened: TwoSources,
          editDuringRead: string,
        ) {
          const { rig } = opened;
          const source = rig.sourceHandle;
          const pinBodyCarry = source.pinBodyCarry;
          assertTestFixture(pinBodyCarry, "expected the held source carry pin");
          const seen: {
            writerOpenPins: number;
            staleReads: number;
            verdicts: boolean[];
            events: {
              kind: RendererBodyCutEvent["kind"];
              registryOwnsSource: boolean;
            }[];
          } = {
            writerOpenPins: 0,
            staleReads: 0,
            verdicts: [],
            events: [],
          };
          const observeBodyCuts = source.observeBodyCuts;
          assertTestFixture(
            observeBodyCuts,
            "expected the held source observer",
          );
          const stopObserving = observeBodyCuts((event) => {
            seen.events.push({
              kind: event.kind,
              registryOwnsSource: rig.registry
                .bodyCarrySources(rig.epicId)
                .includes(source),
            });
          });
          onTestFinished(stopObserving);
          let staleArmed = true;
          vi.spyOn(source, "pinBodyCarry").mockImplementation(
            (signal, scope) => {
              const pin = pinBodyCarry(signal, scope);
              const writerOpen =
                scope?.artifactId === rig.artifactId &&
                scope.cuts?.length === 0;
              if (!writerOpen || !staleArmed) return pin;
              staleArmed = false;
              seen.writerOpenPins += 1;
              const manifest = pin.manifest.then(async (value) => {
                const fragment = source.store
                  .getState()
                  .getArtifactFragment(rig.artifactId);
                assertTestFixture(
                  fragment,
                  "expected the held source body during stale capture",
                );
                expect(artifactParagraphTexts(fragment)).toEqual([
                  PUBLISHED,
                  A_WORD,
                ]);
                appendArtifactParagraph(fragment, editDuringRead);
                const sourceWorker = rig.spy.workers.at(0);
                assertTestFixture(
                  sourceWorker,
                  "expected the computer's worker",
                );
                await sourceWorker.flush();
                return value;
              });
              return {
                ...pin,
                manifest,
                isCurrent: () => {
                  const current = pin.isCurrent();
                  seen.verdicts.push(current);
                  if (!current) seen.staleReads += 1;
                  return current;
                },
              };
            },
          );
          return seen;
        }

        it("is released without sealing when the writer-open capture goes stale while it is read", async () => {
          const name = "unpositioned-two-stale";
          const opened = await openTwoSources(name, 1461, undefined);
          const { rig, writer } = opened;
          const seen = goStaleOnce(opened);
          const served = await takeOverFromB(opened, name, undefined);
          const { pool, guid } = served;
          await waitFor(() =>
            expect(seen.staleReads).toBeGreaterThanOrEqual(1),
          );
          await served.serve(true);
          await waitFor(() =>
            expect(
              rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
            ).toBeNull(),
          );
          expect(seen.writerOpenPins).toBeGreaterThanOrEqual(1);
          expect(seen.staleReads).toBeGreaterThanOrEqual(1);
          expect(writer.suspensions).not.toContain(true);
          expect(sentOnLane(pool, guid)).toHaveLength(0);
          writer.stop();
          await flushSource(rig);
          await expectSettled(rig, pool, guid);
          expect(sentOnLane(pool, guid)).toHaveLength(0);
          expect(shownBy(pool.handle, rig.artifactId)).toEqual([
            PUBLISHED,
            A_WORD,
            B_WORD,
          ]);
        });

        it("keeps a word typed before a stale writer-open capture until a writable copy takes it once", async () => {
          const name = "unpositioned-two-stale-rebind";
          const opened = await openTwoSources(name, 1471, 5);
          const concurrentWord = "typed during stale capture";
          const seen = goStaleHeldSourceOnce(opened, concurrentWord);
          const { rig, writer } = opened;
          const served = await takeOverFromB(opened, name, undefined);
          const { pool, guid } = served;
          expect(shownBy(pool.handle, rig.artifactId)).toEqual([
            PUBLISHED,
            A_WORD,
            B_WORD,
          ]);
          await served.serve(false);
          await waitFor(() => expect(seen.staleReads).toBe(1));
          expect(seen.writerOpenPins).toBe(1);
          expect(seen.verdicts).toContain(false);
          expect(
            seen.events.some(
              (event) => event.kind === "owed" && event.registryOwnsSource,
            ),
          ).toBe(true);
          expect(
            seen.events.some(
              (event) =>
                event.kind === "capture-ready" && event.registryOwnsSource,
            ),
          ).toBe(true);
          writer.stop();
          await flushSource(rig);
          await flushSuccessor(pool);
          await waitFor(() => expect(sentOnLane(pool, guid)).toHaveLength(1));
          const carried = await expectCarriedOnce(rig, served, concurrentWord);
          expect(carried.slice(0, 2)).toEqual([PUBLISHED, A_WORD]);
          // B's edit and the held source edit are concurrent Yjs siblings.
          expect(carried.slice(2).sort()).toEqual(
            [B_WORD, concurrentWord].sort(),
          );
          expect(writer.suspensions).not.toContain(true);
          expect(sentOnLane(pool, guid)).toHaveLength(1);
        });
      });
    });

    // Venue row 3: the first copy is behind the word, and a refresh brings
    // the word and another window's later one at 6.
    it("reads synced with no reload when a refresh brings a behind seed past the word", async () => {
      const name = "positioned-mounted-refresh";
      const rig = await openMountedRig(name, 1351);
      await acknowledgeWords(rig, name, 1351, [
        { word: null, publishedSeq: 5 },
      ]);
      const { pool, epoch, guid, seed } = await takeOver(rig, name, {
        clientId: 1352,
        words: [],
        publishedSeq: 4,
        readOnly: true,
      });
      await expectAcknowledgedWordReadOnly(rig, pool, guid);
      expect(archivedPositions(rig)).toEqual([5]);
      expect(rig.registry.retainedCountForTests(rig.epicId)).toBe(1);
      const before = Y.encodeStateVector(seed);
      const body = seed.getXmlFragment(
        artifactBodyFragmentName(rig.artifactId),
      );
      appendArtifactParagraph(body, "tk1");
      appendArtifactParagraph(body, "other window");
      await act(async () => {
        deliverPositionedDocUpdate(pool.firstLane, epoch, {
          docGuid: guid,
          update: Y.encodeStateAsUpdate(seed, before),
          publishedSeq: 6,
        });
        await pool.worker.flush();
      });
      await flushSuccessor(pool);
      await expectSettled(rig, pool, guid);
      expect(shownBy(pool.handle, rig.artifactId)).toEqual([
        PUBLISHED,
        "tk1",
        "other window",
      ]);
    });
  });
});

describe("EpicSessionController: confirmed words settled on a read-only successor", () => {
  const PUBLISHED = "published words";
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    poolReplacementDisposition.current = null;
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __setAgentActivityPlaneAnsweringForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    setTestEffectiveHost("host-a", true);
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    poolReplacementDisposition.current = null;
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    resetCanvasStore();
    __resetEpicParkingForTests();
    __resetAgentActivityStoreForTests();
    useSelectionAuthorityStore.getState().reset();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setDesktopEpicOwnershipBridge(null);
    resetAuth("signed-out", null);
    vi.useRealTimers();
  });

  /** The window's source: mounted (display held at the swap) or not. */
  function openRig(name: string, clientId: number, mounted: boolean) {
    return openDirtyComputerBodyRig({
      epicId: `epic-${name}`,
      tabId: `tab-${name}`,
      artifactId: `spec-${name}`,
      sourceEpoch: `${name}-computer-epoch`,
      sourceGuid: `${name}-computer-guid`,
      sourceClientId: clientId,
      sourceEdit: "tk1",
      ...(mounted ? {} : { mountedSourceHold: false }),
    });
  }

  /** Types each word after the rig's first and has the host confirm it. */
  async function acknowledgeWords(
    rig: DirtyComputerBodyRig,
    name: string,
    clientId: number,
    acknowledgements: readonly {
      readonly word: string | null;
      readonly publishedSeq: number | undefined;
    }[],
  ): Promise<void> {
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the computer's worker");
    const fragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(fragment, "expected the shown body");
    for (const { word } of acknowledgements) {
      if (word === null) continue;
      appendArtifactParagraph(fragment, word);
      await act(async () => {
        await sourceWorker.flush();
      });
    }
    const copy = paragraphBodyDoc(rig.artifactId, PUBLISHED, clientId);
    onTestFinished(() => copy.destroy());
    for (const [index, { publishedSeq }] of acknowledgements.entries()) {
      await waitFor(() =>
        expect(rig.sourceLane.updates.length).toBeGreaterThan(index),
      );
      const write = rig.sourceLane.updates[index];
      assertTestFixture(write, "expected the window's write");
      Y.applyUpdate(copy, write.update);
      await act(async () => {
        deliverPositionedDocAck(rig.sourceLane, `${name}-computer-epoch`, {
          docGuid: `${name}-computer-guid`,
          coverageStateVectorBase64: encodeDocStateVectorBase64(copy),
          publishedSeq,
        });
        await sourceWorker.flush();
      });
    }
    await waitFor(() =>
      expect(rig.sourceHandle.readOwedBodyCuts?.(rig.artifactId)).toHaveLength(
        0,
      ),
    );
  }

  function archivedPositions(rig: DirtyComputerBodyRig) {
    return (
      rig.sourceHandle.readAcknowledgedBodyCarry?.(rig.artifactId) ?? []
    ).map((entry) => entry.publishedSeq);
  }

  async function flushSuccessor(successor: PoolCarrySuccessorRig) {
    for (let pass = 0; pass < 6; pass += 1)
      await act(async () => {
        await successor.worker.flush();
      });
  }

  /** Takes over onto a pool whose seed holds `words` at `publishedSeq`. */
  async function takeOver(
    rig: DirtyComputerBodyRig,
    name: string,
    {
      clientId,
      words,
      publishedSeq,
      readOnly,
    }: {
      readonly clientId: number;
      readonly words: readonly string[];
      readonly publishedSeq: number | undefined;
      readonly readOnly?: true;
    },
  ) {
    const epoch = `${name}-pool-epoch`;
    const guid = `${name}-pool-guid`;
    rig.releaseSourceBody?.();
    const pool = await openPoolCarrySuccessor(rig, epoch);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    const seed = paragraphBodyDoc(
      rig.artifactId,
      [PUBLISHED, ...words],
      clientId,
    );
    onTestFinished(() => seed.destroy());
    await act(async () => {
      deliverPositionedDoc(pool.firstLane, epoch, {
        docGuid: guid,
        doc: seed,
        publishedSeq,
        ...(readOnly === undefined ? {} : { readOnly }),
      });
      await pool.worker.flush();
    });
    await flushSuccessor(pool);
    return { pool, epoch, guid, seed };
  }

  function sentOnSuccessor(pool: PoolCarrySuccessorRig, guid: string) {
    return pool.firstLane.updates.filter((update) => update.docGuid === guid);
  }

  function shownBy(pool: PoolCarrySuccessorRig, artifactId: string) {
    const shown = pool.handle.store.getState().getArtifactFragment(artifactId);
    assertTestFixture(shown, "expected a shown body");
    return artifactParagraphTexts(shown);
  }

  function expectReadOnly(pool: PoolCarrySuccessorRig, artifactId: string) {
    expect(
      pool.handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
        artifactId
      ],
    ).toBe(true);
  }

  /** Settled with no write: nothing carried, nothing sent, synced. */
  async function expectSettledUnsent(
    rig: DirtyComputerBodyRig,
    pool: PoolCarrySuccessorRig,
    guid: string,
  ): Promise<void> {
    await waitFor(() => {
      expect(rig.registry.bodyCarrySources(rig.epicId)).toEqual([]);
      expect(rig.registry.hasUnsyncedEdits(rig.epicId)).toBe(false);
    });
    expect(sentOnSuccessor(pool, guid)).toHaveLength(0);
  }

  /** The archive is kept, the display held, and nothing sent. */
  async function expectKeptHeldUnsent(
    rig: DirtyComputerBodyRig,
    pool: PoolCarrySuccessorRig,
    guid: string,
    positions: readonly (number | null)[],
  ): Promise<void> {
    await flushSuccessor(pool);
    expect(sentOnSuccessor(pool, guid)).toHaveLength(0);
    expect(rig.registry.bodyCarrySources(rig.epicId)).toContain(
      rig.sourceHandle,
    );
    expect(archivedPositions(rig)).toEqual(positions);
  }

  it("settles an archive with no write when a read-only successor is at the confirmed word", async () => {
    const name = "ro-archive-settles";
    const rig = await openRig(name, 1411, false);
    await acknowledgeWords(rig, name, 1411, [{ word: null, publishedSeq: 5 }]);
    expect(archivedPositions(rig)).toEqual([5]);
    const { pool, guid } = await takeOver(rig, name, {
      clientId: 1412,
      words: ["tk1", "other window"],
      publishedSeq: 6,
      readOnly: true,
    });
    expectReadOnly(pool, rig.artifactId);
    await expectSettledUnsent(rig, pool, guid);
  });

  it.each([
    { label: "at", seedSeq: 5 },
    { label: "past", seedSeq: 6 },
  ])(
    "releases a window whose only work is a confirmed word onto a read-only successor $label it, and settles with no write",
    async ({ seedSeq }) => {
      const name = `ro-mounted-releases-${String(seedSeq)}`;
      const rig = await openRig(name, 1421, true);
      await acknowledgeWords(rig, name, 1421, [
        { word: null, publishedSeq: 5 },
      ]);
      const { pool, guid } = await takeOver(rig, name, {
        clientId: 1422,
        words: ["tk1", "other window"],
        publishedSeq: seedSeq,
        readOnly: true,
      });
      expectReadOnly(pool, rig.artifactId);
      await waitFor(() =>
        expect(
          rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
        ).toBeNull(),
      );
      expect(shownBy(pool, rig.artifactId)).toEqual([
        PUBLISHED,
        "tk1",
        "other window",
      ]);
      await expectSettledUnsent(rig, pool, guid);
    },
  );

  it("never retires a word the read-only successor does not hold: a word at 8 on a seed at 6 is kept and held", async () => {
    const name = "ro-beyond-seed";
    const rig = await openRig(name, 1431, true);
    await acknowledgeWords(rig, name, 1431, [{ word: null, publishedSeq: 8 }]);
    const { pool, guid } = await takeOver(rig, name, {
      clientId: 1432,
      words: ["other window"],
      publishedSeq: 6,
      readOnly: true,
    });
    expectReadOnly(pool, rig.artifactId);
    await expectKeptHeldUnsent(rig, pool, guid, [8]);
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).not.toBeNull();
  });

  it("keeps and holds a word at 5 on a read-only seed at 4, then releases and settles it with no write when a refresh reaches 6", async () => {
    const name = "ro-behind-then-refreshed";
    const rig = await openRig(name, 1441, true);
    await acknowledgeWords(rig, name, 1441, [{ word: null, publishedSeq: 5 }]);
    const { pool, epoch, guid } = await takeOver(rig, name, {
      clientId: 1442,
      words: ["other window"],
      publishedSeq: 4,
      readOnly: true,
    });
    expectReadOnly(pool, rig.artifactId);
    await expectKeptHeldUnsent(rig, pool, guid, [5]);
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).not.toBeNull();
    await act(async () => {
      deliverPositionedDocUpdate(pool.firstLane, epoch, {
        docGuid: guid,
        update: Y.encodeStateAsUpdate(new Y.Doc()),
        publishedSeq: 6,
      });
      await pool.worker.flush();
    });
    await flushSuccessor(pool);
    await waitFor(() =>
      expect(
        rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
      ).toBeNull(),
    );
    await expectSettledUnsent(rig, pool, guid);
  });

  it("does not release a window that also owes a word the host never confirmed, on a read-only successor past the confirmed word", async () => {
    const name = "ro-owes-unconfirmed";
    const rig = await openRig(name, 1451, true);
    await acknowledgeWords(rig, name, 1451, [{ word: null, publishedSeq: 5 }]);
    const sourceWorker = rig.spy.workers.at(0);
    assertTestFixture(sourceWorker, "expected the computer's worker");
    const fragment = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(fragment, "expected the shown body");
    appendArtifactParagraph(fragment, "tk2");
    await act(async () => {
      await sourceWorker.flush();
    });
    expect(
      rig.sourceHandle.mountedBodyOwesUnacknowledgedWork?.(rig.artifactId),
    ).toBe(true);
    const { pool, guid } = await takeOver(rig, name, {
      clientId: 1452,
      words: ["tk1", "other window"],
      publishedSeq: 9,
      readOnly: true,
    });
    expectReadOnly(pool, rig.artifactId);
    await flushSuccessor(pool);
    expect(sentOnSuccessor(pool, guid)).toHaveLength(0);
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).not.toBeNull();
    const held = rig.sourceHandle.store
      .getState()
      .getArtifactFragment(rig.artifactId);
    assertTestFixture(held, "expected the held display");
    expect(artifactParagraphTexts(held)).toEqual([PUBLISHED, "tk1", "tk2"]);
  });

  it("settles with no write a word confirmed at 5 from an unmounted source on a read-only seed at 6", async () => {
    const name = "ro-unmounted-settles";
    const rig = await openRig(name, 1461, false);
    await acknowledgeWords(rig, name, 1461, [{ word: null, publishedSeq: 5 }]);
    expect(
      rig.registry.heldArtifactBody(rig.epicId, rig.artifactId),
    ).toBeNull();
    const { pool, guid } = await takeOver(rig, name, {
      clientId: 1462,
      words: ["tk1", "other window"],
      publishedSeq: 6,
      readOnly: true,
    });
    expectReadOnly(pool, rig.artifactId);
    await expectSettledUnsent(rig, pool, guid);
  });

  it("keeps a confirmed word that has no position on a read-only seed that states one", async () => {
    const name = "ro-unpositioned";
    const rig = await openRig(name, 1471, false);
    await acknowledgeWords(rig, name, 1471, [
      { word: null, publishedSeq: undefined },
    ]);
    const { pool, guid } = await takeOver(rig, name, {
      clientId: 1472,
      words: ["tk1", "other window"],
      publishedSeq: 99,
      readOnly: true,
    });
    expectReadOnly(pool, rig.artifactId);
    await expectKeptHeldUnsent(rig, pool, guid, [null]);
  });

  it("control: settles a word confirmed at 5 on a writable seed at 6, as before", async () => {
    const name = "writable-control";
    const rig = await openRig(name, 1481, false);
    await acknowledgeWords(rig, name, 1481, [{ word: null, publishedSeq: 5 }]);
    const { pool, guid } = await takeOver(rig, name, {
      clientId: 1482,
      words: ["tk1", "other window"],
      publishedSeq: 6,
    });
    await expectSettledUnsent(rig, pool, guid);
  });
});
