import {
  resetSettingsPage,
  restoreSettingsPage,
} from "@/components/settings/__tests__/settings-page-test-mocks";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESKTOP_WIDTH,
  PHONE_WIDTH,
  setWindowWidth,
} from "@/__tests__/window-width";
import {
  letLandingsEnd,
  publishSettingsSurface,
} from "@/components/settings/__tests__/settings-surface-fixture";
import { SettingsModalContent } from "@/components/settings/settings-modal-content";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import type { SettingsSectionId } from "@/lib/settings-sections";

async function renderModal(): Promise<void> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  function Page(): ReactElement {
    const section = useSettingsSectionStore((state) => state.section);
    return <SettingsModalContent section={section} />;
  }
  const root = createRootRoute({ component: Page });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole("combobox", { name: "Search settings" });
}

function searchBox(): HTMLElement {
  return screen.getByRole("combobox", { name: "Search settings" });
}

function typeQuery(value: string): void {
  fireEvent.change(searchBox(), { target: { value } });
}

function isSelected(tab: string): boolean {
  return (
    screen.getByRole("tab", { name: tab }).getAttribute("aria-selected") ===
    "true"
  );
}

function lit(): Element | null {
  return document.querySelector("[data-settings-anchor-flash]");
}

describe("a settings search result on the mounted modal", () => {
  beforeEach(() => {
    resetSettingsPage();
    letLandingsEnd();
    useSettingsSectionStore.setState({ section: "general" });
    useLayoutEditorStore.setState({ session: null });
    publishSettingsSurface((section: SettingsSectionId) => {
      useSettingsSectionStore.getState().setSection(section);
    });
  });

  afterEach(() => {
    cleanup();
    restoreSettingsPage();
    setSystemTabModalApi(null);
    vi.restoreAllMocks();
  });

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

  it.each([
    { width: DESKTOP_WIDTH, lands: "appearance-diff-layout" },
    // No window this narrow draws the row, so its card stands in.
    { width: PHONE_WIDTH, lands: "appearance-diff-viewer" },
  ])(
    "Enter on diff layout at width $width lights $lands",
    async ({ width, lands }) => {
      setWindowWidth(width);
      await renderModal();
      typeQuery("diff layout");
      fireEvent.keyDown(searchBox(), { key: "Enter" });

      await waitFor(() => {
        expect(lit()?.getAttribute("data-settings-anchor")).toBe(lands);
      });
      expect(isSelected("Diff viewer")).toBe(true);
    },
  );

  // The result is named after the editor, and must still only show the door.
  it.each([
    { width: DESKTOP_WIDTH, shown: "Customize layout" },
    { width: PHONE_WIDTH, shown: "The editor needs a wider window" },
  ])(
    "Enter on Customize layout at width $width lights $shown and opens no editor",
    async ({ width, shown }) => {
      setWindowWidth(width);
      await renderModal();
      typeQuery("customize layout");
      fireEvent.keyDown(searchBox(), { key: "Enter" });

      await waitFor(() => {
        expect(lit()?.getAttribute("data-settings-anchor")).toBe(
          APPEARANCE.definitions.customizeEntry.anchor,
        );
      });
      expect(lit()?.textContent).toContain(shown);
      expect(lit()?.closest("[hidden]")).toBeNull();
      expect(isSelected("Layout")).toBe(true);
      expect(useLayoutEditorStore.getState().session).toBeNull();
    },
  );

  it("opens Theme from the page's own result when another section is open", async () => {
    useSettingsSectionStore.setState({ section: "appearance" });
    await renderModal();
    fireEvent.mouseDown(
      screen.getByRole("tab", { name: "Motion and pointer" }),
    );
    typeQuery("dark mode");
    fireEvent.click(
      screen.getByTestId("settings-search-result-appearance:Appearance"),
    );
    await waitFor(() => {
      expect(isSelected("Theme")).toBe(true);
    });
    expect(isSelected("Look")).toBe(true);
  });

  describe("a result for the page already open", () => {
    it("rewinds Theme, and a Minimap result leaves the search box typing", async () => {
      const scrollTo = Object.getOwnPropertyDescriptor(
        Element.prototype,
        "scrollTo",
      );
      Element.prototype.scrollTo = function scrollTo(
        this: Element,
        ...args: readonly unknown[]
      ): void {
        const [first] = args;
        if (isScrollTop(first)) this.scrollTop = first.top;
      };
      useSettingsSectionStore.setState({ section: "appearance" });
      try {
        await renderModal();
        const body = themeBody();
        body.scrollTop = 300;
        expect(body.scrollTop).toBe(300);
        typeQuery("customization");
        choose("settings-search-result-appearance:Appearance");
        await waitFor(() => {
          expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
          expect(themeBody().scrollTop).toBe(0);
        });

        searchBox().focus();
        typeQuery("minimap");
        choose("settings-search-result-appearance:region:minimap");
        await waitFor(() => {
          expect(useSettingsSearchStore.getState().pendingReveal).toBeNull();
        });
        expect(document.activeElement).toBe(searchBox());
        typeQuery("zzzz-no-such-setting");
        expect(screen.getByText(/Nothing in settings matches/)).toBeTruthy();
      } finally {
        if (scrollTo === undefined) {
          Reflect.deleteProperty(Element.prototype, "scrollTo");
        } else {
          Object.defineProperty(Element.prototype, "scrollTo", scrollTo);
        }
      }
    });
  });
});

function themeBody(): HTMLElement {
  const body = document
    .querySelector('[role="tabpanel"][aria-label="Theme"]')
    ?.querySelector("[data-settings-area-body]");
  if (!(body instanceof HTMLElement)) throw new Error("no theme body");
  return body;
}

function choose(testId: string): void {
  const result = screen.getByTestId(testId);
  const index = Number(result.getAttribute("data-result-index"));
  if (!Number.isInteger(index)) throw new Error("no result index");
  for (let step = 0; step < index; step += 1) {
    fireEvent.keyDown(searchBox(), { key: "ArrowDown" });
  }
  fireEvent.keyDown(searchBox(), { key: "Enter" });
}

function isScrollTop(value: unknown): value is { readonly top: number } {
  return (
    typeof value === "object" &&
    value !== null &&
    "top" in value &&
    typeof value.top === "number"
  );
}
