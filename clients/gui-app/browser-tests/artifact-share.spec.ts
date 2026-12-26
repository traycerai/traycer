import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";
import { longPress } from "./support/touch.ts";

// The path from an artifact row's menu to a public link on the real clipboard
// and back off again, which needs real input, focus and clipboard permission.

declare global {
  interface Window {
    __artifactShareProbe?: { readonly publicUrl: () => string | null };
  }
}

test.use({ viewport: { width: 1280, height: 800 } });

async function openShare(
  page: Page,
  query: string,
  menu: "button" | "press",
): Promise<void> {
  await page.goto(`${fixture("artifact-share")}${query}`);
  // Under a finger the row draws no menu button: a long press opens the menu.
  const share = page.getByRole("menuitem", { name: "Share" });
  if (menu === "press") {
    await longPress(page, page.getByText("Launch plan"), share);
    await share.tap();
  } else {
    await page
      .getByRole("button", { name: "Artifact actions for Launch plan" })
      .click();
    await share.click();
  }
  await expect(
    page.getByRole("dialog", { name: "Share artifact" }),
  ).toBeVisible();
}

test("a public link is turned on from the row menu, copied and turned off", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openShare(page, "", "button");
  const dialog = page.getByRole("dialog", { name: "Share artifact" });
  const publicLink = dialog.getByRole("switch", { name: "Public link" });
  const copy = dialog.getByRole("button", { name: "Copy public link" });
  const replace = dialog.getByRole("button", { name: "Replace link" });
  const held = (): Promise<string | null | undefined> =>
    page.evaluate(() => window.__artifactShareProbe?.publicUrl());

  await publicLink.click();
  await expect(publicLink).toBeChecked();
  const url = await held();
  expect(url).toMatch(/^https:\/\/example\.com\//);
  await copy.click();
  await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  await publicLink.click();
  await expect(publicLink).not.toBeChecked();
  await expect(replace).toHaveCount(0);
  await expect(copy).toHaveCount(0);
  expect(await held()).toBeNull();
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });

  test("the dialog opened by a long press stays inside the screen", async ({
    page,
  }) => {
    await openShare(page, "?link=on&touch", "press");
    const dialog = page.getByRole("dialog", { name: "Share artifact" });
    await expect(dialog.getByText("reviewer@example.com")).toBeVisible();
    // The dialog scales in: its box is only its own once that has finished.
    await dialog.evaluate((element) =>
      Promise.all(
        element.getAnimations({ subtree: true }).map((a) => a.finished),
      ),
    );

    const box = await boxOf(dialog);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.y + box.height).toBeLessThanOrEqual(844);
    const sideways = await dialog.evaluate((element) =>
      [element, ...element.querySelectorAll("div")]
        .filter((node) => getComputedStyle(node).overflowX !== "hidden")
        .map((node) => node.scrollWidth - node.clientWidth),
    );
    expect(Math.max(...sideways)).toBeLessThanOrEqual(0);
  });
});
