import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The task move dialog in dark at 1280 x 900, one state per test. Move stays
// disabled while a choice is left or a blocker stands, and the last answer
// enables it. Pictures, saved with the test's output path: <state>.png.

test.use({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });

async function open(page: import("@playwright/test").Page, state: string) {
  await page.goto(`${fixture("task-move-dialog")}?state=${state}&theme=dark`);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await nextFrames(page, 6);
  return dialog;
}

async function picture(
  page: import("@playwright/test").Page,
  testInfo: import("@playwright/test").TestInfo,
  name: string,
) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

test("answering the last choice enables Move", async ({ page }, testInfo) => {
  const dialog = await open(page, "choices");
  const move = dialog.getByTestId("task-move-start");
  await expect(dialog.getByTestId("task-move-choices-left")).toHaveText(
    "2 choices left",
  );
  await expect(move).toBeDisabled();
  await picture(page, testInfo, "choices");

  // What does not fit scrolls inside the body, never under the footer.
  const body = dialog.getByTestId("task-move-overview");
  expect(
    await body.evaluate(
      (element) =>
        getComputedStyle(element).overflowY === "auto" &&
        element.scrollHeight > element.clientHeight,
    ),
  ).toBe(true);
  await body.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(dialog.getByText(/This cannot be undone/)).toBeInViewport();

  await dialog
    .getByRole("radio", { name: /Move its last synced copy/ })
    .click();
  await expect(move).toBeDisabled();
  await dialog.getByRole("radio", { name: /Copy it to build-box-01/ }).click();
  await expect(dialog.getByTestId("task-move-choices-left")).toHaveText("");
  await expect(move).toBeEnabled();
});

test("a shared agent over the size limit blocks the move", async ({
  page,
}, testInfo) => {
  const dialog = await open(page, "blocker");
  await expect(dialog.getByTestId("task-move-blocker")).toHaveText(
    "Bisect checkout-api deploys (214 MB): its history is too large to move. Delete it or make it private, then move.",
  );
  await expect(dialog.getByTestId("task-move-start")).toBeDisabled();
  await picture(page, testInfo, "blocker");
});

for (const state of ["checking", "clean", "change", "outdated", "limits"]) {
  test(`draws the ${state} state`, async ({ page }, testInfo) => {
    const dialog = await open(page, state);
    if (state === "clean") {
      await expect(dialog.getByTestId("task-move-start")).toBeEnabled();
    }
    if (state === "checking") {
      await expect(dialog.getByTestId("task-move-checking")).toBeVisible();
    }
    if (state === "change") {
      await expect(dialog.getByTestId("task-move-crumb")).toHaveText(
        "Move to Acme Platform",
      );
    }
    if (state === "outdated") {
      await expect(dialog).toContainText("needs an update to take part");
    }
    if (state === "limits") {
      await expect(dialog).toContainText("Stays behind");
    } else {
      await expect(dialog).not.toContainText("Stays behind");
    }
    await picture(page, testInfo, state);
  });
}
