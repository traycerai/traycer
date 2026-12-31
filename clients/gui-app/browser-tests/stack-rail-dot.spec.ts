import { expect, test, type Locator, type Page } from "@playwright/test";
import { centreOf, fixture, nextFrames } from "./support/fixtures";

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("bots-panel-list")}${query}`);
  await page.waitForFunction("window.__botsPanelProbe?.ready === true");
  await page.evaluate("window.__botsPanelProbe?.failed([])");
  await expect(page.getByTestId("task-panel-bot-row").first()).toBeVisible();
  await nextFrames(page, 6);
}

function sectionHeader(page: Page, panelId: string, title: string): Locator {
  return page
    .getByTestId(`epic-left-panel-section-${panelId}`)
    .getByRole("button", { name: title, exact: true });
}

async function moveArtifactsAboveBots(page: Page): Promise<void> {
  const artifacts = await centreOf(
    sectionHeader(page, "artifacts", "Artifacts"),
  );
  const bots = await page
    .getByTestId("epic-left-panel-section-bots")
    .boundingBox();
  if (bots === null) throw new Error("no layout for the Bots section");

  await page.mouse.move(artifacts.x, artifacts.y);
  await page.mouse.down();
  await page.mouse.move(artifacts.x, Math.round(bots.y + bots.height * 0.2), {
    steps: 12,
  });
  await nextFrames(page, 2);
  await page.mouse.up();
}

function railButton(page: Page, label: string): Locator {
  return page.getByRole("button", { name: label, exact: true });
}

test("keeps the unread dot on an Artifacts-first stack after reordering", async ({
  page,
}) => {
  await open(page, "?unread=1");
  const initialButton = railButton(page, "Bots · Artifacts");
  const initialDot = initialButton.locator("span[aria-hidden]");
  await expect(initialDot).toBeVisible();
  await expect(initialDot).toHaveClass(/\bbg-info\b/u);
  const initialColor = await initialDot.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );

  await moveArtifactsAboveBots(page);

  const reorderedButton = railButton(page, "Artifacts · Bots");
  const reorderedDot = reorderedButton.locator("span[aria-hidden]");
  await expect(reorderedDot).toBeVisible();
  await expect(reorderedDot).toHaveClass(/\bbg-info\b/u);
  await expect
    .poll(() =>
      reorderedDot.evaluate(
        (element) => getComputedStyle(element).backgroundColor,
      ),
    )
    .toBe(initialColor);
});

test("does not add a dot to an Artifacts-first stack without attention", async ({
  page,
}) => {
  await open(page, "");

  await moveArtifactsAboveBots(page);

  const reorderedButton = railButton(page, "Artifacts · Bots");
  await expect(reorderedButton).toBeVisible();
  await expect(reorderedButton.locator("span[aria-hidden]")).toHaveCount(0);
});
