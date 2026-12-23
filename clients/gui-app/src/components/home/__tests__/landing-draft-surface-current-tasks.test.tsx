/**
 * When Home draws Current tasks beside the tab strip, with the real surface and
 * the real section. Only what feeds them is faked.
 */
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import type { CurrentTaskGroups } from "@/lib/home/current-tasks";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";

const state = vi.hoisted(() => {
  const value: {
    groups: CurrentTaskGroups;
    sideListEpicIds: Set<string>;
    composerMounts: number;
  } = {
    groups: { inProgress: [], pinned: [], open: [] },
    sideListEpicIds: new Set(),
    composerMounts: 0,
  };
  return value;
});

vi.mock("@/hooks/home/use-current-tasks", () => ({
  useCurrentTasks: () => ({
    groups: state.groups,
    sideListEpicIds: state.sideListEpicIds,
    userId: "user-1",
    listPeerId: null,
    pinnedPeerId: null,
    pinsComplete: true,
    activityCoverage: "fleet",
    isPending: false,
    retryActivity: () => undefined,
  }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...actual,
    useRouterState: ({
      select,
    }: {
      select: (state: {
        location: { search: Record<string, unknown> };
      }) => unknown;
    }) => select({ location: { search: {} } }),
  };
});

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: () => undefined,
    setSection: () => undefined,
  }),
}));

vi.mock("@/components/home/home-hero", () => ({
  HomeHero: () => null,
}));

vi.mock("@/components/home/composer/landing-composer", () => ({
  LandingComposer: function Composer() {
    useEffect(() => {
      state.composerMounts += 1;
    }, []);
    return null;
  },
}));

vi.mock("@/components/home/host-update-banner", () => ({
  HostUpdateBanner: () => null,
}));

vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => null,
}));

vi.mock("@/components/onboarding/first-task-guide", () => ({
  FirstTaskLandingGuide: () => null,
}));

// What the section's rows reach for; none of it decides whether it is drawn.
vi.mock("@/components/epics/history-task-row", () => ({
  HistoryTaskRow: () => null,
}));
vi.mock("@/components/epics/use-history-open-item", () => ({
  useHistoryOpenItem: () => () => undefined,
}));
vi.mock("@/components/epics/use-history-open-in-new-window", () => ({
  useHistoryOpenInNewWindowFlow: () => ({
    isAvailable: false,
    requestOpen: () => undefined,
    epicFlow: { pendingMove: null },
  }),
}));
vi.mock("@/components/layout/dialogs/unsynced-epic-move-dialog", () => ({
  UnsyncedEpicMoveDialog: () => null,
}));
vi.mock("@/hooks/epic/use-epic-set-pinned-mutation", () => ({
  useEpicSetPinned: () => ({ mutate: () => undefined }),
  usePendingSetPinnedEpicIds: () => new Set<string>(),
}));
vi.mock("@/hooks/epic/use-epic-batch-delete-mutation", () => ({
  useIsEpicDeleteInFlight: () => false,
}));
vi.mock("@/hooks/notifications/use-notification-indicators-query", () => ({
  useNotificationIndicators: () => ({ epics: {}, chats: {} }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/worktree/use-task-worktree-metadata-query", () => ({
  useTaskWorktreeMetadataForClient: () => ({
    worktreesByEpicId: new Map(),
    isFetching: false,
    error: null,
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => ({ getActiveHostId: () => null }),
}));

import { LandingDraftSurface } from "@/components/home/landing-draft-surface";

const queryClient = new QueryClient();

function Providers(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
}

function item(epicId: string): HistoryItem {
  return {
    listedByPeerId: "host-1",
    id: epicId,
    epicId,
    taskType: "epic",
    title: epicId,
    initialUserPrompt: "",
    createdAtMs: 0,
    updatedAtMs: 0,
    updatedLabel: "now",
    updatedBucket: "today",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
  };
}

function setStrip(placement: "top" | "left", collapsed: boolean): void {
  act(() => {
    useLayoutStore.getState().setArrangement({
      ...useLayoutStore.getState().arrangement,
      tabStripPlacement: placement,
    });
    useSideTabStripStore.getState().setCollapsed(collapsed);
  });
}

function section(): HTMLElement | null {
  return screen.queryByTestId("current-tasks-section");
}

function placement(): string | null | undefined {
  return document
    .querySelector("[data-composer-placement]")
    ?.getAttribute("data-composer-placement");
}

function renderHome() {
  return render(<LandingDraftSurface />, { wrapper: Providers });
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
  state.groups = { inProgress: [], pinned: [], open: [item("listed")] };
  state.sideListEpicIds = new Set(["listed"]);
  state.composerMounts = 0;
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
});

afterEach(() => {
  cleanup();
  useSideTabStripStore.getState().setCollapsed(false);
});

describe("Home's Current tasks and the tab strip", () => {
  it("draws no section and centres the page beside the expanded side list", () => {
    setStrip("left", false);
    renderHome();

    expect(section()).toBeNull();
    expect(placement()).toBe("centered");
  });

  it.each([
    ["the side list is folded", "left", true],
    ["the tabs are on top", "top", false],
  ] as const)("draws the section when %s", (_name, strip, collapsed) => {
    setStrip(strip, collapsed);
    renderHome();

    expect(section()).not.toBeNull();
    expect(placement()).toBe("top");
  });

  it("adds and removes the section for a task the side list lacks, keeping the composer", () => {
    setStrip("left", false);
    const view = renderHome();

    state.groups = { ...state.groups, inProgress: [item("unlisted")] };
    view.rerender(<LandingDraftSurface />);
    expect(section()).not.toBeNull();
    expect(placement()).toBe("top");

    state.groups = { ...state.groups, inProgress: [] };
    view.rerender(<LandingDraftSurface />);
    expect(section()).toBeNull();
    expect(placement()).toBe("centered");

    setStrip("left", true);
    expect(section()).not.toBeNull();
    expect(state.composerMounts).toBe(1);
  });
});
