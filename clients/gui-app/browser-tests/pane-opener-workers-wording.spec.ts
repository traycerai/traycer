import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The pane opener and the tab it opens say "Worker office", in dark, never "Agents" or "Agent office". Each test attaches a screenshot.

test.use({ viewport: { width: 900, height: 640 } });

test("the pane opener lists Bots, Threads, Bots in 3D and Worker office", async ({
  page,
}, testInfo) => {
  await page.goto(fixture("pane-opener-workers-wording"));
  const opener = page.getByTestId("pane-opener");
  await expect(
    opener.getByRole("combobox", { name: "Open into pane" }),
  ).toBeVisible();
  for (const name of ["Bots", "Threads", "Bots in 3D", "Worker office"]) {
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
