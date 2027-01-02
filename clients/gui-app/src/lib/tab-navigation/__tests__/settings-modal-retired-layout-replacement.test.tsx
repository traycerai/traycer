import {
  shell,
  openRouter,
  historyAt,
  replaceBeforeItLoads,
  SETTINGS_REF,
  tabItem,
  restoreStrip,
  sectionIsOpen,
  pageIsGone,
} from "./settings-modal-retired-layout-support";
import { addTask } from "@/components/settings/__tests__/settings-page-test-mocks";
import { act, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  setWindowWidth,
} from "@/__tests__/window-width";
import { resolveSettingsTabIntent } from "@/lib/commands/actions/open-system-tab";
import { navigateToLayoutArea } from "@/lib/settings-navigation";
import { activateTabIntent } from "@/lib/tab-navigation";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";

describe("a landing whose navigation another one replaces", () => {
  it.each([
    { asks: [null], shows: "Theme", width: DESKTOP_WIDTH, held: true },
    {
      asks: [null, "composer"],
      shows: "Theme",
      width: DESKTOP_WIDTH,
      held: true,
    },
    // Already there, by the retired link's landing: a refusal of its own
    // request is the only thing that takes a landing back.
    {
      asks: [null],
      shows: "Layout presets",
      width: DESKTOP_WIDTH,
      held: true,
    },
    { asks: [null], shows: "Theme", width: PHONE_WIDTH, held: false },
  ] as const)(
    "leaves the page behind the task on $shows (asked for $asks, held as a tab: $held)",
    async ({ asks, shows, width, held }) => {
      setWindowWidth(width);
      const first = addTask("epic-a");
      const second = addTask("epic-b");
      await restoreStrip(
        [tabItem(first.ref), tabItem(second.ref), tabItem(SETTINGS_REF)],
        {
          lastPath:
            shows === "Theme" ? "/settings/appearance" : "/settings/layout",
          heldAsTab: held,
        },
      );
      const router = openRouter(historyAt([first.path]));
      await waitFor(() => expect(shell.modal).not.toBeNull());
      const openSettingsTab = (): void => {
        activateTabIntent(
          router.navigate,
          resolveSettingsTabIntent({ subSection: null, resetToGeneral: false }),
          undefined,
        );
      };
      act(openSettingsTab);
      await sectionIsOpen(shows);
      act(() => router.history.back());
      await pageIsGone();

      await replaceBeforeItLoads(
        router,
        () => {
          for (const area of asks) act(() => void navigateToLayoutArea(area));
        },
        { epicId: "epic-b", tabId: second.ref.id },
      );
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(second.path);
        expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
      });

      act(openSettingsTab);
      await sectionIsOpen(shows);
    },
  );
});
