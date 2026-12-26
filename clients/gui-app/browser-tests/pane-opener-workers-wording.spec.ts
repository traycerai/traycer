import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The pane opener and the tab it opens say "Workers" and "Worker office", in
// dark, never "Agents" or "Agent office". Each test attaches a screenshot.

test.use({ viewport: { width: 900, height: 640 } });

test("the pane opener lists Bots, Threads, Workers and Worker office", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("pane-opener-workers-wording"));
  const opener = page.getByTestId("pane-opener");
  await expect(
    opener.getByRole("combobox", { name: "Open into pane" }),
  ).toBeVisible();
  for (const name of ["Bots", "Threads", "Workers", "Worker office"]) {
    await expect(
      opener.getByRole("option", { name, exact: true }),
    ).toBeVisible();
  }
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

test("the Workers sub-page names only working rows and offers no creation row", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("pane-opener-workers-wording"));
  const opener = page.getByTestId("pane-opener");
  await opener.getByRole("option", { name: "Workers" }).click();

  await expect(opener.getByPlaceholder("Workers")).toBeVisible();
  for (const title of ["Idle worker", "Running worker", "Background worker"]) {
    await expect(opener.getByText(title, { exact: true })).toBeVisible();
  }
  await expect(
    opener.getByRole("status", { name: "Working", exact: true }),
  ).toBeVisible();
  await expect(
    opener.getByRole("status", { name: "Working in background" }),
  ).toBeVisible();
  await expect(opener.getByRole("status")).toHaveCount(2);
  await expect(opener.getByText("New agent (messages)")).toHaveCount(0);
  await expect(opener.getByText("New bot")).toHaveCount(0);

  await opener.getByRole("button", { name: "Back" }).click();
  await opener.getByRole("option", { name: "Bots", exact: true }).click();
  await expect(opener.getByRole("option", { name: "New bot" })).toBeVisible();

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
    .getByRole("option", { name: "Worker office" })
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
