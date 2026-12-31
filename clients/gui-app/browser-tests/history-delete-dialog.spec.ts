import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, waitForFiniteAnimations } from "./support/fixtures.ts";

// History's delete confirmation for a whole account on a short window: only its
// middle scrolls. The fixture is the real History page, over tasks of which some
// are shared, some factories and some have an agent working, and 48 worktrees.

const VIEWPORT = { width: 1180, height: 420 } as const;

async function openDeleteAll(page: Page, tasks: number): Promise<void> {
  await page.goto(
    `${fixture("history-page")}?tasks=${String(tasks)}&working=1&worktrees=48`,
  );
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Select tasks" }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  await expect(
    page.getByRole("button", { name: "Deselect all" }),
  ).toBeVisible();
  await page.getByTestId("epics-list-delete-selected").click();
  await expect(page.getByText("Remove local worktrees too?")).toBeAttached();
  await waitForFiniteAnimations(page);
}

test.use({ viewport: VIEWPORT });

test("keeps its title and buttons in view while what a delete loses scrolls", async ({
  page,
}) => {
  await openDeleteAll(page, 100);
  const dialog = page.getByRole("dialog");
  const pinned = [
    dialog.getByRole("heading", { name: "Delete 100 tasks?" }),
    dialog.getByRole("button", { name: "Cancel" }),
    dialog.getByRole("button", { name: "Delete 100 tasks" }),
  ];
  const lastGroup = dialog.getByText("12 that couldn't be checked");
  const expectPinned = async (): Promise<void> => {
    for (const part of pinned) await expect(part).toBeInViewport({ ratio: 1 });
  };
  const frame = await boxOf(dialog);
  expect(frame.y).toBeGreaterThanOrEqual(0);
  expect(frame.y + frame.height).toBeLessThanOrEqual(VIEWPORT.height);
  await expectPinned();
  await expect(lastGroup).not.toBeInViewport();

  const middle = await boxOf(page.getByTestId("delete-tasks-scroll"));
  await page.mouse.move(
    middle.x + middle.width / 2,
    middle.y + middle.height / 2,
  );
  await page.mouse.wheel(0, 5_000);

  await expect(lastGroup).toBeInViewport({ ratio: 1 });
  await expectPinned();
});

test("starts the keyboard on Cancel and keeps it inside", async ({ page }) => {
  await openDeleteAll(page, 48);
  const dialog = page.getByRole("dialog");
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  let returned = false;
  for (let press = 0; press < 40 && !returned; press += 1) {
    await page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
    returned = await cancel.evaluate(
      (button) => button === document.activeElement,
    );
  }
  expect(returned).toBe(true);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
