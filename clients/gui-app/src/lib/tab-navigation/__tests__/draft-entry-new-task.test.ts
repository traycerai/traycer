/**
 * A window that opens on `/draft/new` with nothing restored (the app opening,
 * the end of onboarding) mints a draft, and the draft is a new task: marked
 * with where the task list starts one, so its bot speaks first.
 *
 * Drives the real controller, coordinator, stores and new-task actions; fakes
 * only the router commit boundary.
 */
import type {
  NavigateOptions,
  UseNavigateResult,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  registerNewTaskTarget,
  startNewTask,
} from "@/components/task-bots/new-conversation-actions";
import type {
  IntroDraftEnvironment,
  IntroDraftSpec,
} from "@/components/task-bots/intro-drafts";
import {
  __resetTabNavigationControllerForTesting,
  tabNavigationController,
} from "@/lib/tab-navigation";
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
import type { TabRef } from "@/stores/tabs/types";

const TEAM: IntroDraftEnvironment = {
  id: "env-acme",
  bucket: "team",
  ownerId: "org-acme",
  hostId: null,
};

const SPEC: IntroDraftSpec = {
  kind: "task",
  environment: TEAM,
  badgeColor: null,
};

const dormant: UseNavigateResult<string> = vi.fn();

function resetStores(): void {
  useTabsStore.setState({
    version: 2,
    items: [],
    activeItemId: null,
    stripOrder: [],
    systemTabs: { history: null, settings: null },
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLandingDraftStore.setState({
    drafts: [],
    activeDraftId: null,
    pendingLandingDraftId: null,
  });
  __resetTabSyncCoordinatorForTesting();
  __resetTabNavigationControllerForTesting();
}

function seedSingleTab(ref: TabRef): void {
  const layout: PersistedTabStripLayout = {
    version: 2,
    items: [{ kind: "tab", id: tabItemId(ref), ref }],
    activeItemId: tabItemId(ref),
    systemTabs: { history: null, settings: null },
  };
  useTabsStore.setState({ ...layout, stripOrder: flattenLayoutRefs(layout) });
}

function makeNavigate(): {
  readonly navigate: UseNavigateResult<string>;
  readonly calls: NavigateOptions[];
} {
  const calls: NavigateOptions[] = [];
  const navigate = ((options: NavigateOptions) => {
    calls.push(options);
    return new Promise<void>(() => undefined);
  }) as UseNavigateResult<string>;
  return { navigate, calls };
}

function observeDraftNew(navigate: UseNavigateResult<string>): void {
  tabNavigationController.observeLocation(
    {
      pathname: "/draft/new",
      state: { __TSR_key: "draft-new", __TSR_index: 0 },
      search: undefined,
    },
    "REPLACE",
    navigate,
  );
}

/** Registers where a new task starts, as the app shell does. */
function publishTarget(): void {
  published.push(
    registerNewTaskTarget({
      spec: SPEC,
      environments: [],
      navigate: dormant,
      answered: true,
    }),
  );
}

const published: Array<() => void> = [];

beforeEach(async () => {
  resetStores();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
  await Promise.resolve();
});

afterEach(() => {
  for (const unregister of published.splice(0)) unregister();
  vi.restoreAllMocks();
  resetStores();
});

describe("a window landing on /draft/new with nothing restored", () => {
  it("opens on a draft marked as a new task under where the task list starts one", () => {
    publishTarget();
    const nav = makeNavigate();

    observeDraftNew(nav.navigate);

    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(1);
    expect(drafts[0].intro).toMatchObject({ kind: "task", environment: TEAM });
    expect(nav.calls).toHaveLength(1);
    expect(nav.calls[0].params).toEqual({ draftId: drafts[0].id });
  });

  it("marks the draft once the shell publishes where a new task starts, when it had not yet", () => {
    const nav = makeNavigate();

    observeDraftNew(nav.navigate);

    const [minted] = useLandingDraftStore.getState().drafts;
    expect(minted.intro).toBeUndefined();

    publishTarget();

    expect(useLandingDraftStore.getState().drafts[0].intro).toMatchObject({
      kind: "task",
      environment: TEAM,
    });
  });

  it("opens on one draft: the New task control that follows reuses it", () => {
    publishTarget();
    observeDraftNew(makeNavigate().navigate);

    startNewTask({ replace: false, environmentId: null });

    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
  });

  it("marks nothing over a restored layout, and mints no draft", () => {
    const tabId = useEpicCanvasStore.getState().openEpicTab("epic-a", "epic-a");
    seedSingleTab({ kind: "epic", id: tabId });
    publishTarget();
    observeDraftNew(makeNavigate().navigate);

    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });
});
