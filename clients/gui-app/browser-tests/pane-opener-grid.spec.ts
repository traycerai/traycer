import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

/**
 * The pane opener's categorized grid, laid out and driven by real Chrome.
 *
 * Keyboard and focus contract held by this file (the jsdom twin is
 * `pane-opener.test.tsx`):
 * - An active pane focuses its search input on a fine pointer.
 * - Back: Enter and Escape on the focused Back button return to the root, never
 *   reach the list's selected row, and hand focus to the search input.
 * - Clicking a category keeps the search input focused on a fine pointer, so
 *   typing filters at once.
 * - Root arrows: Right/Left walk reading order and wrap; Up/Down stay in the
 *   column across headings and wrap, skipping a missing cell.
 * - One column (narrower than 20⅓rem): Up/Down move linearly.
 * - `aria-activedescendant` names the DOM id of the selected option, on the
 *   root, in ranked results and after clearing a search.
 * - A split that mounts late and inactive never takes focus from the pane being
 *   typed in.
 * - A selected cell stays scrolled into view when a resize changes the column
 *   count.
 * - The global palette is untouched.
 * - The first filter on Bots, Threads and Workers (a paste into an empty
 *   search, including an archived match) selects the first visible enabled
 *   match, names it as the active descendant, and Enter opens it.
 * - Legacy combined queries ("agents release", "agent changelog") reach the
 *   moved Bots and Threads rows.
 * - A chat row on another computer keeps its title readable in a 280px pane,
 *   whatever the computer's name, and its full name stays in the accessible
 *   name.
 *
 * Set PANE_OPENER_SHOTS_DIR to also write review screenshots of the root,
 * Bots, Threads and Workers in both themes at 900, 320 and 390 wide, and of
 * the root at 280.
 */

const LONG_HOST_LABEL = "Very Long Engineering Workstation Name Production";

interface ProbeTile {
  readonly type: string;
  readonly id: string;
  readonly name: string;
}

declare global {
  interface Window {
    __paneOpenerGridProbe?: {
      readonly ready: true;
      readonly epicId: string;
      readonly paneId: string;
      readonly tiles: () => ReadonlyArray<ProbeTile>;
      readonly modalRequest: () => {
        readonly epicId: string;
        readonly paneId: string | null;
        readonly parentId: string | null;
        readonly hostId: string | null;
      } | null;
      readonly reset: () => void;
      readonly mountSecondInactivePane: () => void;
      readonly resolvePublicationRedirect: () => void;
      readonly addLocalThreads: (
        botId: string,
        count: number,
        titlePrefix: string,
      ) => void;
      readonly renameBot: (botId: string, title: string) => void;
    };
  }
}

type Chrome = "split" | "phone" | "lone";

function openerUrl(chrome: Chrome, theme: "dark" | "light"): string {
  return `${fixture("pane-opener-grid")}?chrome=${chrome}&theme=${theme}`;
}

function option(page: Page, name: string | RegExp): Locator {
  return page.getByTestId("pane-opener").getByRole("option", { name });
}

function searchField(page: Page): Locator {
  return page
    .getByTestId("pane-opener")
    .first()
    .getByRole("combobox", { name: "Open into pane" });
}

/** The page the opener is on, named once at the top of its list. */
function pageHeading(page: Page, name: string): Locator {
  return page.getByTestId("pane-opener").getByText(name, { exact: true });
}

async function openPage(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(option(page, "Bots")).toBeVisible();
}

async function rect(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("element has no layout box");
  return box;
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    const column = document.querySelector("[data-pane-opener-column]");
    return {
      page: document.documentElement.scrollWidth - window.innerWidth,
      column: column === null ? 0 : column.scrollWidth - column.clientWidth,
    };
  });
  expect(overflow.page).toBeLessThanOrEqual(0);
  expect(overflow.column).toBeLessThanOrEqual(0);
}

async function selectedValue(page: Page): Promise<string | null> {
  return page
    .getByTestId("pane-opener")
    .first()
    .locator('[role="option"][data-selected="true"]')
    .getAttribute("data-value");
}

async function expectSelected(page: Page, name: string): Promise<void> {
  await expect(
    option(page, name).and(page.locator('[data-selected="true"]')),
  ).toBeVisible();
}

/** The input's active descendant is exactly the selected option's DOM id. */
async function expectDescendantIsSelectedOption(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      const selected = await page
        .getByTestId("pane-opener")
        .first()
        .locator('[role="option"][aria-selected="true"]')
        .first()
        .getAttribute("id");
      const descendant = await searchField(page).getAttribute(
        "aria-activedescendant",
      );
      return (
        selected !== null && selected.length > 0 && selected === descendant
      );
    })
    .toBe(true);
}

test.describe("wide pane", () => {
  test.use({ viewport: { width: 900, height: 620 } });

  test("lays Conversations out in two capped columns without overflow", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    const bots = await rect(option(page, "Bots"));
    const threads = await rect(option(page, "Threads"));
    const workers = await rect(option(page, "Workers"));
    const files = await rect(option(page, "Files"));
    expect(Math.abs(bots.y - threads.y)).toBeLessThan(2);
    expect(threads.x).toBeGreaterThan(bots.x + 2);
    expect(workers.y).toBeGreaterThan(bots.y + 2);
    expect(Math.abs(workers.x - bots.x)).toBeLessThan(2);
    expect(files.y).toBeGreaterThan(workers.y + 2);
    expect(Math.abs(files.x - bots.x)).toBeLessThan(2);

    const column = await rect(page.locator("[data-pane-opener-column]"));
    expect(column.width).toBeLessThanOrEqual(570);
    await expectNoHorizontalOverflow(page);
    await expect(
      page.locator('[data-opener-layout="grid"] [cmdk-group-heading]'),
    ).toHaveText(["Conversations", "Workspace", "Tools"]);
    await expect(option(page, "Deleted artifacts")).toBeVisible();
    await expectSelected(page, "Bots");
  });

  test("moves with the 2D arrow keys and keeps the selection across a resize", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await expect(searchField(page)).toBeFocused();

    await page.keyboard.press("ArrowRight");
    await expectSelected(page, "Threads");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Worker office");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Diff");
    await page.keyboard.press("ArrowLeft");
    await expectSelected(page, "Files");
    await page.keyboard.press("ArrowUp");
    await expectSelected(page, "Workers");

    const before = await selectedValue(page);
    await page.setViewportSize({ width: 280, height: 620 });
    const threads = await rect(option(page, "Threads"));
    const bots = await rect(option(page, "Bots"));
    expect(threads.y).toBeGreaterThan(bots.y + 2);
    expect(await selectedValue(page)).toBe(before);
    await page.setViewportSize({ width: 900, height: 620 });
    await nextFrames(page, 2);
    expect(await selectedValue(page)).toBe(before);
  });

  test("a hidden recovery cell leaves the right column to skip it", async ({
    page,
  }) => {
    await page.goto(`${fixture("pane-opener-grid")}?recovery=0`);
    await expect(option(page, "Bots")).toBeVisible();
    await expect(option(page, "Deleted artifacts")).toHaveCount(0);

    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Diff");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Browser");
  });

  test("keeps the selected cell inside the list when a resize drops to one column", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.keyboard.press("End");
    await expectSelected(page, "Mobile simulators");
    const before = await selectedValue(page);

    await page.setViewportSize({ width: 280, height: 620 });
    await nextFrames(page, 3);

    expect(await selectedValue(page)).toBe(before);
    const cell = await rect(option(page, "Mobile simulators"));
    const list = await rect(page.locator("[data-pane-opener-list]"));
    expect(cell.y).toBeGreaterThanOrEqual(list.y - 1);
    expect(cell.y + cell.height).toBeLessThanOrEqual(list.y + list.height + 1);
  });

  test("Enter on the focused Back button returns to the root and does not start a new bot", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    await page.keyboard.press("Enter");
    const back = page.getByRole("button", { name: "Back" });
    await expect(back).toBeVisible();
    await expect(
      option(page, "New bot").and(page.locator('[data-selected="true"]')),
    ).toBeVisible();
    await back.focus();
    await page.keyboard.press("Enter");

    await expect(back).toHaveCount(0);
    await expect(searchField(page)).toHaveAttribute(
      "placeholder",
      "Open into pane…",
    );
    await expect(searchField(page)).toBeFocused();
    expect(
      await page.evaluate(() => window.__paneOpenerGridProbe?.modalRequest()),
    ).toBeNull();
  });

  test("Escape on the focused Back button returns focus to the search input", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await option(page, "Bots").click();
    const back = page.getByRole("button", { name: "Back" });
    await back.focus();

    await page.keyboard.press("Escape");

    await expect(back).toHaveCount(0);
    await expect(searchField(page)).toBeFocused();
  });

  test("clicking a category leaves the search input focused so typing filters at once", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    await option(page, "Bots").click();
    await expect(pageHeading(page, "Bots")).toBeVisible();
    await expect(searchField(page)).toBeFocused();
    await page.keyboard.type("docs");

    await expect(option(page, /^Docs writer/)).toBeVisible();
    await expect(option(page, /^Release helper/)).toHaveCount(0);
  });

  test("keeps aria-activedescendant on the selected option on the root, in results and after clearing", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await expectDescendantIsSelectedOption(page);

    await page.keyboard.type("term");
    await expect(
      page
        .getByTestId("pane-opener")
        .getByRole("option", { name: "Terminals", exact: true }),
    ).toBeVisible();
    await expectDescendantIsSelectedOption(page);

    await searchField(page).fill("");
    await expect(page.locator('[data-opener-layout="grid"]')).toBeVisible();
    await expectDescendantIsSelectedOption(page);
  });

  test("a second pane that mounts inactive never takes focus from the first", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.keyboard.type("fil");
    await expect(searchField(page)).toBeFocused();

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.mountSecondInactivePane(),
    );
    await expect(page.getByTestId("pane-opener")).toHaveCount(2);
    await nextFrames(page, 3);

    await expect(searchField(page)).toBeFocused();
    await page.keyboard.type("e");
    await expect(searchField(page)).toHaveValue("file");
  });

  test("New bot raises the new-conversation request for this pane", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    await option(page, "Bots").click();
    await expect(option(page, "New bot")).toBeVisible();
    await option(page, "New bot").click();

    expect(
      await page.evaluate(() => window.__paneOpenerGridProbe?.modalRequest()),
    ).toEqual({
      epicId: "pane-opener-grid-epic",
      paneId: "pane-opener-grid-group",
      parentId: null,
      hostId: null,
    });
  });

  for (const [pageName, row, tile] of [
    ["Bots", "Release helper", "bot-release"],
    ["Threads", /^Changelog notes/, "thread-notes"],
    ["Workers", "Idle worker", "worker-idle"],
  ] as const) {
    test(`choosing a row on ${pageName} opens that chat into the pane`, async ({
      page,
    }) => {
      await openPage(page, openerUrl("lone", "dark"));

      await option(page, pageName).click();
      await option(page, row).click();

      await expect
        .poll(() =>
          page.evaluate(
            () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
          ),
        )
        .toEqual([tile]);
    });
  }

  test("choosing Worker office opens the Worker office tile", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    await option(page, "Worker office").click();

    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.name) ?? [],
        ),
      )
      .toEqual(["Worker office"]);
  });

  // An archived match is the sole row, so nothing but the first-filter
  // selection can make Enter open it.
  for (const [pageName, query, row, tile] of [
    ["Bots", "retired", /^Retired helper/, "bot-retired"],
    ["Threads", "closed", /^Closed thread/, "thread-closed"],
    ["Workers", "finished", /^Finished worker/, "worker-done"],
  ] as const) {
    test(`the first filter on ${pageName} selects the pasted match and Enter opens it`, async ({
      page,
    }) => {
      await openPage(page, openerUrl("lone", "dark"));
      if (pageName === "Bots") await page.keyboard.press("Enter");
      else await option(page, pageName).click();
      await expect(pageHeading(page, pageName)).toBeVisible();

      await searchField(page).fill(query);

      await expect(option(page, row)).toBeVisible();
      await expect(
        option(page, row).and(page.locator('[aria-selected="true"]')),
      ).toBeVisible();
      await expectDescendantIsSelectedOption(page);
      await page.keyboard.press("Enter");
      await expect
        .poll(() =>
          page.evaluate(
            () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
          ),
        )
        .toEqual([tile]);
    });
  }

  for (const [query, row, tile] of [
    ["agents release", /^Bots → Release helper/, "bot-release"],
    ["agent changelog", /^Threads → Changelog notes/, "thread-notes"],
  ] as const) {
    test(`the old combined search "${query}" still reaches the moved row`, async ({
      page,
    }) => {
      await openPage(page, openerUrl("lone", "dark"));

      await searchField(page).fill(query);

      await expect(option(page, row)).toBeVisible();
      await expect(page.getByText(/^No .+ match/)).toHaveCount(0);
      await expect(
        page.getByTestId("pane-opener").getByText("Agents", { exact: true }),
      ).toHaveCount(0);
      await option(page, row).click();
      await expect
        .poll(() =>
          page.evaluate(
            () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
          ),
        )
        .toEqual([tile]);
    });
  }

  test("backspacing from zero hits at root re-ranks before selecting so Enter opens the top match", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    await searchField(page).fill("agents runningx");
    await expect(page.getByText(/^No .+ match/)).toBeVisible();

    await page.keyboard.press("Backspace");
    await expect(searchField(page)).toHaveValue("agents running");
    await expect(option(page, /^Workers → Running worker/)).toBeVisible();
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
        ),
      )
      .toEqual(["worker-running"]);
  });

  test("backspacing from zero hits on Threads re-ranks before selecting so Enter opens the top match", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await option(page, "Threads").click();
    await expect(pageHeading(page, "Threads")).toBeVisible();

    await searchField(page).fill("closedx");
    await expect(page.getByText(/^No .+ match/)).toBeVisible();

    await page.keyboard.press("Backspace");
    await expect(searchField(page)).toHaveValue("closed");
    await expect(option(page, /^Closed thread/)).toBeVisible();
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
        ),
      )
      .toEqual(["thread-closed"]);
  });

  test("hovering an option in an inactive split never steals focus from the active pane", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.keyboard.type("file");
    await expect(searchField(page)).toBeFocused();

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.mountSecondInactivePane(),
    );
    await expect(page.getByTestId("pane-opener")).toHaveCount(2);

    const secondPane = page.getByTestId("pane-opener").nth(1);
    const secondInput = secondPane.getByRole("combobox", {
      name: "Open into pane",
    });
    await secondPane.getByRole("option", { name: "Worker office" }).hover();
    await page.keyboard.press("s");

    await expect(searchField(page)).toBeFocused();
    await expect(searchField(page)).toHaveValue("files");
    await expect(secondInput).toHaveValue("");
  });

  test("delayed publication redirect re-indexes a thread's parent bot while filtering", async ({
    page,
  }) => {
    await openPage(page, `${openerUrl("lone", "dark")}&delayedfork=1`);
    await option(page, "Threads").click();
    await expect(pageHeading(page, "Threads")).toBeVisible();

    await searchField(page).fill("Incumbent");
    await expect(option(page, /^Incumbent/)).toBeVisible();
    await expect(option(page, /^Incumbent/)).toContainText("Release helper");

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.resolvePublicationRedirect(),
    );
    await expect(option(page, /^Incumbent/)).toContainText("Zyzzbot");

    await searchField(page).fill("Zyzzbot");
    await expect(
      option(page, /^Incumbent/).and(page.locator('[aria-selected="true"]')),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
        ),
      )
      .toEqual(["published-chat:pane-opener-grid-epic:viewer-1:post-1"]);

    await page.evaluate(() => window.__paneOpenerGridProbe?.reset());
    await expect(option(page, "Bots")).toBeVisible();
    await option(page, "Threads").click();
    await searchField(page).fill("Release helper");
    await expect(option(page, /^Incumbent/)).toHaveCount(0);
  });

  test("navigated selection survives a late publication redirect parent change", async ({
    page,
  }) => {
    await openPage(page, `${openerUrl("lone", "dark")}&delayedfork=1`);
    await option(page, "Threads").click();
    await expect(pageHeading(page, "Threads")).toBeVisible();

    await searchField(page).fill("st");
    await expect(option(page, /^Incumbent/)).toBeVisible();
    await expect(option(page, /^Incumbent/)).toContainText("Release helper");

    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(
      option(page, /^Incumbent/).and(page.locator('[aria-selected="true"]')),
    ).toBeVisible();

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.resolvePublicationRedirect(),
    );
    await expect(option(page, /^Incumbent/)).toContainText("Zyzzbot");
    await expect(
      option(page, /^Incumbent/).and(page.locator('[aria-selected="true"]')),
    ).toBeVisible();

    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
        ),
      )
      .toEqual(["published-chat:pane-opener-grid-epic:viewer-1:post-1"]);
  });

  test("parent bot rename across 500 threads keeps the selected row and scroll position", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.addLocalThreads(
        "bot-release",
        500,
        "Ticket",
      ),
    );
    await option(page, "Threads").click();
    await expect(pageHeading(page, "Threads")).toBeVisible();

    await searchField(page).fill("ticket");
    await expect(option(page, /^Ticket 000/)).toBeVisible();

    await page.keyboard.press("End");
    const selectedOption = page
      .getByTestId("pane-opener")
      .first()
      .locator('[role="option"][aria-selected="true"]');
    await expect(selectedOption).toBeVisible();
    const selectedLabel =
      (await selectedOption.getAttribute("aria-label")) ??
      (await selectedOption.textContent()) ??
      "";
    const match = /^Ticket (\d+)/.exec(selectedLabel);
    expect(match).not.toBeNull();
    const suffix = match?.[1] ?? "";
    expect(suffix).not.toBe("000");
    const expectedTitle = `Ticket ${suffix}`;
    const expectedChatId = `local-thread-bot-release-${suffix}`;

    const list = page.locator("[data-pane-opener-list]");
    await expect
      .poll(() => list.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    const scrollBefore = await list.evaluate((element) => element.scrollTop);

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.renameBot("bot-release", "Support desk"),
    );
    await expect(selectedOption).toContainText("Support desk");
    await expect(selectedOption).toContainText(expectedTitle);
    expect(await list.evaluate((element) => element.scrollTop)).toBe(
      scrollBefore,
    );

    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.id) ?? [],
        ),
      )
      .toEqual([expectedChatId]);
  });

  test("parent bot rename across 500 unfiltered threads keeps the selected row and scroll position", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.addLocalThreads(
        "bot-release",
        500,
        "Ticket",
      ),
    );
    await option(page, "Threads").click();
    await expect(pageHeading(page, "Threads")).toBeVisible();
    await expect(option(page, /^Ticket 000/)).toBeVisible();

    await page.keyboard.press("End");
    const selectedOption = page
      .getByTestId("pane-opener")
      .first()
      .locator('[role="option"][aria-selected="true"]');
    await expect(selectedOption).toBeVisible();
    const selectedLabelBefore =
      (await selectedOption.getAttribute("aria-label")) ??
      (await selectedOption.textContent()) ??
      "";
    const expectedTitle = selectedLabelBefore.split(" · ")[0] ?? "";
    expect(expectedTitle.length).toBeGreaterThan(0);

    const list = page.locator("[data-pane-opener-list]");
    await expect
      .poll(() => list.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    const scrollBefore = await list.evaluate((element) => element.scrollTop);

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.renameBot("bot-release", "Support desk"),
    );
    await expect(option(page, /^Ticket 000/)).toContainText("Support desk");

    const selectedLabelAfter =
      (await selectedOption.getAttribute("aria-label")) ??
      (await selectedOption.textContent()) ??
      "";
    expect(selectedLabelAfter.split(" · ")[0]).toBe(expectedTitle);
    expect(await list.evaluate((element) => element.scrollTop)).toBe(
      scrollBefore,
    );

    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__paneOpenerGridProbe?.tiles().map((t) => t.name) ?? [],
        ),
      )
      .toEqual([expectedTitle]);
  });

  test("live parent bot rename in an inactive split never steals focus when the row still matches", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.evaluate(() => {
      window.__paneOpenerGridProbe?.mountSecondInactivePane();
    });
    await expect(page.getByTestId("pane-opener")).toHaveCount(2);

    const firstInput = searchField(page);
    const secondPane = page.getByTestId("pane-opener").nth(1);
    const secondInput = secondPane.getByRole("combobox", {
      name: "Open into pane",
    });

    await secondPane.getByRole("option", { name: "Threads" }).click();
    await expect(
      secondPane.getByText("Threads", { exact: true }),
    ).toBeVisible();
    await secondInput.fill("thread");
    const stagingRow = secondPane.getByRole("option", {
      name: /^Staging rollout/,
    });
    await expect(stagingRow).toBeVisible();
    await expect(secondPane.getByRole("option").first()).not.toContainText(
      "Staging rollout",
    );

    await secondInput.focus();
    const optionCount = await secondPane.getByRole("option").count();
    for (let step = 0; step < optionCount; step += 1) {
      if ((await stagingRow.getAttribute("aria-selected")) === "true") break;
      await page.keyboard.press("ArrowDown");
    }
    await expect(
      stagingRow.and(page.locator('[aria-selected="true"]')),
    ).toBeVisible();

    await firstInput.focus();
    await page.keyboard.type("file");
    await expect(firstInput).toBeFocused();

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.renameBot("bot-docs", "Docs desk"),
    );
    await expect(stagingRow).toContainText("Docs desk");

    await page.keyboard.press("s");
    await expect(firstInput).toBeFocused();
    await expect(firstInput).toHaveValue("files");
    await expect(secondInput).toHaveValue("thread");
    await expect(
      stagingRow.and(page.locator('[aria-selected="true"]')),
    ).toBeVisible();
  });

  test("live parent bot rename in an inactive split moves selection to the first remaining row without stealing focus", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));
    await page.evaluate(() => {
      window.__paneOpenerGridProbe?.addLocalThreads(
        "bot-docs",
        1,
        "Release helper handoff",
      );
      window.__paneOpenerGridProbe?.mountSecondInactivePane();
    });
    await expect(page.getByTestId("pane-opener")).toHaveCount(2);

    const firstInput = searchField(page);
    const secondPane = page.getByTestId("pane-opener").nth(1);
    const secondInput = secondPane.getByRole("combobox", {
      name: "Open into pane",
    });

    await secondPane.getByRole("option", { name: "Threads" }).click();
    await expect(
      secondPane.getByText("Threads", { exact: true }),
    ).toBeVisible();
    await secondInput.fill("Release helper");
    await expect(
      secondPane.getByRole("option", { name: /^Release helper handoff/ }),
    ).toBeVisible();
    await expect(
      secondPane.getByRole("option", { name: /^Changelog notes/ }),
    ).toBeVisible();

    await secondInput.focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(
      secondPane
        .getByRole("option", { name: /^Closed thread/ })
        .and(page.locator('[aria-selected="true"]')),
    ).toBeVisible();

    await firstInput.focus();
    await page.keyboard.type("file");
    await expect(firstInput).toBeFocused();

    await page.evaluate(() =>
      window.__paneOpenerGridProbe?.renameBot("bot-release", "Support desk"),
    );
    await expect(
      secondPane.getByRole("option", { name: /^Closed thread/ }),
    ).toHaveCount(0);

    await page.keyboard.press("s");
    await expect(firstInput).toBeFocused();
    await expect(firstInput).toHaveValue("files");
    await expect(secondInput).toHaveValue("Release helper");
    await expect(
      secondPane
        .getByRole("option", { name: /^Release helper handoff/ })
        .and(page.locator('[aria-selected="true"]')),
    ).toBeVisible();
  });

  test("a whitespace-only root query keeps the full categorized grid unfiltered", async ({
    page,
  }) => {
    await openPage(page, openerUrl("lone", "dark"));

    await searchField(page).fill("        ");

    await expect(page.locator('[data-opener-layout="grid"]')).toBeVisible();
    await expect(option(page, "Files")).toBeVisible();
    await expect(option(page, /.*/)).toHaveCount(12);
  });
});

test.describe("split pane", () => {
  test("New tab opens and focuses one real pane opener on repeated presses", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1000, height: 800 });
    await openPage(page, `${openerUrl("split", "dark")}&rightSplit=1`);
    const rightPane = page.getByTestId("fixture-right-pane");
    const leftBox = await page.getByTestId("fixture-left-pane").boundingBox();
    const rightBox = await rightPane.boundingBox();
    if (leftBox === null || rightBox === null)
      throw new Error("Missing split panes");
    expect(rightBox.x).toBeGreaterThanOrEqual(leftBox.x + leftBox.width - 1);
    await option(page, "Worker office").click();
    await expect(page.getByTestId("pane-opener")).toHaveCount(0);
    const newTab = page.getByRole("button", { name: "New tab", exact: true });
    await newTab.click();
    await expect(page.getByTestId("pane-opener")).toHaveCount(1);
    await expect(searchField(page)).toBeFocused();
    const tabs = page.getByTestId("tab-strip").getByRole("tab");
    await expect(tabs).toHaveCount(2);
    await newTab.click();
    await expect(page.getByTestId("pane-opener")).toHaveCount(1);
    await expect(searchField(page)).toBeFocused();
    await expect(tabs).toHaveCount(2);
  });
  test.use({ viewport: { width: 320, height: 620 } });

  test("keeps two columns at 320px beside the tab strip", async ({ page }) => {
    await openPage(page, openerUrl("split", "dark"));

    const bots = await rect(option(page, "Bots"));
    const threads = await rect(option(page, "Threads"));
    expect(Math.abs(bots.y - threads.y)).toBeLessThan(2);
    expect(threads.x).toBeGreaterThan(bots.x + 2);
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("narrow split pane", () => {
  test.use({ viewport: { width: 280, height: 620 } });

  test("falls to one column at 280px without overflow", async ({ page }) => {
    await openPage(page, openerUrl("split", "dark"));

    const bots = await rect(option(page, "Bots"));
    const threads = await rect(option(page, "Threads"));
    expect(threads.y).toBeGreaterThan(bots.y + 2);
    expect(Math.abs(threads.x - bots.x)).toBeLessThan(2);
    await expectNoHorizontalOverflow(page);

    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Threads");
    await page.keyboard.press("ArrowDown");
    await expectSelected(page, "Workers");
  });

  test("keeps a chat's title readable beside a long computer name", async ({
    page,
  }) => {
    await page.goto(`${openerUrl("split", "dark")}&longhost=1`);
    await expect(option(page, "Bots")).toBeVisible();
    await option(page, "Bots").click();

    const row = option(page, /^Laptop bot/);
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute(
      "aria-label",
      new RegExp(LONG_HOST_LABEL),
    );
    const title = row.getByText("Laptop bot", { exact: true });
    await expect(title).toBeVisible();
    expect((await rect(title)).width).toBeGreaterThanOrEqual(40);
    await expect(row.getByText(LONG_HOST_LABEL)).toBeVisible();
    const fit = await row.evaluate((element) => ({
      scroll: element.scrollWidth,
      client: element.clientWidth,
    }));
    expect(fit.scroll).toBeLessThanOrEqual(fit.client + 1);
    await expectNoHorizontalOverflow(page);
  });

  test("keeps a deep-search chat title visible beside its breadcrumb and a long parent bot", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 220, height: 620 });
    await openPage(page, openerUrl("split", "dark"));
    await page.evaluate((longParent) => {
      window.__paneOpenerGridProbe?.renameBot("bot-release", longParent);
      window.__paneOpenerGridProbe?.addLocalThreads(
        "bot-release",
        1,
        "Very Long Thread Title For Narrow Pane",
      );
    }, LONG_HOST_LABEL);

    await searchField(page).fill("Very Long Thread Title");
    const row = option(
      page,
      /^Threads → Very Long Thread Title For Narrow Pane/,
    );
    await expect(row).toBeVisible();

    const breadcrumb = row.getByText("Threads →", { exact: true });
    const title = row.getByText("Very Long Thread Title For Narrow Pane", {
      exact: true,
    });
    const breadcrumbBox = await rect(breadcrumb);
    const titleBox = await rect(title);

    expect(titleBox.width).toBeGreaterThan(0);
    expect(titleBox.width).toBeGreaterThanOrEqual(breadcrumbBox.width - 5);
    await expectNoHorizontalOverflow(page);
  });
});

test.describe("phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("sizes the search field, rows and Back button for touch", async ({
    page,
  }) => {
    await openPage(page, openerUrl("phone", "dark"));

    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const bots = await rect(option(page, "Bots"));
    const threads = await rect(option(page, "Threads"));
    expect(Math.abs(bots.y - threads.y)).toBeLessThan(2);
    expect(threads.x).toBeGreaterThan(bots.x + 2);
    await expectNoHorizontalOverflow(page);

    const field = page.locator(
      '[data-slot="command"][data-variant="opener"] [data-slot="input-group"]',
    );
    expect((await rect(field)).height).toBe(44);
    await expect(searchField(page)).toHaveCSS("font-size", "16px");
    for (const box of await option(page, /.*/).all()) {
      expect((await rect(box)).height).toBeGreaterThanOrEqual(43.5);
    }

    await option(page, "Bots").tap();
    const back = page.getByRole("button", { name: "Back" });
    const backBox = await rect(back);
    expect(backBox.width).toBeGreaterThanOrEqual(43.5);
    expect(backBox.height).toBeGreaterThanOrEqual(43.5);
    await expect(searchField(page)).not.toBeFocused();
  });
});

const shotsDir = process.env.PANE_OPENER_SHOTS_DIR;

if (shotsDir !== undefined && shotsDir.length > 0) {
  const directory: string = shotsDir;
  // A row only the cloud list supplies, so a shot waits for that list.
  const SHOT_PAGES = [
    ["bots", /^Roadmap helper/],
    ["threads", /^Which quarter first\?/],
    ["workers", /^Teammate worker/],
  ] as const;
  const SHOT_SIZES = [
    { width: 900, height: 620, chrome: "lone" as const, touch: false },
    { width: 320, height: 620, chrome: "split" as const, touch: false },
    { width: 390, height: 844, chrome: "phone" as const, touch: true },
  ];

  async function shoot(page: Page, name: string): Promise<void> {
    await nextFrames(page, 2);
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: join(directory, `${name}.png`) });
  }

  for (const theme of ["dark", "light"] as const) {
    for (const size of SHOT_SIZES) {
      test.describe(`screenshots ${String(size.width)} ${theme}`, () => {
        test.use({
          viewport: { width: size.width, height: size.height },
          isMobile: size.touch,
          hasTouch: size.touch,
          deviceScaleFactor: 1,
        });

        test("root, bots, threads and workers", async ({ page }) => {
          await openPage(page, openerUrl(size.chrome, theme));
          const prefix = `pane-opener-${String(size.width)}-${theme}`;
          await shoot(page, `${prefix}-root`);
          for (const [target, cloudRow] of SHOT_PAGES) {
            const title = target[0].toUpperCase() + target.slice(1);
            await option(page, title).click();
            await expect(
              page.getByRole("button", { name: "Back" }),
            ).toBeVisible();
            await expect(option(page, cloudRow)).toBeVisible();
            await shoot(page, `${prefix}-${target}`);
            await page.getByRole("button", { name: "Back" }).click();
            await expect(option(page, "Bots")).toBeVisible();
          }
        });
      });
    }

    test.describe(`screenshots 280 ${theme}`, () => {
      test.use({ viewport: { width: 280, height: 620 } });

      test("root", async ({ page }) => {
        await openPage(page, openerUrl("split", theme));
        await shoot(page, `pane-opener-280-${theme}-root`);
      });
    });
  }
}
