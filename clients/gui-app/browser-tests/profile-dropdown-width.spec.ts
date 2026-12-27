import { expect, test } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures";

test("a long status leaves room for the account name in a narrow menu", async ({
  page,
}) => {
  await page.goto(fixture("profile-dropdown-width"));
  await page.getByRole("button", { name: /Claude profile/ }).click();
  const row = page.getByRole("menuitem", { name: /Work account/ });
  await expect(row).toBeVisible();
  const name = row.getByText("Work account", { exact: true });
  const status = row.getByText(
    "Disconnecting: this host left the environment.",
    { exact: true },
  );
  const boxes = await Promise.all([name.boundingBox(), status.boundingBox()]);
  expect(boxes[0]).not.toBeNull();
  expect(boxes[1]).not.toBeNull();
  expect(boxes[0]?.width).toBeGreaterThan(40);
  expect(boxes[0]?.width).toBeGreaterThan(boxes[1]?.width ?? 0);
});

test("a long profile list opens on five rows and part of the sixth, and a short one does not scroll", async ({
  page,
}) => {
  await page.goto(fixture("profile-dropdown-width"));
  await page.getByRole("button", { name: /Codex profile/ }).click();
  const search = page.getByRole("searchbox", { name: "Search profiles" });
  await expect(search).toBeFocused();
  // The opening zoom can move the rows between separate box reads.
  const menu = page.getByRole("menu");
  await menu.evaluate(async (element) => {
    await Promise.all(
      element.getAnimations().map((animation) => animation.finished),
    );
  });
  const account = (n: number) =>
    page.getByRole("menuitem", {
      name: new RegExp(`^Account ${String(n)}(,|$)`),
    });
  // The element that scrolls the rows holds each row's controls group.
  const list = menu.locator(
    "div:has(> [role='group'][aria-label$=' profile controls'])",
  );
  // On screen first, then cut: only the cap leaves the sixth row half shown.
  await expect(account(6)).toBeInViewport({ ratio: 0.4 });
  await expect(account(6)).not.toBeInViewport({ ratio: 0.6 });

  const [box, fifth, sixth, seventh] = await Promise.all([
    boxOf(list),
    boxOf(account(5)),
    boxOf(account(6)),
    boxOf(account(7)),
  ]);
  const bottom = box.y + box.height;
  expect(fifth.y).toBeGreaterThanOrEqual(box.y);
  expect(fifth.y + fifth.height).toBeLessThanOrEqual(bottom);
  expect(sixth.y).toBeGreaterThan(box.y);
  expect(sixth.y + sixth.height).toBeGreaterThan(bottom);
  // The cut reaches half the row, at most 16 px: through its name line.
  const depth = Math.min(sixth.height / 2, 16);
  expect(Math.abs(bottom - sixth.y - depth)).toBeLessThanOrEqual(2);
  expect(seventh.y).toBeGreaterThanOrEqual(bottom);

  // "Account 2" matches Account 2 and 20 to 24: six rows, all shown.
  await search.fill("Account 2");
  await expect(
    page.getByRole("menuitem", { name: /^Account \d+(,|$)/ }),
  ).toHaveCount(6);
  const overflow = await list.evaluate(
    (element) => element.scrollHeight - element.clientHeight,
  );
  expect(overflow).toBe(0);
});

test("scrolling profiles keeps search and Add in place at the trigger width", async ({
  page,
}) => {
  await page.goto(fixture("profile-dropdown-width"));
  const trigger = page.getByRole("button", { name: /Codex profile/ });
  await trigger.click();
  const search = page.getByRole("searchbox", { name: "Search profiles" });
  await expect(search).toBeFocused();
  const add = page.getByRole("menuitem", { name: "Add a profile" });
  const last = page.getByRole("menuitem", { name: "Account 24" });
  await expect(last).not.toBeInViewport();
  await expect(add).toBeInViewport();
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(search).toBeInViewport();
  await expect(add).toBeInViewport();
  expect((await boxOf(menu)).width).toBeCloseTo(
    (await boxOf(trigger)).width,
    0,
  );
});
