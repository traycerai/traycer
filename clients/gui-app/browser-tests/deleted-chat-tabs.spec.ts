import type {} from "../src/__tests__/browser/deleted-thread-probe.ts";
import { test, expect, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";
test.use({ viewport: { width: 1040, height: 620 } });
async function open(page: Page, query: string) {
  await page.goto(
    fixture("thread-path-phone") + "?path=2&deletions=1" + query,
    { timeout: 150000 },
  );
  await page.waitForFunction(() => !!window.deletedThread);
}
const count = (page: Page) =>
  page.evaluate(() => window.deletedThread?.count());
test("a confirmed delete closes live and published copies in a split and a second window", async ({
  page,
  context,
}) => {
  await open(page, "&split=1");
  const second = await context.newPage();
  await open(second, "");
  expect(await count(page)).toBe(2);
  expect(await count(second)).toBe(1);
  await page.evaluate(() => window.deletedThread?.deleteHere());
  for (const view of [page, second]) {
    await expect.poll(() => count(view)).toBe(0);
    await expect(
      view.getByText("Release helper", { exact: true }).first(),
    ).toBeVisible();
  }
});
test("a collaborator deletes a thread", async ({ page }) => {
  await open(page, "");
  await page.evaluate(() => window.deletedThread?.remove("deleted"));
  await expect.poll(() => count(page)).toBe(0);
});
test("the restored published tab goes away on a positive cloud answer", async ({
  page,
}, info) => {
  await open(page, "&restore=1");
  await page.reload();
  await page.waitForFunction(() => !!window.deletedThread);
  expect(await count(page)).toBe(1);
  await expect(
    page.getByText("Release helper", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Not published yet").first()).toBeVisible();
  await page.screenshot({ path: info.outputPath("restored-before.png") });
  await page.evaluate(() => window.deletedThread?.confirmRestore());
  await expect.poll(() => count(page)).toBe(0);
  await expect(
    page.locator("[data-chat-composer] [contenteditable=true]").first(),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("restored-after.png") });
});
for (const reason of ["revoked", "moved", "offline"] as const) {
  test("the thread stays open when " + reason, async ({ page }) => {
    await open(page, "");
    await page.evaluate((value) => window.deletedThread?.remove(value), reason);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
    expect(await count(page)).toBe(1);
  });
}
test("a collaborator's deletion leaves unsent text and the tab intact", async ({
  page,
}) => {
  await open(page, "");
  const editor = page
    .locator("[data-chat-composer] [contenteditable=true]")
    .first();
  await editor.click();
  await page.keyboard.type("Please keep these notes for the on-call team.");
  await expect
    .poll(() => page.evaluate(() => window.deletedThread?.hasDraft()))
    .toBe(true);
  await page.evaluate(() => window.deletedThread?.remove("deleted"));
  await expect(page.getByTestId("deleted-node-body")).toBeVisible();
  expect(await count(page)).toBe(1);
  expect(await page.evaluate(() => window.deletedThread?.hasDraft())).toBe(
    true,
  );
});

test("a restored ordinary thread closes only when its own computer confirms deletion", async ({
  page,
}) => {
  await open(page, "&restore=ordinary");
  expect(await count(page)).toBe(1);
  await page.reload();
  await page.waitForFunction(() => !!window.deletedThread);
  expect(await count(page)).toBe(1);
  await page.evaluate(() => window.deletedThread?.confirmRestore());
  await expect.poll(() => count(page)).toBe(0);
  await expect(
    page.getByText("Release helper", { exact: true }).first(),
  ).toBeVisible();
});
