import {
  resetSettingsPage,
  restoreSettingsPage,
} from "@/components/settings/__tests__/settings-page-test-mocks";
import { letLandingsEnd } from "@/components/settings/__tests__/settings-surface-fixture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SettingsPane } from "@/components/settings/__tests__/settings-pane-fixture";
import { setWebApp } from "@/lib/mobile-app";
import { AppearanceSettingsPanel } from "@/components/settings/panels/appearance-settings-panel";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import {
  LAYOUT_PRESETS,
  useSettingsSearchStore,
} from "@/stores/settings/settings-search-store";

// The Layout tab's door to the editor navigates; no router is mounted here.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

function Page(): ReactNode {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <SettingsPane section="appearance">
        <AppearanceSettingsPanel />
      </SettingsPane>
    </QueryClientProvider>
  );
}

function renderPage(): void {
  render(<Page />);
}

function topTab(name: string): HTMLElement {
  return within(sectionList("Appearance")).getByRole("tab", { name });
}

function sectionList(name: string): HTMLElement {
  const list = document.querySelector(`[role="tablist"][aria-label="${name}"]`);
  if (!(list instanceof HTMLElement)) throw new Error(`no tab list ${name}`);
  return list;
}

function pickSection(tab: string, name: string): void {
  fireEvent.mouseDown(
    within(sectionList(`${tab} sections`)).getByRole("tab", { name }),
  );
}

function expectOpen(tab: string, section: string): void {
  expect(topTab(tab).getAttribute("aria-selected")).toBe("true");
  expect(
    within(sectionList(`${tab} sections`))
      .getByRole("tab", { name: section })
      .getAttribute("aria-selected"),
  ).toBe("true");
}

/** The text a tab points a screen reader at besides its name. */
function describedBy(tab: HTMLElement): string | null | undefined {
  const id = tab.getAttribute("aria-describedby");
  return id === null ? null : document.getElementById(id)?.textContent;
}

function customizeButton(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Customize layout" });
}

function sectionPanel(label: string): HTMLElement {
  const panel = document.querySelector(
    `[role="tabpanel"][aria-label="${label}"]:not([hidden])`,
  );
  if (!(panel instanceof HTMLElement)) {
    throw new Error(`no visible section panel for ${label}`);
  }
  return panel;
}

/** The section's own scroll box, which is there while the section is not open. */
function areaBody(label: string): Element {
  const body = document.querySelector(
    `[role="tabpanel"][aria-label="${label}"] [data-settings-area-body]`,
  );
  if (body === null) throw new Error(`no scroll box for ${label}`);
  return body;
}

function expectDocumentOrder(
  scope: HTMLElement,
  labels: ReadonlyArray<string>,
): void {
  // A theme picker's name is on its button, not in its words.
  const nodes = labels.map(
    (label) =>
      within(scope).queryAllByText(label).at(0) ??
      within(scope).getByLabelText(label, { selector: "button" }),
  );
  for (let index = 1; index < nodes.length; index += 1) {
    const earlier = nodes[index - 1];
    const later = nodes[index];
    expect(
      earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
      labels[index],
    ).not.toBe(0);
  }
}

/** Each section's rows in order, and the line above them where it has one. */
const SECTION_ROWS = [
  {
    tab: "Look",
    section: "Theme",
    description: "Light and dark themes, and which one is in use.",
    rows: [
      "Follow device",
      "Light theme",
      "Dark theme",
      "Create theme",
      "Import theme",
      "Manage themes",
      "Text and border contrast",
    ],
  },
  {
    tab: "Look",
    section: "Text and size",
    description: "Fonts and sizes for the interface, code and prompts.",
    rows: ["Interface font", "Code font", "Prompt font", "Use font ligatures"],
  },
  {
    tab: "Look",
    section: "Motion and pointer",
    description: null,
    rows: [
      "Panel animations",
      "Animation duration",
      "Show a hand cursor over clickable controls",
    ],
  },
  {
    tab: "Look",
    section: "Icon colors",
    description: "Icon colors for agents, terminals and artifacts.",
    rows: ["Color icons by type"],
  },
  {
    tab: "Start page & tools",
    section: "Start page",
    description: "The start page's wallpaper, greeting and tasks.",
    rows: [
      "Wallpaper",
      "Traycer team curated wallpapers",
      "Show greeting",
      "Show tasks on the start page",
    ],
  },
  {
    tab: "Start page & tools",
    section: "Terminal",
    description: null,
    rows: ["Terminal font", "Terminal cursor", "Blink cursor"],
  },
  {
    tab: "Start page & tools",
    section: "Diff viewer",
    description: null,
    rows: [
      "Diff layout",
      "Line numbers",
      "Backgrounds",
      "Gutter marks",
      "Word wrap",
      "Ignore whitespace",
    ],
  },
  {
    tab: "Start page & tools",
    section: "Office",
    description: "The view a task's office opens in.",
    rows: ["Office default view"],
  },
];

/** Every tab with the line under it, and its sections with theirs. */
const TABS = [
  {
    tab: "Look",
    line: "Theme, text and motion",
    sections: [
      ["Theme", "Light and dark themes, contrast"],
      ["Text and size", "Zoom, fonts, ligatures"],
      ["Motion and pointer", "Animations, hand cursor"],
      ["Icon colors", "Colors for agents, files, terminals"],
    ],
  },
  {
    tab: "Layout",
    line: "Presets and each part of the window",
    sections: [
      ["Layout presets", "How much shows at once"],
      ["Task tabs", "Where tabs\u00a0sit"],
      ["Sidebar", "Side, panels, their order"],
      ["Conversation", "Width, minimap, message details"],
      ["Agent", "When a bot’s message stands out"],
      ["Composer", "Toolbar, chips above the box"],
      ["Usage and resources", "Limits and monitor readings"],
    ],
  },
  {
    tab: "Start page & tools",
    line: "Terminal, diff viewer, office",
    sections: [
      ["Start page", "Wallpaper, greeting, tasks"],
      ["Terminal", "Font, cursor"],
      ["Diff viewer", "Split or unified, line marks"],
      ["Office", "Default view"],
    ],
  },
] as const;

describe("Appearance sections", () => {
  beforeEach(() => {
    resetSettingsPage();
    letLandingsEnd();
  });

  afterEach(() => {
    cleanup();
    restoreSettingsPage();
    setWebApp(false);
  });

  it("does not offer zoom under Text and size on the website", () => {
    setWebApp(true);
    renderPage();

    const tab = within(sectionList("Look sections")).getByRole("tab", {
      name: "Text and size",
    });
    expect(describedBy(tab)).toBe("Fonts, ligatures");
  });

  it("opens each tab on its first section, and draws a tab from its first visit on", () => {
    renderPage();
    expectOpen("Look", "Theme");
    expect(customizeButton()).toBeNull();
    expect(screen.queryByLabelText("Layout sections")).toBeNull();

    fireEvent.mouseDown(topTab("Layout"));
    expectOpen("Layout", "Layout presets");
    expect(customizeButton()).not.toBeNull();
    const layoutList = sectionList("Layout sections");

    fireEvent.mouseDown(topTab("Start page & tools"));
    expectOpen("Start page & tools", "Start page");
    expect(customizeButton()).toBeNull();
    expect(layoutList.isConnected).toBe(true);
    expect(layoutList.closest("[hidden]")).not.toBeNull();
  });

  it("lists every section's rows in order", () => {
    renderPage();
    for (const { tab, section, description, rows } of SECTION_ROWS) {
      fireEvent.mouseDown(topTab(tab));
      pickSection(tab, section);
      const panel = sectionPanel(section);
      expectDocumentOrder(panel, rows);
      expect(panel.querySelector("h2"), section).toBeNull();
      if (description !== null) {
        expect(within(panel).getByText(description)).toBeTruthy();
      }
    }
  });

  it("names every tab and section by its label, and describes it by its line", () => {
    renderPage();
    for (const { tab, line, sections } of TABS) {
      expect(describedBy(topTab(tab))).toBe(line);
      fireEvent.mouseDown(topTab(tab));
      // The tab names its panel, and the line is no part of that name.
      expect(screen.getByRole("tabpanel", { name: tab })).toBeTruthy();
      const list = within(sectionList(`${tab} sections`));
      expect(
        list
          .getAllByRole("tab")
          .map((item) => [item.getAttribute("aria-label"), describedBy(item)]),
      ).toEqual(sections);
    }
  });

  // Phones draw a select instead, which `layout-settings.spec.ts` picks from.
  it.each([
    { tab: "Look", from: "Theme", to: "Text and size" },
    { tab: "Layout", from: "Layout presets", to: "Task tabs" },
    { tab: "Start page & tools", from: "Start page", to: "Terminal" },
  ])(
    "an arrow key moves within the $tab list, to the top of $to",
    async ({ tab, from, to }) => {
      renderPage();
      fireEvent.mouseDown(topTab(tab));

      const pane = document.querySelector("[data-settings-panel-pane]");
      const body = areaBody(to);
      if (pane === null) throw new Error("the page has no settings pane");
      pane.scrollTop = 80;
      body.scrollTop = 80;

      const current = within(sectionList(`${tab} sections`)).getByRole("tab", {
        name: from,
      });
      act(() => current.focus());
      fireEvent.keyDown(current, { key: "ArrowDown" });

      await waitFor(() => expectOpen(tab, to));
      expect(areaBody(to).scrollTop).toBe(0);
      expect(pane.scrollTop).toBe(0);
    },
  );

  it("takes a landing to its tab and section, one after another", async () => {
    renderPage();
    const { requestReveal, requestPlace } = useSettingsSearchStore.getState();

    act(() => {
      requestReveal("appearance", "appearance-motion");
    });
    expectOpen("Look", "Motion and pointer");

    act(() => {
      requestPlace("appearance", { kind: "area", area: "composer" });
    });
    expectOpen("Layout", "Composer");

    act(() => {
      requestReveal("appearance", "appearance-wallpaper");
    });
    expectOpen("Start page & tools", "Start page");
    await waitFor(() => {
      expect(
        sectionPanel("Start page")
          .querySelector('[data-settings-anchor="appearance-wallpaper"]')
          ?.hasAttribute("data-settings-anchor-flash"),
      ).toBe(true);
    });

    act(() => {
      requestPlace("appearance", LAYOUT_PRESETS);
    });
    expectOpen("Layout", "Layout presets");
  });

  it("stays where a landing took it through React's development double mount", () => {
    useSettingsSearchStore
      .getState()
      .requestPlace("appearance", { kind: "area", area: "composer" });

    render(
      <StrictMode>
        <Page />
      </StrictMode>,
    );

    expectOpen("Layout", "Composer");
    // Its move is still the landing's own, so a refusal can take it back.
    expect(useAppearancePageStore.getState().moves).toHaveLength(1);
  });
});
