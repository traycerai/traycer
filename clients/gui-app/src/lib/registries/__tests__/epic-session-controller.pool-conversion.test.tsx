/**
 * A task the pool must convert first has no content until that ends. The
 * window shows the conversion meanwhile, and its Retry starts a new attempt
 * on the session that shows it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import type { EpicMigrationStatus } from "@traycer/protocol/host/epic/status-subscribe";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStatusLaneSnapshot,
  type CapturedPoolTaskSession,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { seedLanes } from "@/lib/registries/test-support/pool-task-tab-fixture";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { useEpicShown } from "@/lib/epic-selectors";
import { appLogger } from "@/lib/logger";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { EpicSessionProvider } from "@/providers/epic-session-provider";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { PENDING_CLOUD_CHATS } from "@/components/migration-lesson/test-support/pending-cloud-chat-answer";

const COMPUTER = "host-a";
const EPIC_ID = "epic-pool-conversion";
const TAB_ID = "tab-pool-conversion";
const TITLE = "Older task";
const CONVERTING = "converting-epoch";
const CONVERTED = "converted-epoch";
const CHAT_FAILURE = "One of this task's conversations couldn't be moved.";
const PUBLISH_FAILURE = "The updated task couldn't be saved.";
const RUNNING = {
  state: "running",
  progress: { phase: "upload", chunksDone: 1, chunksTotal: 2 },
} as const;

/** A close the connection does not come back from by itself. */
const LOST = {
  kind: "fatalError",
  details: {
    code: "INTERNAL",
    reason: "The task's connection ended",
    incompatibleMethods: null,
    upgradeGuidance: null,
  },
  signInVerdict: null,
} as const;

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

function Content() {
  return useEpicShown() ? <p>Task content</p> : null;
}

/** The task's surface: it renders once the window has a session for it. */
function TaskSurface() {
  return useMaybeOpenEpicHandle() === null ? null : (
    <>
      <EpicMigrationModal tabId={TAB_ID} cloudChats={PENDING_CLOUD_CHATS} />
      <Content />
    </>
  );
}

function mountTask(hostId: string) {
  const authority = mountTestSelectionAuthority(
    hostId === POOL_HOST_ID
      ? { hosts: [] }
      : {
          hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
          readyComputers: [hostId],
        },
  );
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  const retryMigration = vi.fn(() => Promise.resolve());
  spy.retryMigration = retryMigration;
  openTestEpicTab(TAB_ID, EPIC_ID, TITLE);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionProvider epicId={EPIC_ID} tabId={TAB_ID}>
        <TaskSurface />
      </EpicSessionProvider>
    </QueryClientProvider>,
  );
  return { authority, spy, retryMigration };
}

function openWithConversion(
  session: CapturedPoolTaskSession | undefined,
  migration: EpicMigrationStatus,
): void {
  assertPoolTaskLanes(session, "expected the task's lanes");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(
      { ...poolStatusLaneSnapshot(CONVERTING), migration },
      true,
    );
  });
}

function reportFailure(
  session: CapturedPoolTaskSession | undefined,
  reason: string,
): void {
  assertPoolTaskLanes(session, "expected the task's lanes");
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "migrationFailed",
    hasBinaryPayload: false,
    authorityEpoch: CONVERTING,
    reason,
  });
  if (frame.kind !== "migrationFailed") throw new Error("expected a failure");
  act(() => session.status.onTransition(frame, true));
}

const presentation = () =>
  getEpicSessionController().readTabSnapshot(EPIC_ID, TAB_ID).presentation;

const pressRetry = () =>
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));

describe("a task the pool must convert first", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    vi.restoreAllMocks();
  });

  it("shows a recorded failure at once, and one press of Retry opens the task in the same window", async () => {
    const { spy, retryMigration } = mountTask(POOL_HOST_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    openWithConversion(session, { state: "failed", reason: "CHAT" });

    await screen.findByText(CHAT_FAILURE);
    expect(presentation()).toMatchObject({ kind: "ready" });
    const shown = __getOpenEpicRegistryForTests().peek(EPIC_ID);

    pressRetry();
    expect(retryMigration).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    seedLanes(session, CONVERTED, TITLE);
    await screen.findByText("Task content");
    expect(screen.queryByTestId("epic-migration-modal")).toBeNull();
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(shown);
    expect(spy.sessions).toHaveLength(1);
    expect(retryMigration).toHaveBeenCalledTimes(1);
  });

  it("shows the failure again when the new attempt fails too", async () => {
    const { spy, retryMigration } = mountTask(POOL_HOST_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    openWithConversion(session, { state: "failed", reason: "CHAT" });
    await screen.findByText(CHAT_FAILURE);

    pressRetry();
    reportFailure(session, "PUBLISH");
    await screen.findByText(PUBLISH_FAILURE);
    pressRetry();
    expect(retryMigration).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      name: "an exception's text",
      reason: "/Users/ann/secret plan\nforged line",
      code: "OTHER",
    },
    { name: "a failure code", reason: "SOURCE", code: "SOURCE" },
  ])(
    "logs a failed conversion carrying $name by code and reason length",
    async ({ reason, code }) => {
      const warn = vi.spyOn(appLogger, "warn");
      const { spy } = mountTask(POOL_HOST_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const session = spy.sessions.at(0);
      openWithConversion(session, RUNNING);
      await screen.findByText("Migrating your task");

      reportFailure(session, reason);
      await screen.findByRole("button", { name: "Retry" });

      expect(
        warn.mock.calls.filter(
          ([message]) =>
            message === "[epic-migration] host reported migrationFailed",
        ),
      ).toEqual([
        [
          "[epic-migration] host reported migrationFailed",
          { epicId: EPIC_ID, code, reasonChars: reason.length },
        ],
      ]);
    },
  );

  it("shows the progress of a conversion that is still running", async () => {
    const { spy } = mountTask(POOL_HOST_ID);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    openWithConversion(spy.sessions.at(0), RUNNING);

    await screen.findByText("Migrating your task");
    expect(presentation()).toMatchObject({ kind: "ready" });
  });

  it.each([
    { closes: ["status"] },
    { closes: ["state"] },
    { closes: ["status", "state"] },
    { closes: ["state", "status"] },
  ] as const)(
    "offers a Retry that opens the task after these connections closed: $closes",
    async ({ closes }) => {
      const { spy } = mountTask(POOL_HOST_ID);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const session = spy.sessions.at(0);
      openWithConversion(session, RUNNING);
      await screen.findByText("Migrating your task");

      assertPoolTaskLanes(session, "expected the task's lanes");
      for (const lane of closes) {
        const { onConnectionStatus } = session[lane];
        act(() => onConnectionStatus("closed", LOST, null, null));
        await screen.findByText("Migration didn't finish");
      }

      pressRetry();
      // A session that lost its records is replaced; the other one reconnects.
      const replaced = closes.some((lane) => lane === "state");
      const next = await spy.waitForSession(replaced ? 1 : 0);
      await waitFor(() => assertPoolTaskLanes(next, "expected new lanes"));
      seedLanes(next, CONVERTED, TITLE);
      await screen.findByText("Task content");
      expect(presentation()).toMatchObject({ kind: "ready" });
      expect(screen.queryByTestId("epic-migration-modal")).toBeNull();
    },
  );

  it("moves a conversion screen to the pool when its computer goes away", async () => {
    const { authority, spy, retryMigration } = mountTask(COMPUTER);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    openWithConversion(spy.sessions.at(0), { state: "failed", reason: "CHAT" });
    await screen.findByText(CHAT_FAILURE);

    await act(() => authority.goCold(COMPUTER));
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    openWithConversion(spy.sessions.at(1), {
      state: "failed",
      reason: "PUBLISH",
    });
    await screen.findByText(PUBLISH_FAILURE);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)?.hostId).toBe(
      POOL_HOST_ID,
    );
    pressRetry();
    expect(retryMigration).toHaveBeenCalledTimes(1);
  });

  it("keeps content that is loading again on screen when the server it moves to reports a conversion", async () => {
    const { authority, spy } = mountTask(COMPUTER);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const computer = spy.sessions.at(0);
    seedLanes(computer, CONVERTED, TITLE);
    await screen.findByText("Task content");
    const shown = __getOpenEpicRegistryForTests().peek(EPIC_ID);

    assertPoolTaskLanes(computer, "expected the task's lanes");
    act(() =>
      computer.status.onSnapshot(
        poolStatusLaneSnapshot("restarted-epoch"),
        true,
      ),
    );
    await waitFor(() => expect(shown?.store.getState().reloading).toBe(true));

    await act(() => authority.goCold(COMPUTER));
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    openWithConversion(spy.sessions.at(1), RUNNING);

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(shown);
    expect(screen.getByText("Task content")).toBeTruthy();
    expect(screen.queryByTestId("epic-migration-modal")).toBeNull();
  });

  it("keeps content on screen when the server it moves to reports a conversion", async () => {
    const { authority, spy } = mountTask(COMPUTER);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    seedLanes(spy.sessions.at(0), CONVERTED, TITLE);
    await screen.findByText("Task content");
    const shown = __getOpenEpicRegistryForTests().peek(EPIC_ID);

    await act(() => authority.goCold(COMPUTER));
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    openWithConversion(spy.sessions.at(1), RUNNING);

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(shown);
    expect(screen.getByText("Task content")).toBeTruthy();
    expect(screen.queryByTestId("epic-migration-modal")).toBeNull();
  });
});
