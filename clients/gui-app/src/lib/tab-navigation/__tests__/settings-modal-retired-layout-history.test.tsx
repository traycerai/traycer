import {
  browserHistory,
  closeApp,
  openRouter,
  historyAt,
  savedHistoryAt,
  replaceBeforeItLoads,
  settingsModal,
  tabItem,
  restoreStrip,
  sectionIsOpen,
  pageIsGone,
} from "./settings-modal-retired-layout-support";
import { waitForRouterIdle } from "@/__tests__/wait-for-router-idle";
import { addTask } from "@/components/settings/__tests__/settings-page-test-mocks";
import { openAppearanceSection } from "@/components/settings/__tests__/settings-surface-fixture";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  setWindowWidth,
} from "@/__tests__/window-width";
import { navigateToLayoutArea } from "@/lib/settings-navigation";
import { tabNavigationController } from "@/lib/tab-navigation";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

describe("the retired Layout page", () => {
  it("keeps a section picked by hand on the phone's page across Back and Forward", async () => {
    setWindowWidth(PHONE_WIDTH);
    const task = addTask("epic-a");
    await restoreStrip([tabItem(task.ref)], null);
    const router = openRouter(historyAt([task.path, "/settings/layout"]));
    await sectionIsOpen("Layout presets");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Composer" }));
    await sectionIsOpen("Composer");

    act(() => router.history.back());
    await pageIsGone();
    act(() => router.history.forward());

    await sectionIsOpen("Composer");
  });

  it.each([
    { opens: true, forward: "Layout presets" },
    // The link's visit is then all there was, and leaving ended it.
    { opens: false, forward: "Theme" },
  ])(
    "comes back to $forward when Layout settings was asked for on Layout presets too (it opened: $opens)",
    async ({ opens, forward }) => {
      setWindowWidth(PHONE_WIDTH);
      const task = addTask("epic-a");
      const other = addTask("epic-b");
      await restoreStrip([tabItem(task.ref), tabItem(other.ref)], null);
      const router = openRouter(historyAt([task.path, "/settings/layout"]));
      await sectionIsOpen("Layout presets");

      if (opens) {
        await act(async () => {
          navigateToLayoutArea(null);
          await waitForRouterIdle(router);
        });
        act(() => router.history.back());
        await pageIsGone();
        act(() => router.history.forward());
      } else {
        await replaceBeforeItLoads(router, () => navigateToLayoutArea(null), {
          epicId: "epic-b",
          tabId: other.ref.id,
        });
        await pageIsGone();
        act(() => router.history.back());
      }

      await sectionIsOpen(forward);
    },
  );
  it("does not open Layout presets again when a phone browser reloads the page it led to", async () => {
    setWindowWidth(PHONE_WIDTH);
    const task = addTask("epic-a");
    await restoreStrip([tabItem(task.ref)], null);
    window.history.replaceState(null, "", "/settings/layout");
    openRouter(browserHistory());
    await sectionIsOpen("Layout presets");
    expect(window.location.pathname).toBe("/settings/appearance");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Composer" }));
    await sectionIsOpen("Composer");

    // A reload keeps the entry and its state, and nothing the app held.
    closeApp();
    useSettingsSearchStore.setState({ pendingReveal: null });
    openRouter(browserHistory());
    await waitFor(() => {
      expect(tabNavigationController.hasHydrated()).toBe(true);
    });

    expect(useAppearancePageStore.getState().retiredVisit).toBeNull();
    expect(openAppearanceSection()).toBe("Theme");
  });

  it("takes only its own hint out of the entry a browser keeps", async () => {
    setWindowWidth(PHONE_WIDTH);
    await restoreStrip([tabItem(addTask("epic-a").ref)], null);
    window.history.replaceState(
      {
        // The router keeps the state of an entry only under its own key.
        __TSR_key: "kept",
        __TSR_index: 0,
        retiredLayout: true,
        retiredHostTab: "worktrees",
      },
      "",
      "/settings/appearance",
    );
    openRouter(browserHistory());
    await sectionIsOpen("Layout presets");

    expect(window.history.state).toMatchObject({ retiredHostTab: "worktrees" });
    expect(window.history.state).not.toHaveProperty("retiredLayout");
  });

  it("follows the phone's page into the modal when the window widens", async () => {
    setWindowWidth(PHONE_WIDTH);
    const task = addTask("epic-a");
    await restoreStrip([tabItem(task.ref)], null);
    const router = openRouter(savedHistoryAt([task.path, "/settings/layout"]));
    await sectionIsOpen("Layout presets");

    act(() => {
      setWindowWidth(DESKTOP_WIDTH);
      window.dispatchEvent(new Event("resize"));
    });
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(task.path);
      expect(settingsModal().active?.kind).toBe("settings");
    });

    await sectionIsOpen("Layout presets");
  });
});
