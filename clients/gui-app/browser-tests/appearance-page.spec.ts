import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import { PAGE_TOOLS } from "./support/layout-editor/pages.ts";
import {
  contrastRatio,
  samplePixelAt,
  type Rgb,
} from "./support/layout-editor/pixels.ts";
import {
  pictureColors,
  readThemePair,
  setMode,
  type Mode,
} from "./support/theme-pictures.ts";
import { THEME_PRESETS } from "../src/lib/theme-presets.ts";
import type { ThemeDefinition } from "../src/lib/themes/theme-definition.ts";

declare global {
  interface Window {
    __settingsModalOnly?: { readonly ready: true };
  }
}

// Settings > Appearance, as the browser lays it out: what fits in its
// tab row at each window and text size, and what its narrow select shows.
//
// Drives `src/__tests__/browser/settings-modal-only.html`: the dialog, and the
// phone's full page. One page load each; every test sets its own window.

// Tracing cannot follow a page from one test into the next.
test.use({ trace: "off" });

const DOOR = "Customize layout";
const LINES_OF_ALL_TABS = 3;

interface TabRow {
  readonly width: number;
  /** The rule under the tabs. */
  readonly ruleWidth: number;
  /** How far the settings pane scrolls sideways. */
  readonly sideways: number;
  /** Tabs whose words do not fit in them, or that stick out of the row. */
  readonly cut: ReadonlyArray<string>;
  /** Tabs that share pixels with what stands at the row's end. */
  readonly covered: ReadonlyArray<string>;
  /** Between two tabs, in the page's own type size. */
  readonly gap: number;
  /** How many tabs show their second line. */
  readonly lines: number;
  /** From the middle of the tabs down to the middle of what ends the row. */
  readonly doorOffset: number;
}

const WRITTEN_STORES = `[
  (await import("/src/stores/layout/layout-store.ts")).useLayoutStore,
  (await import("/src/stores/layout/layout-editor-store.ts")).useLayoutEditorStore,
  (await import("/src/stores/settings/appearance-page-store.ts")).useAppearancePageStore,
  (await import("/src/stores/settings/theme-library-store.ts")).useThemeLibraryStore,
  (await import("/src/stores/settings/settings-store.ts")).useSettingsStore,
  (await import("/src/stores/settings/settings-search-store.ts")).useSettingsSearchStore,
]`;

/** Remembers a freshly opened page's state, for `resetPage` to put back. */
async function keepState(page: Page): Promise<void> {
  await page.evaluate(`(async () => {
    const stores = ${WRITTEN_STORES};
    const kept = stores.map((store) => store.getState());
    window.__putBack = () =>
      stores.forEach((store, index) => store.setState(kept[index], true));
  })()`);
}

/** What a test changes goes back, so none starts where the last one ended. */
async function resetPage(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate("window.__putBack()");
}

/** One page for a group's tests, opened at `width`. */
function sharedPage(query: string, width: number): () => Page {
  test.describe.configure({ mode: "default" });
  let shared: Page | null = null;
  test.beforeAll(async ({ browser }) => {
    shared = await browser.newPage({
      baseURL: test.info().project.use.baseURL,
      viewport: { width, height: 864 },
      reducedMotion: "reduce",
    });
    await shared.goto(`${fixture("settings-modal-only")}?${query}`);
    await shared.waitForFunction(
      () => window.__settingsModalOnly?.ready === true,
    );
    await keepState(shared);
  });
  test.afterEach(async () => {
    if (shared !== null) await resetPage(shared);
  });
  test.afterAll(async () => {
    await shared?.close();
  });
  return () => {
    if (shared === null) throw new Error("the page did not open");
    return shared;
  };
}

/** `textSize` is the interface font size setting: the root font, in px. */
async function setWindow(
  page: Page,
  width: number,
  height: number,
  textSize: number,
): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.evaluate((size) => {
    document.documentElement.style.fontSize = `${String(size)}px`;
  }, textSize);
  await nextFrames(page, 2);
}

async function pickTab(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Appearance" })
    .getByRole("tab", { name, exact: true })
    .click();
}

/** Every Layout section changed, so each name shares its line with a dot. */
async function changeEveryLayoutSection(page: Page): Promise<void> {
  await page.evaluate(`(async () => {
    const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
    const { arrangement, setArrangement, setRegionValues } = useLayoutStore.getState();
    setArrangement({ ...arrangement, tabStripPlacement: "top", sidebarSide: "left", readingWidth: "wide" });
    setRegionValues("mic", { shown: "hidden" });
    setRegionValues("usageLimits", { shown: "hidden" });
  })()`);
}

async function useDraculaDark(page: Page): Promise<void> {
  await page.evaluate(`(async () => {
    const { useThemeLibraryStore } = await import("/src/stores/settings/theme-library-store.ts");
    useThemeLibraryStore.setState({ selected: { light: null, dark: "dracula" } });
  })()`);
  await expect(
    page.getByRole("button", { name: "Dark theme", exact: true }),
  ).toHaveText("Dracula");
}

const SECTION_LABELS = {
  themes: "Theme",
  typography: "Text and size",
  motion: "Motion and pointer",
  iconColors: "Icon colors",
  presets: "Layout presets",
  topBar: "Task tabs",
  sidebar: "Sidebar",
  chat: "Conversation",
  agent: "Agent",
  composer: "Composer",
  statusBar: "Usage and resources",
  startPage: "Start page",
  terminal: "Terminal",
  diffViewer: "Diff viewer",
  workerOffice: "Office",
} as const;
type SectionId = keyof typeof SECTION_LABELS;

/** Opens a section by its id, whichever control the card shows for it. */
async function openSection(page: Page, id: SectionId): Promise<void> {
  await page.evaluate(`(async () => {
    const { useAppearancePageStore } = await import("/src/stores/settings/appearance-page-store.ts");
    useAppearancePageStore.getState().setSection(${JSON.stringify(id)});
  })()`);
  await expect(
    page.locator(
      `[role="tabpanel"][aria-label="${SECTION_LABELS[id]}"]:not([hidden], [hidden] *)`,
    ),
  ).toBeVisible();
}

/**
 * What does not fit in the card: a list item's name that is cut, and any words
 * or control of the open section that spill out of their box or the card. A
 * value that ends in an ellipsis there says so itself.
 */
function misfits(page: Page): Promise<string[]> {
  return page.locator("[data-settings-panel-body]").evaluate((card) => {
    const edge = card.getBoundingClientRect().right + 1;
    return Array.from(card.querySelectorAll<HTMLElement>("*"))
      .filter((node) => {
        const words = Array.from(node.childNodes).some(
          (child) => child.nodeType === 3 && child.nodeValue?.trim() !== "",
        );
        if (!words && !node.matches("button, fieldset, input")) return false;
        if (!node.checkVisibility() || node.closest(".sr-only, svg, [inert]")) {
          return false;
        }
        const cut =
          node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1;
        const ellipsis = getComputedStyle(node).textOverflow === "ellipsis";
        return (
          node.getBoundingClientRect().right > edge ||
          (cut && (!ellipsis || node.closest('[role="tab"]') !== null))
        );
      })
      .map((node) => (node.ariaLabel ?? node.textContent).trim().slice(0, 40));
  });
}

/** Resolves once an element's own transitions and animations have run out. */
async function settled(element: Locator): Promise<void> {
  await element.evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((run) => run.finished));
  });
}

/** The contrast of a line of a list item on what is painted behind it. */
async function lineContrast(item: Locator, line: string): Promise<number> {
  await settled(item);
  const { ink, fill } = await paintOf(item.getByText(line, { exact: true }));
  return contrastRatio(ink, fill);
}

/**
 * An element's ink, and what is painted behind it: every fill from the page
 * down to the element, translucent ones included.
 */
function paintOf(
  element: Locator,
): Promise<{ readonly ink: Rgb; readonly fill: Rgb }> {
  return element.evaluate(
    (words): { readonly ink: Rgb; readonly fill: Rgb } => {
      const canvas = document.createElement("canvas").getContext("2d");
      if (canvas === null) throw new Error("no canvas to paint a colour on");
      const paint = (color: string): void => {
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
      };
      const read = (): Rgb => {
        const [r, g, b, alpha] = canvas.getImageData(0, 0, 1, 1).data;
        if (alpha !== 255) throw new Error("nothing opaque behind the words");
        return [r, g, b];
      };
      const behind: string[] = [];
      for (
        let box: Element | null = words;
        box !== null;
        box = box.parentElement
      ) {
        behind.unshift(getComputedStyle(box).backgroundColor);
      }
      behind.forEach(paint);
      const fill = read();
      paint(getComputedStyle(words).color);
      return { ink: read(), fill };
    },
  );
}

/** Which of the boxes around a section's rows scroll them. */
function scrollOwners(rows: Locator): Promise<string[]> {
  return rows.evaluate((body) => {
    const pane = body.closest("[data-settings-panel-pane]");
    if (pane === null) throw new Error("the rows are in no settings pane");
    const between: Element[] = [];
    for (
      let box = body.parentElement;
      box !== null && box !== pane;
      box = box.parentElement
    ) {
      between.push(box);
    }
    return [
      { name: "rows", box: body },
      ...between.map((box) => ({ name: box.className, box })),
      { name: "page", box: pane },
    ]
      .filter(({ box }) => {
        const { overflowY } = getComputedStyle(box);
        return (
          (overflowY === "auto" || overflowY === "scroll") &&
          box.scrollHeight > box.clientHeight
        );
      })
      .map(({ name }) => name);
  });
}

/** Where an element's words end, which its own box can run past. */
function endOfWords(words: Locator): Promise<number> {
  return words.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect().right;
  });
}

/** The tab row on the Layout tab, the one with something at its end. */
async function layoutTabRow(
  page: Page,
  width: number,
  textSize: number,
): Promise<TabRow> {
  await setWindow(page, width, 864, textSize);
  await pickTab(page, "Layout");
  // The editor fits a window from 1100px; a render after the resize says so.
  await expect(
    width >= 1100
      ? page.getByRole("button", { name: DOOR })
      : page.getByText("The editor needs a wider window"),
  ).toBeVisible();
  await nextFrames(page, 2);
  return page.locator('[data-slot="tabs-row"]').evaluate((row): TabRow => {
    const list = row.querySelector('[role="tablist"]');
    const door = row.querySelector("[data-settings-anchor]");
    const pane = row.closest("[data-settings-panel-pane]");
    if (list === null || door === null || pane === null) {
      throw new Error("the tab row is not whole");
    }
    const rowBox = row.getBoundingClientRect();
    const doorBox = door.getBoundingClientRect();
    const tabs = Array.from(list.querySelectorAll('[role="tab"]'));
    const [first, second] = tabs.map((tab) => tab.getBoundingClientRect());
    const root = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    const middle = (box: DOMRect): number => (box.top + box.bottom) / 2;
    const names = (matches: (tab: Element, box: DOMRect) => boolean) =>
      tabs
        .filter((tab) => matches(tab, tab.getBoundingClientRect()))
        .map((tab) => tab.textContent);
    return {
      width: rowBox.width,
      ruleWidth: Number.parseFloat(getComputedStyle(list, "::after").width),
      sideways: pane.scrollWidth - pane.clientWidth,
      cut: names(
        (tab, box) =>
          tab.scrollWidth > tab.clientWidth || box.right > rowBox.right + 0.5,
      ),
      covered: names(
        (_, box) =>
          box.right > doorBox.left &&
          box.left < doorBox.right &&
          box.bottom > doorBox.top &&
          box.top < doorBox.bottom,
      ),
      gap: Math.round((100 * (second.left - first.right)) / root) / 100,
      lines: tabs.filter((tab) =>
        document
          .getElementById(tab.getAttribute("aria-describedby") ?? "")
          ?.checkVisibility(),
      ).length,
      doorOffset: middle(doorBox) - middle(first),
    };
  });
}

/**
 * Nothing cut, covered or sideways at each size, and the lines where given.
 * Tabs of one line stand closer.
 */
async function expectFits(
  page: Page,
  sizes: ReadonlyArray<{
    readonly width: number;
    readonly textSize: number;
    readonly lines: number;
  }>,
): Promise<void> {
  for (const { width, textSize, lines } of sizes) {
    const row = await layoutTabRow(page, width, textSize);
    expect
      .soft(
        {
          sideways: row.sideways,
          cut: row.cut,
          covered: row.covered,
          gap: row.gap,
          lines: row.lines,
        },
        `${String(width)}px wide, text size ${String(textSize)}: a ${String(row.width)}px row`,
      )
      .toEqual({
        sideways: 0,
        cut: [],
        covered: [],
        gap: lines === 0 ? 0.25 : 0.5,
        lines,
      });
  }
}

test.describe("in the dialog", () => {
  const dialog = sharedPage("kind=settings&section=appearance", 1200);

  test("the tab row fits, with a line under every tab or under none", async () => {
    await expectFits(dialog(), [
      { width: 1200, textSize: 15, lines: LINES_OF_ALL_TABS },
      { width: 1024, textSize: 15, lines: LINES_OF_ALL_TABS },
      { width: 900, textSize: 15, lines: 0 },
      { width: 768, textSize: 15, lines: 0 },
      { width: 1200, textSize: 20, lines: 0 },
      { width: 1024, textSize: 20, lines: 0 },
      { width: 900, textSize: 20, lines: 0 },
      { width: 768, textSize: 20, lines: 0 },
    ]);
  });

  test("the Settings sidebar shows the page's whole name in an ordinary window", async () => {
    const page = dialog();
    await setWindow(page, 1200, 864, 15);
    const name = page
      .getByTestId("settings-sidebar-item-appearance")
      .getByText("Appearance", { exact: true });
    expect(
      await name.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBe(0);
  });

  test("the tabs and the button share one line and one rule in an ordinary window", async () => {
    const row = await layoutTabRow(dialog(), 1200, 15);
    expect(Math.abs(row.doorOffset)).toBeLessThanOrEqual(2);
    expect(row.ruleWidth).toBeCloseTo(row.width, 0);
  });

  test("section titles and row names keep the page's own type size", async () => {
    const page = dialog();
    await setWindow(page, 1500, 1080, 15);
    for (const { tab, section, row } of [
      { tab: "Look", section: "Theme", row: "Theme mode" },
      { tab: "Layout", section: "Layout presets", row: "Reset layout" },
      { tab: "Start page & tools", section: "Start page", row: "Wallpaper" },
    ]) {
      await pickTab(page, tab);
      const panel = page.getByRole("tabpanel", { name: section, exact: true });
      for (const words of [section, row]) {
        await expect(panel.getByText(words, { exact: true }), words).toHaveCSS(
          "font-size",
          "15px",
        );
      }
    }
  });

  test("another window's hold is explained under the row, at its end", async () => {
    const page = dialog();
    await setWindow(page, 1200, 864, 15);
    await pickTab(page, "Layout");
    await page.evaluate(`(async () => {
      const { useLayoutEditorStore } = await import("/src/stores/layout/layout-editor-store.ts");
      useLayoutEditorStore.setState({ lockedBy: "other-window" });
    })()`);
    const button = page.getByRole("button", { name: DOOR });
    await expect(button).toBeDisabled();
    await expect(button).toHaveAccessibleDescription(
      "Open in another window. Your layout is saved there.",
    );
    const words = page.getByText("Open in another window.");
    const reason = await boxOf(words);
    const list = await boxOf(page.getByRole("tablist", { name: "Appearance" }));
    const card = await boxOf(page.locator("[data-settings-panel-body]"));
    expect(reason.y).toBeGreaterThanOrEqual(list.y + list.height);
    expect(await endOfWords(words)).toBeCloseTo(card.x + card.width, 0);
  });

  test("the list and the open section fit the card, down to a narrow one", async () => {
    const page = dialog();
    await changeEveryLayoutSection(page);
    const list = page.getByRole("tablist", { name: "Layout sections" });
    const select = page.getByRole("combobox", { name: "Layout section" });
    for (const { width, textSize, asList } of [
      { width: 1200, textSize: 15, asList: true },
      { width: 1024, textSize: 15, asList: true },
      { width: 900, textSize: 15, asList: false },
      { width: 768, textSize: 20, asList: false },
    ]) {
      await setWindow(page, width, 864, textSize);
      await openSection(page, "presets");
      await expect(list).toBeVisible({ visible: asList });
      await expect(select).toBeVisible({ visible: !asList });
      for (const section of [
        "presets",
        "topBar",
        "sidebar",
        "chat",
        "composer",
        "statusBar",
      ] as const) {
        await openSection(page, section);
        expect
          .soft(
            await misfits(page),
            `${section}, ${String(width)}px wide, text size ${String(textSize)}`,
          )
          .toEqual([]);
      }
    }
  });

  for (const { width, height, textSize, owner } of [
    { width: 1000, height: 450, textSize: 15, owner: "page" },
    { width: 1200, height: 500, textSize: 20, owner: "page" },
    { width: 1200, height: 700, textSize: 15, owner: "rows" },
  ]) {
    test(`a wheel reaches the last row at ${String(width)}x${String(height)}, text size ${String(textSize)}`, async () => {
      const page = dialog();
      await setWindow(page, width, height, textSize);
      const pane = await boxOf(page.locator("[data-settings-panel-pane]"));
      for (const { id, label } of [
        { id: "presets", label: "Layout presets" },
        { id: "sidebar", label: "Sidebar" },
      ] as const) {
        await openSection(page, id);
        const section = page.getByRole("tabpanel", {
          name: label,
          exact: true,
        });
        // From the top, wherever the section before it was left.
        await expect(
          section.getByText(label, { exact: true }),
        ).toBeInViewport();
        const rows = section.locator("[data-settings-area-body]");
        expect.soft(await scrollOwners(rows), label).toEqual([owner]);

        await page.mouse.move(
          pane.x + pane.width * 0.6,
          pane.y + pane.height * 0.75,
        );
        await page.mouse.wheel(0, 20_000);
        await expect(
          rows.locator("button:visible, [role=radio]:visible").last(),
          label,
        ).toBeInViewport({ ratio: 1 });
      }
    });
  }

  test("a landing puts its row in view in a short, narrow window", async () => {
    const page = dialog();
    await setWindow(page, 1000, 450, 15);
    const row = page.locator('[data-settings-anchor="appearance-contrast"]');
    await expect(row).toBeVisible();
    await expect(row).not.toBeInViewport();
    await openSection(page, "sidebar");
    await page.evaluate(`(async () => {
      const { useSettingsSearchStore } = await import("/src/stores/settings/settings-search-store.ts");
      useSettingsSearchStore.getState().requestReveal("appearance", "appearance-contrast");
    })()`);
    await expect(row).toBeInViewport({ ratio: 1 });
  });

  // Nothing legible is softer than a name already near the limit.
  for (const { mode, level: expectedLevel } of [
    { mode: "dark", level: [] },
    { mode: "light", level: ["everforest"] },
  ] as const) {
    test(`a list item's second line is softer than its name and legible, picked and pointed at, in every ${mode} theme`, async () => {
      const page = dialog();
      await setWindow(page, 1200, 864, 15);
      const item = (name: string): Locator =>
        page
          .getByRole("tablist", { name: "Look sections" })
          .getByRole("tab", { name, exact: true });
      await openSection(page, "typography");
      const picked = item("Text and size");
      const pointedAt = item("Icon colors");
      await pointedAt.hover();
      await setMode(page, mode);
      const level = new Set<string>();
      for (const { id } of THEME_PRESETS) {
        await page.evaluate(`(async () => {
          const { useThemeLibraryStore } = await import("/src/stores/settings/theme-library-store.ts");
          useThemeLibraryStore.setState({ selected: { light: "${id}", dark: "${id}" } });
        })()`);
        await expect(page.locator("html")).toHaveAttribute("data-theme", id);
        for (const [row, name, line] of [
          [picked, "Text and size", "Zoom, fonts, ligatures"],
          [pointedAt, "Icon colors", "Colors for agents, files, terminals"],
        ] as const) {
          const contrast = await lineContrast(row, line);
          expect
            .soft(contrast, `${name}, ${id}, ${mode}`)
            .toBeGreaterThanOrEqual(4.5);
          if (contrast >= (await lineContrast(row, name))) level.add(id);
        }
      }
      expect([...level]).toEqual(expectedLevel);
    });
  }
});

test.describe("on a phone", () => {
  const phone = sharedPage("phone=1&path=/settings/appearance", 600);

  test("the tab row fits, with a line under every tab or under none", async () => {
    await expectFits(phone(), [
      { width: 600, textSize: 15, lines: LINES_OF_ALL_TABS },
      { width: 390, textSize: 15, lines: 0 },
      { width: 600, textSize: 20, lines: 0 },
      { width: 390, textSize: 20, lines: 0 },
    ]);
  });

  test("the open select shows two lines an option, and the closed one a name", async () => {
    const page = phone();
    await setWindow(page, 600, 864, 15);
    await pickTab(page, "Layout");
    await page.evaluate(`(async () => {
      const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
      const { arrangement, setArrangement } = useLayoutStore.getState();
      setArrangement({ ...arrangement, minimapSide: "left" });
    })()`);
    const select = page.getByRole("combobox", { name: "Layout section" });
    await select.click();
    const options = page.getByRole("option");
    await expect(options).toHaveCount(7);
    // The list grows as it opens, and every box below is read on its own.
    await settled(page.getByRole("listbox"));
    const presets = options.filter({ hasText: "Layout presets" });
    const conversation = options.filter({ hasText: "Conversation" });
    const name = await boxOf(conversation.getByText("Conversation"));
    const line = await boxOf(
      conversation.getByText("Width, minimap, message details"),
    );
    expect(line.y).toBeGreaterThanOrEqual(name.y + name.height);
    expect(line.x).toBeCloseTo(name.x, 0);
    // The changed section has the dot, the picked one the check.
    await expect(options.getByTestId("area-changed-dot")).toHaveCount(1);
    await expect(conversation.getByTestId("area-changed-dot")).toBeVisible();
    await expect(options.locator(".lucide-check")).toHaveCount(1);
    const check = await centreOf(presets.locator(".lucide-check"));
    const picked = await centreOf(presets.getByText("Layout presets"));
    expect(Math.abs(check.y - picked.y)).toBeLessThanOrEqual(1);

    await conversation.click();
    await expect(select).toHaveText(/^Conversation/);
    await expect(select.getByTestId("area-changed-dot")).toBeVisible();
    await expect(
      select.getByText("Width, minimap, message details"),
    ).toBeHidden();
  });

  test("a select option's second line is legible while it is highlighted", async () => {
    const page = phone();
    await setWindow(page, 600, 864, 15);
    await useDraculaDark(page);
    await page.getByRole("combobox", { name: "Look section" }).click();
    const highlighted = page.locator('[role="option"][data-highlighted]');
    await expect(highlighted).toHaveText(/^Theme/);
    expect(
      await lineContrast(highlighted, "Light and dark themes, contrast"),
    ).toBeGreaterThanOrEqual(4.5);
    await page.keyboard.press("Escape");
  });
});

test.describe("the theme tiles", () => {
  const MODES: ReadonlyArray<Mode> = ["light", "dark"];
  const LONG_NAMES = [
    "Extraordinary Mediterranean Architectural Illustration Collection",
    "Supercalifragilisticexpialidocious_theme_name_without_any_breaks",
  ];

  const tile = (page: Page, mode: Mode): Locator =>
    page.locator(`[data-settings-anchor="appearance-${mode}-theme"]`);
  const picture = (page: Page, mode: Mode): Locator =>
    page.getByRole("button", { name: `Choose the ${mode} theme` });
  const select = (page: Page, mode: Mode): Locator =>
    page.getByRole("button", {
      name: mode === "light" ? "Light theme" : "Dark theme",
      exact: true,
    });
  const list = (page: Page): Locator =>
    page.locator('[data-slot="popover-content"]');
  const BUILT_IN_NAMES: Readonly<Record<string, string>> = {
    "traycer-green": "Traycer Green",
    github: "GitHub",
  };

  /** Saves `themes` and picks one for each mode, by a saved or built-in id. */
  async function setThemes(
    page: Page,
    themes: ReadonlyArray<ThemeDefinition>,
    selected: Readonly<Record<Mode, string>>,
  ): Promise<void> {
    await page.evaluate(`(async () => {
      const { useThemeLibraryStore } = await import("/src/stores/settings/theme-library-store.ts");
      useThemeLibraryStore.setState(${JSON.stringify({ themes, selected })});
    })()`);
    for (const mode of MODES) {
      const id = selected[mode];
      await expect(select(page, mode)).toHaveText(
        themes.find((theme) => theme.id === id)?.name ?? BUILT_IN_NAMES[id],
      );
    }
  }

  function savedTheme(
    id: string,
    name: string,
    appearance: Mode,
    colors: ThemeDefinition["colors"],
  ): ThemeDefinition {
    return {
      version: 1,
      id,
      name,
      appearance,
      base: "neutral",
      colors,
      syntax: null,
    };
  }

  async function arrange(
    page: Page,
    tabStripPlacement: "top" | "left",
    usageHost: "status-bar" | "header",
  ): Promise<void> {
    await page.evaluate(`(async () => {
      const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
      const { arrangement, setArrangement } = useLayoutStore.getState();
      setArrangement({ ...arrangement, ...${JSON.stringify({ tabStripPlacement, usageHost })} });
    })()`);
    await expect(
      page.locator("[data-theme-scope]").getByTestId("app-frame-side-strip"),
    ).toHaveCount(tabStripPlacement === "left" ? 2 : 0);
  }

  /** Every colour in both pictures, a line for each element and pseudo-element. */
  async function everyColor(page: Page): Promise<string[]> {
    const pictures = page.locator("[data-theme-scope]");
    // A colour still on its way is neither the old one nor the new one.
    await expect
      .poll(() =>
        pictures.evaluateAll(
          (scopes) =>
            scopes
              .flatMap((scope) => scope.getAnimations({ subtree: true }))
              .filter((run) => run instanceof CSSTransition).length,
        ),
      )
      .toBe(0);
    return pictures.evaluateAll((scopes) =>
      scopes
        .flatMap((scope) => [scope, ...scope.querySelectorAll("*")])
        .flatMap((node) =>
          [null, "::before", "::after"].map((pseudo) => {
            const style = getComputedStyle(node, pseudo);
            return [
              `${node.tagName}${pseudo ?? ""}.${node.getAttribute("class") ?? ""}`,
              style.color,
              style.backgroundColor,
              style.backgroundImage,
              style.borderTopColor,
              style.borderRightColor,
              style.borderBottomColor,
              style.borderLeftColor,
              style.outlineColor,
              style.boxShadow,
              style.fill,
              style.stroke,
            ].join(" | ");
          }),
        ),
    );
  }

  /** How `<html>` is themed. The order of its inline tokens means nothing. */
  function windowTheme(page: Page): Promise<ReadonlyArray<string | null>> {
    return page.evaluate(() => {
      const { classList, dataset, style } = document.documentElement;
      return [
        ...classList,
        dataset.theme ?? null,
        ...Array.from(
          style,
          (name) => `${name}: ${style.getPropertyValue(name)}`,
        ).sort(),
      ];
    });
  }

  /** Each place a name shows: its words on two lines, and what it widened. */
  function nameFaults(page: Page, name: string): Promise<string[][]> {
    return page.getByText(name, { exact: true }).evaluateAll((places) =>
      places.map((place) => {
        const box = place.parentElement;
        const text = place.firstChild;
        if (box === null || text === null) throw new Error("no name to read");
        const range = document.createRange();
        const faults = Array.from(place.textContent.matchAll(/\S+/g))
          .filter((word) => {
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            const lines = Array.from(range.getClientRects(), ({ top }) =>
              Math.round(top),
            );
            return new Set(lines).size > 1;
          })
          .map((word) => `${word[0]} is split`);
        const { right } = place.getBoundingClientRect();
        if (right > box.getBoundingClientRect().right + 1) {
          faults.push("the name sticks out");
        }
        return faults;
      }),
    );
  }

  /** An open list hangs under its select, clear of the picture it changes. */
  async function expectListBelow(page: Page, mode: Mode): Promise<void> {
    await settled(list(page));
    const box = await boxOf(list(page));
    const from = await boxOf(select(page, mode));
    expect(box.y).toBeGreaterThanOrEqual(from.y + from.height);
    const shown = await boxOf(picture(page, mode));
    expect(shown.y + shown.height).toBeLessThanOrEqual(box.y);
    await expect(picture(page, mode)).toBeInViewport({ ratio: 0.99 });
  }

  async function expectNamesWhole(page: Page): Promise<void> {
    await openSection(page, "themes");
    const { width } = await boxOf(tile(page, "light"));
    const themes = LONG_NAMES.map((name, index) =>
      savedTheme(`long-${String(index)}`, name, "light", {}),
    );
    for (const { id, name } of themes) {
      await setThemes(page, themes, { light: id, dark: "github" });
      expect(await nameFaults(page, name)).toEqual([[]]);
      expect((await boxOf(tile(page, "light"))).width).toBeCloseTo(width, 0);
    }
    await select(page, "light").click();
    await expectListBelow(page, "light");
    const [first, last] = LONG_NAMES;
    expect(await nameFaults(page, first)).toEqual([[]]);
    // The one in use, on its tile and in the list.
    expect(await nameFaults(page, last)).toEqual([[], []]);
    expect(
      await list(page)
        .locator('[data-slot="command-list"]')
        .evaluate((rows) => rows.scrollWidth - rows.clientWidth),
    ).toBe(0);
    await page.keyboard.press("Escape");
    await expect(list(page)).toHaveCount(0);
  }

  async function expectStacked(page: Page): Promise<void> {
    const light = await boxOf(tile(page, "light"));
    const dark = await boxOf(tile(page, "dark"));
    expect(dark.y).toBeGreaterThanOrEqual(light.y + light.height);
    expect(dark.x).toBeCloseTo(light.x, 0);
    expect(await misfits(page)).toEqual([]);
  }

  test.describe("in the dialog", () => {
    const dialog = sharedPage(
      "kind=settings&section=appearance&theme=dark",
      1280,
    );
    test.afterEach(() => setMode(dialog(), "dark"));

    test("a picture has the colours the window has in its theme", async () => {
      const page = dialog();
      await openSection(page, "themes");
      await setThemes(page, [], { light: "traycer-green", dark: "github" });
      const builtIn = await readThemePair(page);
      expect(builtIn.pictures).toEqual(builtIn.windows);

      await setThemes(
        page,
        [
          savedTheme("own-light", "Own light", "light", {
            canvas: "#e8f4ff",
            sidebar: "#d0e4f5",
            "canvas-foreground": "#102030",
            primary: "#c0392b",
          }),
          savedTheme("own-dark", "Own dark", "dark", {
            canvas: "#1a1030",
            sidebar: "#241545",
            "canvas-foreground": "#f3e9ff",
            primary: "#f1c40f",
          }),
        ],
        { light: "own-light", dark: "own-dark" },
      );
      const own = await readThemePair(page);
      expect(own.pictures).toEqual(own.windows);
      expect(own.pictures.light).toMatchObject({
        canvas: "rgb(232, 244, 255)",
        sidebar: "rgb(208, 228, 245)",
        text: "rgb(16, 32, 48)",
        primary: "rgb(192, 57, 43)",
      });
    });

    test("no colour in a picture follows the window's mode", async () => {
      const page = dialog();
      await openSection(page, "themes");
      for (const [tabs, usage, bar] of [
        ["top", "status-bar", "status-bar-provider-mini-bar"],
        ["left", "header", "rate-limit-bar-track"],
        ["left", "status-bar", "status-bar-provider-mini-bar"],
      ] as const) {
        await arrange(page, tabs, usage);
        for (const mode of MODES) {
          await expect(
            tile(page, mode).getByTestId(bar).first(),
          ).toBeAttached();
        }
        await setMode(page, "dark");
        await expect(page.locator("html")).toHaveClass(/dark/);
        const whileDark = await everyColor(page);
        await setMode(page, "light");
        await expect(page.locator("html")).toHaveClass(/light/);
        expect(await everyColor(page), `tabs ${tabs}`).toEqual(whileDark);
      }
    });

    test("a picture follows the layout and the theme picked for it", async ({
      browser,
    }) => {
      // The pick is saved, which putting the stores back would not undo.
      const page = await browser.newPage({
        baseURL: test.info().project.use.baseURL,
        viewport: { width: 1280, height: 864 },
        reducedMotion: "reduce",
      });
      await page.goto(
        `${fixture("settings-modal-only")}?kind=settings&section=appearance&theme=dark`,
      );
      await page.waitForFunction(
        () => window.__settingsModalOnly?.ready === true,
      );
      await openSection(page, "themes");
      const strip = tile(page, "light").getByTestId("app-frame-side-strip");
      await arrange(page, "top", "status-bar");
      await expect(strip).toHaveCount(0);
      await arrange(page, "left", "status-bar");
      await expect(strip).toHaveCount(1);

      const before = await pictureColors(page, "light");
      const other = await pictureColors(page, "dark");
      await picture(page, "light").click();
      await page.getByRole("option", { name: "Use Dracula light" }).click();
      await expect(select(page, "light")).toHaveText("Dracula");
      expect((await pictureColors(page, "light")).primary).not.toBe(
        before.primary,
      );
      expect(await pictureColors(page, "dark")).toEqual(other);

      // A part switched off leaves both pictures, not only the live window.
      for (const mode of MODES) {
        await expect(
          tile(page, mode).getByTestId("status-bar-provider-mini-bar").first(),
        ).toBeAttached();
      }
      await page.evaluate(`(async () => {
        const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
        useLayoutStore.getState().setRegionValues("usageLimits", { shown: "hidden" });
      })()`);
      await expect(
        page
          .locator("[data-theme-scope]")
          .getByTestId("status-bar-provider-mini-bar"),
      ).toHaveCount(0);
      await page.close();
    });

    test("a long theme name is never split and widens nothing", async () => {
      const page = dialog();
      await setWindow(page, 1280, 800, 15);
      await expectNamesWhole(page);
    });

    test("the list hangs under its select, in the dialog, and gives it the focus back", async () => {
      const page = dialog();
      await openSection(page, "themes");
      for (const [width, height] of [
        [1280, 800],
        [1024, 768],
      ]) {
        await setWindow(page, width, height, 15);
        const frame = await boxOf(page.locator('[data-slot="dialog-content"]'));
        for (const mode of MODES) {
          for (const door of [picture(page, mode), select(page, mode)]) {
            // As low as it goes with all of itself in view: the select of a
            // stacked tile is then below the dialog.
            await door.evaluate((node) =>
              node.scrollIntoView({ block: "end" }),
            );
            await door.click();
            await expectListBelow(page, mode);
            const box = await boxOf(list(page));
            const where = `${mode} at ${String(width)}`;
            expect(box.x, where).toBeGreaterThanOrEqual(frame.x);
            expect(box.y, where).toBeGreaterThanOrEqual(frame.y);
            expect(box.x + box.width, where).toBeLessThanOrEqual(
              frame.x + frame.width,
            );
            expect(box.y + box.height, where).toBeLessThanOrEqual(
              frame.y + frame.height,
            );
            await page.keyboard.press("Escape");
            await expect(select(page, mode)).toBeFocused();
          }
        }
      }
    });

    test("the tiles share a row until the section is too narrow", async () => {
      const page = dialog();
      await openSection(page, "themes");
      await setWindow(page, 1200, 864, 15);
      const light = await boxOf(tile(page, "light"));
      const dark = await boxOf(tile(page, "dark"));
      expect(dark.y).toBeCloseTo(light.y, 0);
      expect(dark.x).toBeGreaterThanOrEqual(light.x + light.width);
      expect(dark.width).toBeCloseTo(light.width, 0);
      expect(await misfits(page)).toEqual([]);

      await setWindow(page, 1024, 768, 15);
      await expectStacked(page);
      await setWindow(page, 768, 1024, 20);
      await expectStacked(page);
    });

    test("the tiles leave the window's own theme alone", async ({
      browser,
    }) => {
      // The Theme section is drawn from the start, so a page of another
      // section shows the window as it is without tiles.
      const plain = await browser.newPage({
        baseURL: test.info().project.use.baseURL,
      });
      await plain.goto(
        `${fixture("settings-modal-only")}?kind=settings&section=general&theme=dark`,
      );
      await plain.waitForFunction(
        () => window.__settingsModalOnly?.ready === true,
      );
      await setWindow(plain, 1280, 800, 15);
      const untouched = await windowTheme(plain);
      await plain.close();

      const page = dialog();
      await setWindow(page, 1280, 800, 15);
      await openSection(page, "themes");
      await expect(picture(page, "light")).toBeVisible();
      expect(await windowTheme(page)).toEqual(untouched);
      await picture(page, "light").click();
      await expect(list(page)).toBeVisible();
      expect(await windowTheme(page)).toEqual(untouched);
      await page.keyboard.press("Escape");
    });
  });

  test("on a phone they stack and a long name stays whole", async ({
    browser,
  }) => {
    const page = await browser.newPage({
      baseURL: test.info().project.use.baseURL,
      reducedMotion: "reduce",
    });
    await page.goto(
      `${fixture("settings-modal-only")}?phone=1&path=/settings/appearance&theme=dark`,
    );
    await page.waitForFunction(
      () => window.__settingsModalOnly?.ready === true,
    );
    await setWindow(page, 393, 852, 15);
    await expectStacked(page);
    for (const mode of MODES) {
      await expect(select(page, mode)).toHaveText("Traycer Green");
      expect(
        await select(page, mode)
          .getByText("Traycer Green", { exact: true })
          .evaluate((name) => name.scrollWidth - name.clientWidth),
        mode,
      ).toBeLessThanOrEqual(0);
      await picture(page, mode).click();
      await expectListBelow(page, mode);
      await page.keyboard.press("Escape");
      await expect(select(page, mode)).toBeFocused();
    }
    await expectNamesWhole(page);
    await page.close();
  });
});

/** An element's width, and the room its settings row has for it. */
function widthInRow(
  node: Locator,
): Promise<{ readonly width: number; readonly room: number }> {
  return node.evaluate((element) => {
    const row = element.closest("[data-settings-row]");
    if (row === null) throw new Error("the element is in no settings row");
    const { paddingLeft, paddingRight } = getComputedStyle(row);
    return {
      width: element.getBoundingClientRect().width,
      room:
        row.clientWidth -
        Number.parseFloat(paddingLeft) -
        Number.parseFloat(paddingRight),
    };
  });
}

test.describe("a settings row's control", () => {
  const dialog = sharedPage("kind=settings&section=appearance", 1500);
  let phonePage: Page | null = null;

  test.beforeAll(async ({ browser }) => {
    phonePage = await browser.newPage({
      baseURL: test.info().project.use.baseURL,
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
    });
    for (const page of [dialog(), phonePage]) {
      await page.route("**/start-page/wallpapers/v1.json", (route) =>
        route.fulfill({
          json: {
            version: 1,
            wallpapers: Array.from({ length: 8 }, (_, index) => ({
              id: `paper-${String(index)}`,
              title: `Paper ${String(index)}`,
              full: { path: "full.webp", sha256: "0".repeat(64), bytes: 1 },
              thumb: { path: "thumb.webp" },
            })),
          },
        }),
      );
    }
    await phonePage.goto(
      `${fixture("settings-modal-only")}?phone=1&path=/settings/appearance`,
    );
    await phonePage.waitForFunction(
      () => window.__settingsModalOnly?.ready === true,
    );
    await keepState(phonePage);
  });
  test.afterEach(async () => {
    if (phonePage !== null) await resetPage(phonePage);
  });
  test.afterAll(async () => {
    await phonePage?.close();
  });

  /** The dialog at its three sizes, then the phone's page, at `section`. */
  async function atEachSize(
    section: SectionId,
    check: (page: Page, width: number) => Promise<void>,
  ): Promise<void> {
    if (phonePage === null) throw new Error("the phone page did not open");
    for (const { page, width, height } of [
      { page: dialog(), width: 1500, height: 1080 },
      { page: dialog(), width: 1200, height: 864 },
      { page: dialog(), width: 900, height: 800 },
      { page: phonePage, width: 390, height: 844 },
    ]) {
      await setWindow(page, width, height, 15);
      await openSection(page, section);
      await check(page, width);
      expect(await misfits(page), `${String(width)}px wide`).toEqual([]);
    }
  }

  test("a panel, a divider, a stack and a plain row share one name column and one right edge", async () => {
    await openSection(dialog(), "sidebar");
    await dialog().getByRole("button", { name: "Add divider" }).click();
    await atEachSize("sidebar", async (page, width) => {
      const rows = page.locator(
        '[data-layout-area-form="sidebar"] :is([data-layout-form-row], [data-row-line])',
      );
      const drawn = await rows.evaluateAll((nodes) =>
        nodes.map((row) => {
          const words = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          const name = document.createRange();
          name.selectNodeContents(words.nextNode() ?? row);
          const controls = Array.from(row.querySelectorAll("fieldset"));
          return {
            name: name.toString(),
            start: Math.round(name.getBoundingClientRect().left),
            end: Math.round(
              Math.max(
                ...controls.map((box) => box.getBoundingClientRect().right),
              ),
            ),
          };
        }),
      );
      const names = drawn.map(({ name }) => name);
      expect(names).toEqual(
        expect.arrayContaining(
          // A phone lists the panels alone.
          width === 390
            ? ["Side", "Pull Requests"]
            : ["Side", "Pull Requests", "Divider", "Stack"],
        ),
      );
      const place = `${String(width)}px wide: ${JSON.stringify(drawn)}`;
      expect(new Set(drawn.map(({ start }) => start)).size, place).toBe(1);
      expect(new Set(drawn.map(({ end }) => end)).size, place).toBe(1);
    });
  });

  test("a font's picker and size share the name's line, or stand under it", async () => {
    await atEachSize("typography", async (page, width) => {
      for (const font of ["Interface font", "Code font", "Prompt font"]) {
        const row = page.locator("[data-settings-row]", {
          has: page.getByRole("button", { name: font, exact: true }),
        });
        const words = await boxOf(row.locator("> :first-child"));
        const name = await boxOf(row.getByText(font, { exact: true }));
        for (const control of [
          await boxOf(row.getByRole("button", { name: font, exact: true })),
          await boxOf(row.getByRole("spinbutton")),
        ]) {
          const place = `${font}, ${String(width)}px wide`;
          if (width === 1500) {
            expect(control.y, place).toBeLessThan(name.y + name.height);
          } else {
            expect(control.y, place).toBeGreaterThanOrEqual(
              words.y + words.height,
            );
          }
        }
      }
    });
  });

  test("the applied preset's name is whole, and its check is off a desktop's picture", async () => {
    const check = async (page: Page, width: number): Promise<void> => {
      for (const [id, label] of [
        ["default", "Default"],
        ["compact", "Compact"],
        ["detailed", "Detailed"],
      ] as const) {
        await page.evaluate(`(async () => {
          const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
          useLayoutStore.getState().applyPreset("${id}");
        })()`);
        const card = page
          .getByRole("button", { name: `Apply ${label}`, exact: true })
          .locator("xpath=..");
        const place = `${label}, ${String(width)}px wide`;
        const mark = await boxOf(card.getByTestId("preset-applied-check"));
        const picture = await boxOf(card.getByTestId("app-miniature"));
        expect
          .soft(mark.y >= picture.y + picture.height, `check, ${place}`)
          .toBe(width >= 768);
        const name = await card
          .getByText(label, { exact: true })
          .evaluate((node) => ({
            needs: node.scrollWidth,
            has: node.clientWidth,
          }));
        expect
          .soft(name.has, `name, ${place}`)
          .toBeGreaterThanOrEqual(name.needs);
      }
    };
    await atEachSize("presets", check);
    if (phonePage === null) throw new Error("the phone page did not open");
    // The narrowest three cards in a row, then one card to a row.
    for (const width of [360, 320]) {
      await setWindow(phonePage, width, 700, 15);
      await check(phonePage, width);
    }
  });

  for (const { name, section, item, columns } of [
    {
      name: "the wallpapers",
      section: "startPage" as const,
      item: "Paper 0",
      columns: new Map([
        [1500, 3],
        [1200, 3],
        [900, 3],
        [390, 2],
      ]),
    },
    {
      name: "the icon colors",
      section: "iconColors" as const,
      item: "Agent icon color",
      columns: new Map([
        [1500, 3],
        [1200, 2],
        [900, 2],
        [390, 2],
      ]),
    },
  ]) {
    test(`${name} fill their row, in the columns it has room for`, async () => {
      await atEachSize(section, async (page, width) => {
        const grid = page
          .locator("[data-settings-row] .grid")
          .filter({ has: page.getByLabel(item, { exact: true }) });
        await expect(grid).toBeVisible();
        const { width: filled, room } = await widthInRow(grid);
        const place = `${String(width)}px wide`;
        expect(Math.abs(filled - room), place).toBeLessThanOrEqual(1);
        const tracks = await grid.evaluate(
          (node) =>
            getComputedStyle(node).gridTemplateColumns.split(" ").length,
        );
        expect(tracks, place).toBe(columns.get(width));
      });
    });
  }

  test("the arrow follows the last word of a name that wraps", async () => {
    const page = dialog();
    await setWindow(page, 1024, 768, 15);
    await openSection(page, "motion");
    const label = "Show a hand cursor over clickable controls";
    const row = page.locator("[data-settings-row]", {
      has: page.getByRole("switch", { name: label }),
    });
    const shipped = await boxOf(row);
    await row.getByRole("switch").click();
    const arrow = row.getByRole("button", { name: `Revert ${label}` });
    const button = await boxOf(arrow);
    const changed = await boxOf(row);
    const words = await row
      .getByText(label, { exact: true })
      .evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node.firstChild ?? node);
        const lines = Array.from(range.getClientRects());
        const last = lines[lines.length - 1];
        return {
          lines: lines.length,
          end: last.right,
          middle: (last.top + last.bottom) / 2,
        };
      });

    expect(words.lines).toBe(2);
    expect(button.x - words.end).toBeCloseTo(0.25 * 15, 0);
    expect(
      Math.abs(button.y + button.height / 2 - words.middle),
    ).toBeLessThanOrEqual(1);
    expect([button.width, button.height]).toEqual([22.5, 22.5]);
    // The one line the arrow needs, and nothing more.
    expect(changed.height - shipped.height).toBeLessThanOrEqual(22.5);
  });

  test("a control keeps the limit it sets, and one without a limit stops at the row", async () => {
    await atEachSize("workerOffice", async (page) => {
      const picker = page.getByRole("combobox", {
        name: "Office default view",
      });
      expect((await boxOf(picker)).width).toBeCloseTo(8 * 15, 0);
      await picker.evaluate((node) => {
        const wide = document.createElement("div");
        wide.dataset.testid = "wide-control";
        wide.style.cssText = "flex: none; width: 200vw; height: 1px";
        node.before(wide);
      });
      const wide = page.getByTestId("wide-control");
      const { width, room } = await widthInRow(wide);
      await wide.evaluate((node) => {
        node.remove();
      });
      expect(width).toBeLessThanOrEqual(room + 1);
      expect(width).toBeGreaterThan(8 * 15);
    });
  });

  test("the picked segment stands off its card in a dark and a light theme", async () => {
    const page = dialog();
    await setWindow(page, 1500, 1080, 15);
    await page.evaluate(`(async () => {
      const { useThemeLibraryStore } = await import("/src/stores/settings/theme-library-store.ts");
      useThemeLibraryStore.setState({ selected: { light: "github", dark: "github" } });
    })()`);
    for (const mode of ["dark", "light"] as const) {
      await setMode(page, mode);
      for (const [section, name] of [
        ["diffViewer", "Diff layout"],
        ["terminal", "Terminal cursor style"],
      ] as const) {
        await openSection(page, section);
        const control = page.getByLabel(name, { exact: true });
        const picked = control.locator('[aria-pressed="true"]');
        await settled(picked);
        const [segment, card] = await Promise.all([
          paintOf(picked),
          paintOf(page.locator("[data-settings-row]", { has: control })),
        ]);
        expect
          .soft(contrastRatio(segment.fill, card.fill), `${name}, ${mode}`)
          .toBeGreaterThanOrEqual(1.1);
      }
    }
  });
});

test.describe("landing, focus and fit", () => {
  const dialog = sharedPage("kind=settings&section=appearance", 1280);

  test.afterEach(async () => {
    await setMode(dialog(), "dark");
    await dialog().evaluate(`(async () => {
      document.getElementById("scrollbar-gap")?.remove();
      const { useSettingsStore } = await import("/src/stores/settings/settings-store.ts");
      useSettingsStore.getState().setTerminalFontFamily(null);
    })()`);
  });

  test("every row of Usage and resources but the last has a line under it", async () => {
    const page = dialog();
    await setWindow(page, 1280, 800, 15);
    await openSection(page, "statusBar");
    const rows = await page
      .locator('[data-layout-area-form="statusBar"] [data-layout-form-row]')
      .evaluateAll((nodes) =>
        nodes.map((row) => {
          const foot = row.getBoundingClientRect().bottom;
          let ruled = false;
          // The line is the row's own, or that of a group ending where it does.
          for (
            let box: Element | null = row;
            box !== null &&
            Math.abs(box.getBoundingClientRect().bottom - foot) <= 1;
            box = box.parentElement
          ) {
            ruled ||= parseFloat(getComputedStyle(box).borderBottomWidth) > 0;
          }
          return { name: row.textContent.trim().slice(0, 24), ruled };
        }),
      );
    expect(rows.map(({ name }) => name).join()).toContain("Density");
    expect(rows.slice(0, -1).filter(({ ruled }) => !ruled)).toEqual([]);
  });

  test("Enter on the terminal font link focuses its picker", async () => {
    const page = dialog();
    await setWindow(page, 1280, 800, 15);
    await openSection(page, "typography");
    await page.evaluate(`(async () => {
      const { useSettingsStore } = await import("/src/stores/settings/settings-store.ts");
      useSettingsStore.getState().setTerminalFontFamily("Iosevka");
    })()`);
    const link = page.getByRole("button", {
      name: "Terminal font is in Start page & tools",
    });
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Terminal font", exact: true }),
    ).toBeFocused();
  });

  test("Tab from Look reaches Theme", async () => {
    const page = dialog();
    await setWindow(page, 1280, 800, 15);
    await openSection(page, "themes");
    await page
      .getByRole("tablist", { name: "Appearance" })
      .getByRole("tab", { name: "Look", exact: true })
      .focus();
    await page.keyboard.press("Tab");
    await expect(
      page
        .getByRole("tablist", { name: "Look sections" })
        .getByRole("tab", { name: "Theme", exact: true }),
    ).toBeFocused();
  });

  test("Tab passes the option groups of rows that are off", async () => {
    const page = dialog();
    await setWindow(page, 1280, 800, 15);
    await page.evaluate(`(async () => {
      const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
      useLayoutStore.getState().setRegionValues("usageLimits", { shown: "hidden" });
    })()`);
    for (const { section, off, on } of [
      // The shipped tabs stand at a side, where Tab overflow does nothing.
      { section: "topBar", off: ["Tab overflow"], on: "Tab placement" },
      // Voice input ships off.
      {
        section: "composer",
        off: ["Microphone display"],
        on: "Attach display",
      },
      // Everything under a hidden reading waits for its Show switch.
      {
        section: "statusBar",
        off: ["Usage limits location", "Reading style"],
        on: "Resource monitor location",
      },
    ] as const) {
      await openSection(page, section);
      const form = page.locator(`[data-layout-area-form="${section}"]`);
      for (const name of off) {
        await expect(
          form.getByRole("radiogroup", { name, exact: true }),
        ).toBeAttached();
      }
      const stops: string[] = [];
      await form.locator("xpath=ancestor::*[@role='tabpanel'][1]").focus();
      await page.keyboard.press("Tab");
      for (;;) {
        const stop = await form.evaluate((node) => {
          const active = document.activeElement;
          if (!node.contains(active)) return null;
          const group = active?.closest('[role="radiogroup"]');
          return group?.getAttribute("aria-label") ?? "";
        });
        if (stop === null) break;
        stops.push(stop);
        await page.keyboard.press("Tab");
      }
      expect.soft(stops, section).toContain(on);
      for (const name of off) expect.soft(stops, section).not.toContain(name);
    }
  });

  test("a see-through light picture matches in either window", async () => {
    const page = dialog();
    await setWindow(page, 1280, 800, 15);
    await openSection(page, "themes");
    await page.evaluate(`(async () => {
      const { useThemeLibraryStore } = await import("/src/stores/settings/theme-library-store.ts");
      useThemeLibraryStore.setState({
        themes: [{
          version: 1,
          id: "see-through",
          name: "See through",
          appearance: "light",
          base: "neutral",
          colors: { background: "#f0f2f6", canvas: "#f0f2f600" },
          syntax: null,
        }],
        selected: { light: "see-through", dark: null },
      });
    })()`);
    await expect(
      page.getByRole("button", { name: "Light theme", exact: true }),
    ).toHaveText("See through");
    const scope = page.locator('[data-theme-scope="light"]');
    await scope.scrollIntoViewIfNeeded();
    // Bare ground: no words, icon or motion stands on these.
    const spots = await scope.evaluate((picture) =>
      [
        { part: ".bg-canvas", across: 0.25, down: 0.07 },
        { part: ".bg-\\(--sidebar\\)", across: 0.5, down: 0.7 },
        { part: '[data-testid="app-miniature"]', across: 0.09, down: 0.7 },
      ].map(({ part, across, down }) => {
        const box = picture.querySelector(part)?.getBoundingClientRect();
        if (box === undefined) throw new Error(`the picture draws no ${part}`);
        return {
          x: box.left + box.width * across,
          y: box.top + box.height * down,
        };
      }),
    );
    await page.evaluate(PAGE_TOOLS);
    // The theme's own background, which leaves no page colour to see.
    const background: Rgb = [0xf0, 0xf2, 0xf6];
    for (const mode of ["dark", "light"] as const) {
      await setMode(page, mode);
      await nextFrames(page, 2);
      const grounds: Rgb[] = [];
      for (const { x, y } of spots) {
        grounds.push(await samplePixelAt(page, x, y));
      }
      expect
        .soft(grounds, `in a ${mode} window`)
        .toEqual([background, background, background]);
    }
  });

  test("Traycer Green fits under both pictures", async () => {
    const page = dialog();
    await openSection(page, "themes");
    // The room a scroll bar that always shows would take: headless Chrome
    // draws none. It is the rows that lose it, and not the section, whose own
    // width decides whether the pictures stand side by side.
    await page.evaluate(() => {
      const tag = document.createElement("style");
      tag.id = "scrollbar-gap";
      tag.textContent = "[data-settings-area-body] > *{margin-inline-end:10px}";
      document.head.append(tag);
    });
    // 1184 is the narrowest window that has them side by side.
    for (const [width, height] of [
      [1280, 800],
      [1200, 864],
      [1184, 864],
    ] as const) {
      await setWindow(page, width, height, 15);
      const names = page.getByText("Traycer Green", { exact: true });
      await expect(names).toHaveCount(2);
      const [light, dark] = await Promise.all([
        boxOf(names.first()),
        boxOf(names.last()),
      ]);
      expect(dark.y, `${String(width)}px wide`).toBeCloseTo(light.y, 0);
      expect(
        await names.evaluateAll((nodes) =>
          nodes.every((node) => node.scrollWidth <= node.clientWidth),
        ),
        `${String(width)}px wide`,
      ).toBe(true);
    }
  });

  test("Composer scrolls in its own body", async () => {
    const page = dialog();
    await openSection(page, "composer");
    for (const [width, height] of [
      [1500, 1080],
      [1200, 864],
    ] as const) {
      await setWindow(page, width, height, 15);
      const body = page.locator(
        '[role="tabpanel"][aria-label="Composer"] [data-settings-area-body]',
      );
      await expect(body).toBeVisible();
      expect(
        await body.evaluate((node) => {
          const pane = node.closest("[data-settings-panel-pane]");
          if (pane === null) throw new Error("no settings pane");
          return {
            body: node.scrollHeight > node.clientHeight,
            pane: pane.scrollHeight === pane.clientHeight,
          };
        }),
      ).toEqual({ body: true, pane: true });
    }
  });
});

test.describe("the Layout tab's names and the page's tabs", () => {
  test("the arrow follows the last word of a Layout name that wraps", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("settings-modal-only")}?phone=1&path=/settings/appearance`,
    );
    await page.waitForFunction(
      () => window.__settingsModalOnly?.ready === true,
    );
    await setWindow(page, 320, 700, 20);
    await page.evaluate(`(async () => {
      const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
      const { arrangement, setArrangement, setRegionValues } = useLayoutStore.getState();
      setArrangement({ ...arrangement, sidebarSide: "left", sidebarStartCollapsed: true });
      setRegionValues("resourceMonitor", { shown: "hidden" });
    })()`);

    for (const { section, name, button, lines } of [
      {
        section: "sidebar",
        name: "Side",
        button: "Reset sidebar side to default",
        lines: 1,
      },
      {
        section: "sidebar",
        name: "Collapsed in new tasks",
        button: "Reset sidebar collapsed in new tasks to default: Off",
        lines: 2,
      },
      {
        section: "statusBar",
        name: "Resource monitor",
        button: "Revert Resource monitor",
        lines: 2,
      },
    ] as const) {
      await openSection(page, section);
      const arrow = await boxOf(page.getByRole("button", { name: button }));
      const words = await page
        .getByText(name, { exact: true })
        .evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const rects = Array.from(range.getClientRects());
          const last = rects[rects.length - 1];
          return {
            lines: rects.length,
            end: last.right,
            middle: (last.top + last.bottom) / 2,
          };
        });
      expect(words.lines, name).toBe(lines);
      expect(arrow.x - words.end, name).toBeGreaterThan(0);
      expect(arrow.x - words.end, name).toBeLessThanOrEqual(0.5 * 20);
      expect(
        Math.abs(arrow.y + arrow.height / 2 - words.middle),
        name,
      ).toBeLessThanOrEqual(1);
    }
  });

  test("a finger has 44px of each of the page's tabs", async ({ browser }) => {
    const phone = await browser.newPage({
      baseURL: test.info().project.use.baseURL,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    await phone.goto(
      `${fixture("settings-modal-only")}?phone=1&path=/settings/appearance`,
    );
    await phone.waitForFunction(
      () => window.__settingsModalOnly?.ready === true,
    );
    const tabs = phone
      .getByRole("tablist", { name: "Appearance" })
      .getByRole("tab");
    await expect(tabs).toHaveCount(3);
    const heights = await tabs.evaluateAll((nodes) =>
      nodes.map((tab) => {
        const box = tab.getBoundingClientRect();
        const x = (box.left + box.right) / 2;
        const from = Math.floor(box.top) - 50;
        return Array.from({ length: 150 }, (_, step) => from + step).filter(
          (y) =>
            document.elementFromPoint(x, y)?.closest('[role="tab"]') === tab,
        ).length;
      }),
    );
    await phone.close();
    for (const height of heights) expect(height).toBeGreaterThanOrEqual(44);
  });
});
