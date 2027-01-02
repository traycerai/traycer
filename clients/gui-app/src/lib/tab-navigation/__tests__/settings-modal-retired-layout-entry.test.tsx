import {
  shell,
  openRouter,
  historyAt,
  settingsModal,
  tabItem,
  restoreStrip,
  restoreModalSection,
  sectionIsOpen,
  pageIsGone,
  expectAppearanceRowHighlighted,
  OPEN_APPEARANCE,
} from "./settings-modal-retired-layout-support";
import { addTask } from "@/components/settings/__tests__/settings-page-test-mocks";
import { openAppearanceSection } from "@/components/settings/__tests__/settings-surface-fixture";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  setWindowWidth,
} from "@/__tests__/window-width";
import { resolveSettingsTabIntent } from "@/lib/commands/actions/open-system-tab";
import { activateTabIntent } from "@/lib/tab-navigation";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";

describe("the retired Layout page", () => {
  it.each([
    { from: "link", width: DESKTOP_WIDTH },
    { from: "link", width: PHONE_WIDTH },
    { from: "saved section", width: DESKTOP_WIDTH },
    { from: "saved section", width: PHONE_WIDTH },
    { from: "saved page", width: PHONE_WIDTH },
  ])(
    "opens Layout presets once from a $from at width $width",
    async ({ from, width }) => {
      setWindowWidth(width);
      const task = addTask("epic-a");
      await restoreStrip(
        [tabItem(task.ref)],
        from === "saved page"
          ? { lastPath: "/settings/layout", heldAsTab: false }
          : null,
      );
      if (from === "saved section") await restoreModalSection("layout");
      // The modal opens in place, so a step back needs an entry before it.
      const router = openRouter(
        historyAt([
          task.path,
          from === "link" ? "/settings/layout" : task.path,
        ]),
      );
      await waitFor(() => expect(shell.modal).not.toBeNull());
      act(() => {
        if (from === "saved section") {
          settingsModal().openSettings({
            ...OPEN_APPEARANCE,
            section: useSettingsSectionStore.getState().section,
          });
        }
        if (from === "saved page") {
          activateTabIntent(
            router.navigate,
            resolveSettingsTabIntent({
              subSection: null,
              resetToGeneral: false,
            }),
            undefined,
          );
        }
      });

      await sectionIsOpen("Layout presets");
      // A phone's page has no rail; its route is what the header names.
      if (width === DESKTOP_WIDTH) expectAppearanceRowHighlighted();
      else expect(router.state.location.pathname).toBe("/settings/appearance");

      act(() => router.history.back());
      await pageIsGone();
      act(() => router.history.forward());
      await sectionIsOpen("Theme");

      act(() => router.history.back());
      await pageIsGone();
      act(() => settingsModal().openSettings(OPEN_APPEARANCE));
      await sectionIsOpen("Theme");
    },
  );

  it("moves nothing when the retired link is only preloaded", async () => {
    setWindowWidth(PHONE_WIDTH);
    const router = openRouter(historyAt(["/settings/appearance"]));
    await sectionIsOpen("Theme");
    act(() => {
      useAppearancePageStore.getState().setSection("diffViewer");
    });
    const pending = useSettingsSearchStore.getState().pendingReveal;

    await act(async () => {
      await router.preloadRoute({ to: "/settings/layout" });
    });

    expect(openAppearanceSection()).toBe("Diff viewer");
    expect(useSettingsSearchStore.getState().pendingReveal).toBe(pending);
    expect(router.state.location.pathname).toBe("/settings/appearance");
  });
});
