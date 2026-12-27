import {
  act,
  cleanup,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { TopLevelTabHost } from "@/components/layout/top-level-tab-host";
import { ROUTE_PENDING_MS } from "@/components/loading/route-pending-screen";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";

const code = vi.hoisted(() => {
  let arrive: () => void = () => undefined;
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrive: () => arrive(), arrived };
});

vi.mock("@/components/epic-tabs/epic-surface", async () => {
  await code.arrived;
  return { EpicSurface: () => <p>The page</p> };
});
vi.mock("@/components/home/landing-draft-surface", async () => {
  await code.arrived;
  return { LandingDraftSurface: () => <p>The page</p> };
});
vi.mock("@/providers/draft-surface-provider", () => ({
  DraftSurfaceProvider: (props: { readonly children: ReactNode }) =>
    props.children,
}));

const TASK: TabRef = { kind: "epic", id: "task-tab" };
const OTHER_TASK: TabRef = { kind: "epic", id: "other-task-tab" };
const DRAFT: TabRef = { kind: "draft", id: "draft-1" };

function select(ref: TabRef): void {
  useTabsStore.setState({ activeItemId: ref.id });
}

async function renderTabs(): Promise<RenderResult> {
  const router = createRouter({
    routeTree: createRootRoute({ component: TopLevelTabHost }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(<RouterProvider router={router} />);
}

async function pass(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

function loadingScreenIn(ref: TabRef): HTMLElement | null {
  return within(
    screen.getByTestId(`top-level-surface-${ref.kind}-${ref.id}`),
  ).queryByTestId("route-pending-screen");
}

function statuses(): readonly (string | null)[] {
  return screen.queryAllByRole("status").map((status) => status.textContent);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  const { openEpicTabWithId } = useEpicCanvasStore.getState();
  openEpicTabWithId(TASK.id, "epic-1", "Task");
  openEpicTabWithId(OTHER_TASK.id, "epic-2", "Other task");
  useLandingDraftStore.getState().createDraftWithId(DRAFT.id, null);
  const refs = [TASK, OTHER_TASK, DRAFT];
  useTabsStore.setState({
    items: refs.map((ref) => ({ kind: "tab", id: ref.id, ref })),
    activeItemId: TASK.id,
    stripOrder: refs,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a tab whose page's code is late", () => {
  it("starts a tab's loading delay when the person opens it", async () => {
    await renderTabs();
    act(() => select(OTHER_TASK));
    await pass(ROUTE_PENDING_MS);
    expect(loadingScreenIn(OTHER_TASK)).not.toBeNull();
    expect(loadingScreenIn(TASK)).toBeNull();

    act(() => select(TASK));
    await pass(ROUTE_PENDING_MS - 1);
    expect(loadingScreenIn(TASK)).toBeNull();
    await pass(1);
    expect(loadingScreenIn(TASK)).not.toBeNull();
  });

  it("says at once that the task in front is loading, and only that one", async () => {
    await renderTabs();
    expect(statuses()).toEqual(["Loading task…"]);
    act(() => select(OTHER_TASK));
    expect(statuses()).toEqual(["Loading task…"]);
    await pass(ROUTE_PENDING_MS);
    expect(statuses()).toEqual(["Loading task…"]);
    act(() => select(DRAFT));
    expect(statuses()).toEqual([]);
  });

  // Last: once the code is here it stays for the rest of the file.
  it("shows the loading screen until the page replaces it", async () => {
    await renderTabs();
    act(() => select(DRAFT));
    await pass(ROUTE_PENDING_MS);
    expect(loadingScreenIn(DRAFT)).not.toBeNull();
    act(() => select(TASK));
    await pass(ROUTE_PENDING_MS);
    expect(loadingScreenIn(TASK)).not.toBeNull();

    await act(async () => {
      code.arrive();
      await vi.dynamicImportSettled();
    });
    expect(screen.getAllByText("The page")).toHaveLength(2);
    expect(screen.queryByTestId("route-pending-screen")).toBeNull();
    expect(statuses()).toEqual([]);
  });
});
