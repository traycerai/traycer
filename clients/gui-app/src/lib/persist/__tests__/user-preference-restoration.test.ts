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

  it("merges independent section folds, including removals, and restores the chosen grouping", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/layout/side-tab-strip-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/layout/side-tab-strip-store");

    first.useSideTabStripStore.getState().setGroupBy("ownership");
    first.useSideTabStripStore.getState().setSectionFolded("section-a", true);
    expect(second.useSideTabStripStore.getState().foldedSectionKeys).toEqual(
      [],
    );
    second.useSideTabStripStore.getState().setSectionFolded("section-b", true);
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/layout/side-tab-strip-store");
    expect(fresh.useSideTabStripStore.getState().groupBy).toBe("ownership");
    expect(
      new Set(fresh.useSideTabStripStore.getState().foldedSectionKeys),
    ).toEqual(new Set(["section-a", "section-b"]));
    fresh.useSideTabStripStore.getState().setSectionFolded("section-a", false);
    await main.flush();

    await openWindow(main, "fresh-again");
    const reopened = await import("@/stores/layout/side-tab-strip-store");
    expect(reopened.useSideTabStripStore.getState().foldedSectionKeys).toEqual([
      "section-b",
    ]);
  });

  it("merges notification severity and category changes and restores all on reset", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first =
      await import("@/stores/notifications/notifications-popover-store");
    await openWindow(main, "window-2");
    const second =
      await import("@/stores/notifications/notifications-popover-store");
    expect(first.useNotificationsPopoverStore.getState().severities).toEqual(
      new Set(["needs_action", "failure", "done", "info"]),
    );
    expect(first.useNotificationsPopoverStore.getState().categories).toEqual(
      new Set(["task", "collaboration", "system"]),
    );
    first.useNotificationsPopoverStore.getState().toggleSeverity("done");
    first.useNotificationsPopoverStore.getState().toggleCategory("task");
    expect(second.useNotificationsPopoverStore.getState().severities).toEqual(
      new Set(["needs_action", "failure", "done", "info"]),
    );
    second.useNotificationsPopoverStore.getState().toggleSeverity("info");
    second.useNotificationsPopoverStore
      .getState()
      .toggleCategory("collaboration");
    await main.flush();

    await openWindow(main, "fresh");
    const fresh =
      await import("@/stores/notifications/notifications-popover-store");
    expect(fresh.useNotificationsPopoverStore.getState().severities).toEqual(
      new Set(["needs_action", "failure"]),
    );
    expect(fresh.useNotificationsPopoverStore.getState().categories).toEqual(
      new Set(["system"]),
    );
    fresh.useNotificationsPopoverStore.getState().resetFilters();
    await main.flush();
    await openWindow(main, "fresh-again");
    const reopened =
      await import("@/stores/notifications/notifications-popover-store");
    expect(reopened.useNotificationsPopoverStore.getState().severities).toEqual(
      new Set(["needs_action", "failure", "done", "info"]),
    );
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

  it("restores the artifact sort and resets it without clearing another task's sorting", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/epics/left-panel-store");
    first.useLeftPanelStore.getState().setArtifactSortField("epic-a", "name");
    first.useLeftPanelStore.getState().setArtifactSortField("epic-b", "name");
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/left-panel-store");
    expect(
      fresh.useLeftPanelStore.getState().artifactSortByEpicId["epic-a"],
    ).toEqual({ field: "name", direction: "desc" });

    fresh.useLeftPanelStore.getState().resetArtifactView("epic-a");
    await main.flush();

    await openWindow(main, "fresh-again");
    const reopened = await import("@/stores/epics/left-panel-store");
    expect(reopened.useLeftPanelStore.getState().artifactSortByEpicId).toEqual({
      "epic-b": { field: "name", direction: "desc" },
    });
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
