import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
import { SettingsPane } from "@/components/settings/__tests__/settings-pane-fixture";
import {
  openAppearanceSection,
  publishSettingsSurface,
} from "@/components/settings/__tests__/settings-surface-fixture";
import type { AppearanceSectionId } from "@/components/settings/appearance/appearance-sections";
import { AppearanceSettingsPanel } from "@/components/settings/panels/appearance-settings-panel";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import { CURRENT_PERSIST_VERSION, persistKey, STORE_KEYS } from "@/lib/persist";
import { EMPTY_THEME_LIBRARY } from "@/lib/themes/theme-library-operations";
import { useAppearancePageStore } from "@/stores/settings/appearance-page-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";

vi.mock("@/lib/appearance/curated-wallpapers", () => ({
  fetchCuratedWallpaperManifest: () => Promise.resolve([]),
}));

interface ChangeableRow {
  readonly row: string;
  readonly section: string;
  readonly change: () => void;
  /** Its own reset, for a row that has one in place of the arrow. */
  readonly reset: string | null;
}

/** A switch, or one choice of a segmented control. */
function pressed(row: string, section: string, control: string): ChangeableRow {
  return { row, section, change: () => press(control), reset: null };
}

function typed(
  row: string,
  section: string,
  value: string,
  reset: string | null,
): ChangeableRow {
  return { row, section, change: () => type(row, value), reset };
}

function fontPicked(
  row: string,
  section: string,
  reset: string,
): ChangeableRow {
  const change = (): void => {
    press(row);
    type(`Search ${row.toLowerCase()}`, "Inter");
    fireEvent.click(screen.getByText('Use "Inter"'));
  };
  return { row, section, change, reset };
}

const LOOK_ROWS: ReadonlyArray<ChangeableRow> = [
  typed("Text and border contrast", "Theme", "110", null),
  fontPicked("Interface font", "Text and size", "Reset to default"),
  typed("Interface font size", "Text and size", "18", "Reset to default"),
  fontPicked("Code font", "Text and size", "Reset to default"),
  typed("Code font size", "Text and size", "14", "Reset to default"),
  fontPicked("Prompt font", "Text and size", "Use interface font"),
  typed("Prompt font size", "Text and size", "18", "Reset prompt size"),
  pressed("Use font ligatures", "Text and size", "Use font ligatures"),
  pressed("Panel animations", "Motion and pointer", "Panel animations"),
  typed(
    "Animation duration",
    "Motion and pointer",
    "180",
    "Reset animation duration",
  ),
  pressed(
    "Show a hand cursor over clickable controls",
    "Motion and pointer",
    "Show a hand cursor over clickable controls",
  ),
  pressed("Color icons by type", "Icon colors", "Color icons by type"),
  typed("Agent icon color", "Icon colors", "#ff00aa", "Reset icon colors"),
];

const START_PAGE_AND_TOOLS_ROWS: ReadonlyArray<ChangeableRow> = [
  pressed("Show greeting", "Start page", "Show greeting"),
  pressed(
    "Show tasks on the start page",
    "Start page",
    "Show tasks on the start page",
  ),
  fontPicked("Terminal font", "Terminal", "Use code font"),
  typed("Terminal font size", "Terminal", "14", "Follow code size"),
  pressed("Terminal cursor", "Terminal", "Bar"),
  pressed("Blink cursor", "Terminal", "Blink terminal cursor"),
  pressed("Diff layout", "Diff viewer", "Unified"),
  pressed("Line numbers", "Diff viewer", "Line numbers"),
  pressed("Backgrounds", "Diff viewer", "Backgrounds"),
  pressed("Gutter marks", "Diff viewer", "Plus / minus"),
  pressed("Word wrap", "Diff viewer", "Word wrap"),
  pressed("Ignore whitespace", "Diff viewer", "Ignore whitespace"),
  {
    row: "Office default view",
    section: "Office",
    change: () => {
      press("Office default view");
      press("Building");
    },
    reset: null,
  },
];

describe("changed marks on Look and Start page & tools", () => {
  beforeEach(ship);

  afterEach(() => {
    cleanup();
    setPhoneLayoutOnly(false);
    setSystemTabModalApi(null);
    Reflect.deleteProperty(Element.prototype, "checkVisibility");
    ship();
  });

  // One page for all the rows of a tab: a row that is put back leaves it as it
  // was. Each tab has its own time limit, because one row takes about 100 ms.
  it.each([
    { tab: "Look", rows: LOOK_ROWS },
    { tab: "Start page & tools", rows: START_PAGE_AND_TOOLS_ROWS },
  ])(
    "marks a changed row on $tab and its section, and nothing once it is put back",
    async ({ rows }) => {
      renderBothTabs(AppearanceSettingsPanel);
      const shipped = saved();
      expect(marks()).toEqual({ sections: [], arrows: [] });
      for (const { row, section, change, reset } of rows) {
        const arrows = reset === null ? [`Revert ${row}`] : [];
        change();
        await waitFor(() => {
          expect(marks(), row).toEqual({ sections: [section], arrows });
          expect(saved(), row).not.toEqual(shipped);
        });
        press(reset ?? `Revert ${row}`);
        await waitFor(() => {
          expect(marks(), row).toEqual({ sections: [], arrows: [] });
          expect(saved(), row).toEqual(shipped);
        });
      }
    },
  );

  it("marks what was changed before the page opened, and no shipped value that was saved", async () => {
    const shipped = useSettingsStore.getInitialState();
    window.localStorage.setItem(
      persistKey(STORE_KEYS.settings),
      JSON.stringify({
        state: {
          codeFontFamily: "Comic Code",
          terminalFontFamily: null,
          terminalFontSize: null,
          artifactIconColors: shipped.artifactIconColors,
          diffViewerPreferences: shipped.diffViewerPreferences,
        },
        version: CURRENT_PERSIST_VERSION,
      }),
    );
    window.localStorage.setItem(
      persistKey(STORE_KEYS.themeLibrary),
      JSON.stringify({ ...EMPTY_THEME_LIBRARY, contrast: 120 }),
    );
    vi.resetModules();
    const page =
      await import("@/components/settings/panels/appearance-settings-panel");
    renderBothTabs(page.AppearanceSettingsPanel);
    expect(marks()).toEqual({
      sections: ["Text and size", "Theme"],
      arrows: ["Revert Text and border contrast"],
    });
  });

  it("never marks a theme mode, a theme or a wallpaper", async () => {
    renderBothTabs(AppearanceSettingsPanel);
    const { setTheme, setStartPageWallpaper } = useSettingsStore.getState();
    setTheme("light");
    setStartPageWallpaper({
      style: "photo",
      intensity: 0.6,
      tintWithAccent: false,
      name: "A field",
      curatedId: null,
    });
    await useThemeLibraryStore.getState().selectTheme("light", "nord");
    await useThemeLibraryStore.getState().selectTheme("dark", "dracula");
    await waitFor(() => control("Dot pattern"));
    press("Dot pattern");
    type("Effect strength", "40");
    press("Tint wallpaper with theme accent color");
    expect(useSettingsStore.getState().startPageWallpaper).toMatchObject({
      style: "dither",
      intensity: 0.4,
      tintWithAccent: true,
    });
    expect(marks()).toEqual({ sections: [], arrows: [] });
  });

  it.each([
    {
      section: "themes",
      row: "Text and border contrast",
      change: () => type("Text and border contrast", "110"),
    },
    {
      section: "startPage",
      row: "Show greeting",
      change: () => press("Show greeting"),
    },
  ] as const)(
    "keeps the focus in the row when Enter presses its arrow: $row",
    async ({ section, row, change }) => {
      renderBothTabs(AppearanceSettingsPanel);
      openSection(section);
      change();
      const arrow = await waitFor(() => control(`Revert ${row}`));
      // Saved, so the arrow leaves with this change and not with a later one.
      await waitFor(() => {
        expect(marks().sections).toHaveLength(1);
      });
      const line = arrow.closest("[data-settings-row]");
      arrow.focus();
      await userEvent.keyboard("{Enter}");
      await waitFor(() => {
        expect(arrow.isConnected).toBe(false);
      });
      expect(line?.contains(document.activeElement)).toBe(true);
    },
  );

  it("marks a saved Diff layout change only where its row is drawn", async () => {
    const { setDiffViewerPreferences, diffViewerPreferences } =
      useSettingsStore.getState();
    setDiffViewerPreferences({ ...diffViewerPreferences, mode: "unified" });
    setPhoneLayoutOnly(true);
    renderBothTabs(AppearanceSettingsPanel);
    openSection("diffViewer");
    expect(marks()).toEqual({ sections: [], arrows: [] });

    // The shell is settled at boot, so the desktop page is a fresh one.
    cleanup();
    setPhoneLayoutOnly(false);
    renderBothTabs(AppearanceSettingsPanel);
    openSection("diffViewer");
    expect(marks()).toEqual({
      sections: ["Diff viewer"],
      arrows: ["Revert Diff layout"],
    });
    press("Revert Diff layout");
    await waitFor(() => {
      expect(marks()).toEqual({ sections: [], arrows: [] });
    });
  });

  it("follows the link to the terminal font, in its own section", async () => {
    publishSettingsSurface(() => undefined);
    Element.prototype.checkVisibility = function (this: Element): boolean {
      return this.closest("[hidden]") === null;
    };
    renderBothTabs(() => (
      <SettingsPane section="appearance">
        <AppearanceSettingsPanel />
      </SettingsPane>
    ));
    openSection("typography");
    press("Terminal font is in Start page & tools");
    await waitFor(() => {
      expect(
        control("Terminal font")
          .closest("[data-settings-row]")
          ?.hasAttribute("data-settings-anchor-flash"),
      ).toBe(true);
    });
    expect(openAppearanceSection()).toBe("Terminal");
  });
});

function ship(): void {
  window.localStorage.clear();
  useAppearancePageStore.getState().reset();
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  useThemeLibraryStore.setState({
    ...EMPTY_THEME_LIBRARY,
    draft: null,
    error: null,
  });
}

/** The page with both tabs visited, so every one of their rows is mounted. */
function renderBothTabs(Page: ComponentType): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Page />
    </QueryClientProvider>,
  );
  fireEvent.mouseDown(screen.getByText("Start page & tools"));
}

function openSection(section: AppearanceSectionId): void {
  act(() => {
    useAppearancePageStore.getState().setSection(section);
  });
}

/**
 * The one control of this name, in the open section or a closed one. Read off
 * the attributes: a role query works out the name of everything on the page.
 */
function control(name: string): HTMLElement {
  const found = [
    ...document.querySelectorAll<HTMLElement>(
      "button:not([role=tab]), input, [role=option]",
    ),
  ].filter((node) => (node.ariaLabel ?? node.textContent.trim()) === name);
  if (found.length !== 1) {
    throw new Error(`${String(found.length)} controls are named "${name}"`);
  }
  return found[0];
}

function press(name: string): void {
  fireEvent.click(control(name));
}

function type(name: string, value: string): void {
  fireEvent.change(control(name), { target: { value } });
}

function marks(): {
  readonly sections: ReadonlyArray<string>;
  readonly arrows: ReadonlyArray<string>;
} {
  const names = (selector: string): string[] =>
    [...document.querySelectorAll(selector)]
      .map((node) => node.getAttribute("aria-label") ?? "")
      .sort();
  return {
    sections: names('[role="tab"][aria-label$=", changed"]').map((name) =>
      name.replace(", changed", ""),
    ),
    arrows: names('button[aria-label^="Revert "]'),
  };
}

/** Both stores' values, less the stamp a change of the office view renews. */
function saved(): unknown {
  const { agentOfficeDefaultViewGeneration: _stamp, ...settings } =
    useSettingsStore.getState();
  const library = useThemeLibraryStore.getState();
  return JSON.parse(JSON.stringify({ settings, library }));
}
