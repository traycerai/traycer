import { RETURN_TO_TARGET_STABILITY_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { useLayoutEffect, type ReactNode } from "react";
import * as Y from "yjs";
import "../../../../../__tests__/test-browser-apis";
import "@vitest/web-worker";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { IHostMessenger } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  type HostRpcRegistry,
} from "@/lib/host";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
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
import { fleetHost } from "@traycer-clients/shared/host-selection/__tests__/selection-authority-harness";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { artifactSubscribeServerFrameSchemaV13 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { epicStatusSubscribeServerFrameSchemaV12 } from "@traycer/protocol/host/epic/status-subscribe";
import type { CreateCommentThreadResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  EpicStatusSnapshotFrame,
  EpicStatusStreamCallbacks,
} from "@traycer-clients/shared/host-transport/epic-status-stream-client";
import type {
  EpicStateDeltaFrame,
  EpicStateStreamCallbacks,
  EpicStateSnapshotFrame,
} from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import type {
  ArtifactStreamClientFactory,
  EpicStateStreamClientFactory,
  EpicStatusStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes";
import type { EpicLaneSelectionSources } from "@/stores/epics/open-epic/runtime/epic-replica-runtime";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import {
  EpicConnectionStatusLine,
  EpicConnectionStatusReader,
} from "@/components/epic-canvas/panels/epic-connection-pill";
import { EpicWriteCommandsDialog } from "@/components/epic-canvas/panels/epic-write-commands-dialog";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  COMMITTED_AT_SEAM,
  openLaneSeam,
} from "@/stores/epics/open-epic/__tests__/lane-seam-rig";
import { CLOUD_LINK_GRACE_MS } from "@/components/epic-canvas/panels/use-cloud-link-grace";
import { LINK_DOWN_ESCALATION_MS } from "@/lib/link-down-escalation";
import { useEpicDurabilityPlane } from "@/components/epic-canvas/panels/epic-durability-plane";
import { useSampledNow } from "@/lib/relative-time";
import { useCreateCommentThreadForClient } from "@/hooks/comments/use-comment-thread-mutations";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { useEpicCommentRoomAvailability } from "@/lib/epic-selectors";
import {
  __getOpenEpicRegistryForTests,
  epicHasUnsyncedEdits,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  __resetAgentActivityStoreForTests,
  __setHostAgentActivityHealthForTests,
} from "@/stores/agent-activity-store";
import {
  installTestOwedBodyWorkOwner,
  openStoreForTestAtHost,
  type OpenStoreForTestOptions,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-durability-open-session";
const BODY_ARTIFACT_ID = "artifact-status-coverage";
const INITIAL_TITLE = "Durability evidence";
const POOL_EPOCH = "pool-mux-epoch-1";
const PRESENCE_HOST_ID = "status-pill-presence-feed";
const COMPUTER_HOST_ID = "status-pill-computer";
const STREAM_DOWN_GRACE_MS = 2_000;
const STALE_AGENT_MESSAGE =
  "Live agent activity is unavailable. Agent status may be stale or unknown until it reconnects.";

interface PresenceHostRouting {
  localHostId: string | null;
  servingHostId: string | null;
}

const presenceHostRouting = vi.hoisted((): PresenceHostRouting => ({
  localHostId: null,
  servingHostId: null,
}));

vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => presenceHostRouting.localHostId,
}));

vi.mock(
  "@/hooks/host/use-notifications-serving-host-entry",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/host/use-notifications-serving-host-entry")
      >();
    const { useState } = await import("react");
    function useMockNotificationsServingHostId(): string | null {
      useState(0);
      return presenceHostRouting.servingHostId;
    }
    return {
      ...actual,
      useNotificationsServingHostId: useMockNotificationsServingHostId,
    };
  },
);

// Captured from the pool's real mux status snapshot case in
// task-read-protocol.task-reads-through-the-pool-s-app-protocol.fences-a-new-pin.test.ts.
// The pool's @1.6 status producer emits cloud durability at the top level and
// does not emit a localProtection answer.
const POOL_SNAPSHOT: EpicStatusSnapshotFrame = parseStatusSnapshot({
  kind: "snapshot",
  authorityEpoch: POOL_EPOCH,
  securityEpoch: 1,
  permissionRole: "editor",
  cloudSyncStatus: "connected",
  dirty: null,
  migration: null,
  deletion: { state: "none" },
  durability: "cloud",
  hasBinaryPayload: false,
});
const UNKNOWN_COMMENT_NOTICE =
  "No reply came back, so this may or may not have gone through.";
function routePresenceFeed(hostId: string | null): void {
  presenceHostRouting.localHostId = hostId;
  presenceHostRouting.servingHostId = hostId;
}

function setStreamDownPresenceFeed(): void {
  routePresenceFeed(PRESENCE_HOST_ID);
  __setHostAgentActivityHealthForTests(PRESENCE_HOST_ID, {
    connectionStatus: "reconnecting",
  });
}

function setHealthyPresenceFeed(): void {
  routePresenceFeed(PRESENCE_HOST_ID);
  __setHostAgentActivityHealthForTests(PRESENCE_HOST_ID, {
    connectionStatus: "open",
    cloudSyncStatus: "connected",
  });
}

function setCloudDownPresenceFeed(): void {
  routePresenceFeed(PRESENCE_HOST_ID);
  __setHostAgentActivityHealthForTests(PRESENCE_HOST_ID, {
    connectionStatus: "open",
    cloudSyncStatus: "disconnected",
  });
}

function statusSnapshotWithArtifactSync(
  authorityEpoch: string,
  rooms: "retrying" | "stopped",
): EpicStatusSnapshotFrame {
  return parseStatusSnapshot({
    ...POOL_SNAPSHOT,
    authorityEpoch,
    artifactSync: { rooms, waitingNewArtifacts: 1 },
  });
}

function statusSnapshotForComputerWithArmedProtection(): EpicStatusSnapshotFrame {
  return parseStatusSnapshot({
    ...POOL_SNAPSHOT,
    authorityEpoch: "computer-armed-status-epoch-1",
    dirty: false,
    localProtection: "armed",
    freshness: {
      kind: "lastCloudSyncAt",
      reconciledAtEpochMs: 1_000,
      state: "current",
    },
  });
}

function advanceClock(milliseconds: number): void {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
}

/** Timeouts at their real pace, which `waitForSettled` can step. */
function useSteppedClock(): void {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout"],
    shouldAdvanceTime: true,
  });
}

function useGraceClock(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

function pillText(): string {
  return pill().getAttribute("data-text") ?? "";
}

interface PillPresentation {
  readonly severity: string | null;
  readonly text: string;
  readonly ariaLabel: string | null;
}

function readPillPresentation(): PillPresentation {
  const probe = pill();
  return {
    severity: probe.getAttribute("data-severity"),
    text: pillText(),
    ariaLabel: probe.getAttribute("aria-label"),
  };
}

async function captureIconOnlySaveStages(
  epicId: string,
  rig: StatusRig,
): Promise<{
  readonly synced: PillPresentation;
  readonly saving: PillPresentation;
}> {
  const view = renderStatusForEpic(epicId, rig.handle, undefined);
  await waitForPill();
  await waitForSyncedPill();
  const synced = readPillPresentation();
  try {
    const commandId = await rig.handle.store.getState().enqueueWriteCommand({
      kind: "update-epic-title",
      title: `${epicId} is saving`,
      updatedAt: 2000,
    });
    if (commandId === null) throw new Error("the title command was not queued");
    await act(async () => {
      await drain(rig.handle);
    });
    expect(rig.handle.store.getState().writeCommands).toContainEqual(
      expect.objectContaining({ commandId, state: "pending" }),
    );
    return { synced, saving: readPillPresentation() };
  } finally {
    view.unmount();
  }
}

function pillLiveRegion(container: HTMLElement): HTMLElement {
  const region = container.querySelector<HTMLElement>(
    '[role="status"][aria-live="polite"]',
  );
  if (region === null) throw new Error("the pill live region was not rendered");
  return region;
}

async function waitForPill(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByTestId("epic-connection-status-probe")).not.toBeNull();
    const directory = getHostBindingSnapshot()?.directory;
    expect(directory?.hasConcludedDiscovery()).toBe(true);
    expect(directory?.isRefreshing()).toBe(false);
  });
  await act(async () => {});
}

/**
 * How long the pill holds "Saving changes" before it may say "All changes
 * synced" (`SYNCED_SETTLE_MS`).
 */
const SYNCED_HOLD_MS = 750;

/**
 * Waits for `check`, stepping the clock over the hold instead of sitting it
 * out. The wait's own limit is on that clock too, so it is counted in steps.
 */
async function waitForSettled(check: () => void): Promise<void> {
  await waitFor(
    () => {
      vi.advanceTimersByTime(SYNCED_HOLD_MS);
      check();
    },
    { timeout: 20 * SYNCED_HOLD_MS },
  );
}

async function waitForSyncedPill(): Promise<void> {
  await waitForSettled(() => {
    expect(pill().getAttribute("data-text")).toBe("All changes synced");
    expect(pill().getAttribute("data-severity")).toBe("steady");
  });
}

function buildRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

const emptyRemoteFetcher = () =>
  Promise.resolve({ kind: "hosts" as const, entries: [] });

function hostMessengerFactory(args: {
  readonly registry: HostRpcRegistry;
}): IHostMessenger<HostRpcRegistry> {
  return new MockHostMessenger<HostRpcRegistry>({
    registry: args.registry,
    requestId: () => "durability-pill-test-request",
    handlers: {
      "host.status": () =>
        Promise.resolve({
          ready: true,
          hostVersion: "1.2.3",
          protocolVersion: { major: 1, minor: 0 },
          busy: false,
          busySessionCount: 0,
          updateProgress: null,
          busyBreakdown: null,
          updateOperation: null,
          updateTransaction: null,
          storeFormats: null,
          install: null,
          processMemory: null,
          crossHostMessaging: null,
          sessions: null,
          updatesExternallyManaged: null,
          previousExit: null,
          recordsHub: false,
        }),
    },
  });
}

interface CapturedArtifactLane {
  readonly artifactId: string;
  readonly authorityEpoch: string;
  readonly callbacks: ArtifactStreamCallbacks;
  readonly updates: Array<{
    readonly docGuid: string;
    readonly update: Uint8Array;
  }>;
}

interface StatusRig {
  readonly handle: OpenedStoreForTest;
  readonly callbacks: EpicStatusStreamCallbacks;
  readonly stateCallbacks: EpicStateStreamCallbacks;
  readonly artifactLanes: CapturedArtifactLane[];
}

function parseStatusSnapshot(
  frame: Record<string, unknown>,
): EpicStatusSnapshotFrame {
  const parsed = epicStatusSubscribeServerFrameSchemaV12.parse(frame);
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a status snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

function stateSnapshot(
  authorityEpoch: string,
  artifactId: string | null,
): EpicStateSnapshotFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch,
    basis: "cold",
    position: 1,
    reconciledWithCloud: true,
    artifactRecords:
      artifactId === null
        ? []
        : [
            {
              kind: "spec",
              id: artifactId,
              folderName: `${artifactId}-folder`,
              title: "Body coverage task",
              createdAt: 1000,
              updatedAt: 1000,
              createdManually: true,
              parentId: null,
              revision: 1,
            },
          ],
    deletedArtifacts: [],
    commentThreads: [],
    epicMeta: {
      revision: 1,
      meta: { title: INITIAL_TITLE, updatedAt: 1000 },
    },
  });
  if (parsed.kind !== "snapshot") {
    throw new Error(`expected a state snapshot, got ${parsed.kind}`);
  }
  return parsed;
}

function statusSnapshotForComputer(): EpicStatusSnapshotFrame {
  return parseStatusSnapshot({
    ...POOL_SNAPSHOT,
    authorityEpoch: "computer-status-epoch-1",
  });
}

function statusSnapshotWithoutDurability(): EpicStatusSnapshotFrame {
  const { durability: _durability, ...unknownSnapshot } = POOL_SNAPSHOT;
  return parseStatusSnapshot({
    ...unknownSnapshot,
    authorityEpoch: "pool-unknown-epoch-1",
  });
}

function statusSnapshotPaused(authorityEpoch: string): EpicStatusSnapshotFrame {
  return parseStatusSnapshot({
    ...POOL_SNAPSHOT,
    authorityEpoch,
    durability: "paused",
    pauseReason: "access-revoked",
  });
}

async function drain(handle: OpenedStoreForTest): Promise<void> {
  await handle.flush();
  await handle.flush();
  await handle.flush();
}

async function editUnacknowledgedStatusBody(
  { handle, artifactLanes }: StatusRig,
  text: string,
): Promise<() => void> {
  const releaseBody = handle.store
    .getState()
    .acquireArtifactBodyLease(BODY_ARTIFACT_ID);
  try {
    await waitFor(() => expect(artifactLanes).toHaveLength(1));
    const lane = artifactLanes.at(0);
    if (lane === undefined) throw new Error("missing artifact lane");
    const seed = new Y.Doc();
    try {
      const frame = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId: BODY_ARTIFACT_ID,
        docGuid: "status-pill-edit-body",
        stateVectorBase64: encodeDocStateVectorBase64(seed),
      });
      if (frame.kind !== "doc") throw new Error("expected body seed");
      await act(async () => {
        lane.callbacks.onConnectionStatus("open", null, null, null);
        lane.callbacks.onDoc(frame, Y.encodeStateAsUpdate(seed));
        await drain(handle);
      });
    } finally {
      seed.destroy();
    }
    const fragment = handle.store
      .getState()
      .getArtifactFragment(BODY_ARTIFACT_ID);
    if (fragment === null) throw new Error("expected a seeded body");
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(text)]);
    await act(async () => {
      fragment.insert(fragment.length, [paragraph]);
      await drain(handle);
    });
    expect(lane.updates).toHaveLength(1);
    return releaseBody;
  } catch (error) {
    releaseBody();
    throw error;
  }
}

function titleDelta(
  authorityEpoch: string,
  title: string,
): EpicStateDeltaFrame {
  const parsed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "delta",
    hasBinaryPayload: false,
    authorityEpoch,
    seq: 2,
    artifactUpserts: [],
    artifactTombstones: [],
    commentThreadUpserts: [],
    commentThreadRemovals: [],
    epicMeta: { revision: 2, meta: { title, updatedAt: 2000 } },
  });
  if (parsed.kind !== "delta") {
    throw new Error("expected an epic title delta");
  }
  return parsed;
}

async function openStatusRig(
  hostId: string,
  snapshot: EpicStatusSnapshotFrame | null,
  writeCommand: OpenStoreForTestOptions["writeCommand"],
  artifactId: string | null,
): Promise<StatusRig> {
  return openStatusRigForEpic({
    epicId: EPIC_ID,
    hostId,
    snapshot,
    writeCommand,
    artifactId,
    stateAuthorityEpoch: snapshot?.authorityEpoch ?? POOL_EPOCH,
  });
}

interface OpenStatusRigForEpicOptions {
  readonly epicId: string;
  readonly hostId: string;
  readonly snapshot: EpicStatusSnapshotFrame | null;
  readonly writeCommand: OpenStoreForTestOptions["writeCommand"];
  readonly artifactId: string | null;
  readonly stateAuthorityEpoch: string;
}

async function openStatusRigForEpic(
  options: OpenStatusRigForEpicOptions,
): Promise<StatusRig> {
  const {
    epicId,
    hostId,
    snapshot,
    writeCommand,
    artifactId,
    stateAuthorityEpoch,
  } = options;
  const laneCallbacks: {
    status: EpicStatusStreamCallbacks | null;
    state: EpicStateStreamCallbacks | null;
  } = { status: null, state: null };
  const artifactLanes: CapturedArtifactLane[] = [];
  const statusFactory: EpicStatusStreamClientFactory = (_epicId, callbacks) => {
    laneCallbacks.status = callbacks;
    return { close: () => undefined };
  };
  const stateFactory: EpicStateStreamClientFactory = (_epicId, callbacks) => {
    laneCallbacks.state = callbacks;
    return { close: () => undefined };
  };
  const artifactFactory: ArtifactStreamClientFactory = ({
    artifactId: subscribedArtifactId,
    authorityEpoch,
    callbacks,
  }) => {
    const lane: CapturedArtifactLane = {
      artifactId: subscribedArtifactId,
      authorityEpoch,
      callbacks,
      updates: [],
    };
    artifactLanes.push(lane);
    return {
      applyUpdate: (docGuid, update) => {
        lane.updates.push({ docGuid, update: update.slice() });
      },
      awareness: () => undefined,
      close: () => undefined,
    };
  };
  const laneSelection: EpicLaneSelectionSources = {
    support: () => "supported",
    subscribeSupport: () => () => undefined,
    unaries: absentLaneUnaries(),
    stateStreamClientFactory: stateFactory,
    statusStreamClientFactory: statusFactory,
    artifactStreamClientFactory: artifactFactory,
  };
  const handle = openStoreForTestAtHost(
    {
      epicId,
      userId: "user-a",
      factories: {
        laneSelection,
      },
      writeCommand,
    },
    hostId,
  );
  const { status: callbacks, state: stateCallbacks } = laneCallbacks;
  if (callbacks === null || stateCallbacks === null) {
    throw new Error("the lane factories did not capture their callbacks");
  }
  useAuthStore.setState({ status: "signed-in" });
  callbacks.onConnectionStatus("open", null, null, null);
  stateCallbacks.onConnectionStatus("open", null, null, null);
  if (snapshot !== null) callbacks.onSnapshot(snapshot, true);
  stateCallbacks.onSnapshot(stateSnapshot(stateAuthorityEpoch, artifactId));
  await drain(handle);
  return { handle, callbacks, stateCallbacks, artifactLanes };
}

function CommentAvailability() {
  const availability = useEpicCommentRoomAvailability();
  return (
    <output data-testid="comment-room-availability">{availability.kind}</output>
  );
}

function StatusPill(props: {
  readonly epicId: string;
  readonly children: ReactNode;
}) {
  const durability = useEpicDurabilityPlane();
  return (
    <>
      <EpicConnectionStatusReader epicId={props.epicId} durability={durability}>
        {(status) => (
          <>
            <div
              data-testid="epic-connection-status-probe"
              data-severity={status.severity}
              data-text={status.text}
              aria-label={status.sentences.join(" ")}
            >
              <EpicConnectionStatusLine status={status} />
            </div>
            <span role="status" aria-live="polite">
              {status.announcement ?? ""}
            </span>
          </>
        )}
      </EpicConnectionStatusReader>
      <CommentAvailability />
      {props.children}
    </>
  );
}

function DurabilityClockProbe(props: { readonly onRender: () => void }) {
  const durability = useEpicDurabilityPlane();
  useLayoutEffect(() => props.onRender());
  return <output data-testid="clock-sentence">{durability?.sentence}</output>;
}

function renderStatus(handle: OpenedStoreForTest, children: ReactNode) {
  return renderStatusForEpic(EPIC_ID, handle, children);
}

interface StatusTreeSession {
  readonly epicId: string;
  readonly handle: OpenEpicStoreHandle;
}

function statusTree(
  session: StatusTreeSession,
  children: ReactNode,
  queryClient: QueryClient,
  runnerHost: MockRunnerHost,
) {
  const { epicId, handle } = session;
  return (
    <RunnerHostProvider runnerHost={runnerHost}>
      <QueryClientProvider client={queryClient}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={hostMessengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={emptyRemoteFetcher}
          fallback={<div data-testid="runtime-fallback">runtime loading</div>}
        >
          <EpicSessionContext.Provider value={handle}>
            <TooltipProvider>
              <StatusPill epicId={epicId}>{children}</StatusPill>
              <Toaster />
            </TooltipProvider>
          </EpicSessionContext.Provider>
        </HostRuntimeProvider>
      </QueryClientProvider>
    </RunnerHostProvider>
  );
}

function renderStatusForEpic(
  epicId: string,
  handle: OpenEpicStoreHandle,
  children: ReactNode,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    statusTree({ epicId, handle }, children, queryClient, buildRunnerHost()),
  );
}

const COMMENT_REQUEST = {
  epicId: EPIC_ID,
  artifactType: "spec" as const,
  artifactId: "artifact-comment-status",
  content: { type: "doc", content: [] },
  quotedText: "",
};

function CommentWriteButton(props: {
  readonly client: HostClient<HostRpcRegistry>;
}) {
  const mutation = useCreateCommentThreadForClient(props.client);
  return (
    <button
      type="button"
      onClick={() =>
        void mutation.mutateAsync({ ...COMMENT_REQUEST }).catch(() => undefined)
      }
    >
      Create comment
    </button>
  );
}

function poolCommentClient(
  answer: () => Promise<CreateCommentThreadResponse>,
): HostClient<HostRpcRegistry> {
  const entry = poolHostDirectoryEntry("wss://pool.test");
  if (entry === null) throw new Error("expected a configured pool entry");
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "pool-comment-write-request",
      handlers: { "epic.createCommentThread": answer },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "pool-comment-test-token",
    }),
  );
  return spine.createRequester(entry);
}

function registerCloseGate(handle: OpenedStoreForTest) {
  const registry = __getOpenEpicRegistryForTests();
  registry.acquireMounted(EPIC_ID, () => handle);
  return registry;
}

function signInForCommentWrite(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: "user-a",
      userName: "User A",
      email: "user-a@example.test",
    },
    { userId: "user-a", username: "user-a" },
    [],
  );
}

const PAUSED_ACCESS_REVOKED = "Sync blocked — access revoked";

/** Everything the pill says: its text and its spoken sentences. */
function pillSurface(): string {
  return `${pillText()} ${pill().getAttribute("aria-label") ?? ""}`;
}

function pill(): HTMLElement {
  return screen.getByTestId("epic-connection-status-probe");
}

function expectNoRedDot(): void {
  expect(pill().innerHTML).not.toContain("bg-red-500");
  expect(pill().innerHTML).not.toContain("bg-destructive");
}

beforeEach(() => {
  useSteppedClock();
  routePresenceFeed(null);
  __resetAgentActivityStoreForTests();
});

afterEach(() => {
  vi.useRealTimers();
  toast.dismiss();
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetAgentActivityStoreForTests();
  routePresenceFeed(null);
  useAuthStore.getState().setSignedOut();
});

describe("open-session durability status in the connection pill", () => {
  it("keeps an abandoned move in the task until it is dismissed", async () => {
    const seam = await openLaneSeam([
      entryOf("a", { title: "base" }),
      entryOf("b", { title: "other" }),
      entryOf("p", {}),
    ]);
    for (const id of ["a", "b", "p"]) seam.records.pin(id);
    const { epicId, store } = seam.handle;
    const registry = __getOpenEpicRegistryForTests();
    registry.acquireMounted(epicId, () => seam.handle);
    try {
      renderStatusForEpic(
        epicId,
        seam.handle,
        <EpicWriteCommandsDialog open onOpenChange={() => undefined} />,
      );

      // The move waits behind a rename that the host has not answered yet.
      const blocker = await act(() =>
        store.getState().enqueueWriteCommand({
          kind: "rename-artifact",
          artifactId: "b",
          title: "blocker",
        }),
      );
      await waitFor(() => expect(seam.requests).toHaveLength(1));
      const move = await act(() =>
        store.getState().enqueueWriteCommand({
          kind: "reparent-artifact",
          artifactId: "a",
          parentId: "p",
        }),
      );
      if (blocker === null || move === null)
        throw new Error("a write was refused at enqueue");

      // Its destination is deleted before its turn comes.
      await act(async () => {
        seam.records.lane.remove([markerOf("p")]);
        seam.records.settle();
        await seam.worker.settle();
        seam.requests[0]?.answer(COMMITTED_AT_SEAM);
        seam.records.lane.upsert([entryOf("b", { title: "blocker" })]);
        seam.records.settle();
        await store.getState().waitForWriteCommand(blocker);
        await seam.worker.settle();
      });
      await waitFor(() => expect(seam.commandOf(move).state).toBe("abandoned"));
      expect(seam.requests).toHaveLength(1);
      expect(seam.refused).toEqual([{ commandId: move, attempt: 1 }]);

      await waitFor(() => expect(pillText()).toBe("Change not saved"));
      expect(pill().getAttribute("data-severity")).toBe("danger");
      const row = screen.getByTestId(`epic-write-command-${move}`);
      expect(within(row).getByText("Move")).toBeTruthy();
      expect(within(row).getByText("Refused")).toBeTruthy();
      // Parking also needs the task's computer to say no agent is working.
      act(() => {
        __setHostAgentActivityHealthForTests(seam.handle.hostId, {
          connectionStatus: "open",
          stateFrameSeenThisEpoch: true,
          servedBy: "local",
        });
      });
      expect.soft(registry.canPark(epicId)).toBe(false);

      fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));

      await waitFor(() =>
        expect(screen.queryByTestId(`epic-write-command-${move}`)).toBeNull(),
      );
      await waitFor(() => expect(pillText()).not.toBe("Change not saved"));
      expect(registry.park(epicId)).toBe(true);
    } finally {
      cleanup();
      registry.disposeAll();
      seam.dispose();
    }
  });

  it("uses the pool's explicit unknown dirty snapshot and keeps renderer edits pending", async () => {
    const rig = await openStatusRig(
      POOL_HOST_ID,
      POOL_SNAPSHOT,
      null,
      BODY_ARTIFACT_ID,
    );
    const { handle } = rig;
    try {
      renderStatus(handle, undefined);
      await waitForSettled(() => {
        expect(pill().getAttribute("aria-label")).toBe("All changes synced");
        expect(
          screen.getByTestId("comment-room-availability").textContent,
        ).toBe("available");
      });
      expect(handle.store.getState().rootDirty).toBeNull();
      expectNoRedDot();

      const releaseBody = await editUnacknowledgedStatusBody(
        rig,
        "Renderer has an unacknowledged edit",
      );
      try {
        expect(handle.store.getState().isDirty).toBe(true);
        await waitFor(() => {
          expect(pill().getAttribute("aria-label")).toBe("Saving changes");
        });
        expectNoRedDot();
      } finally {
        releaseBody();
      }
    } finally {
      handle.dispose();
    }
  });

  it("keeps a sending pool title pending through its matching state frame until the unary answers", async () => {
    const answer = Promise.withResolvers<{ readonly hostId: string }>();
    const { handle, stateCallbacks } = await openStatusRig(
      POOL_HOST_ID,
      POOL_SNAPSHOT,
      () => answer.promise,
      null,
    );
    const registry = registerCloseGate(handle);
    const title = "Title frame before unary";

    try {
      renderStatus(handle, undefined);
      await waitForSettled(() => {
        expect(pill().getAttribute("aria-label")).toBe("All changes synced");
      });

      const commandId = await handle.store.getState().enqueueWriteCommand({
        kind: "update-epic-title",
        title,
        updatedAt: 2000,
      });
      expect(commandId).not.toBeNull();
      await act(async () => {
        await drain(handle);
      });

      const sending = handle.store
        .getState()
        .writeCommands.find((command) => command.commandId === commandId);
      if (sending === undefined)
        throw new Error("the title command was not queued");
      expect(sending.delivery).toBe("sending");
      expect(pill().getAttribute("aria-label")).toBe("Saving changes");
      // Closing now asks: the title is not saved until its answer comes.
      expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(true);

      await act(async () => {
        stateCallbacks.onDelta(titleDelta(POOL_EPOCH, title));
        await drain(handle);
      });
      expect(handle.store.getState().epic.title).toBe(title);
      expect(pill().getAttribute("aria-label")).toBe("Saving changes");
      // Closing now asks: the title is not saved until its answer comes.
      expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(true);

      await act(async () => {
        answer.resolve({ hostId: POOL_HOST_ID });
        await drain(handle);
      });
      await waitForSettled(() => {
        const settled = handle.store
          .getState()
          .writeCommands.find((command) => command.commandId === commandId);
        expect(settled?.state).toBe("committed");
        expect(pill().getAttribute("aria-label")).toBe("All changes synced");
        expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(false);
      });
    } finally {
      registry.disposeAll();
      handle.dispose();
    }
  });

  it("retires a pool title from pending after an independent definitive refusal", async () => {
    const answer = Promise.withResolvers<{ readonly hostId: string }>();
    const { handle } = await openStatusRig(
      POOL_HOST_ID,
      POOL_SNAPSHOT,
      () => answer.promise,
      null,
    );
    const registry = registerCloseGate(handle);
    const title = "Authoritative title after refusal";

    try {
      renderStatus(handle, undefined);
      await waitForSettled(() => {
        expect(pill().getAttribute("aria-label")).toBe("All changes synced");
      });

      const commandId = await handle.store.getState().enqueueWriteCommand({
        kind: "update-epic-title",
        title,
        updatedAt: 2000,
      });
      expect(commandId).not.toBeNull();
      await act(async () => {
        await drain(handle);
      });
      expect(handle.store.getState().epic.title).toBe(title);
      expect(pill().getAttribute("aria-label")).toBe("Saving changes");
      // Closing now asks: the title is not saved until its answer comes.
      expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(true);

      await act(async () => {
        answer.reject(
          new HostRpcError({
            code: "FORBIDDEN",
            message: "The title update was refused",
            requestId: "pool-title-refusal",
            method: "epic.updateTitle",
            fatalDetails: null,
          }),
        );
        await drain(handle);
      });
      await waitFor(() => {
        const settled = handle.store
          .getState()
          .writeCommands.find((command) => command.commandId === commandId);
        expect(settled?.state).toBe("rejected");
        expect(handle.store.getState().epic.title).toBe(INITIAL_TITLE);
        expect(pillText()).toBe("Change not saved");
        expect(pill().getAttribute("data-severity")).toBe("danger");
        expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(false);
      });
    } finally {
      registry.disposeAll();
      handle.dispose();
    }
  });

  it("keeps a served pool body editable while its sync state gates the task pill", async () => {
    const { handle, artifactLanes } = await openStatusRig(
      POOL_HOST_ID,
      POOL_SNAPSHOT,
      null,
      BODY_ARTIFACT_ID,
    );
    const registry = registerCloseGate(handle);
    const releaseBody = handle.store
      .getState()
      .acquireArtifactBodyLease(BODY_ARTIFACT_ID);
    const seed = new Y.Doc();
    try {
      renderStatus(handle, undefined);
      await waitFor(() => expect(artifactLanes).toHaveLength(1));
      const lane = artifactLanes.at(0);
      if (lane === undefined) throw new Error("missing artifact lane");
      const frame = (state: "syncing" | "synced") => {
        const parsed = artifactSubscribeServerFrameSchemaV13.parse({
          kind: "bodySync",
          hasBinaryPayload: false,
          authorityEpoch: lane.authorityEpoch,
          artifactId: BODY_ARTIFACT_ID,
          state,
        });
        if (parsed.kind !== "bodySync") throw new Error("expected body sync");
        return parsed;
      };
      const document = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId: BODY_ARTIFACT_ID,
        docGuid: "pool-body-doc-guid",
        stateVectorBase64: encodeDocStateVectorBase64(seed),
      });
      if (document.kind !== "doc") throw new Error("expected body seed");
      await act(async () => {
        lane.callbacks.onBodySync(frame("syncing"));
        await drain(handle);
      });
      await act(async () => {
        lane.callbacks.onDoc(document, Y.encodeStateAsUpdate(seed));
        await handle.flush();
      });
      await waitFor(() => {
        expect(
          handle.store.getState().getArtifactBodyAvailability(BODY_ARTIFACT_ID),
        ).toBe("ready");
      });
      // The pool restates syncing after the seed. Withhold that frame here.
      expect(pill().getAttribute("aria-label")).not.toBe("All changes synced");
      await act(async () => {
        lane.callbacks.onBodySync(frame("syncing"));
        await drain(handle);
      });
      expect(pill().getAttribute("aria-label")).not.toBe("All changes synced");
      const update = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "docUpdate",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId: BODY_ARTIFACT_ID,
        docGuid: "pool-body-doc-guid",
      });
      if (update.kind !== "docUpdate") throw new Error("expected body update");
      seed.getMap("fixture").set("newer", true);
      await act(async () => {
        lane.callbacks.onDocUpdate(update, Y.encodeStateAsUpdate(seed));
        await drain(handle);
      });
      expect(pill().getAttribute("aria-label")).not.toBe("All changes synced");
      await act(async () => {
        lane.callbacks.onBodySync(frame("synced"));
        await drain(handle);
      });
      await waitForSettled(() =>
        expect(pill().getAttribute("aria-label")).toBe("All changes synced"),
      );
      const fragment = handle.store
        .getState()
        .getArtifactFragment(BODY_ARTIFACT_ID);
      expect(fragment).not.toBeNull();
      await act(async () => {
        lane.callbacks.onBodySync(frame("syncing"));
        await drain(handle);
      });
      expect(pill().getAttribute("aria-label")).toBe("Saving changes");
      expect(
        handle.store.getState().getArtifactFragment(BODY_ARTIFACT_ID),
      ).toBe(fragment);
      expect(
        handle.store.getState().artifactRooms.readOnlyByArtifactId?.[
          BODY_ARTIFACT_ID
        ],
      ).not.toBe(true);
      // Check the replacement seed before the next sync statement.
      seed.getMap("fixture").set("reseeded", true);
      await act(async () => {
        lane.callbacks.onDoc(
          { ...document, stateVectorBase64: encodeDocStateVectorBase64(seed) },
          Y.encodeStateAsUpdate(seed),
        );
        await handle.flush();
      });
      await waitFor(() => {
        const reseeded = handle.store
          .getState()
          .getArtifactFragment(BODY_ARTIFACT_ID);
        expect(reseeded?.doc?.getMap("fixture").get("reseeded")).toBe(true);
      });
      expect(pill().getAttribute("aria-label")).not.toBe("All changes synced");
      await act(async () => {
        lane.callbacks.onBodySync(frame("synced"));
        await drain(handle);
      });
      await waitForSettled(() =>
        expect(pill().getAttribute("aria-label")).toBe("All changes synced"),
      );
    } finally {
      seed.destroy();
      releaseBody();
      registry.disposeAll();
      handle.dispose();
    }
  });

  it("keeps the computer's task pill unchanged when a body is syncing", async () => {
    const { handle, artifactLanes } = await openStatusRig(
      COMPUTER_HOST_ID,
      statusSnapshotForComputerWithArmedProtection(),
      null,
      BODY_ARTIFACT_ID,
    );
    const releaseBody = handle.store
      .getState()
      .acquireArtifactBodyLease(BODY_ARTIFACT_ID);
    const seed = new Y.Doc();
    try {
      renderStatus(handle, undefined);
      await waitFor(() => expect(artifactLanes).toHaveLength(1));
      const lane = artifactLanes.at(0);
      if (lane === undefined) throw new Error("missing artifact lane");
      const doc = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: lane.authorityEpoch,
        artifactId: BODY_ARTIFACT_ID,
        docGuid: "computer-doc",
        stateVectorBase64: encodeDocStateVectorBase64(seed),
      });
      const syncing = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "bodySync",
        hasBinaryPayload: false,
        authorityEpoch: lane.authorityEpoch,
        artifactId: BODY_ARTIFACT_ID,
        state: "syncing",
      });
      if (doc.kind !== "doc" || syncing.kind !== "bodySync")
        throw new Error("unexpected frame");
      await act(async () => {
        lane.callbacks.onDoc(doc, Y.encodeStateAsUpdate(seed));
        await drain(handle);
      });
      await waitForSettled(() =>
        expect(pill().getAttribute("aria-label")).toBe("All changes synced"),
      );
      await act(async () => {
        lane.callbacks.onBodySync(syncing);
        await drain(handle);
      });
      expect(pill().getAttribute("aria-label")).toBe("All changes synced");
    } finally {
      seed.destroy();
      releaseBody();
      handle.dispose();
    }
  });

  it('says "Saving changes" until an edit the computer refused is stored and synced', async () => {
    const rig = await openStatusRig(
      COMPUTER_HOST_ID,
      statusSnapshotForComputerWithArmedProtection(),
      null,
      BODY_ARTIFACT_ID,
    );
    const { handle, callbacks, artifactLanes } = rig;
    installTestOwedBodyWorkOwner(handle);
    const texts: string[] = [];
    // The hover text: the drawn state holds "Saving changes" a moment longer.
    const hover = (): string => pill().getAttribute("aria-label") ?? "";
    const watched = handle.store.subscribe(() => {
      const probe = screen.queryByTestId("epic-connection-status-probe");
      if (probe !== null) texts.push(probe.getAttribute("aria-label") ?? "");
    });
    let releaseBody = (): void => undefined;
    const reopened = new Y.Doc();
    try {
      renderStatus(handle, undefined);
      await waitForPill();
      await waitForSyncedPill();
      releaseBody = await editUnacknowledgedStatusBody(rig, "Typed text");
      expect(hover()).toBe("Saving changes");

      // A full disk: the computer cannot store the edit and opens the
      // document again from what it has, without the edit.
      const lane = artifactLanes[0];
      const address = {
        authorityEpoch: lane.authorityEpoch,
        artifactId: BODY_ARTIFACT_ID,
      };
      const unavailable = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "unavailable",
        ...address,
        code: "bodyUnavailable",
        reason: "log write",
        terminal: false,
        hasBinaryPayload: false,
      });
      const doc = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "doc",
        ...address,
        docGuid: "status-pill-reopened-body",
        stateVectorBase64: encodeDocStateVectorBase64(reopened),
        hasBinaryPayload: true,
      });
      if (unavailable.kind !== "unavailable" || doc.kind !== "doc")
        throw new Error("unexpected frame");
      texts.length = 0;
      await act(async () => {
        lane.callbacks.onUnavailable(unavailable);
        await drain(handle);
      });
      texts.push(hover());
      await act(async () => {
        lane.callbacks.onDoc(doc, Y.encodeStateAsUpdate(reopened));
        await drain(handle);
      });
      await waitFor(() =>
        expect(lane.updates.at(-1)?.docGuid).toBe("status-pill-reopened-body"),
      );
      expect(hover()).toBe("Saving changes");

      // Stored on the computer, not sent on yet.
      for (const { docGuid, update } of lane.updates)
        if (docGuid === doc.docGuid) Y.applyUpdate(reopened, update);
      const ack = artifactSubscribeServerFrameSchemaV13.parse({
        kind: "docAck",
        ...address,
        docGuid: doc.docGuid,
        coverageStateVectorBase64: encodeDocStateVectorBase64(reopened),
        hasBinaryPayload: false,
      });
      if (ack.kind !== "docAck") throw new Error("expected an ack");
      const dirty = (value: boolean) => {
        const frame = epicStatusSubscribeServerFrameSchemaV12.parse({
          kind: "dirtyChanged",
          authorityEpoch: lane.authorityEpoch,
          dirty: value,
          hasBinaryPayload: false,
        });
        if (frame.kind !== "dirtyChanged")
          throw new Error("expected a dirty change");
        return frame;
      };
      await act(async () => {
        callbacks.onTransition(dirty(true), true);
        lane.callbacks.onDocAck(ack);
        await drain(handle);
      });
      expect(handle.store.getState().isDirty).toBe(false);
      expect(hover()).toBe("Saving changes");
      expect(texts).not.toContain("All changes synced");

      await act(async () => {
        callbacks.onTransition(dirty(false), true);
        await drain(handle);
      });
      await waitForSyncedPill();
    } finally {
      watched();
      reopened.destroy();
      releaseBody();
      handle.dispose();
    }
  });

  it.each(["released", "disconnected"] as const)(
    "clears an early body-sync state when the unseeded lane is %s",
    async (reason) => {
      const { handle, artifactLanes } = await openStatusRig(
        POOL_HOST_ID,
        POOL_SNAPSHOT,
        null,
        BODY_ARTIFACT_ID,
      );
      const releaseBody = handle.store
        .getState()
        .acquireArtifactBodyLease(BODY_ARTIFACT_ID);
      try {
        await waitFor(() => expect(artifactLanes).toHaveLength(1));
        const lane = artifactLanes.at(0);
        if (lane === undefined) throw new Error("missing artifact lane");
        const syncing = artifactSubscribeServerFrameSchemaV13.parse({
          kind: "bodySync",
          hasBinaryPayload: false,
          authorityEpoch: lane.authorityEpoch,
          artifactId: BODY_ARTIFACT_ID,
          state: "syncing",
        });
        if (syncing.kind !== "bodySync") throw new Error("expected body sync");
        await act(async () => {
          lane.callbacks.onBodySync(syncing);
          await drain(handle);
        });
        expect(
          handle.store.getState().artifactRooms.bodySyncingByArtifactId[
            BODY_ARTIFACT_ID
          ],
        ).toBe(true);
        await act(async () => {
          if (reason === "released") releaseBody();
          else
            lane.callbacks.onConnectionStatus("reconnecting", null, null, null);
          await drain(handle);
        });
        expect(
          handle.store.getState().artifactRooms.bodySyncingByArtifactId[
            BODY_ARTIFACT_ID
          ],
        ).toBeUndefined();
      } finally {
        if (reason !== "released") releaseBody();
        handle.dispose();
      }
    },
  );

  it.each([
    { order: "reflected update before coverage", coverageFirst: false },
    { order: "coverage before reflected update", coverageFirst: true },
  ])(
    "settles pool body coverage after reconnect and fresh status ($order)",
    async ({ coverageFirst }) => {
      const { handle, callbacks, stateCallbacks, artifactLanes } =
        await openStatusRig(
          POOL_HOST_ID,
          POOL_SNAPSHOT,
          null,
          BODY_ARTIFACT_ID,
        );
      const registry = registerCloseGate(handle);
      const releaseBody = handle.store
        .getState()
        .acquireArtifactBodyLease(BODY_ARTIFACT_ID);

      try {
        renderStatus(handle, undefined);
        await waitFor(() => {
          expect(artifactLanes).toHaveLength(1);
        });

        const lane = artifactLanes.at(0);
        if (lane === undefined)
          throw new Error("artifact stream was not opened");
        const seed = new Y.Doc();
        const seedUpdate = Y.encodeStateAsUpdate(seed);
        const document = artifactSubscribeServerFrameSchemaV13.parse({
          kind: "doc",
          hasBinaryPayload: true,
          authorityEpoch: lane.authorityEpoch,
          artifactId: BODY_ARTIFACT_ID,
          docGuid: "pool-body-doc-guid",
          stateVectorBase64: encodeDocStateVectorBase64(seed),
        });
        if (document.kind !== "doc")
          throw new Error("expected body seed frame");
        lane.callbacks.onDoc(document, seedUpdate);
        await drain(handle);
        seed.destroy();

        const fragment = handle.store
          .getState()
          .getArtifactFragment(BODY_ARTIFACT_ID);
        if (fragment === null || fragment.doc === null) {
          throw new Error("body doc was not materialized from the pool stream");
        }
        const paragraph = new Y.XmlElement("paragraph");
        paragraph.insert(0, [new Y.XmlText("Unacknowledged body edit")]);
        fragment.insert(0, [paragraph]);
        await act(async () => {
          await drain(handle);
        });

        await waitFor(() => {
          expect(pill().getAttribute("aria-label")).toBe("Saving changes");
          expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(true);
        });

        await act(async () => {
          callbacks.onConnectionStatus("reconnecting", null, null, null);
          stateCallbacks.onConnectionStatus("reconnecting", null, null, null);
          lane.callbacks.onConnectionStatus("reconnecting", null, null, null);
          await drain(handle);
        });
        expect(pillText()).toBe("Reconnecting…");
        expect(pill().getAttribute("data-severity")).toBe("warning");
        expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(true);

        await act(async () => {
          callbacks.onConnectionStatus("open", null, null, null);
          stateCallbacks.onConnectionStatus("open", null, null, null);
          lane.callbacks.onConnectionStatus("open", null, null, null);
          callbacks.onSnapshot(POOL_SNAPSHOT, true);
          stateCallbacks.onSnapshot(
            stateSnapshot(POOL_EPOCH, BODY_ARTIFACT_ID),
          );
          await drain(handle);
        });
        expect(lane.updates).toHaveLength(1);
        const sameGuidReseed = new Y.Doc();
        Y.applyUpdate(sameGuidReseed, seedUpdate);
        const reseed = artifactSubscribeServerFrameSchemaV13.parse({
          kind: "doc",
          hasBinaryPayload: true,
          authorityEpoch: lane.authorityEpoch,
          artifactId: BODY_ARTIFACT_ID,
          docGuid: "pool-body-doc-guid",
          stateVectorBase64: encodeDocStateVectorBase64(sameGuidReseed),
        });
        if (reseed.kind !== "doc") {
          throw new Error("expected the same-GUID reconnect seed");
        }
        await act(async () => {
          lane.callbacks.onDoc(reseed, seedUpdate);
          await drain(handle);
        });
        await waitFor(() => expect(lane.updates).toHaveLength(2));
        const resent = lane.updates.at(1);
        if (resent === undefined)
          throw new Error("expected the resent body batch");

        expect(pill().getAttribute("aria-label")).toBe("Saving changes");
        expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(true);

        const hostBody = new Y.Doc();
        Y.applyUpdate(hostBody, seedUpdate);
        Y.applyUpdate(hostBody, resent.update);
        const update = artifactSubscribeServerFrameSchemaV13.parse({
          kind: "docUpdate",
          hasBinaryPayload: true,
          authorityEpoch: lane.authorityEpoch,
          artifactId: BODY_ARTIFACT_ID,
          docGuid: resent.docGuid,
        });
        if (update.kind !== "docUpdate") {
          throw new Error("expected reflected body update frame");
        }
        const ack = artifactSubscribeServerFrameSchemaV13.parse({
          kind: "docAck",
          hasBinaryPayload: false,
          authorityEpoch: lane.authorityEpoch,
          artifactId: BODY_ARTIFACT_ID,
          docGuid: resent.docGuid,
          coverageStateVectorBase64: encodeDocStateVectorBase64(hostBody),
        });
        if (ack.kind !== "docAck")
          throw new Error("expected doc coverage frame");

        const reflectBody = async (): Promise<void> => {
          await act(async () => {
            lane.callbacks.onDocUpdate(update, resent.update);
            await drain(handle);
          });
        };
        const acknowledgeCoverage = async (): Promise<void> => {
          await act(async () => {
            lane.callbacks.onDocAck(ack);
            await drain(handle);
          });
        };

        if (coverageFirst) {
          await acknowledgeCoverage();
          await waitForSettled(() => {
            expect(pill().getAttribute("aria-label")).toBe(
              "All changes synced",
            );
            expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(false);
          });
          await reflectBody();
        } else {
          await reflectBody();
          expect(pill().getAttribute("aria-label")).toBe("Saving changes");
          expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(true);
          await acknowledgeCoverage();
        }

        await waitForSettled(() => {
          expect(pill().getAttribute("aria-label")).toBe("All changes synced");
          expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(false);
        });
        sameGuidReseed.destroy();
        hostBody.destroy();
      } finally {
        releaseBody();
        registry.disposeAll();
        handle.dispose();
      }
    },
  );

  it.each([
    { order: "status first", statusFirst: true },
    { order: "comment first", statusFirst: false },
  ])(
    "shows a pending pool comment without guarding tab close ($order)",
    async ({ statusFirst }) => {
      const { handle, callbacks } = await openStatusRig(
        POOL_HOST_ID,
        statusFirst ? POOL_SNAPSHOT : null,
        null,
        null,
      );
      const registry = registerCloseGate(handle);
      const answer = Promise.withResolvers<CreateCommentThreadResponse>();
      const client = poolCommentClient(() => answer.promise);
      signInForCommentWrite();

      try {
        renderStatus(handle, <CommentWriteButton client={client} />);
        const button = await screen.findByRole("button", {
          name: "Create comment",
        });
        await waitForSettled(() => {
          expect(
            pill().getAttribute("aria-label") === "All changes synced",
          ).toBe(statusFirst);
        });

        fireEvent.click(button);
        await waitFor(() => {
          expect(pill().getAttribute("aria-label")).toBe("Saving changes");
        });
        expect(epicHasUnsyncedEdits(EPIC_ID)).toBe(false);

        if (!statusFirst) {
          await act(async () => {
            callbacks.onSnapshot(POOL_SNAPSHOT, true);
            await drain(handle);
          });
          expect(handle.store.getState().hasFreshCloudSyncStatus).toBe(true);
          expect(pill().getAttribute("aria-label")).toBe("Saving changes");
        }

        act(() => {
          answer.resolve({
            threadId: "thread-comment-status",
            commentId: "comment-1",
          });
        });
        await waitForSettled(() => {
          expect(pill().getAttribute("aria-label")).toBe("All changes synced");
        });
      } finally {
        registry.disposeAll();
      }
    },
  );

  it.each([
    { session: "attached", detach: false },
    { session: "detached", detach: true },
  ])(
    "reports a transient unknown pool comment on a $session session",
    async ({ detach }) => {
      const { handle } = await openStatusRig(
        POOL_HOST_ID,
        POOL_SNAPSHOT,
        null,
        null,
      );
      const registry = registerCloseGate(handle);
      const answer = Promise.withResolvers<CreateCommentThreadResponse>();
      const send = vi.fn(() => answer.promise);
      const client = poolCommentClient(send);
      signInForCommentWrite();

      try {
        renderStatus(handle, <CommentWriteButton client={client} />);
        await waitForSyncedPill();
        fireEvent.click(
          await screen.findByRole("button", { name: "Create comment" }),
        );
        await waitFor(() => {
          expect(send).toHaveBeenCalledOnce();
          expect(pill().getAttribute("aria-label")).toBe("Saving changes");
        });

        if (detach) {
          await act(async () => {
            handle.detachTransport();
            await drain(handle);
          });
        }

        act(() => {
          answer.reject(
            new HostTransportFailureError({
              code: "RPC_ERROR",
              message: "response was lost after dispatch",
              requestId: "pool-comment-request",
              method: "epic.createCommentThread",
              fatalDetails: null,
            }),
          );
        });

        await screen.findByText(UNKNOWN_COMMENT_NOTICE);
        const notice = toast
          .getToasts()
          .find(
            (entry) =>
              "title" in entry && entry.title === UNKNOWN_COMMENT_NOTICE,
          );
        if (notice === undefined || !("title" in notice)) {
          throw new Error("expected the indeterminate outcome toast");
        }
        expect(notice.id).toMatch(/^owner-host-batch-result:\d+$/);
        expect(notice.duration).toBeUndefined();
        expect(handle.store.getState().poolCommentWrites.size).toBe(0);
        if (!detach) {
          await waitForSyncedPill();
          expect(pill().getAttribute("aria-label")).toBe("All changes synced");
        }
      } finally {
        registry.disposeAll();
      }
    },
  );

  it("keeps the computer's omitted backup leg unknown beside positive cloud durability", async () => {
    const { handle } = await openStatusRig(
      "computer-serving-epic",
      statusSnapshotForComputer(),
      null,
      null,
    );
    try {
      renderStatus(handle, undefined);
      await waitFor(() => {
        expect(pill().getAttribute("aria-label")).toBe(
          "New edits — backup status unknown",
        );
      });
      expectNoRedDot();
    } finally {
      handle.dispose();
    }
  });

  it("skips the clock without a shown reconciliation time and resumes when one appears", async () => {
    const { handle, callbacks } = await openStatusRig(
      "computer-serving-epic",
      statusSnapshotForComputerWithArmedProtection(),
      null,
      null,
    );
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    const clock = renderHook(useSampledNow);
    const renders = vi.fn();
    try {
      renderStatus(handle, <DurabilityClockProbe onRender={renders} />);
      await waitForPill();
      const clockBefore = clock.result.current;
      renders.mockClear();

      advanceClock(60_000);

      expect(clock.result.current).not.toBe(clockBefore);
      expect(renders).not.toHaveBeenCalled();
      expect(screen.getByTestId("clock-sentence").textContent).not.toContain(
        "synced now",
      );

      const reconciledAtEpochMs = Date.now();
      await act(async () => {
        callbacks.onSnapshot(
          parseStatusSnapshot({
            ...POOL_SNAPSHOT,
            authorityEpoch: "computer-time-epoch-2",
            dirty: false,
            localProtection: "armed",
            freshness: {
              kind: "lastCloudSyncAt",
              reconciledAtEpochMs,
              state: "stale",
            },
          }),
          true,
        );
        await drain(handle);
      });
      expect(screen.getByTestId("clock-sentence").textContent).toContain(
        "synced now",
      );
      renders.mockClear();

      advanceClock(60_000);

      expect(screen.getByTestId("clock-sentence").textContent).toContain(
        "synced 1m",
      );
      expect(renders).toHaveBeenCalled();
    } finally {
      cleanup();
      handle.dispose();
    }
  });

  it("keeps an omitted negotiated pool durability leg unknown", async () => {
    const { handle } = await openStatusRig(
      POOL_HOST_ID,
      statusSnapshotWithoutDurability(),
      null,
      null,
    );
    try {
      renderStatus(handle, undefined);
      await waitFor(() => {
        expect(pill().getAttribute("aria-label")).toContain(
          "Storage status unknown",
        );
      });
      expect(pill().getAttribute("aria-label")).not.toContain(
        "All changes synced",
      );
      expect(pillText()).toContain("Storage status unknown");
      expect(pill().getAttribute("data-severity")).toBe("warning");
      expectNoRedDot();
    } finally {
      handle.dispose();
    }
  });

  it("keeps pool artifact saving and synced icon-only while stream-down stays secondary", async () => {
    const answer = Promise.withResolvers<{ readonly hostId: string }>();
    const rig = await openStatusRig(
      POOL_HOST_ID,
      POOL_SNAPSHOT,
      () => answer.promise,
      null,
    );
    setHealthyPresenceFeed();

    try {
      const rendered = renderStatus(rig.handle, undefined);
      await waitForPill();
      await waitForSyncedPill();
      useGraceClock();
      act(() => {
        setStreamDownPresenceFeed();
      });
      advanceClock(STREAM_DOWN_GRACE_MS);

      expect(pill().getAttribute("data-severity")).toBe("steady");
      expect(pillText()).toBe("All changes synced");
      expect(pill().getAttribute("aria-label")).toContain("All changes synced");
      expect(pill().getAttribute("aria-label")).toContain(STALE_AGENT_MESSAGE);
      expect(pillLiveRegion(rendered.container).textContent).toBe("");

      useSteppedClock();
      const statusLine = screen.getByTestId("epic-connection-status");
      expect(statusLine.textContent).toContain("All changes synced");
      expect(statusLine.textContent).toContain(STALE_AGENT_MESSAGE);

      const commandId = await rig.handle.store.getState().enqueueWriteCommand({
        kind: "update-epic-title",
        title: "Pool title still saving",
        updatedAt: 2000,
      });
      if (commandId === null)
        throw new Error("the title command was not queued");
      await act(async () => {
        await drain(rig.handle);
      });
      expect(pill().getAttribute("data-severity")).toBe("activity");
      expect(pillText()).toBe("Saving changes");
      expect(pill().getAttribute("aria-label")).toContain("Saving changes");
      expect(pill().getAttribute("aria-label")).toContain(STALE_AGENT_MESSAGE);
      expect(pillLiveRegion(rendered.container).textContent).toBe("");

      await act(async () => {
        rig.stateCallbacks.onDelta(
          titleDelta(POOL_EPOCH, "Pool title still saving"),
        );
        await drain(rig.handle);
        answer.resolve({ hostId: POOL_HOST_ID });
        await drain(rig.handle);
      });
      await waitForSyncedPill();

      const settled = rig.handle.store
        .getState()
        .writeCommands.find((command) => command.commandId === commandId);
      expect(settled?.state).toBe("committed");
      expect(pill().getAttribute("data-severity")).toBe("steady");
      expect(pillText()).toBe("All changes synced");
      expect(pill().getAttribute("aria-label")).toContain("All changes synced");
      expect(pill().getAttribute("aria-label")).toContain(STALE_AGENT_MESSAGE);
      expect(pillLiveRegion(rendered.container).textContent).toBe("");
    } finally {
      rig.handle.dispose();
    }
  });

  it("keeps ordinary pool and computer save visuals icon-only", async () => {
    const poolAnswer = Promise.withResolvers<{ readonly hostId: string }>();
    const computerAnswer = Promise.withResolvers<{ readonly hostId: string }>();
    const poolWrite = vi.fn(() => poolAnswer.promise);
    const computerWrite = vi.fn(() => computerAnswer.promise);
    const poolRig = await openStatusRigForEpic({
      epicId: "status-pill-icon-only-pool",
      hostId: POOL_HOST_ID,
      snapshot: POOL_SNAPSHOT,
      writeCommand: poolWrite,
      artifactId: null,
      stateAuthorityEpoch: POOL_EPOCH,
    });
    const computerRig = await openStatusRigForEpic({
      epicId: "status-pill-icon-only-computer",
      hostId: COMPUTER_HOST_ID,
      snapshot: statusSnapshotForComputerWithArmedProtection(),
      writeCommand: computerWrite,
      artifactId: null,
      stateAuthorityEpoch: "computer-armed-status-epoch-1",
    });

    try {
      routePresenceFeed(null);
      const poolStages = await captureIconOnlySaveStages(
        "status-pill-icon-only-pool",
        poolRig,
      );
      const computerStages = await captureIconOnlySaveStages(
        "status-pill-icon-only-computer",
        computerRig,
      );

      expect(poolWrite).toHaveBeenCalledOnce();
      expect(computerWrite).toHaveBeenCalledOnce();
      expect(poolStages.synced).toEqual(computerStages.synced);
      expect(poolStages.saving).toEqual(computerStages.saving);
      expect(poolStages.synced.text).toBe("All changes synced");
      expect(poolStages.saving.text).toBe("Saving changes");
      expect(poolStages.synced.severity).toBe("steady");
      expect(poolStages.saving.severity).toBe("activity");
    } finally {
      poolRig.handle.dispose();
      computerRig.handle.dispose();
      poolAnswer.resolve({ hostId: POOL_HOST_ID });
      computerAnswer.resolve({ hostId: COMPUTER_HOST_ID });
    }
  });

  it("keeps an existing artifact-sync warning ahead of pool stream-down", async () => {
    const epicId = "status-pill-stopped-warning";
    const control = await openStatusRigForEpic({
      epicId,
      hostId: POOL_HOST_ID,
      snapshot: POOL_SNAPSHOT,
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: POOL_EPOCH,
    });
    const artifactSync = await openStatusRigForEpic({
      epicId,
      hostId: POOL_HOST_ID,
      snapshot: statusSnapshotWithArtifactSync(POOL_EPOCH, "stopped"),
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: POOL_EPOCH,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = buildRunnerHost();
    setHealthyPresenceFeed();

    try {
      const rendered = render(
        statusTree(
          { epicId, handle: control.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      await waitForPill();
      useGraceClock();
      act(() => {
        setStreamDownPresenceFeed();
      });
      rendered.rerender(
        statusTree(
          { epicId, handle: artifactSync.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      advanceClock(CLOUD_LINK_GRACE_MS);

      expect(pill().getAttribute("data-severity")).toBe("warning");
      expect(pillText()).not.toBe("Agent status may be stale");
      expect(pill().getAttribute("aria-label")).toContain(STALE_AGENT_MESSAGE);
      expect(pillLiveRegion(rendered.container).textContent).toContain(
        STALE_AGENT_MESSAGE,
      );

      vi.useRealTimers();
      expect(
        screen.getByTestId("epic-connection-status").textContent,
      ).toContain(STALE_AGENT_MESSAGE);
    } finally {
      control.handle.dispose();
      artifactSync.handle.dispose();
    }
  });

  it("leaves the artifact-sync retry activity tie ahead of pool stream-down", async () => {
    const epicId = "status-pill-retry-activity";
    const control = await openStatusRigForEpic({
      epicId,
      hostId: POOL_HOST_ID,
      snapshot: POOL_SNAPSHOT,
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: POOL_EPOCH,
    });
    const artifactSync = await openStatusRigForEpic({
      epicId,
      hostId: POOL_HOST_ID,
      snapshot: statusSnapshotWithArtifactSync(POOL_EPOCH, "retrying"),
      writeCommand: null,
      artifactId: BODY_ARTIFACT_ID,
      stateAuthorityEpoch: POOL_EPOCH,
    });
    const releaseBody = await editUnacknowledgedStatusBody(
      artifactSync,
      "A local edit is saving",
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = buildRunnerHost();
    setHealthyPresenceFeed();

    try {
      const rendered = render(
        statusTree(
          { epicId, handle: control.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      await waitForPill();
      useGraceClock();
      act(() => {
        setStreamDownPresenceFeed();
      });
      rendered.rerender(
        statusTree(
          { epicId, handle: artifactSync.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      advanceClock(CLOUD_LINK_GRACE_MS);

      expect(pill().getAttribute("data-severity")).toBe("activity");
      expect(pillText()).not.toBe("Agent status may be stale");
      expect(pill().getAttribute("aria-label")).toContain(STALE_AGENT_MESSAGE);
      expect(pillLiveRegion(rendered.container).textContent).toBe("");
    } finally {
      releaseBody();
      control.handle.dispose();
      artifactSync.handle.dispose();
    }
  });

  it("keeps cloud-down as the presence winner on a pool-served session", async () => {
    const rig = await openStatusRig(POOL_HOST_ID, POOL_SNAPSHOT, null, null);
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost(COMPUTER_HOST_ID, "remote")],
      readyComputers: [COMPUTER_HOST_ID],
    });
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: COMPUTER_HOST_ID,
    });
    setHealthyPresenceFeed();

    try {
      const rendered = renderStatus(rig.handle, undefined);
      await waitForPill();
      await waitForSyncedPill();
      useGraceClock();
      act(() => {
        setCloudDownPresenceFeed();
      });
      advanceClock(CLOUD_LINK_GRACE_MS);

      expect(pill().getAttribute("data-severity")).toBe("warning");
      expect(pillText()).toBe("Remote agent status unavailable");
      expect(pill().getAttribute("aria-label")).toContain(
        "This device can’t reach the cloud right now",
      );
      expect(pillLiveRegion(rendered.container).textContent).toContain(
        "This device can’t reach the cloud right now",
      );
    } finally {
      rig.handle.dispose();
    }
  });

  it.each([{ route: "computer" }, { route: "pool" }])(
    "keeps computer stream-down visible when the account route says $route",
    async ({ route }) => {
      const rig = await openStatusRig(
        COMPUTER_HOST_ID,
        statusSnapshotForComputerWithArmedProtection(),
        null,
        null,
      );
      const authority = mountTestSelectionAuthority({
        hosts: [fleetHost(COMPUTER_HOST_ID, "remote")],
        readyComputers: [COMPUTER_HOST_ID],
      });
      expect(authority.snapshot().servingPeer).toEqual({
        kind: "computer",
        hostId: COMPUTER_HOST_ID,
      });
      if (route === "pool") {
        act(() => {
          expect(authority.goCold(COMPUTER_HOST_ID).servingPeer).toEqual({
            kind: "pool",
          });
        });
      }
      setHealthyPresenceFeed();

      try {
        const rendered = renderStatus(rig.handle, undefined);
        await waitForPill();
        await waitForSyncedPill();
        useGraceClock();
        act(() => {
          setStreamDownPresenceFeed();
        });
        advanceClock(STREAM_DOWN_GRACE_MS);

        expect(pill().getAttribute("data-severity")).toBe("warning");
        expect(pillText()).toBe("Agent status may be stale");
        expect(pill().getAttribute("aria-label")).toContain(
          STALE_AGENT_MESSAGE,
        );
        expect(pillLiveRegion(rendered.container).textContent).toContain(
          STALE_AGENT_MESSAGE,
        );
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it.each([
    { route: "computer", hostId: COMPUTER_HOST_ID },
    { route: "pool", hostId: POOL_HOST_ID },
  ])(
    "names a connection problem on the $route during a migration only when the connection is down",
    async ({ hostId }) => {
      // Healthy, the server states no cloud sync until the task is migrated.
      const migrating = (cloudSyncStatus: "disconnected" | "reconnecting") =>
        parseStatusSnapshot({
          ...POOL_SNAPSHOT,
          cloudSyncStatus,
          migration: {
            state: "running",
            progress: { phase: "prepare", chunksDone: 0, chunksTotal: 1 },
          },
          deletion: { state: "unknown" },
        });
      const rig = await openStatusRig(
        hostId,
        migrating("disconnected"),
        null,
        null,
      );
      try {
        // As the task's menu reads it until the task has loaded.
        renderStatus(
          rig.handle,
          <EpicConnectionStatusReader epicId={EPIC_ID} durability={null}>
            {(status) => (
              <output data-testid="unloaded-status">{status.text}</output>
            )}
          </EpicConnectionStatusReader>,
        );
        const shown = () => screen.getByTestId("unloaded-status").textContent;
        await waitForPill();
        useGraceClock();
        // Its records are withheld until the migration is done.
        act(() => {
          rig.stateCallbacks.onConnectionStatus(
            "reconnecting",
            null,
            null,
            null,
          );
        });
        advanceClock(LINK_DOWN_ESCALATION_MS);
        expect(shown()).toBe("Connected");

        act(() => {
          rig.callbacks.onSnapshot(migrating("reconnecting"), false);
        });
        expect(shown()).toBe("Connecting…");
        advanceClock(LINK_DOWN_ESCALATION_MS);
        expect(shown()).toBe("Still connecting…");

        // What the last connection said of the cloud says nothing of this one.
        act(() => {
          rig.callbacks.onConnectionStatus("reconnecting", null, null, null);
          rig.callbacks.onConnectionStatus("open", null, null, null);
        });
        expect(shown()).toBe("Connected");

        act(() => {
          rig.callbacks.onSnapshot(migrating("disconnected"), false);
        });
        expect(shown()).toBe("Connected");

        act(() => {
          rig.callbacks.onConnectionStatus("reconnecting", null, null, null);
        });
        expect(shown()).toBe("Connecting…");
      } finally {
        rig.handle.dispose();
      }
    },
  );

  it("follows the published handle across computer, pool and computer without restarting the feed grace", async () => {
    const epicId = "status-pill-serving-handle-transition";
    const computerA = await openStatusRigForEpic({
      epicId,
      hostId: COMPUTER_HOST_ID,
      snapshot: statusSnapshotForComputerWithArmedProtection(),
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: "computer-armed-status-epoch-1",
    });
    const poolCandidate = await openStatusRigForEpic({
      epicId,
      hostId: POOL_HOST_ID,
      snapshot: null,
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: POOL_EPOCH,
    });
    const computerB = await openStatusRigForEpic({
      epicId,
      hostId: COMPUTER_HOST_ID,
      snapshot: null,
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: "computer-armed-status-epoch-1",
    });
    const authority = mountTestSelectionAuthority({
      hosts: [fleetHost(COMPUTER_HOST_ID, "remote")],
      authenticatedSessions: true,
      readyComputers: [COMPUTER_HOST_ID],
    });
    expect(authority.snapshot().servingPeer).toEqual({
      kind: "computer",
      hostId: COMPUTER_HOST_ID,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = buildRunnerHost();
    setHealthyPresenceFeed();

    try {
      const rendered = render(
        statusTree(
          { epicId, handle: computerA.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      await waitForPill();
      await waitForSyncedPill();
      useGraceClock();
      act(() => {
        setStreamDownPresenceFeed();
      });
      advanceClock(STREAM_DOWN_GRACE_MS);
      expect(pill().getAttribute("data-severity")).toBe("warning");
      expect(pillText()).toBe("Agent status may be stale");

      act(() => {
        expect(authority.goCold(COMPUTER_HOST_ID).servingPeer).toEqual({
          kind: "pool",
        });
      });
      expect(
        poolCandidate.handle.store.getState().hasFreshCloudSyncStatus,
      ).toBe(false);
      rendered.rerender(
        statusTree(
          { epicId, handle: computerA.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      expect(pill().getAttribute("data-severity")).toBe("warning");
      expect(pillText()).toBe("Agent status may be stale");

      vi.useRealTimers();
      await act(async () => {
        poolCandidate.callbacks.onSnapshot(POOL_SNAPSHOT, true);
        await drain(poolCandidate.handle);
      });
      expect(
        poolCandidate.handle.store.getState().hasFreshCloudSyncStatus,
      ).toBe(true);
      rendered.rerender(
        statusTree(
          { epicId, handle: poolCandidate.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      expect(pill().getAttribute("data-severity")).toBe("steady");
      expect(pillText()).toBe("All changes synced");
      expect(pill().getAttribute("aria-label")).toContain(STALE_AGENT_MESSAGE);

      act(() => {
        expect(authority.connectComputer(COMPUTER_HOST_ID).servingPeer).toEqual(
          { kind: "pool" },
        );
        expect(
          authority.advance(RETURN_TO_TARGET_STABILITY_MS).servingPeer,
        ).toEqual({
          kind: "computer",
          hostId: COMPUTER_HOST_ID,
        });
      });
      rendered.rerender(
        statusTree(
          { epicId, handle: poolCandidate.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      expect(pill().getAttribute("data-severity")).toBe("steady");
      expect(pillText()).toBe("All changes synced");

      expect(computerB.handle.store.getState().hasFreshCloudSyncStatus).toBe(
        false,
      );
      await act(async () => {
        computerB.callbacks.onSnapshot(
          statusSnapshotForComputerWithArmedProtection(),
          true,
        );
        await drain(computerB.handle);
      });
      rendered.rerender(
        statusTree(
          { epicId, handle: computerB.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      expect(pill().getAttribute("data-severity")).toBe("warning");
      expect(pillText()).toBe("Agent status may be stale");
      expect(pill().getAttribute("aria-label")).toContain(STALE_AGENT_MESSAGE);
    } finally {
      computerA.handle.dispose();
      poolCandidate.handle.dispose();
      computerB.handle.dispose();
    }
  });

  it("does not give a room-free status that omits durability the paused state of the task it replaces", async () => {
    const paused = await openStatusRigForEpic({
      epicId: "status-paused-task",
      hostId: POOL_HOST_ID,
      snapshot: statusSnapshotPaused("pool-paused-epoch-1"),
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: "pool-paused-epoch-1",
    });
    const unknown = await openStatusRigForEpic({
      epicId: "status-unknown-task",
      hostId: POOL_HOST_ID,
      snapshot: statusSnapshotWithoutDurability(),
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: "pool-unknown-epoch-1",
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = buildRunnerHost();
    setHealthyPresenceFeed();

    try {
      const rendered = render(
        statusTree(
          { epicId: "status-paused-task", handle: paused.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      await waitForPill();
      const pausedText = pillText();
      expect(pillSurface()).toContain(PAUSED_ACCESS_REVOKED);
      expect(pillSurface()).not.toContain("Storage status unknown");

      rendered.rerender(
        statusTree(
          { epicId: "status-unknown-task", handle: unknown.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );

      await waitFor(() => {
        expect(pill().getAttribute("aria-label")).toContain(
          "Storage status unknown",
        );
      });
      expect(pillText()).not.toBe(pausedText);
      expect(pillSurface()).not.toContain(PAUSED_ACCESS_REVOKED);
      expect(pill().getAttribute("aria-label")).not.toContain(
        "All changes synced",
      );
    } finally {
      paused.handle.dispose();
      unknown.handle.dispose();
    }
  });

  it("does not keep a paused state on the replacement handle of the same task when its status omits durability", async () => {
    const epicId = "status-paused-replaced";
    const paused = await openStatusRigForEpic({
      epicId,
      hostId: POOL_HOST_ID,
      snapshot: statusSnapshotPaused("pool-paused-epoch-2"),
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: "pool-paused-epoch-2",
    });
    const replacement = await openStatusRigForEpic({
      epicId,
      hostId: POOL_HOST_ID,
      snapshot: statusSnapshotWithoutDurability(),
      writeCommand: null,
      artifactId: null,
      stateAuthorityEpoch: "pool-unknown-epoch-1",
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const runnerHost = buildRunnerHost();
    setHealthyPresenceFeed();

    try {
      const rendered = render(
        statusTree(
          { epicId, handle: paused.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );
      await waitForPill();
      const pausedText = pillText();
      expect(pillSurface()).toContain(PAUSED_ACCESS_REVOKED);
      expect(pillSurface()).not.toContain("Storage status unknown");

      rendered.rerender(
        statusTree(
          { epicId, handle: replacement.handle },
          undefined,
          queryClient,
          runnerHost,
        ),
      );

      await waitFor(() => {
        expect(pill().getAttribute("aria-label")).toContain(
          "Storage status unknown",
        );
      });
      expect(pillText()).not.toBe(pausedText);
      expect(pillSurface()).not.toContain(PAUSED_ACCESS_REVOKED);
      expect(pill().getAttribute("aria-label")).not.toContain(
        "All changes synced",
      );
    } finally {
      paused.handle.dispose();
      replacement.handle.dispose();
    }
  });
});
