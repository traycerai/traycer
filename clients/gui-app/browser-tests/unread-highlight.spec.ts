import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// "Highlight unread messages" as the browser draws it: the weight of each name
// in the task list, the Bots panel and the canvas tabs, and a tab's width.
//
// Drives `src/__tests__/browser/unread-highlight.html`.

declare global {
  interface Window {
    __unreadHighlight?: {
      readonly set: (value: "all" | "worth-reading") => void;
    };
  }
}

type Theme = "light" | "dark";
type Highlight = "all" | "worth-reading";

/** Where to write pictures of the page and of the setting; unset, none are. */
const SHOTS_DIR = process.env.UNREAD_HIGHLIGHT_SHOTS_DIR;

test.use({ viewport: { width: 1200, height: 700 }, deviceScaleFactor: 2 });

async function save(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await page.mouse.move(1199, 699);
  await nextFrames(page, 3);
  await page.screenshot({
    path: path.join(SHOTS_DIR, name),
    animations: "disabled",
  });
}

async function visit(
  page: Page,
  theme: Theme,
  highlight: Highlight,
): Promise<void> {
  const query = new URLSearchParams({ theme, highlight });
  await page.goto(`${fixture("unread-highlight")}?${query}`);
  await expect(page.getByTestId("tab-strip").getByRole("tab")).toHaveCount(3);
  await expect(page.getByTestId("task-list")).toContainText("Billing export");
  await expect(page.getByTestId("bots-panel")).toContainText("Triage helper");
  await nextFrames(page, 3);
}

function weightOf(name: Locator): Promise<string> {
  return name.evaluate((element) => getComputedStyle(element).fontWeight);
}

function taskName(page: Page, name: string): Locator {
  return page.getByTestId("task-list").getByText(name, { exact: true });
}

/** A bot's name in the Bots panel, its row's button; unread, it says so too. */
function botName(page: Page, name: string): Locator {
  return page
    .getByTestId("bots-panel")
    .getByRole("button", { name: new RegExp(`^${name}( ?, unread)?$`) });
}

function tab(page: Page, name: string): Locator {
  return page.getByTestId("tab-strip").getByRole("tab", { name });
}

/** The weights a tab draws its title in: the sizing copy and the one on show. */
function tabWeights(page: Page, name: string): Promise<string[]> {
  return (
    tab(page, name)
      // Each label also has a hidden copy for distinguishing long endings.
      .locator(`.truncate[data-title="${name}"]`)
      .evaluateAll((titles) =>
        titles.map((title) => getComputedStyle(title).fontWeight),
      )
  );
}

async function expectNames(
  page: Page,
  bold: {
    readonly docsTask: boolean;
    readonly docsBot: boolean;
  },
): Promise<void> {
  const weight = (on: boolean) => (on ? "700" : "400");
  await expect.poll(() => weightOf(taskName(page, "Release 4.2"))).toBe("700");
  await expect
    .poll(() => weightOf(taskName(page, "Docs refresh")))
    .toBe(weight(bold.docsTask));
  await expect
    .poll(() => weightOf(botName(page, "Release helper")))
    .toBe("700");
  await expect
    .poll(() => weightOf(botName(page, "Docs writer")))
    .toBe(weight(bold.docsBot));
  await expect
    .poll(() => tabWeights(page, "Release helper"))
    .toEqual(["700", "700"]);
  await expect
    .poll(() => tabWeights(page, "Docs writer"))
    .toEqual([weight(bold.docsBot), weight(bold.docsBot)]);
  await expect(
    page.getByTestId("task-panel-bot-row").filter({ hasText: "Docs writer" }),
  ).toContainText(bold.docsBot ? "Replied" : "Idle");
  await expect(
    page.getByTestId("task-list").locator('[data-testid$="needs-you-ping"]'),
  ).toBeVisible();
}

for (const { highlight, label, bold, file } of [
  {
    highlight: "all",
    label: "All updates makes every unread name bold",
    bold: { docsTask: true, docsBot: true },
    file: "all-updates",
  },
  {
    highlight: "worth-reading",
    label: "Important only leaves a skippable message's names unbolded",
    bold: { docsTask: false, docsBot: false },
    file: "important-only",
  },
] as const) {
  test(`${label}, and the question stays`, async ({ page }) => {
    await visit(page, "light", highlight);
    await expectNames(page, bold);
    await save(page, `${file}-light.png`);
    if (SHOTS_DIR === undefined) return;
    await visit(page, "dark", highlight);
    await expectNames(page, bold);
    await save(page, `${file}-dark.png`);
  });
}

test("a tab keeps its width, and the next its place, when its name turns bold", async ({
  page,
}) => {
  await visit(page, "light", "worth-reading");
  await expect
    .poll(() => tabWeights(page, "Docs writer"))
    .toEqual(["400", "400"]);
  const width = (await boxOf(tab(page, "Docs writer"))).width;
  const nextAt = (await boxOf(tab(page, "Triage helper"))).x;

  await page.evaluate(() => window.__unreadHighlight?.set("all"));
  await expect
    .poll(() => tabWeights(page, "Docs writer"))
    .toEqual(["700", "700"]);
  await nextFrames(page, 3);

  expect((await boxOf(tab(page, "Docs writer"))).width).toBe(width);
  expect((await boxOf(tab(page, "Triage helper"))).x).toBe(nextAt);
});

test("the Agent group of the layout settings, pictured", async ({ page }) => {
  test.skip(SHOTS_DIR === undefined, "pictures only");
  // Tall enough for the whole list of layout sections.
  await page.setViewportSize({ width: 1200, height: 960 });
  for (const theme of ["light", "dark"] as const) {
    const query = new URLSearchParams({ section: "appearance", theme });
    await page.goto(`${fixture("settings-modal-only")}?${query}`);
    await page
      .getByRole("tablist", { name: "Appearance" })
      .getByRole("tab", { name: "Layout", exact: true })
      .click();
    await page
      .getByRole("tablist", { name: "Layout sections" })
      .getByRole("tab", { name: "Agent" })
      .click();
    await expect(
      page.getByRole("radio", { name: "Important only" }),
    ).toBeVisible();
    await save(page, `setting-${theme}.png`);
  }
});
