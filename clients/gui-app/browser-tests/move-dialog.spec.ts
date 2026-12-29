import { test, expect } from "@playwright/test";
import { boxOf, centreOf, fixture, settledLayer } from "./support/fixtures";

for (const width of [1024, 416]) {
  test(
    "keeps each pair together at width " + width,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 1050 });
      await page.goto(fixture("move-dialog"));
      const dialog = await settledLayer(
        page,
        page.getByRole("dialog", { name: "Move bot" }),
      );
      const left = await boxOf(dialog.getByText("~/work/web-app"));
      const right = await boxOf(dialog.getByText("~/code/web-app"));
      const next = await boxOf(dialog.getByText("~/work/api"));
      expect(right.y).toBeLessThan(next.y);
      if (width === 416) {
        expect(right.y).toBeGreaterThan(left.y + left.height);
      } else {
        expect(right.x).toBeGreaterThan(left.x + left.width);
        expect(Math.abs(left.y - right.y)).toBeLessThan(3);
      }
      expect(
        await dialog.evaluate((d) => d.scrollWidth - d.clientWidth),
      ).toBeLessThanOrEqual(1);
      await dialog.screenshot({
        path: testInfo.outputPath(width === 416 ? "narrow.png" : "wide.png"),
      });
    },
  );
}

test("a second press where a computer was picked cannot choose the late arrival", async ({
  page,
}) => {
  await page.goto(fixture("move-dialog") + "?late");
  const picker = page.getByRole("button", { name: "Move to" });
  await picker.click();
  const option = await settledLayer(
    page,
    page.getByRole("option", { name: /Office Linux/ }),
  );
  const { x, y } = await centreOf(option);
  await page.mouse.click(x, y);
  await expect(picker).toHaveText("Office Linux");
  await expect(page.getByText("Checking other computers…")).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("other-computer-ready")),
  );
  await expect(page.getByText("Checking other computers…")).toHaveCount(0);
  await page.mouse.click(x, y);
  await expect(page.locator("body")).not.toHaveAttribute("data-moved");
  await expect(page.locator("body")).not.toHaveAttribute("data-closed");
  await expect(page.getByRole("option")).toHaveCount(0);
  await picker.click();
  await expect(page.getByRole("option", { name: /Another Mac/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-moved",
    /"target":"linux"/,
  );
});

test("an edited branch is the one sent on the next click", async ({ page }) => {
  await page.goto(fixture("move-dialog"));
  await page.getByRole("button", { name: "Choose worktree branch" }).click();
  await page.getByRole("option", { name: /hotfix/ }).click();
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-moved",
    /"branch":\{"type":"existing","name":"hotfix"\}/,
  );
});

test("the option under a held pointer keeps its position when another host answers", async ({
  page,
}) => {
  await page.goto(fixture("move-dialog") + "?late");
  const picker = page.getByRole("button", { name: "Move to" });
  await picker.click();
  const option = await settledLayer(
    page,
    page.getByRole("option", { name: /Office Linux/ }),
  );
  const start = await centreOf(option);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("other-computer-ready")),
  );
  await expect(page.getByRole("option", { name: /Another Mac/ })).toBeVisible();
  expect(await centreOf(option)).toEqual(start);
  await page.mouse.up();
  await expect(picker).toHaveText("Office Linux");
});

test("changing Local to New worktree asks which branch to use", async ({
  page,
}) => {
  await page.goto(fixture("move-dialog"));
  await page
    .getByRole("button", { name: "Choose run location" })
    .last()
    .click();
  await page.getByRole("menuitem", { name: "New worktree" }).click();
  const branch = page.getByRole("option", { name: /hotfix/ });
  await expect(branch).toBeVisible();
  await branch.click();
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.locator("body")).toHaveAttribute(
    "data-moved",
    /"workspacePath":"~\/code\/api".*"branch":\{"type":"existing","name":"hotfix"\}/,
  );
});
