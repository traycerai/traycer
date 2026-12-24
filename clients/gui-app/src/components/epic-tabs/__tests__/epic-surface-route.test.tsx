import { act, cleanup, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createStore, useStore } from "zustand";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EpicSurfaceRoute,
  OnActiveEpicSurface,
} from "@/components/epic-tabs/epic-surface-route";
import { useEpicSurfaceAddress } from "@/components/epic-tabs/epic-surface-route-context";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import { normalizeEpicFocusSearch } from "@/routes/epic-route-search";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  clearTaskReservations,
  PendingTask,
  taskReservationsSnapshot,
  type TaskReservation,
} from "@/stores/home/pending-task";
import {
  sendingAttempt,
  sendingBeginInput,
  SENDING_HOST_ID,
  textDocument,
} from "@/stores/home/__tests__/sending-draft-fixture";

const DRAFT_ID = "draft-sending";

interface Task {
  readonly epicId: string;
  readonly tabId: string;
}

interface Window {
  readonly tasks: ReadonlyArray<Task>;
  readonly focusedTabId: string;
}

const FIRST: Task = { epicId: "epic-first", tabId: "tab-first" };
const SECOND: Task = { epicId: "epic-second", tabId: "tab-second" };
const KEPT: Task = { epicId: "epic-kept", tabId: "tab-kept" };

const shownWindow = createStore<Window>(() => ({
  tasks: [],
  focusedTabId: "",
}));

/**
 * Every draw of what a task's surface holds, by tab id. Counted in the reader:
 * a `Profiler` around it reports no draw that only a changed context caused.
 */
const addressDraws = vi.fn<(tabId: string) => void>();

function AddressReading(props: { readonly tabId: string }): ReactNode {
  addressDraws(props.tabId);
  const address = useEpicSurfaceAddress();
  return (
    <output data-testid={`address-${props.tabId}`}>
      {address === null ? "none" : `at ${address.focusedAt ?? "no time"}`}
    </output>
  );
}

function Surface(props: { readonly task: Task }): ReactNode {
  const { epicId, tabId } = props.task;
  const focused = useStore(
    shownWindow,
    (window) => window.focusedTabId === tabId,
  );
  return (
    <TabSurfaceActivityProvider activity={{ visible: focused, focused }}>
      <EpicSurfaceRoute epicId={epicId} tabId={tabId}>
        <AddressReading tabId={tabId} />
        <OnActiveEpicSurface>
          <div data-testid={`active-${tabId}`} />
        </OnActiveEpicSurface>
      </EpicSurfaceRoute>
    </TabSurfaceActivityProvider>
  );
}

function Surfaces(): ReactNode {
  const tasks = useStore(shownWindow, (window) => window.tasks);
  return tasks.map((task) => <Surface key={task.tabId} task={task} />);
}

function buildRouter(initialPath: string) {
  const root = createRootRoute({ component: Surfaces });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/epics/$epicId/$tabId",
    validateSearch: normalizeEpicFocusSearch,
  });
  const draft = createRoute({
    getParentRoute: () => root,
    path: "/draft/$draftId",
  });
  return createRouter({
    routeTree: root.addChildren([page, draft]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  });
}

function pathOf(task: Task): string {
  return `/epics/${task.epicId}/${task.tabId}`;
}

async function openWindow(initialPath: string, window: Window) {
  shownWindow.setState(window, true);
  const router = buildRouter(initialPath);
  await router.load();
  render(<RouterProvider router={router} />);
  return {
    /** Moves the page to `path`, with `tabId` the focused tab. */
    go: async (path: string, tabId: string): Promise<void> => {
      await act(async () => {
        shownWindow.setState({ focusedTabId: tabId });
        router.history.push(path);
        await router.load();
      });
    },
  };
}

function addressOf(task: Task): string | null {
  return screen.getByTestId(`address-${task.tabId}`).textContent;
}

function activeTabs(): string[] {
  return shownWindow
    .getState()
    .tasks.map((task) => task.tabId)
    .filter((tabId) => screen.queryByTestId(`active-${tabId}`) !== null);
}

beforeEach(() => {
  addressDraws.mockClear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

afterEach(() => {
  cleanup();
  clearTaskReservations();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("EpicSurfaceRoute", () => {
  it("draws nothing of what a kept task holds while the page moves between other tasks and drafts", async () => {
    const page = await openWindow(pathOf(FIRST), {
      tasks: [FIRST, SECOND, KEPT],
      focusedTabId: FIRST.tabId,
    });
    expect(activeTabs()).toEqual([FIRST.tabId]);
    expect(addressOf(KEPT)).toBe("none");
    addressDraws.mockClear();

    await page.go(`${pathOf(SECOND)}?focusedAt=5`, SECOND.tabId);
    expect(activeTabs()).toEqual([SECOND.tabId]);
    expect(addressOf(SECOND)).toBe("at 5");
    expect(addressOf(FIRST)).toBe("none");
    expect(addressOf(KEPT)).toBe("none");
    await page.go(`${pathOf(SECOND)}?focusedAt=6`, SECOND.tabId);
    expect(addressOf(SECOND)).toBe("at 6");
    expect(addressOf(KEPT)).toBe("none");
    await page.go("/draft/draft-other", "draft-other");
    expect(activeTabs()).toEqual([]);
    expect(addressOf(KEPT)).toBe("none");

    expect(addressDraws).toHaveBeenCalledWith(FIRST.tabId);
    expect(addressDraws).toHaveBeenCalledWith(SECOND.tabId);
    expect(addressDraws).not.toHaveBeenCalledWith(KEPT.tabId);
  });

  it("is not active on another view of its own task", async () => {
    const otherView: Task = { epicId: FIRST.epicId, tabId: "tab-first-again" };
    await openWindow(pathOf(FIRST), {
      tasks: [FIRST, otherView],
      focusedTabId: otherView.tabId,
    });

    expect(activeTabs()).toEqual([]);
    expect(addressOf(otherView)).toBe("none");
  });

  it("is active from the Send, on the draft's page, and drops the reservation once its own page shows", async () => {
    const pending = new PendingTask(DRAFT_ID, () => undefined);
    const content = textDocument("hello");
    expect(pending.begin(sendingBeginInput(content))).toBe(true);
    const reservation = (): TaskReservation | undefined =>
      taskReservationsSnapshot().get(DRAFT_ID);
    const reserved = reservation();
    if (reserved === undefined) throw new Error("expected a reservation");
    const task: Task = { epicId: reserved.epicId, tabId: reserved.tabId };
    const page = await openWindow(`/draft/${DRAFT_ID}`, {
      tasks: [task, KEPT],
      focusedTabId: task.tabId,
    });
    expect(activeTabs()).toEqual([task.tabId]);
    // The page still names the draft: nothing here is addressed to the task.
    expect(addressOf(task)).toBe("none");

    const attempt = sendingAttempt(DRAFT_ID, content);
    pending.attach(attempt, SENDING_HOST_ID);
    act(() => {
      const landed = pending.landed(attempt);
      if (landed === null) throw new Error("expected the reserved tab");
      useEpicCanvasStore.getState().adoptReservedEpicTab(landed.tab);
      pending.settleLanded();
    });
    expect(reservation()?.state).toBe("adopted");
    expect(activeTabs()).toEqual([task.tabId]);

    await page.go(pathOf(task), task.tabId);

    expect(activeTabs()).toEqual([task.tabId]);
    expect(addressOf(task)).toBe("at no time");
    expect(reservation()).toBeUndefined();
  });
});
