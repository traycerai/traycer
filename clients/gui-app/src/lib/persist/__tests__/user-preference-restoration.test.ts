import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeMains,
  createMain,
  openWindow,
} from "./two-window-preferences.fixture";

describe("desktop preference restoration", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeMains();
  });

  it("keeps diff viewer defaults after the first patch", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const { useSettingsStore } =
      await import("@/stores/settings/settings-store");
    useSettingsStore.getState().patchDiffViewerPreferences({ wordWrap: true });
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/settings/settings-store");
    expect(fresh.useSettingsStore.getState().diffViewerPreferences).toEqual({
      mode: "split",
      wordWrap: true,
      ignoreWhitespace: false,
      backgrounds: true,
      lineNumbers: true,
      indicatorStyle: "bars",
    });
  });

  it("restores show offline and a collapsed host in separate scopes", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const { useBrowserPanelStore } =
      await import("@/stores/epics/browser-panel-store");
    const offlineScope = JSON.stringify(["user", "task-a"]);
    const collapsedScope = JSON.stringify(["user", "task-b"]);
    useBrowserPanelStore.getState().setShowOffline(offlineScope, true);
    useBrowserPanelStore
      .getState()
      .setCollapsed(collapsedScope, "host-1", true);
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/browser-panel-store");
    expect(fresh.useBrowserPanelStore.getState().preferences).toEqual({
      [offlineScope]: { showOffline: true, collapsed: {} },
      [collapsedScope]: { showOffline: false, collapsed: { "host-1": true } },
    });
  });

  it("merges independent environment exclusions and section folds, including removals", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/layout/side-tab-strip-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/layout/side-tab-strip-store");

    first.useSideTabStripStore
      .getState()
      .setEnvironmentTicked("env-a", false, ["env-a", "env-b", "env-c"]);
    first.useSideTabStripStore.getState().setSectionFolded("section-a", true);
    expect(
      second.useSideTabStripStore.getState().excludedEnvironmentIds,
    ).toEqual([]);
    expect(second.useSideTabStripStore.getState().foldedSectionKeys).toEqual(
      [],
    );
    second.useSideTabStripStore
      .getState()
      .setEnvironmentTicked("env-b", false, ["env-a", "env-b", "env-c"]);
    second.useSideTabStripStore.getState().setSectionFolded("section-b", true);
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/layout/side-tab-strip-store");
    expect(
      new Set(fresh.useSideTabStripStore.getState().excludedEnvironmentIds),
    ).toEqual(new Set(["env-a", "env-b"]));
    expect(
      new Set(fresh.useSideTabStripStore.getState().foldedSectionKeys),
    ).toEqual(new Set(["section-a", "section-b"]));
    fresh.useSideTabStripStore
      .getState()
      .setEnvironmentTicked("env-a", true, ["env-a", "env-b", "env-c"]);
    fresh.useSideTabStripStore.getState().setSectionFolded("section-a", false);
    await main.flush();

    await openWindow(main, "fresh-again");
    const reopened = await import("@/stores/layout/side-tab-strip-store");
    expect(
      reopened.useSideTabStripStore.getState().excludedEnvironmentIds,
    ).toEqual(["env-b"]);
    expect(reopened.useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "section-b",
    ]);
  });

  it("keeps one visible environment when stale windows untick the last two", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/layout/side-tab-strip-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/layout/side-tab-strip-store");
    const visible = ["env-a", "env-b"];
    first.useSideTabStripStore
      .getState()
      .setEnvironmentTicked("env-a", false, visible);
    expect(
      second.useSideTabStripStore.getState().excludedEnvironmentIds,
    ).toEqual([]);
    second.useSideTabStripStore
      .getState()
      .setEnvironmentTicked("env-b", false, visible);
    await main.flush();
    await openWindow(main, "fresh");
    const fresh = await import("@/stores/layout/side-tab-strip-store");
    expect(
      fresh.useSideTabStripStore.getState().excludedEnvironmentIds,
    ).toEqual(["env-a"]);
  });

  it("merges notification category changes and restores all on reset", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first =
      await import("@/stores/notifications/notifications-popover-store");
    await openWindow(main, "window-2");
    const second =
      await import("@/stores/notifications/notifications-popover-store");
    expect(first.useNotificationsPopoverStore.getState().categories).toEqual(
      new Set(["task", "collaboration", "system"]),
    );
    first.useNotificationsPopoverStore.getState().toggleCategory("task");
    expect(second.useNotificationsPopoverStore.getState().categories).toEqual(
      new Set(["task", "collaboration", "system"]),
    );
    second.useNotificationsPopoverStore
      .getState()
      .toggleCategory("collaboration");
    await main.flush();

    await openWindow(main, "fresh");
    const fresh =
      await import("@/stores/notifications/notifications-popover-store");
    expect(fresh.useNotificationsPopoverStore.getState().categories).toEqual(
      new Set(["system"]),
    );
    fresh.useNotificationsPopoverStore.getState().resetFilters();
    await main.flush();
    await openWindow(main, "fresh-again");
    const reopened =
      await import("@/stores/notifications/notifications-popover-store");
    expect(reopened.useNotificationsPopoverStore.getState().categories).toEqual(
      new Set(["task", "collaboration", "system"]),
    );
  });

  it("merges worktree tier filters and clears them after reopening", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first =
      await import("@/stores/settings/worktrees-settings-view-store");
    await openWindow(main, "window-2");
    const second =
      await import("@/stores/settings/worktrees-settings-view-store");
    first.useWorktreesSettingsViewStore.getState().toggleTierFilter("merged");
    expect(second.useWorktreesSettingsViewStore.getState().tierFilters).toEqual(
      [],
    );
    second.useWorktreesSettingsViewStore
      .getState()
      .toggleTierFilter("at-base-commit");
    await main.flush();

    await openWindow(main, "fresh");
    const fresh =
      await import("@/stores/settings/worktrees-settings-view-store");
    expect(
      new Set(fresh.useWorktreesSettingsViewStore.getState().tierFilters),
    ).toEqual(new Set(["merged", "at-base-commit"]));
    fresh.useWorktreesSettingsViewStore.getState().clearTierFilters();
    await main.flush();
    await openWindow(main, "fresh-again");
    const reopened =
      await import("@/stores/settings/worktrees-settings-view-store");
    expect(
      reopened.useWorktreesSettingsViewStore.getState().tierFilters,
    ).toEqual([]);
  });

  it("keeps the newer artifact read version when another window acknowledges an older one", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/epics/artifact-read-state-store");
    first.useArtifactReadStateStore
      .getState()
      .seedEpicArtifacts("epic-a", [{ id: "artifact-a", updatedAt: 1_000 }]);
    await main.flush();
    await openWindow(main, "window-2");
    const second = await import("@/stores/epics/artifact-read-state-store");
    first.useArtifactReadStateStore
      .getState()
      .markRead("epic-a", "artifact-a", 3_000);
    expect(
      second.useArtifactReadStateStore.getState().lastSeenByArtifact["epic-a"][
        "artifact-a"
      ],
    ).toBe(1_000);
    second.useArtifactReadStateStore
      .getState()
      .markRead("epic-a", "artifact-a", 2_000);
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/artifact-read-state-store");
    const state = fresh.useArtifactReadStateStore.getState();
    expect(state.lastSeenByArtifact["epic-a"]["artifact-a"]).toBe(3_000);
    expect(
      fresh.isArtifactUnread({
        epicId: "epic-a",
        artifactId: "artifact-a",
        updatedAt: 3_000,
        seedAtByEpic: state.seedAtByEpic,
        lastSeenByArtifact: state.lastSeenByArtifact,
      }),
    ).toBe(false);
  });

  it("merges artifact kind and status filters first set in separate windows", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/epics/left-panel-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/epics/left-panel-store");
    first.useLeftPanelStore.getState().toggleArtifactKind("epic-a", "ticket");
    expect(
      second.useLeftPanelStore.getState().artifactFilterByEpicId["epic-a"],
    ).toBeUndefined();
    second.useLeftPanelStore.getState().toggleArtifactStatus("epic-a", 1);
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/left-panel-store");
    expect(
      fresh.useLeftPanelStore.getState().artifactFilterByEpicId["epic-a"],
    ).toMatchObject({ kinds: ["ticket"], statuses: [1] });
  });

  it("merges artifact statuses and read filter, then resets the filter and sort", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/epics/left-panel-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/epics/left-panel-store");
    first.useLeftPanelStore.getState().toggleArtifactStatus("epic-a", 1);
    first.useLeftPanelStore.getState().toggleArtifactSortDirection("epic-a");
    expect(
      second.useLeftPanelStore.getState().artifactFilterByEpicId["epic-a"],
    ).toBeUndefined();
    second.useLeftPanelStore.getState().toggleArtifactStatus("epic-a", 2);
    second.useLeftPanelStore.getState().setArtifactRead("epic-a", "unread");
    await main.flush();
    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/left-panel-store");
    expect(
      new Set(
        fresh.useLeftPanelStore.getState().artifactFilterByEpicId["epic-a"]
          .statuses,
      ),
    ).toEqual(new Set([1, 2]));
    expect(
      fresh.useLeftPanelStore.getState().artifactFilterByEpicId["epic-a"].read,
    ).toBe("unread");
    expect(
      fresh.useLeftPanelStore.getState().artifactSortByEpicId["epic-a"],
    ).toBeDefined();
    fresh.useLeftPanelStore.getState().resetArtifactView("epic-a");
    await main.flush();
    await openWindow(main, "fresh-again");
    const reopened = await import("@/stores/epics/left-panel-store");
    expect(
      reopened.useLeftPanelStore.getState().artifactFilterByEpicId["epic-a"],
    ).toBeUndefined();
    expect(
      reopened.useLeftPanelStore.getState().artifactSortByEpicId["epic-a"],
    ).toBeUndefined();
  });

  it("keeps a repo selection and tree layout made independently on a new task", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/epics/git-panel-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/epics/git-panel-store");
    const repo = {
      hostId: "host-1",
      rootRunningDir: "/repo",
      repoRoot: "/repo",
    };
    first.useGitPanelStore.getState().setSelectedRepo("task", repo);
    expect(
      second.useGitPanelStore.getState().stateByEpicId["task"],
    ).toBeUndefined();
    second.useGitPanelStore.getState().setListLayout("task", "tree");
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/git-panel-store");
    expect(
      fresh.useGitPanelStore.getState().stateByEpicId["task"],
    ).toMatchObject({
      selectedRepo: repo,
      listLayout: "tree",
    });
  });
});
