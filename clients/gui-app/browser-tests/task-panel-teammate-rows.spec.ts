import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { layoutEditorUse, sharedPage } from "./support/layout-editor/pages.ts";

// A teammate's bot and thread in the task panel. The fixture is the real
// `TaskPanelBotsTab` over one bot of the viewer's own and the rows a task's
// cloud chat list holds for a teammate: a bot and a thread of it. The claims:
// their bot is listed in the Bots tab after the viewer's own, with the lock
// line and no gear or plus; their thread is listed under their bot once All
// threads is chosen, and not under My threads.
//
// WRITTEN, NOT RUN on the machine it was written on; it runs in CI.

const OWN_BOT_ID = "teammate-rows-own-bot";

interface TeammateRowsProbe {
  readonly ready: true;
}

declare global {
  interface Window {
    __teammateRowsProbe?: TeammateRowsProbe;
  }
}

test.use(layoutEditorUse());

const getPage = sharedPage({
  path: fixture("task-panel-teammate-rows"),
  ready: "window.__teammateRowsProbe?.ready === true",
  errorsGlobal: null,
});

function theirBotRow(page: Page) {
  return page.getByTestId("task-panel-teammate-bot-row");
}

test("their bot is listed after the viewer's own, with the lock line", async () => {
  const page = getPage();
  const own = page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${OWN_BOT_ID}"]`,
  );
  const theirs = theirBotRow(page);

  await expect(own).toBeVisible();
  await expect(theirs).toBeVisible();
  await expect(theirs).toContainText("Roadmap helper");
  await expect(theirs).toContainText("computer, not reachable from here");
  await expect(theirs).toContainText(
    "Opens read-only from the last published copy.",
  );
  const ownBox = await own.boundingBox();
  const theirBox = await theirs.boundingBox();
  if (ownBox === null || theirBox === null) {
    throw new Error("a bot row has no layout box");
  }
  expect(theirBox.y).toBeGreaterThan(ownBox.y);
});

test('their bot has no "…", and the viewer\'s own bot still has one', async () => {
  const page = getPage();
  const theirs = theirBotRow(page);

  await expect(theirs).toBeVisible();
  await expect(
    theirs.getByRole("button", { name: /^Bot actions for / }),
  ).toHaveCount(0);
  await expect(theirs.getByRole("button")).toHaveCount(0);
  const own = page.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${OWN_BOT_ID}"]`,
  );
  await expect(own.getByTestId(`epic-sidebar-more-${OWN_BOT_ID}`)).toHaveCount(
    1,
  );
});

test("their thread shows under their bot in Bots once All threads is chosen in the Bots filter", async () => {
  const page = getPage();
  const bots = page.getByTestId("task-panel-bots");
  const filter = page.getByTestId("task-panel-bots-filter");
  const theirBot = bots.getByTestId("task-panel-teammate-bot-row");
  const theirThread = bots.getByTestId("task-panel-teammate-thread-row");

  await filter.click();
  try {
    await page.getByRole("menuitemradio", { name: "My threads" }).click();
    await expect(theirThread).toHaveCount(0);

    await page.getByRole("menuitemradio", { name: "All threads" }).click();
    await expect(theirThread).toBeVisible();
    await expect(theirThread).toContainText("Which quarter first?");
    const botBox = await theirBot.boundingBox();
    const threadBox = await theirThread.boundingBox();
    if (botBox === null || threadBox === null) {
      throw new Error("a teammate bot or thread row has no layout box");
    }
    expect(threadBox.y).toBeGreaterThan(botBox.y);
  } finally {
    await page.getByRole("menuitemradio", { name: "My threads" }).click();
    await page.keyboard.press("Escape");
  }
});

test("showing hidden threads keeps keyboard focus at the filter", async () => {
  const page = getPage();
  const filter = page.getByTestId("task-panel-bots-filter");
  for (const key of ["Enter", "Space"]) {
    const show = page.getByRole("button", { name: "Show all threads" });
    await show.focus();
    await page.keyboard.press(key);
    await expect(show).toHaveCount(0);
    await expect(filter).toBeFocused();
    await expect(
      page.getByTestId("task-panel-teammate-thread-row"),
    ).toBeVisible();
    await page.keyboard.press("Tab");
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute("aria-label")),
      )
      .toBe("Add a bot");
    await filter.click();
    await page.getByRole("menuitemradio", { name: "My threads" }).click();
    await page.keyboard.press("Escape");
  }
});

test("the archived-thread summary gutter scales with root font size", async () => {
  const page = getPage();
  const summary = page.getByTestId("task-panel-archived-threads-row");
  const nextThread = page.getByTestId("task-panel-archived-thread-row");
  const nextBot = theirBotRow(page);

  try {
    for (const rootSize of [16, 15]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${String(size)}px`;
      }, rootSize);
      await nextFrames(page, 2);
      const summaryBox = await summary.boundingBox();
      const nextThreadBox = await nextThread.boundingBox();
      const nextBotBox = await nextBot.boundingBox();
      if (
        summaryBox === null ||
        nextThreadBox === null ||
        nextBotBox === null
      ) {
        throw new Error(
          "an archived-thread summary or following thread has no box",
        );
      }
      expect(nextThreadBox.y - (summaryBox.y + summaryBox.height)).toBeCloseTo(
        rootSize / 4,
        2,
      );
      expect(
        nextBotBox.y - (nextThreadBox.y + nextThreadBox.height),
      ).toBeCloseTo(rootSize / 4 + 1, 2);
    }
  } finally {
    await page.evaluate(() => {
      document.documentElement.style.removeProperty("font-size");
    });
  }
});
