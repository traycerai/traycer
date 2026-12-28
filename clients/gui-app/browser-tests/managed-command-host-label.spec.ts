import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// Where a shell runs, as its surfaces lay it out: its host stays in view beside
// a title too long for the row, and its details open on the host however long
// the command is.

const SANDBOX_NAME = "Host source checks and build comparison";
/** Shell headers holding the most they can: `?view=crowded`. */
const CROWDED_SURFACES = [
  "start-card",
  "restart-card",
  "resume-card",
  "start-row",
  "restart-row",
  "resume-row",
];
const HOST_SURFACES = [
  "start-card-monitor-sandbox",
  "start-card-monitor-deleted",
  "queued-message-row",
];

async function openBackground(page: Page): Promise<void> {
  await page.goto(fixture("managed-command-host-label"));
  await page.getByRole("button", { name: /^Background/ }).click();
  await nextFrames(page, 2);
}

/** Presses Tab until `control` has the focus, as a keyboard user would. */
async function tabTo(page: Page, control: Locator): Promise<void> {
  for (let presses = 0; presses < 4; presses += 1) {
    await page.keyboard.press("Tab");
    if (await control.evaluate((node) => node === document.activeElement)) {
      return;
    }
  }
  throw new Error("Tab did not reach the control");
}

/** The cube that tells a sandbox's name from a command is drawn whole. */
async function expectSandboxCube(surface: Locator): Promise<void> {
  await expect(surface.getByRole("img", { name: "Sandbox" })).toBeInViewport({
    ratio: 1,
  });
}

/** Every character of the host's name is inside the box that shows it. */
async function expectUncutHost(surface: Locator): Promise<void> {
  await expectSandboxCube(surface);
  const name = surface.getByText(SANDBOX_NAME, { exact: true });
  await expect(name).toBeVisible();
  const cut = await name.evaluate((node) => {
    const text = document.createRange();
    text.selectNodeContents(node);
    const drawn = text.getBoundingClientRect();
    let box: Element | null = node;
    while (box !== null) {
      const edge = box.getBoundingClientRect();
      const clips = getComputedStyle(box).overflowX !== "visible";
      if (
        clips &&
        (drawn.right > edge.right + 0.5 || drawn.bottom > edge.bottom + 0.5)
      ) {
        return box.className;
      }
      box = box.parentElement;
    }
    return null;
  });
  expect(cut).toBeNull();
}

async function openCrowded(page: Page): Promise<void> {
  await page.goto(`${fixture("managed-command-host-label")}?view=crowded`);
  await expect(page.getByTestId("resume-row")).toBeVisible();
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

  test("a full header leaves room for the shell's title and host", async ({
    page,
  }) => {
    await openCrowded(page);
    for (const surface of CROWDED_SURFACES) {
      const card = page.getByTestId(surface);
      const host = card.getByText(SANDBOX_NAME, { exact: true });
      const title = card.getByText(/pinned Linux host/).first();
      expect((await boxOf(host)).width).toBeGreaterThan(80);
      expect((await boxOf(title)).width).toBeGreaterThan(80);
      expect((await boxOf(card)).height).toBeLessThan(80);
    }
  });

  test("Tab reaches the full name of a cut host", async ({ page }) => {
    await openCrowded(page);
    for (const surface of CROWDED_SURFACES) {
      const door = page
        .getByTestId(surface)
        .getByRole("button", { name: /^Open in tab/ });
      await tabTo(page, door);
      const tooltip = page.getByRole("tooltip");
      await expect(tooltip).toHaveCount(1);
      await expect(tooltip).toContainText(`On ${SANDBOX_NAME}`);
    }
  });

  test("a cut host name keeps its sandbox cube", async ({ page }) => {
    await openBackground(page);
    for (const surface of [
      "managed-command-background-row-monitor-sandbox",
      ...HOST_SURFACES,
    ]) {
      await expectSandboxCube(page.getByTestId(surface));
    }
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
    await expectUncutHost(row);
  });

  // A tooltip needs a pointer that hovers, and a deleted shell opens nothing.
  for (const surface of HOST_SURFACES) {
    test(`the shell's host is uncut in ${surface}`, async ({ page }) => {
      await page.goto(fixture("managed-command-host-label"));
      await expectUncutHost(page.getByTestId(surface));
    });
  }

  test("a full header leaves the shell's host uncut, on four lines at most", async ({
    page,
  }) => {
    await openCrowded(page);
    for (const surface of CROWDED_SURFACES) {
      const card = page.getByTestId(surface);
      await expectUncutHost(card);
      expect((await boxOf(card)).height).toBeLessThan(100);
    }
  });

  test("a short shell on the chat's own host keeps one line", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await openCrowded(page);
    const card = page.getByTestId("start-plain");
    await expect(card.getByText("Running")).toBeVisible();
    expect((await boxOf(card)).height).toBeLessThan(45);
  });

  test("a wrapped host leaves the queued text and Cancel in view", async ({
    page,
  }) => {
    await page.goto(fixture("managed-command-host-label"));
    const row = page.getByTestId("queued-message-row");
    await expectUncutHost(row);
    const box = row.getByTestId("queued-message-content-scroll");
    expect(
      await box.evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(0);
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
      await expectSandboxCube(host);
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
