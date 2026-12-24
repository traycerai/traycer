import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

test.use({ viewport: { width: 1280, height: 760 } });

test("desktop overflowing composer masks scroll edges and expands unclipped inside its tile", async ({
  page,
}) => {
  await page.goto(fixture("composer-desktop-expansion"));
  await nextFrames(page, 2);

  const tile = page.locator("[data-probe-tile]");
  const overlay = page.locator("[data-chat-lower-surfaces-overlay]");
  const shell = page.locator("[data-composer-shell]");
  const editor = page.locator("[data-composer-editor]");
  const frame = page.locator("[data-composer-editor-frame]");
  const expandButton = page.getByRole("button", { name: "Expand composer" });

  await expect(expandButton).toBeVisible();
  await expect(frame).toHaveAttribute("data-scroll-fade", "bottom");
  await expect(editor).toHaveCSS("mask-image", /linear-gradient/);

  await editor.evaluate((el) => {
    el.scrollTop = 100;
  });
  await expect(frame).toHaveAttribute("data-scroll-fade", "both");

  await expandButton.click();
  await expect(shell).toHaveAttribute("data-composer-expanded", "");
  await expect(overlay).toHaveCSS("overflow", "visible");
  await expect(frame).not.toHaveAttribute("data-scroll-fade");

  const tileBox = await tile.boundingBox();
  const shellBox = await shell.boundingBox();
  if (tileBox === null || shellBox === null) {
    throw new Error("expected tile and expanded sheet boxes");
  }
  // Scoped inside the tile (never overlapping the sidebar) and expanded tall
  // above the compact dock height.
  expect(shellBox.x).toBeGreaterThanOrEqual(tileBox.x);
  expect(shellBox.x + shellBox.width).toBeLessThanOrEqual(
    tileBox.x + tileBox.width + 1,
  );
  expect(shellBox.height).toBeGreaterThan(tileBox.height * 0.8);

  await page.keyboard.press("Escape");
  await expect(shell).not.toHaveAttribute("data-composer-expanded");
  await expect(overlay).toHaveCSS("overflow", "hidden");
});
