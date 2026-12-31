import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// On a phone the artifact's controls are one row above the page, as wide as
// it; on a desktop width they float over the page's corner. Where the boxes
// land is what jsdom cannot decide.

test.use({ actionTimeout: 10_000 });

async function boxes(page: Page, frameFromToolbar: string) {
  await page.goto(fixture("artifact-pages-toolbar"));
  const toolbar = page.getByRole("toolbar", { name: "HTML artifact controls" });
  await expect(toolbar).toBeVisible();
  await nextFrames(page, 2);
  // The box the served page fills. The page itself is not served in a
  // browser fixture (it needs the desktop runner), so the wrapper the frame
  // is mounted in stands for it.
  const frame = toolbar.locator(frameFromToolbar);
  const toolbarBox = await toolbar.boundingBox();
  const frameBox = await frame.boundingBox();
  if (toolbarBox === null || frameBox === null) {
    throw new Error("the toolbar or the frame has no box");
  }
  return { toolbarBox, frameBox };
}

test.describe("at a phone width", () => {
  test.use({ viewport: { width: 390, height: 780 } });

  test("the toolbar is a row above the frame, as wide as it", async ({
    page,
  }) => {
    const { toolbarBox, frameBox } = await boxes(
      page,
      "xpath=following-sibling::div[1]",
    );

    expect(toolbarBox.y + toolbarBox.height).toBeLessThanOrEqual(frameBox.y);
    expect(toolbarBox.width).toBe(frameBox.width);
  });
});

test.describe("at a desktop width", () => {
  test.use({ viewport: { width: 1200, height: 780 } });

  test("the toolbar floats over the frame's corner", async ({ page }) => {
    const { toolbarBox, frameBox } = await boxes(
      page,
      "xpath=../following-sibling::div[1]",
    );

    expect(toolbarBox.y).toBeGreaterThanOrEqual(frameBox.y);
    expect(toolbarBox.y + toolbarBox.height).toBeLessThanOrEqual(
      frameBox.y + frameBox.height,
    );
  });
});
