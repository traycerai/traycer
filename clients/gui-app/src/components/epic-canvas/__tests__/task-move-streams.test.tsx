import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { epicPathname } from "@/lib/routes";
import { create } from "zustand";
import { useTabsStore } from "@/stores/tabs/store";
import { createContext, useState, use, type ReactNode } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi, onTestFinished } from "vitest";
import {
  installHostDirectory,
  CHAT_TILE_TAB_ID,
  CHAT_ARTIFACT,
  EPIC_ID,
  HOST_ID,
  chatHarness,
  closeComputerStream,
  harness,
  installChatTileSuiteHooks,
  openChatOnComputer,
  mountChatOnComputer,
} from "./chat-tile-test-support";
import {
  advanceLegendListTime,
  setLegendListComposerDockHeight,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { moveComputer } from "./computer-move-fixture";
import { EpicShell } from "../epic-shell";
import {
  SnapshotLoadingProvider,
  SnapshotGate,
} from "../snapshots/snapshot-loading-context";
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";

import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
const Pane = createContext<ReactNode>(null);

// Supply the live chat in place of split layout and geometry measurement.
vi.mock("../canvas/tile-canvas", () => ({
  TileCanvas: () => {
    const [closed, setClosed] = useState(false);
    const pane = use(Pane);
    return (
      <SnapshotGate skeleton="Loading pane">
        <button onClick={() => setClosed(true)}>Close chat</button>
        {closed ? null : pane}
      </SnapshotGate>
    );
  },
}));

function SidePanel() {
  const snapshotLoaded = useEpicSnapshotLoaded();
  const snapshotFetchError = useEpicSnapshotFetchError();
  return (
    <aside data-testid="side">
      <SnapshotLoadingProvider value={{ snapshotLoaded, snapshotFetchError }}>
        <SnapshotGate skeleton="Loading panel">Files</SnapshotGate>
      </SnapshotLoadingProvider>
    </aside>
  );
}

const taskPath = epicPathname({ epicId: EPIC_ID, tabId: CHAT_TILE_TAB_ID });
const useCoordinatorEpoch = create(() => ({ epoch: 0 }));
function TaskRoute() {
  const epoch = useCoordinatorEpoch((state) => state.epoch);
  const path = useRouterState({ select: (state) => state.location.pathname });
  return (
    <>
      <output data-testid="task-route" data-path={path} />
      <EpicAccessCoordinator key={epoch} />
    </>
  );
}
function TaskRouter() {
  const [router] = useState(() => {
    const root = createRootRoute({ component: TaskRoute });
    const landing = createRoute({ getParentRoute: () => root, path: "/" });
    const task = createRoute({
      getParentRoute: () => root,
      path: "/epics/$epicId/$tabId",
    });
    return createRouter({
      routeTree: root.addChildren([landing, task]),
      history: createMemoryHistory({ initialEntries: [taskPath] }),
    });
  });
  return <RouterProvider router={router} />;
}
function expectTaskTab() {
  expect(useEpicCanvasStore.getState().openTabOrder).toContain(
    CHAT_TILE_TAB_ID,
  );
  expect(useEpicCanvasStore.getState().tabsById[CHAT_TILE_TAB_ID]?.epicId).toBe(
    EPIC_ID,
  );
  expect(screen.getByTestId("task-route").dataset.path).toBe(taskPath);
}

vi.mock("./test-epic-session", async (original) => {
  const { TestEpicSessionWrapper } =
    await original<typeof import("./test-epic-session")>();
  return {
    TestEpicSessionWrapper: (props: {
      epicId: string;
      children: ReactNode;
    }) => (
      <>
        <TaskRouter />
        <TestEpicSessionWrapper epicId={props.epicId}>
          <Pane value={props.children}>
            <EpicShell epicId={EPIC_ID} tabId={CHAT_TILE_TAB_ID} />
          </Pane>
          <SidePanel />
        </TestEpicSessionWrapper>
      </>
    ),
  };
});

const refusal = "You no longer have access to this task.";
function rejectStatus(code: "UNAUTHORIZED" | "FORBIDDEN") {
  harness
    .lanes()
    .statusCallbacks()
    .onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code,
          retryable: false,
          reason:
            "Failed to serve epic status for epic=private-id: Task context is unavailable or not authorized",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    );
}
async function waitForStatusRequest(finish: () => void) {
  const serve = vi
    .spyOn(harness.lanes(), "serve")
    .mockImplementationOnce(() => undefined);
  finish();
  await advanceLegendListTime(1);
  expect(serve).toHaveBeenCalledTimes(1);
  serve.mockRestore();
}

function expectRefusal() {
  expect(screen.queryByTestId("canvas-skeleton")).toBeNull();
  expect(screen.queryByTestId("tile-canvas-loading")).toBeNull();
  expect(screen.getByText(refusal).closest('[role="status"]')).toBeTruthy();
  expect(screen.getByTestId("epic-shell").textContent.trim()).toBe(refusal);
  expect(screen.getByTestId("side").textContent).toBe("");
  expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
}

function publishPersonalHost() {
  installHostDirectory([
    { ...remoteEntry(HOST_ID, null), owner: { kind: "user", id: "owner-1" } },
  ]);
}
function openTaskTab() {
  const ref = { kind: "epic", id: CHAT_TILE_TAB_ID } as const;
  const id = "tab:epic:" + CHAT_TILE_TAB_ID;
  useTabsStore.setState({
    items: [{ kind: "tab", id, ref }],
    stripOrder: [ref],
    activeItemId: id,
  });
  onTestFinished(() => {
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });
  act(() => {
    const canvas = useEpicCanvasStore.getState();
    canvas.openEpicTabWithId(CHAT_TILE_TAB_ID, EPIC_ID, "Task");
    canvas.openTileInTab(CHAT_TILE_TAB_ID, CHAT_ARTIFACT);
  });
  onTestFinished(() => {
    useEpicCanvasStore.getState().discardTabState(CHAT_TILE_TAB_ID);
  });
}
describe("A task and its chat on a moving computer", () => {
  installChatTileSuiteHooks();
  it("closes the task and leaves its route on a real refusal outside a move", async () => {
    await openChatOnComputer(false, "local", true, "owner-1");
    openTaskTab();
    expectTaskTab();
    publishPersonalHost();
    act(() => rejectStatus("FORBIDDEN"));
    await advanceLegendListTime(1);
    expect(screen.getByTestId("task-route").dataset.path).toBe("/");
    expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(
      CHAT_TILE_TAB_ID,
    );
  });
  it.each(
    (["healthy", "refused", "timed out", "never opened"] as const).flatMap(
      (start) =>
        (["restart", "local", "reversal"] as const).map((route) => ({
          start,
          route,
        })),
    ),
  )("asks once on $route from $start", async ({ start, route }) => {
    setLegendListComposerDockHeight(96);
    const pending = start === "never opened";
    const { content } = pending
      ? mountChatOnComputer(false, "local", true, "owner-1")
      : await openChatOnComputer(false, "local", true, "owner-1");
    // Mount the session before letting its host deliver the first snapshot.
    if (pending) await act(async () => {});
    const serve = vi.spyOn(harness.lanes(), "serve");
    if (pending) {
      serve.mockImplementationOnce(() => undefined);
      await advanceLegendListTime(0);
    } else if (start === "refused") {
      act(() => {
        closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
        rejectStatus("FORBIDDEN");
      });
      await advanceLegendListTime(0);
    } else if (start === "timed out") {
      serve.mockImplementationOnce(() => undefined);
      moveComputer(HOST_ID, "owner-1", "personal")();
      await advanceLegendListTime(60000);
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    }

    if (route === "reversal") {
      serve.mockImplementationOnce(() => undefined);
      moveComputer(HOST_ID, "owner-1", "team")();
      await advanceLegendListTime(1);
    }
    const finish = moveComputer(
      HOST_ID,
      "owner-1",
      route === "local" ? "local" : "personal",
    );
    if (route === "restart")
      act(() =>
        harness
          .lanes()
          .statusCallbacks()
          .onConnectionStatus("reconnecting", null, null, null),
      );
    const before = harness.lanes().statusCallbacks();
    serve.mockClear();
    finish();
    await advanceLegendListTime(1);
    expect(harness.lanes().statusCallbacks()).not.toBe(before);
    expect(serve).toHaveBeenCalledTimes(1);
    if (start === "refused" || pending) await content("Fresh message", true);
    expect(screen.queryByText(/^Moving/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(
      screen.getByText(
        start === "refused" || pending ? "Fresh message" : "Computer copy",
      ),
    ).toBeTruthy();
    if (!pending)
      expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
        "disabled",
        false,
      );
  });

  it("leaves a sibling pane available when a reconnecting chat closes", async () => {
    await openChatOnComputer(false, "local", true, "owner-1");
    const finish = moveComputer(HOST_ID, "owner-1", "personal");
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );
    finish();
    await advanceLegendListTime(1);
    const sibling = screen.getByRole("button", { name: "Close chat" });
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(sibling.closest("[inert]")).toBeNull();
    fireEvent.click(sibling);
    expect(screen.getByTestId("side").textContent).toBe("Files");
    expect(sibling.closest("[inert]")).toBeNull();
  });

  it.each(["open", "refused"])(
    "asks a silent task again when Retry is pressed from %s",
    async (start) => {
      setLegendListComposerDockHeight(96);
      const { content } = await openChatOnComputer(
        false,
        "local",
        true,
        "owner-1",
      );
      if (start === "refused") {
        await waitForStatusRequest(moveComputer(HOST_ID, "owner-1", "team"));
        act(() => {
          closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
          rejectStatus("FORBIDDEN");
        });
        await advanceLegendListTime(0);
      }
      const serve = vi
        .spyOn(harness.lanes(), "serve")
        .mockImplementationOnce(() => undefined);
      moveComputer(HOST_ID, "owner-1", "personal")();
      await advanceLegendListTime(60000);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await advanceLegendListTime(1);
      expect(serve).toHaveBeenCalledTimes(2);
      if (start === "refused") await content("Recovered by Retry", true);
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
        "disabled",
        false,
      );
    },
  );

  it("waits through a restart but accepts a refusal on an admitted stream", async () => {
    await openChatOnComputer(false, "local", true, "owner-1");
    const lane = harness.lanes().statusCallbacks();
    const finish = moveComputer(HOST_ID, "owner-1", "team");
    act(() => lane.onConnectionStatus("reconnecting", null, null, null));
    act(() => rejectStatus("UNAUTHORIZED"));
    await advanceLegendListTime(0);
    await waitForStatusRequest(finish);
    expect(screen.getByText("Moving to Orchard…")).toBeTruthy();
    expect(screen.getByText("Computer copy")).toBeTruthy();
    act(() =>
      harness
        .lanes()
        .statusCallbacks()
        .onConnectionStatus("open", null, null, null),
    );
    act(() => rejectStatus("UNAUTHORIZED"));
    await advanceLegendListTime(0);
    expectRefusal();
  });

  it("accepts a chat refusal after this computer admitted the stream", async () => {
    await openChatOnComputer(false, "local", true, "owner-1");
    const finish = moveComputer(HOST_ID, "owner-1", "team");
    await waitForStatusRequest(finish);
    act(() => closeComputerStream(chatHarness.callbacks(), "UNAUTHORIZED"));
    await advanceLegendListTime(0);
    expectRefusal();
  });
  it("keeps the draft through a silent return and the next move back", async () => {
    setLegendListComposerDockHeight(96);
    const { content } = await openChatOnComputer(
      false,
      "local",
      true,
      "owner-1",
    );
    const finish = moveComputer(HOST_ID, "owner-1", "team");
    await waitForStatusRequest(finish);
    act(() => {
      closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
      rejectStatus("FORBIDDEN");
    });
    await advanceLegendListTime(0);
    expectRefusal();
    const serve = vi
      .spyOn(harness.lanes(), "serve")
      .mockImplementationOnce(() => undefined);
    const stalled = moveComputer(HOST_ID, "owner-1", "personal");
    const editor = screen.getByTestId("composer-editor");
    stalled();
    await advanceLegendListTime(60000);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    const again = moveComputer(HOST_ID, "owner-1", "personal");
    await advanceLegendListTime(6628);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(editor.textContent).toContain("kept words");
    again();
    await advanceLegendListTime(1);
    expect(serve).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    await content("After timeout", true);
    expect(screen.getByText("After timeout")).toBeTruthy();
    expect(screen.queryByText("Moving to Personal…")).toBeNull();
  });
  it.each(
    ["chat", "status"].flatMap((first) =>
      ["before", "between", "after"].map((done) => ({ first, done })),
    ),
  )(
    "answers once with $first first and Done $done the refusals",
    async ({ first, done }) => {
      setLegendListComposerDockHeight(96);
      const { content } = await openChatOnComputer(
        false,
        "local",
        true,
        "owner-1",
      );
      openTaskTab();
      expectTaskTab();
      const close = chatHarness.callbacks();
      const finish = moveComputer(HOST_ID, "owner-1", "team");
      act(() => close.onConnectionStatus("reconnecting", null, null, null));
      if (done === "before") await waitForStatusRequest(finish);
      expect(screen.getByText("Moving to Orchard…")).toBeTruthy();
      expect(screen.getByText("Computer copy")).toBeTruthy();
      expect(screen.getByTestId("side").textContent).toBe("Files");
      const chat = () => closeComputerStream(close, "EPIC_ACCESS_DENIED");
      const status = () => rejectStatus("FORBIDDEN");
      act(first === "chat" ? chat : status);
      await advanceLegendListTime(0);
      expectTaskTab();
      expectRefusal();
      const before = harness.lanes().statusCallbacks();
      if (done === "between") finish();
      await advanceLegendListTime(124);
      act(first === "chat" ? status : chat);
      await advanceLegendListTime(0);
      expectTaskTab();
      expectRefusal();
      if (done === "after") finish();
      await advanceLegendListTime(done === "between" ? 0 : 15000);
      expect(harness.lanes().statusCallbacks()).toBe(before);
      expectTaskTab();
      expectRefusal();

      const originalStatus = harness.lanes().statusCallbacks();
      const originalChatCount = chatHarness.streamCreations();
      const serve = vi.spyOn(harness.lanes(), "serve");
      const back = moveComputer(HOST_ID, "owner-1", "personal");
      await advanceLegendListTime(0);
      const editor = screen.getByTestId("composer-editor");
      const loading = () => {
        expectTaskTab();
        expect(screen.getByTestId("side").textContent).toBe("Files");
        expect(screen.getByText("Loading conversation…")).toBeTruthy();
        expect(screen.queryByText("Computer copy")).toBeNull();
        expect(screen.getByText("Moving to Personal…")).toBeTruthy();
        expect(screen.getByTestId("composer-editor")).toBe(editor);
        expect(editor.textContent).toContain("kept words");
        expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
          "disabled",
          true,
        );
        expect(document.body.textContent).not.toMatch(
          /Start the conversation|access to this task|Retry|private-id|Loading panel|Loading pane/,
        );
      };
      loading();
      await advanceLegendListTime(5090);
      // The host restart reinstalls the observer on the still-refused handle.
      publishPersonalHost();
      act(() =>
        useCoordinatorEpoch.setState(({ epoch }) => ({ epoch: epoch + 1 })),
      );
      await advanceLegendListTime(1);
      loading();
      await advanceLegendListTime(10000);
      loading();
      expect(harness.lanes().statusCallbacks()).toBe(originalStatus);
      expect(chatHarness.streamCreations()).toBe(originalChatCount);
      back();
      loading();
      await advanceLegendListTime(1);
      expect(harness.lanes().statusCallbacks()).not.toBe(originalStatus);
      expect(serve).toHaveBeenCalledTimes(1);
      loading();
      expect(chatHarness.streamCreations()).toBe(originalChatCount + 1);
      await advanceLegendListTime(649);
      loading();
      await advanceLegendListTime(1);

      await content("Returned message", true);
      expectTaskTab();
      expect(serve).toHaveBeenCalledTimes(1);
      expect(chatHarness.streamCreations()).toBe(originalChatCount + 1);
      expect(screen.getByText("Returned message")).toBeTruthy();
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expect(screen.getByTestId("side").textContent).toBe("Files");
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(screen.queryByText("Moving to Personal…")).toBeNull();
    },
  );
});
