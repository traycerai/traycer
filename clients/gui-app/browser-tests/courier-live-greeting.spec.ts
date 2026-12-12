import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A new bot's chat in the bots view while it greets with a turn of its own
// (fixture `src/__tests__/browser/courier-live-greeting.tsx`: the real list in
// the courier skin, its transcript projected by the list itself).
// Each state is drawn on a desktop and a phone and screenshotted.

type State =
  | "running"
  | "replied"
  | "failed"
  | "stopped"
  | "retried-running"
  | "retried-replied"
  | "retried-answered";

async function open(
  page: Page,
  state: State,
  size: "desktop" | "390",
): Promise<void> {
  await page.goto(`${fixture("courier-live-greeting")}?state=${state}`);
  await nextFrames(page, 3);
  await page.screenshot({
    path: test.info().outputPath(`live-greeting-${state}-${size}.png`),
  });
}

function defineStates(size: "desktop" | "390"): void {
  test("while the greeting runs, only the bot's mascot is drawn", async ({
    page,
  }) => {
    await open(page, "running", size);
    await expect(page.getByTestId("new-bot-waiting")).toBeVisible();
    await expect(page.getByTestId("new-bot-intro")).toHaveCount(0);
    await expect(page.getByTestId("intro-choices")).toHaveCount(0);
    await expect(page.getByText("Greet the person.")).toHaveCount(0);
  });

  test("after the greeting, the bot's bubble and its question are drawn, and neither the greeting row nor the fixed intro", async ({
    page,
  }) => {
    await open(page, "replied", size);
    await expect(
      page.getByText(/^Hi Sam, I.m the Release helper/),
    ).toBeVisible();
    await expect(page.getByText("What should I take on?")).toBeVisible();
    await expect(page.getByText("Greet the person.")).toHaveCount(0);
    await expect(page.getByTestId("new-bot-waiting")).toHaveCount(0);
    await expect(page.getByTestId("new-bot-intro")).toHaveCount(0);
    await expect(page.getByTestId("chat-greeting-intro")).toHaveCount(0);
  });

  test("a greeting that failed leaves the fixed intro with its choices and no error", async ({
    page,
  }) => {
    await open(page, "failed", size);
    await expect(page.getByTestId("new-bot-intro")).toBeVisible();
    await expect(page.getByTestId("intro-choices")).toBeVisible();
    await expect(page.getByText("The model could not be reached.")).toHaveCount(
      0,
    );
    await expect(page.getByTestId("new-bot-waiting")).toHaveCount(0);
  });

  test("a stopped greeting that sent its first message shows that bubble and no question, error, intro or mascot", async ({
    page,
  }) => {
    await open(page, "stopped", size);
    await expect(
      page.getByText(/^Hi Sam, I.m the Release helper/),
    ).toBeVisible();
    await expect(page.getByText("What should I take on?")).toHaveCount(0);
    await expect(page.getByTestId("new-bot-waiting")).toHaveCount(0);
    await expect(page.getByTestId("new-bot-intro")).toHaveCount(0);
    await expect(page.getByTestId("chat-greeting-intro")).toHaveCount(0);
  });

  test("a retried create whose record says fixed shows the mascot while the greeting runs", async ({
    page,
  }) => {
    await open(page, "retried-running", size);
    await expect(page.getByTestId("new-bot-waiting")).toBeVisible();
    await expect(page.getByTestId("new-bot-intro")).toHaveCount(0);
    await expect(page.getByTestId("chat-greeting-intro")).toHaveCount(0);
  });

  test("a retried create whose record says fixed shows the conversation, without the fixed bubble, once the greeting replied", async ({
    page,
  }) => {
    await open(page, "retried-replied", size);
    await expect(
      page.getByText(/^Hi Sam, I.m the Release helper/),
    ).toBeVisible();
    await expect(page.getByText("What should I take on?")).toBeVisible();
    await expect(page.getByTestId("chat-greeting-intro")).toHaveCount(0);
    await expect(page.getByTestId("new-bot-intro")).toHaveCount(0);
  });

  test("a retried create whose record says fixed shows no fixed bubble after the person wrote", async ({
    page,
  }) => {
    await open(page, "retried-answered", size);
    await expect(
      page.getByText("Review the latest changes").first(),
    ).toBeVisible();
    await expect(page.getByTestId("chat-greeting-intro")).toHaveCount(0);
    await expect(page.getByTestId("new-bot-intro")).toHaveCount(0);
  });
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  defineStates("desktop");
});

test.describe("phone 390 wide", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });
  defineStates("390");
});
