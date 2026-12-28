import { DRAFT_MESSAGE } from "../src/__tests__/browser/deleted-thread-probe.ts";
import { test, expect, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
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

async function openPausedThread(page: Page) {
  await open(page, "&away=1");
  const body = page.getByTestId("stable-tile-surface-record-t-instance");
  const editor = body
    .locator("[data-chat-composer] [contenteditable=true]")
    .first();
  const paused = body.getByTestId("chat-composer-offline");
  await expect(editor).toBeVisible();
  await expect(paused).toHaveCount(0);
  await page.evaluate(() => window.deletedThread?.disconnect());
  await expect(paused).toContainText("is offline — sending is paused");
  await expect(editor).toBeVisible();
  await expect(editor).toHaveText("");
  return { body, editor };
}

test("a collaborator's deletion keeps the tab and message typed while offline", async ({
  page,
}) => {
  const { body, editor } = await openPausedThread(page);
  const hasDraft = () =>
    page.evaluate(() => window.deletedThread?.hasDraft("message"));
  await editor.click();
  await page.keyboard.type(DRAFT_MESSAGE);
  await expect(editor).toHaveText(DRAFT_MESSAGE);
  await expect.poll(hasDraft).toBe(true);
  await page.evaluate(() => window.deletedThread?.remove("deleted"));
  await expect(page.getByTestId("deleted-node-body")).toBeVisible();
  await expect(body).toHaveCount(0);
  await nextFrames(page, 3);
  expect(await count(page)).toBe(1);
  expect(await hasDraft()).toBe(true);
});

test("a collaborator's deletion closes an empty tab while offline", async ({
  page,
}) => {
  const { body } = await openPausedThread(page);
  await page.evaluate(() => window.deletedThread?.remove("deleted"));
  await expect(body).toHaveCount(0);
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
for (const kind of ["message", "picture", "interview", "answer"] as const) {
  test(
    "a deleted thread keeps its tab after the body unmounts with an unsent " +
      kind,
    async ({ page }) => {
      await open(
        page,
        kind === "answer" || kind === "interview" ? "&request=" + kind : "",
      );
      const body = page.getByTestId("stable-tile-surface-record-t-instance");
      await expect(body.getByTestId("chat-messages-scroll")).toBeVisible();
      if (kind === "message" || kind === "picture") {
        const editor = body
          .locator("[data-chat-composer] [contenteditable=true]")
          .first();
        await editor.click();
        if (kind === "message") {
          await page.keyboard.type(DRAFT_MESSAGE);
        } else {
          await editor.evaluate(async (node) => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 5;
            const image = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve),
            );
            if (!image) throw new Error("Missing test picture");
            const data = new DataTransfer();
            data.items.add(
              new File([image], "screen.png", { type: "image/png" }),
            );
            node.dispatchEvent(
              new ClipboardEvent("paste", {
                clipboardData: data,
                bubbles: true,
                cancelable: true,
              }),
            );
          });
        }
      } else {
        const typedAnswer = body
          .getByRole("button", {
            name: "Type your answer",
            exact: true,
          })
          .last();
        await expect(typedAnswer).toBeVisible();
        await typedAnswer.click({ timeout: 5000 });
        const answer =
          kind === "answer"
            ? body
                .getByTestId("chat-messages-scroll")
                .locator('[contenteditable="true"]')
                .last()
            : body.getByPlaceholder("Type your answer…");
        await answer.click({ timeout: 5000 });
        await page.keyboard.type("Tuesday");
      }
      const retained = () =>
        page.evaluate((value) => window.deletedThread?.hasDraft(value), kind);
      await expect.poll(retained).toBe(true);
      await page.evaluate(() => window.deletedThread?.remove("deleted"));
      await expect(page.getByTestId("deleted-node-body")).toBeVisible();
      await expect(body).toHaveCount(0);
      await nextFrames(page, 3);
      expect(await count(page)).toBe(1);
      expect(await retained()).toBe(true);
    },
  );
}

test("a filled control alone does not hold the deleted tab after unmount", async ({
  page,
}) => {
  await open(page, "&request=secret");
  const body = page.getByTestId("stable-tile-surface-record-t-instance");
  const field = body
    .getByTestId("chat-messages-scroll")
    .locator('input[type="password"]');
  await expect(field).toBeVisible();
  await field.fill("fixture-only", { timeout: 5000 });
  await expect(field).toHaveValue("fixture-only");
  await page.evaluate(() => window.deletedThread?.remove("deleted"));
  await expect(body).toHaveCount(0);
  await expect(
    page.getByText("Release helper", { exact: true }).first(),
  ).toBeVisible();
  await nextFrames(page, 3);
  expect(await count(page)).toBe(0);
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
