import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A press on an agent's name in a bot's "Working with N agents" list opens the
// agent's chat as its tab in the task's side pane, and leaves the bot's chat
// and its view alone. On a phone the opened chat is the front tab. The press
// is a real mouse click by coordinates; the fixture draws the canvas's panes
// and the bot's view under the line.

const BOT_ID = "working-line-bot";
const AGENT_ID = "working-line-agent";

interface PaneReading {
  readonly role: string;
  readonly tabs: ReadonlyArray<{
    readonly chatId: string;
    readonly name: string;
    readonly front: boolean;
  }>;
}

declare global {
  interface Window {
    __workingLineOpenProbe?: {
      readonly panes: () => ReadonlyArray<PaneReading>;
    };
  }
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-working-line-open")}${query}`);
  await page.waitForFunction(() => window.__workingLineOpenProbe !== undefined);
  await expect(
    page.getByRole("button", { name: "Integration tests" }),
  ).toBeVisible();
  await nextFrames(page, 3);
}

function panes(page: Page): Promise<ReadonlyArray<PaneReading>> {
  return page.evaluate(() => window.__workingLineOpenProbe?.panes() ?? []);
}

async function pressAgent(page: Page): Promise<void> {
  const { x, y } = await centreOf(
    page.getByRole("button", { name: "Integration tests" }),
  );
  await page.mouse.click(x, y);
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });

  test("a press on the agent opens its chat in front in the threads pane, beside the bot", async ({
    page,
  }) => {
    await open(page, "");
    expect(await panes(page)).toEqual([
      {
        role: "bots",
        tabs: [{ chatId: BOT_ID, name: "Release helper", front: true }],
      },
    ]);

    await pressAgent(page);

    await expect(page.getByTestId("list-state")).toHaveText("list closed");
    const after = await panes(page);
    expect(after.find((pane) => pane.role === "threads")?.tabs).toEqual([
      { chatId: AGENT_ID, name: "Integration tests", front: true },
    ]);
    expect(after.find((pane) => pane.role === "bots")?.tabs).toEqual([
      { chatId: BOT_ID, name: "Release helper", front: true },
    ]);
    await expect(page.getByTestId("bot-view")).toHaveText("Bots view");
  });
});

test.describe("phone 390 wide", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("a press on the agent makes its chat the front tab, the bot's tab kept", async ({
    page,
  }) => {
    await open(page, "?phone=1");
    await expect(page.getByTestId("phone-front")).toHaveText(
      "Front tab: Release helper",
    );

    await pressAgent(page);

    await expect(page.getByTestId("phone-front")).toHaveText(
      "Front tab: Integration tests",
    );
    const chatIds = (await panes(page)).flatMap((pane) =>
      pane.tabs.map((tab) => tab.chatId),
    );
    expect(chatIds.sort()).toEqual([AGENT_ID, BOT_ID]);
    await expect(page.getByTestId("bot-view")).toHaveText("Bots view");
  });
});

test.describe("phone on its side, 932 wide, where two tiles fit", () => {
  test.use({
    viewport: { width: 932, height: 430 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("a press on a new agent in the bot's tile puts it in the second slot, the bot keeping the first", async ({
    page,
  }) => {
    await open(page, "?landscape=1");
    await expect(page.getByTestId("slot-first")).toHaveText(
      "First: Release helper",
    );
    await expect(page.getByTestId("slot-second")).toHaveText("Second: empty");

    await pressAgent(page);

    await expect(page.getByTestId("slot-second")).toHaveText(
      "Second: Integration tests",
    );
    await expect(page.getByTestId("slot-first")).toHaveText(
      "First: Release helper",
    );
    await expect(page.getByTestId("bot-view")).toHaveText("Bots view");
  });

  test("a press on an agent already shown beside the bot leaves both slots as they were", async ({
    page,
  }) => {
    await open(page, "?landscape=1&shown=1");
    await expect(page.getByTestId("slot-second")).toHaveText(
      "Second: Integration tests",
    );

    await pressAgent(page);

    await expect(page.getByTestId("list-state")).toHaveText("list closed");
    await expect(page.getByTestId("slot-first")).toHaveText(
      "First: Release helper",
    );
    await expect(page.getByTestId("slot-second")).toHaveText(
      "Second: Integration tests",
    );
  });
});
