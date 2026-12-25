import { expect, test } from "@playwright/test";
import { boxOf, centreOf, fixture, nextFrames } from "./support/fixtures.ts";

test("a press on a line that counts skills opens their menu over the message below, which stays where it is", async ({
  page,
}) => {
  await page.goto(`${fixture("courier-documents-line")}?case=skills`);
  const line = page.locator("[data-courier-skill-line]");
  await expect(line).toBeVisible();
  await nextFrames(page, 2);
  const message = page.locator("[data-courier-bubble-box]").last();
  const messageBefore = await boxOf(message);
  const onLine = await centreOf(line.getByText("3 skills"));

  await page.mouse.click(onLine.x, onLine.y);

  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem")).toHaveCount(3);
  await menu.evaluate((node) =>
    Promise.all(node.getAnimations().map(({ finished }) => finished)),
  );
  expect(await boxOf(message)).toEqual(messageBefore);
  const inFront = { x: onLine.x, y: (await centreOf(message)).y };
  expect(inFront.x).toBeGreaterThan(messageBefore.x);
  expect(inFront.x).toBeLessThan(messageBefore.x + messageBefore.width);
  expect(
    await menu.evaluate(
      (node, { x, y }) => node.contains(document.elementFromPoint(x, y)),
      inFront,
    ),
  ).toBe(true);
});

test("a press on a row of workers' changes opens who on the workers and what on the rest", async ({
  page,
}) => {
  await page.goto(`${fixture("courier-documents-line")}?case=worker-skills`);
  const row = page.locator("[data-worker-skills-line]");
  await expect(row).toBeVisible();
  await nextFrames(page, 2);
  const entries = page.getByRole("menuitem");

  for (const [words, listed] of [
    ["2 workers", ["Reword steps", "Tidy folders", "Tidy folders"]],
    ["2 skills", ["notes", "drafts"]],
  ] as const) {
    const at = await centreOf(row.getByText(words, { exact: true }));
    await page.mouse.click(at.x, at.y);
    await expect(entries).toHaveCount(listed.length);
    for (const name of new Set(listed))
      await expect(entries.filter({ hasText: name })).not.toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(entries).toHaveCount(0);
  }
});

test("a turn that is only a decision nobody can tell yet takes no room between the messages around it", async ({
  page,
}) => {
  await page.goto(`${fixture("courier-documents-line")}?case=undecided-skill`);
  const row = (index: number) =>
    page.locator(`[data-message-id="message-${String(index)}"]`);
  await expect(row(3)).toBeVisible();
  await nextFrames(page, 2);

  await expect(page.locator("[data-courier-skill-line]")).toHaveCount(0);
  const before = await boxOf(row(1));
  const after = await boxOf(row(3));
  expect((await boxOf(row(2))).height).toBe(0);
  expect(after.y).toBeCloseTo(before.y + before.height, 0);
});
