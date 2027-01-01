import {
  endSearchLandingTest,
  isSelected,
  lit,
  renderModal,
  searchBox,
  startSearchLandingTest,
  typeQuery,
} from "@/components/settings/__tests__/settings-search-landing-support";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";

describe("a settings search result on the mounted modal", () => {
  beforeEach(startSearchLandingTest);
  afterEach(endSearchLandingTest);

  it.each([
    {
      query: "show workers in bots",
      anchor: APPEARANCE.definitions.showWorkers.anchor,
    },
    {
      query: "bots ordering",
      anchor: APPEARANCE.definitions.botsOrdering.anchor,
    },
    {
      query: "readings on agent rows",
      anchor: APPEARANCE.definitions.resourceReadings.anchor,
    },
  ])(
    "lands the compact layout result for $query",
    async ({ query, anchor }) => {
      await renderModal();
      typeQuery(query);
      fireEvent.keyDown(searchBox(), { key: "Enter" });

      await waitFor(() => {
        expect(lit()?.getAttribute("data-settings-anchor")).toBe(anchor);
      });
      expect(lit()?.closest("[hidden]")).toBeNull();
    },
  );

  it.each([
    {
      query: "minimap",
      gesture: "Enter",
      result: "settings-search-result-appearance:region:minimap",
      tab: "Layout",
      section: "Conversation",
      mark: '[data-sortable-id="minimap"], [data-region-section="minimap"]',
    },
    {
      query: "minimap",
      gesture: "a click",
      result: "settings-search-result-appearance:region:minimap",
      tab: "Layout",
      section: "Conversation",
      mark: '[data-sortable-id="minimap"], [data-region-section="minimap"]',
    },
    {
      query: "terminal font",
      gesture: "Enter",
      result: "settings-search-result-appearance:appearance-terminal-font",
      tab: "Start page & tools",
      section: "Terminal",
      mark: '[data-settings-anchor="appearance-terminal-font"]',
    },
    {
      query: "terminal font",
      gesture: "a click",
      result: "settings-search-result-appearance:appearance-terminal-font",
      tab: "Start page & tools",
      section: "Terminal",
      mark: '[data-settings-anchor="appearance-terminal-font"]',
    },
  ])(
    "$gesture on the $query result shows its row and opens no editor",
    async ({ query, gesture, result, tab, section, mark }) => {
      const track = vi.spyOn(Analytics.getInstance(), "track");
      await renderModal();
      typeQuery(query);
      if (gesture === "Enter") fireEvent.keyDown(searchBox(), { key: "Enter" });
      else fireEvent.click(screen.getByTestId(result));

      await waitFor(() => {
        expect(lit()?.matches(mark)).toBe(true);
        expect(lit()?.closest("[hidden]")).toBeNull();
      });
      expect(isSelected(tab)).toBe(true);
      expect(isSelected(section)).toBe(true);
      expect(useLayoutEditorStore.getState().session).toBeNull();
      expect(track).toHaveBeenCalledWith(AnalyticsEvent.SettingsOpened, {
        source: "direct_ui",
        section: "appearance",
      });
      expect(track).not.toHaveBeenCalledWith(
        AnalyticsEvent.LayoutEditorSession,
        expect.anything(),
      );
    },
  );
});
