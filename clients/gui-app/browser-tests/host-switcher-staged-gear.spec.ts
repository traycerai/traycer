import { expect, test, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// A staged sandbox's shape gear has to stay inside a narrow composer row,
// and the trigger has to cut a long shape name rather than push the gear
// out. jsdom has no boxes, so the class tokens that used to stand in for
// this live here. The fixture mounts the real HostSwitcher at 330px.

const VIEWPORT = { width: 1280, height: 720 } as const;

interface GearBoxes {
  readonly containerLeft: number;
  readonly containerRight: number;
  readonly gearLeft: number;
  readonly gearRight: number;
  readonly triggerRight: number;
  readonly scrollWidth: number;
  readonly clientWidth: number;
}

async function stagedLabel(page: Page): Promise<string> {
  const label = await page
    .getByTestId("host-switcher-staged-gear-stage")
    .getAttribute("data-staged-label");
  if (label === null || label.length === 0) {
    throw new Error("the fixture did not name its staged label");
  }
  return label;
}

async function readGear(page: Page, label: string): Promise<GearBoxes> {
  return page.evaluate((staged: string) => {
    const stage = document.querySelector(
      '[data-testid="host-switcher-staged-gear-stage"]',
    );
    const gear = document.querySelector(
      '[data-testid="host-switcher-staged-gear"]',
    );
    const trigger = document.querySelector(
      '[data-testid="settings-host-switcher"]',
    );
    if (
      !(stage instanceof HTMLElement) ||
      !(gear instanceof HTMLElement) ||
      !(trigger instanceof HTMLElement)
    ) {
      throw new Error("the staged gear row is missing a box");
    }
    const name = [...trigger.querySelectorAll("span")].find(
      (span) => span.childElementCount === 0 && span.textContent === staged,
    );
    if (!(name instanceof HTMLElement)) {
      throw new Error("the staged trigger label is missing");
    }
    const stageBox = stage.getBoundingClientRect();
    const gearBox = gear.getBoundingClientRect();
    const triggerBox = trigger.getBoundingClientRect();
    return {
      containerLeft: stageBox.left,
      containerRight: stageBox.right,
      gearLeft: gearBox.left,
      gearRight: gearBox.right,
      triggerRight: triggerBox.right,
      scrollWidth: name.scrollWidth,
      clientWidth: name.clientWidth,
    };
  }, label);
}

test.use({ viewport: VIEWPORT });

test("a long staged label truncates beside the gear, which stays inside the row", async ({
  page,
}) => {
  await page.goto(fixture("host-switcher-staged-gear"));
  const label = await stagedLabel(page);
  const trigger = page.getByRole("button", { name: `Host: ${label}` });
  await expect(trigger).toBeVisible();
  await nextFrames(page, 2);

  await expect
    .poll(async () => {
      const boxes = await readGear(page, label);
      return (
        boxes.gearLeft >= boxes.containerLeft &&
        boxes.gearRight <= boxes.containerRight &&
        boxes.triggerRight <= boxes.gearLeft &&
        boxes.scrollWidth > boxes.clientWidth
      );
    })
    .toBe(true);

  const boxes = await readGear(page, label);
  expect(boxes.gearLeft).toBeGreaterThanOrEqual(boxes.containerLeft);
  expect(boxes.gearRight).toBeLessThanOrEqual(boxes.containerRight);
  expect(boxes.triggerRight).toBeLessThanOrEqual(boxes.gearLeft);
  expect(boxes.scrollWidth).toBeGreaterThan(boxes.clientWidth);

  await expect(trigger).toHaveAccessibleName(`Host: ${label}`);
  await trigger.hover();
  await expect(page.getByRole("tooltip")).toHaveText(label);
});

test("a narrow viewport keeps the long host list bounded and its footer reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 390 });
  await page.goto(fixture("host-switcher-picker-viewport"));
  const trigger = page.getByRole("button", {
    name: /Settings host: Remote computer 01/,
  });
  await trigger.click();
  await page.getByRole("button", { name: "Browse all hosts" }).click();

  const popup = page.getByTestId("settings-host-switcher-list");
  const footer = page.getByTestId("settings-host-switcher-manage");
  const hostList = page.getByRole("listbox", { name: "Hosts" });
  const back = page.getByRole("button", { name: "Back to shortlist" });
  const heading = page.getByRole("heading", { name: "Choose a host" });
  const search = page.getByRole("combobox", { name: "Search hosts" });
  const filters = page.getByRole("group", { name: "Filter by type" });
  const firstRow = page.getByTestId(
    "settings-host-switcher-option-picker-host-01",
  );
  const lastRow = page.getByTestId(
    "settings-host-switcher-option-picker-host-32",
  );
  await expect(popup).toBeVisible();
  await expect(footer).toBeVisible();
  await expect(hostList).toBeVisible();
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect(back).toBeInViewport({ ratio: 1 });
  await expect(search).toBeInViewport({ ratio: 1 });
  await expect(filters).toBeInViewport({ ratio: 1 });
  await expect(firstRow).toBeInViewport({ ratio: 1 });
  await expect(footer).toBeInViewport({ ratio: 1 });

  const commandScrollTop = await popup
    .locator('[data-slot="command"]')
    .evaluate((command) => command.scrollTop);
  expect(commandScrollTop).toBe(0);

  const scrollRange = await hostList.evaluate(
    (list) => list.scrollHeight - list.clientHeight,
  );
  expect(scrollRange).toBeGreaterThan(0);

  await hostList.evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await expect(lastRow).toBeInViewport({ ratio: 1 });
  await expect(footer).toBeInViewport({ ratio: 1 });

  const boxes = await page.evaluate(() => {
    const popup = document.querySelector<HTMLElement>(
      '[data-testid="settings-host-switcher-list"]',
    );
    const footer = document.querySelector<HTMLElement>(
      '[data-testid="settings-host-switcher-manage"]',
    );
    if (popup === null || footer === null) {
      throw new Error("the picker or its management footer has no box");
    }
    const popupBox = popup.getBoundingClientRect();
    const footerBox = footer.getBoundingClientRect();
    return {
      popup: {
        left: popupBox.left,
        top: popupBox.top,
        right: popupBox.right,
        bottom: popupBox.bottom,
      },
      footer: {
        left: footerBox.left,
        top: footerBox.top,
        right: footerBox.right,
        bottom: footerBox.bottom,
      },
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  });

  expect(boxes.popup.left).toBeGreaterThanOrEqual(0);
  expect(boxes.popup.top).toBeGreaterThanOrEqual(0);
  expect(boxes.popup.right).toBeLessThanOrEqual(boxes.viewport.width);
  expect(boxes.popup.bottom).toBeLessThanOrEqual(boxes.viewport.height);
  expect(boxes.footer.left).toBeGreaterThanOrEqual(boxes.popup.left);
  expect(boxes.footer.right).toBeLessThanOrEqual(boxes.popup.right);
  expect(boxes.footer.top).toBeGreaterThanOrEqual(boxes.popup.top);
  expect(boxes.footer.bottom).toBeLessThanOrEqual(boxes.popup.bottom);

  const footerPoint = await centreOf(footer);
  await page.mouse.click(footerPoint.x, footerPoint.y);
  await expect(page.getByTestId("host-switcher-picker-last-action")).toHaveText(
    "manage-hosts",
  );
});

test("keyboard input requires a deliberate result move before Enter selects", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 390 });
  await page.goto(fixture("host-switcher-picker-viewport"));
  await page
    .getByRole("button", { name: /Settings host: Remote computer 01/ })
    .click();

  const footer = page.getByTestId("settings-host-switcher-manage");
  const heading = page.getByRole("heading", { name: "Choose a host" });
  const search = page.getByRole("combobox", { name: "Search hosts" });
  const browse = page.getByRole("button", { name: "Browse all hosts" });
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect(search).toBeInViewport({ ratio: 1 });
  await expect(browse).toBeInViewport({ ratio: 1 });
  await expect(footer).toBeInViewport({ ratio: 1 });

  await page.keyboard.press("Enter");
  await expect(page.getByTestId("host-switcher-picker-last-action")).toHaveText(
    "none",
  );

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("host-switcher-picker-last-action")).toHaveText(
    "selected:picker-host-02",
  );
});

test("a pointer pick selects the row under the pointer", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(fixture("host-switcher-picker-viewport"));
  await page
    .getByRole("button", { name: /Settings host: Remote computer 01/ })
    .click();
  await page.getByRole("button", { name: "Browse all hosts" }).click();
  await expect(page.getByRole("listbox", { name: "Hosts" })).toBeVisible();

  const option = page.getByTestId(
    "settings-host-switcher-option-picker-host-02",
  );
  await expect(option).toBeVisible();
  const point = await centreOf(option);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByTestId("host-switcher-picker-last-action")).toHaveText(
    "selected:picker-host-02",
  );
});
