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
