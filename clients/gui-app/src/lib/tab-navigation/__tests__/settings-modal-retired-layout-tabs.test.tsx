import {
  shell,
  openRouter,
  historyAt,
  savedHistoryAt,
  SETTINGS_REF,
  tabItem,
  restoreStrip,
  sectionIsOpen,
  pageIsGone,
  expectAppearanceRowHighlighted,
} from "./settings-modal-retired-layout-support";
import { addTask } from "@/components/settings/__tests__/settings-page-test-mocks";
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { resolveSettingsTabIntent } from "@/lib/commands/actions/open-system-tab";
import { activateTabIntent } from "@/lib/tab-navigation";
import { type StripItem } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

describe("the retired Layout page", () => {
  it("opens Layout presets in a saved Settings tab, which keeps what it shows while a task is in front", async () => {
    const task = addTask("epic-a");
    await restoreStrip([tabItem(task.ref), tabItem(SETTINGS_REF)], {
      lastPath: "/settings/layout",
      heldAsTab: true,
    });
    const router = openRouter(historyAt([task.path]));
    await waitFor(() => expect(shell.modal).not.toBeNull());
    act(() => {
      activateTabIntent(
        router.navigate,
        resolveSettingsTabIntent({ subSection: null, resetToGeneral: false }),
        undefined,
      );
    });
    await sectionIsOpen("Layout presets");
    expectAppearanceRowHighlighted();

    act(() => router.history.back());
    await pageIsGone();
    act(() => router.history.forward());
    await sectionIsOpen("Layout presets");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Composer" }));
    await sectionIsOpen("Composer");
    act(() => router.history.back());
    await pageIsGone();
    act(() => router.history.forward());
    await sectionIsOpen("Composer");
  });

  it("opens Layout presets once in a saved Settings tab beside the task that owns the route", async () => {
    const task = addTask("epic-a");
    const items: ReadonlyArray<StripItem> = [
      {
        kind: "split",
        id: "split-a",
        left: { kind: "tab", ref: task.ref },
        right: { kind: "tab", ref: SETTINGS_REF },
        focusedSide: "left",
        routeBackingSide: "left",
        leftRatio: 0.5,
      },
    ];
    await restoreStrip(items, {
      lastPath: "/settings/layout",
      heldAsTab: true,
    });
    const router = openRouter(historyAt([task.path]));

    await sectionIsOpen("Layout presets");
    expect(router.state.location.pathname).toBe(task.path);
    expectAppearanceRowHighlighted();
    expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
      "/settings/appearance",
    );

    cleanup();
    openRouter(historyAt([task.path]));
    await sectionIsOpen("Theme");
  });

  it("leaves the focus on the empty side of a saved split whose other side is the Settings tab", async () => {
    await restoreStrip(
      [
        {
          kind: "split",
          id: "split-a",
          left: { kind: "tab", ref: SETTINGS_REF },
          right: { kind: "empty" },
          focusedSide: "right",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      { lastPath: "/settings/layout", heldAsTab: true },
    );
    const router = openRouter(savedHistoryAt(["/settings/layout"]));

    await sectionIsOpen("Layout presets");
    expectAppearanceRowHighlighted();
    expect(useTabsStore.getState().items).toEqual([
      expect.objectContaining({ kind: "split", focusedSide: "right" }),
    ]);
    expect(router.state.location.state).not.toHaveProperty("retiredLayout");
    expect(useTabsStore.getState().systemTabs.settings?.lastPath).toBe(
      "/settings/appearance",
    );
  });
});
