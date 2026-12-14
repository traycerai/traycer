import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  abandonTaskOpen,
  commitOpeningPane,
  startTaskLink,
} from "../task-open";
import {
  __resetTabNavigationControllerForTesting,
  __resetTabNavigationHydrationForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
import { existingEpicTabIntent } from "@/lib/tab-navigation/intents";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  flattenLayoutRefs,
  tabItemId,
  type PersistedTabStripLayout,
} from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

function reset(): void {
  abandonTaskOpen();
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  __resetTabSyncCoordinatorForTesting();
  __resetTabNavigationControllerForTesting();
  __resetTabNavigationHydrationForTesting();
}

function createTwoTabNavigationFixture() {
  const first = useEpicCanvasStore
    .getState()
    .openEpicTab("first-epic", "First");
  const second = useEpicCanvasStore
    .getState()
    .openEpicTab("second-epic", "Second");
  const firstRef = { kind: "epic" as const, id: first };
  const secondRef = { kind: "epic" as const, id: second };
  const layout: PersistedTabStripLayout = {
    version: 2,
    items: [
      { kind: "tab", id: tabItemId(firstRef), ref: firstRef },
      { kind: "tab", id: tabItemId(secondRef), ref: secondRef },
    ],
    activeItemId: tabItemId(firstRef),
    systemTabs: { history: null, settings: null },
  };
  const navigateMock = vi.fn(
    (_options: NavigateOptions) => new Promise<void>(() => {}),
  );
  const navigate = ((options: NavigateOptions) =>
    navigateMock(options)) as UseNavigateResult<string>;
  const intent = existingEpicTabIntent({
    epicId: "second-epic",
    tabId: second,
    focus: undefined,
  });
  return {
    firstRef,
    secondRef,
    layout,
    navigateMock,
    navigate,
    intent,
    second,
  };
}

beforeEach(async () => {
  reset();
  const readyPromise = Promise.resolve();
  installTabSyncCoordinator({ readyPromise });
  await readyPromise;
});
afterEach(() => {
  reset();
  localStorage.clear();
  vi.restoreAllMocks();
});

it("preserves deferred selection with telemetry disabled and enabled, starting one journey before hydration", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { firstRef, secondRef, layout, navigateMock, navigate, intent } =
    createTwoTabNavigationFixture();

  for (const flag of ["0", "1"]) {
    abandonTaskOpen();
    __resetTabNavigationControllerForTesting();
    __resetTabNavigationHydrationForTesting();
    useTabsStore.setState({ ...layout, stripOrder: flattenLayoutRefs(layout) });
    navigateMock.mockClear();
    warn.mockClear();
    localStorage.setItem("traycer:perf:telemetry", flag);
    expect(tabNavigationController.activate(navigate, intent, undefined)).toBe(
      true,
    );
    expect(navigateMock).not.toHaveBeenCalled();
    expect(useTabsStore.getState().activeItemId).toBe(tabItemId(firstRef));
    const beforeRelease = warn.mock.calls.filter(
      ([line]) =>
        typeof line === "string" && line.includes('"name":"task.open"'),
    );
    expect(beforeRelease).toHaveLength(flag === "1" ? 1 : 0);
    tabNavigationController.setHydrationReady(true, navigate, false);
    expect(navigateMock).toHaveBeenCalledTimes(1);
    expect(useTabsStore.getState().activeItemId).toBe(tabItemId(secondRef));
    const lines = warn.mock.calls.filter(
      ([line]) =>
        typeof line === "string" && line.includes('"name":"task.open"'),
    );
    expect(lines).toHaveLength(flag === "1" ? 1 : 0);
    if (flag === "1") expect(lines[0]?.[0]).toContain('"stage":"intent"');
  }
});

it("keeps the link gesture clock through async resolution and real tab activation", () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { secondRef, layout, navigateMock, navigate, intent, second } =
    createTwoTabNavigationFixture();
  useTabsStore.setState({ ...layout, stripOrder: flattenLayoutRefs(layout) });
  const disposeCoordinator = (): void => {
    abandonTaskOpen();
    localStorage.removeItem("traycer:perf:telemetry");
    warn.mockRestore();
    vi.useRealTimers();
  };

  try {
    tabNavigationController.setHydrationReady(true, navigate, false);
    localStorage.setItem("traycer:perf:telemetry", "1");
    const resumeLink = startTaskLink("second-epic");
    vi.advanceTimersByTime(64_000);
    resumeLink(() => {
      expect(
        tabNavigationController.activate(navigate, intent, undefined),
      ).toBe(true);
    });
    expect(navigateMock).toHaveBeenCalledTimes(1);
    expect(useTabsStore.getState().activeItemId).toBe(tabItemId(secondRef));

    const pane = document.createElement("div");
    document.body.append(pane);
    const disposePane = commitOpeningPane({
      element: pane,
      epicId: "second-epic",
      tabId: second,
      node: { id: "resolved-chat", instanceId: "resolved-slot", type: "chat" },
    });
    const events = warn.mock.calls.flatMap(([line]) => {
      if (typeof line !== "string" || !line.startsWith("[traycer-perf] "))
        return [];
      let value: unknown;
      try {
        value = JSON.parse(line.slice("[traycer-perf] ".length));
      } catch {
        return [];
      }
      if (
        value === null ||
        typeof value !== "object" ||
        !("name" in value) ||
        value.name !== "task.open" ||
        !("fields" in value) ||
        value.fields === null ||
        typeof value.fields !== "object" ||
        !("stage" in value.fields) ||
        typeof value.fields.stage !== "string" ||
        !("elapsedMs" in value.fields) ||
        typeof value.fields.elapsedMs !== "number"
      )
        return [];
      return [
        {
          fields: {
            stage: value.fields.stage,
            elapsedMs: value.fields.elapsedMs,
          },
        },
      ];
    });
    expect(events.map((event) => event.fields.stage)).toEqual([
      "intent",
      "shell",
    ]);
    expect(events[1]?.fields.elapsedMs).toBe(64_000);
    disposePane?.();
    pane.remove();
  } finally {
    disposeCoordinator();
  }
});
