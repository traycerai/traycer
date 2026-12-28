import { expect, test, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// Where a shell runs, as its surfaces lay it out: its host stays in view beside
// a title too long for the row, and its details open on the host however long
// the command is.

const SANDBOX_NAME = "Host source checks and build comparison";

async function openBackground(page: Page): Promise<void> {
  await page.goto(fixture("managed-command-host-label"));
  await page.getByRole("button", { name: /^Background/ }).click();
  await nextFrames(page, 2);
}

async function openDetails(page: Page): Promise<void> {
  await page.goto(`${fixture("managed-command-host-label")}?view=output`);
  await page.getByTestId("managed-command-output-details").click();
  await expect(
    page.getByTestId("managed-command-output-details-host"),
  ).toHaveText(SANDBOX_NAME);
}

test.describe("a narrow pane with a mouse", () => {
  test.use({ viewport: { width: 375, height: 640 } });

  test("a long title is cut before the shell's host is", async ({ page }) => {
    await openBackground(page);
    const row = page.getByTestId(
      "managed-command-background-row-monitor-sandbox",
    );
    const pill = row.getByTestId("managed-command-host-pill-host-sandbox");
    const rowBox = await boxOf(row);
    const pillBox = await boxOf(pill);
    expect(pillBox.width).toBeGreaterThan(80);
    expect(pillBox.x + pillBox.width).toBeLessThanOrEqual(
      rowBox.x + rowBox.width,
    );
    const title = row.getByText(/^Monitor · pinned Linux/);
    expect(
      await title.evaluate((node) => node.scrollWidth > node.clientWidth),
    ).toBe(true);
  });
});

test.describe("a phone", () => {
  test.use({
    viewport: { width: 375, height: 640 },
    hasTouch: true,
    isMobile: true,
  });

  test("the shell's host is on its own line, uncut", async ({ page }) => {
    await openBackground(page);
    const row = page.getByTestId(
      "managed-command-background-row-monitor-sandbox",
    );
    const name = row.getByText(SANDBOX_NAME, { exact: true });
    const title = row.getByText(/^Monitor · pinned Linux/);
    const titleBox = await boxOf(title);
    expect((await boxOf(name)).y).toBeGreaterThanOrEqual(
      titleBox.y + titleBox.height,
    );
    // Cut at its own column, not run under the time beside it.
    expect(
      await title.evaluate((node) => node.scrollWidth > node.clientWidth),
    ).toBe(true);
    expect(
      await name.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  });
});

for (const viewport of [
  { width: 1000, height: 300 },
  { width: 360, height: 640 },
]) {
  test.describe(`a ${String(viewport.width)}x${String(viewport.height)} window`, () => {
    test.use({ viewport });

    test("the details open on the host, above a command longer than the window", async ({
      page,
    }) => {
      await openDetails(page);
      const host = page.getByTestId("managed-command-output-details-host");
      const command = page.getByTestId(
        "managed-command-output-details-command",
      );
      await expect(host).toBeInViewport({ ratio: 1 });
      const hostBox = await boxOf(host);
      expect(hostBox.y + hostBox.height).toBeLessThanOrEqual(
        (await boxOf(command)).y,
      );
      expect(
        await command.evaluate((node) => node.scrollHeight),
      ).toBeGreaterThan(viewport.height);
      const relaunch = page.getByTestId(
        "managed-command-output-details-relaunch",
      );
      await relaunch.scrollIntoViewIfNeeded();
      await expect(relaunch).toBeInViewport({ ratio: 1 });
    });
  });
}
