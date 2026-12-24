import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Browser regression: on a phone a skill's row of files in History takes the
// whole width where it needs it, and "Restore this version" goes under it.
// Beside one file, and on a wide window, the button stays beside the files.
//
// Drives `src/__tests__/browser/skill-history-phone.html`.

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not on screen");
  return box;
}

/** The first version of `skill` in History, which offers to restore it. */
async function openFirstVersion(page: Page, skill: string): Promise<Locator> {
  await page.goto(fixture("skill-history-phone"));
  await page.getByRole("button", { name: new RegExp(`^${skill}`) }).click();
  const dialog = page.getByRole("dialog", { name: skill });
  await dialog.getByRole("tab", { name: "History" }).click();
  await dialog.getByRole("button", { name: /First draft/ }).click();
  await expect(
    dialog.getByRole("button", { name: "Restore this version" }),
  ).toBeVisible();
  return dialog;
}

test("Restore this version goes under a phone's row of files, and stays beside one file and on a wide window", async ({
  page,
}) => {
  const rowOfSix = async (): Promise<{
    readonly restore: Box;
    readonly files: readonly Box[];
  }> => {
    const dialog = await openFirstVersion(page, "six-files");
    const files = dialog.getByRole("button", { name: /^Added/ });
    await expect(files).toHaveCount(6);
    return {
      restore: await boxOf(
        dialog.getByRole("button", { name: "Restore this version" }),
      ),
      files: await Promise.all((await files.all()).map(boxOf)),
    };
  };
  const bottomOf = (boxes: readonly Box[]): number =>
    Math.max(...boxes.map((box) => box.y + box.height));
  const rightOf = (boxes: readonly Box[]): number =>
    Math.max(...boxes.map((box) => box.x + box.width));

  await page.setViewportSize({ width: 390, height: 844 });
  const phone = await rowOfSix();
  expect(phone.restore.y).toBeGreaterThanOrEqual(bottomOf(phone.files));

  const dialog = await openFirstVersion(page, "one-file");
  const restore = await boxOf(
    dialog.getByRole("button", { name: "Restore this version" }),
  );
  const file = await boxOf(dialog.getByText("SKILL.md", { exact: true }));
  expect(restore.y).toBeLessThan(file.y + file.height);
  expect(restore.x).toBeGreaterThanOrEqual(file.x + file.width);

  await page.setViewportSize({ width: 1280, height: 800 });
  const wide = await rowOfSix();
  expect(wide.restore.x).toBeGreaterThanOrEqual(rightOf(wide.files));
  expect(wide.restore.y).toBeLessThan(bottomOf(wide.files));
});
