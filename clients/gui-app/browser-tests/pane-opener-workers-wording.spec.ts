import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The pane opener and the tab it opens say "Workers" and "Worker office", in
// dark, never "Agents" or "Agent office". Each test attaches a screenshot.

test.use({ viewport: { width: 900, height: 640 } });

test("the pane opener lists Workers and Worker office", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("pane-opener-workers-wording"));
  const opener = page.getByTestId("pane-opener");
  await expect(
    opener.getByRole("combobox", { name: "Open into pane" }),
  ).toBeVisible();
  await expect(opener.getByText("Workers", { exact: true })).toBeVisible();
  await expect(
    opener.getByText("Worker office", { exact: true }),
  ).toBeVisible();
  await expect(opener.getByText("Agents", { exact: true })).toHaveCount(0);
  await expect(opener.getByText("Agent office", { exact: true })).toHaveCount(
    0,
  );

  await nextFrames(page, 2);
  const shot = await page.screenshot();
  await testInfo.attach("pane-opener-dark.png", {
    body: shot,
    contentType: "image/png",
  });
});

test("the Workers sub-page names each worker's status", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("pane-opener-workers-wording"));
  const opener = page.getByTestId("pane-opener");
  await opener.getByText("Workers", { exact: true }).click();

  await expect(opener.getByPlaceholder("Workers")).toBeVisible();
  for (const title of ["Idle worker", "Running worker", "Background worker"]) {
    await expect(opener.getByText(title, { exact: true })).toBeVisible();
  }
  for (const status of [
    "Worker idle",
    "Worker in progress",
    "Worker working in background",
  ]) {
    await expect(opener.getByRole("status", { name: status })).toBeVisible();
  }
  await expect(opener.getByText("New agent (messages)")).toBeVisible();

  await nextFrames(page, 2);
  const shot = await page.screenshot();
  await testInfo.attach("pane-opener-workers-subpage-dark.png", {
    body: shot,
    contentType: "image/png",
  });
});

test("choosing Worker office opens a tab named Worker office", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("pane-opener-workers-wording"));
  await page
    .getByTestId("pane-opener")
    .getByText("Worker office", { exact: true })
    .click();

  await expect(page.getByRole("tab", { name: "Worker office" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Agent office" })).toHaveCount(0);

  await nextFrames(page, 2);
  const shot = await page.screenshot();
  await testInfo.attach("worker-office-tab-dark.png", {
    body: shot,
    contentType: "image/png",
  });
});
