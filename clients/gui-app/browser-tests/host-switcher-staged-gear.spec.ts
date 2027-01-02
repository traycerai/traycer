import { expect, test, type Locator, type Page } from "@playwright/test";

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

interface ChoiceNameGeometry {
  readonly option: {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly height: number;
  };
  readonly name: {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
    readonly height: number;
    readonly scrollWidth: number;
    readonly clientWidth: number;
    readonly whiteSpace: string;
    readonly overflowX: string;
    readonly textOverflow: string;
  };
}

async function readChoiceNameGeometry(
  name: Locator,
): Promise<ChoiceNameGeometry> {
  return name.evaluate((element) => {
    if (!(element instanceof HTMLElement)) {
      throw new Error("the host name has no HTML box");
    }
    const option = element.closest('[role="option"]');
    if (!(option instanceof HTMLElement)) {
      throw new Error("the host name is outside its option");
    }
    const nameBox = element.getBoundingClientRect();
    const optionBox = option.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return {
      option: {
        left: optionBox.left,
        right: optionBox.right,
        top: optionBox.top,
        bottom: optionBox.bottom,
        height: optionBox.height,
      },
      name: {
        left: nameBox.left,
        right: nameBox.right,
        top: nameBox.top,
        bottom: nameBox.bottom,
        height: nameBox.height,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        whiteSpace: style.whiteSpace,
        overflowX: style.overflowX,
        textOverflow: style.textOverflow,
      },
    };
  });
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

async function boxOf(locator: Locator): Promise<{
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

function hostRow(page: Page, hostId: string): Locator {
  const option = page.getByTestId(`settings-host-switcher-option-${hostId}`);
  return page.locator('[data-slot="host-choice-row"]').filter({ has: option });
}

async function openDemoPicker(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
  rightAligned: boolean,
): Promise<void> {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: "dark" });
  const alignment = rightAligned ? "&right=1" : "";
  await page.goto(
    `${fixture("host-switcher-picker-viewport")}?demo=1${alignment}`,
  );
  await page.getByTestId("settings-host-switcher").click();
  await page.getByRole("button", { name: "Browse all hosts" }).click();
  await expect(page.getByRole("listbox", { name: "Hosts" })).toBeVisible();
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

test("every row of the composer's picker starts on one icon column and one text column", async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORT);
  await page.goto(fixture("host-picker-composer-footer"));
  await page.getByRole("button", { name: /^Host: Pro/ }).click();
  const popup = page.getByTestId("settings-host-switcher-list");
  await expect(popup).toBeVisible();
  // The popup scales in, and a row measured mid-scale is off its column.
  await popup.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );

  const rows = [
    popup.getByRole("option").first(),
    popup.getByRole("button", { name: "Browse all hosts" }),
    popup.getByTestId("host-switcher-new-sandbox-team:acme"),
    popup.getByTestId("host-switcher-manage-sandboxes"),
  ];
  const columns = await Promise.all(
    rows.map((row) =>
      row.evaluate((element) => {
        const icon = element.querySelector("svg");
        if (icon === null) throw new Error("a picker row has no icon");
        const walker = element.ownerDocument.createTreeWalker(
          element,
          NodeFilter.SHOW_TEXT,
        );
        const text = walker.nextNode();
        if (text === null) throw new Error("a picker row has no text");
        const range = element.ownerDocument.createRange();
        range.selectNodeContents(text);
        return {
          icon: Math.round(icon.getBoundingClientRect().left),
          text: Math.round(range.getBoundingClientRect().left),
        };
      }),
    ),
  );
  expect(columns).toHaveLength(4);
  for (const column of columns) expect(column).toEqual(columns[0]);

  const edges = await popup.evaluate((element) => ({
    heading: Math.round(
      element.querySelector("h3")?.getBoundingClientRect().left ?? -1,
    ),
    configuration: Math.round(
      element
        .querySelector('[aria-label="Sandbox configuration"]')
        ?.getBoundingClientRect().left ?? -2,
    ),
  }));
  const connect = await popup
    .getByRole("button", { name: "Connect a computer" })
    .boundingBox();
  if (connect === null) throw new Error("Connect a computer did not lay out");
  expect(Math.abs(connect.x - columns[0].icon)).toBeLessThanOrEqual(1);
  // A glyph is centred in its box, so its edge may land on the half pixel.
  expect(Math.abs(edges.heading - columns[0].icon)).toBeLessThanOrEqual(1);
  expect(Math.abs(edges.configuration - columns[0].icon)).toBeLessThanOrEqual(
    1,
  );
});

test("a long payer fits below the new sandbox label in a narrow picker", async ({
  page,
}) => {
  const team = "AcmeInternationalInfrastructureOperationsAndEngineering";
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto(fixture("host-picker-composer-footer") + "?team=" + team);
  await page.getByRole("button", { name: /^Host: Pro/ }).click();
  const row = page.getByTestId("host-switcher-new-sandbox-team:acme");
  const payer = row.getByText(`Uses ${team}'s credits`, { exact: true });
  await expect(payer).toBeInViewport({ ratio: 1 });
  const label = row.getByText(`New ${team} sandbox`, { exact: true });
  await expect(label).toBeVisible();
  const geometry = await payer.evaluate((e) => {
    const title = e.previousElementSibling;
    if (!title) throw new Error("missing offer label");
    return {
      top: e.getBoundingClientRect().top,
      bottom: title.getBoundingClientRect().bottom,
      scroll: e.scrollWidth,
      width: e.clientWidth,
      height: e.clientHeight,
      content: e.scrollHeight,
    };
  });
  expect(geometry.top).toBeGreaterThanOrEqual(geometry.bottom);
  expect(geometry.scroll).toBeLessThanOrEqual(geometry.width);
  expect(geometry.content).toBeLessThanOrEqual(geometry.height);
});

test("the new-sandbox offer is one line and its terms open from the info button", async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORT);
  await page.goto(fixture("host-picker-composer-footer"));
  await page.getByRole("button", { name: /^Host: Pro/ }).click();
  const popup = page.getByTestId("settings-host-switcher-list");
  const offer = popup.getByTestId("host-switcher-new-sandbox-team:acme");
  const host = popup.getByRole("option").first();
  const rowHeights = await popup.evaluate((element) => {
    const offerRow = element.querySelector<HTMLElement>(
      '[data-testid="host-switcher-new-sandbox-team:acme"]',
    );
    const hostRow = element.querySelector<HTMLElement>('[role="option"]');
    if (offerRow === null || hostRow === null)
      throw new Error("the picker rows did not lay out");
    return {
      offer: offerRow.getBoundingClientRect().height,
      host: hostRow.getBoundingClientRect().height,
    };
  });
  expect(Math.abs(rowHeights.offer - rowHeights.host)).toBeLessThanOrEqual(1);

  const label = await boxOf(
    offer.getByText("New Acme sandbox", { exact: true }),
  );
  const payer = await boxOf(
    offer.getByText("Uses Acme's credits", { exact: true }),
  );
  expect(payer.y).toBeLessThan(label.y + label.height);
  expect(payer.x).toBeGreaterThanOrEqual(label.x + label.width);
  await expect(offer).toContainText("uses Acme's credits");

  const terms = page.getByTestId("host-switcher-new-sandbox-terms");
  const info = popup.getByRole("button", {
    name: "Details for New Acme sandbox",
  });
  await expect(terms).toHaveCount(0);
  await info.hover();
  await expect(terms).toBeVisible();
  await expect(terms.getByRole("term")).toHaveText([
    "System",
    "Size",
    "While awake",
    "Paid from",
  ]);
  await expect(terms.getByRole("definition")).toHaveText([
    "Linux",
    "2 vCPU · 4 GB, grows to 16 vCPU · 64 GB RAM",
    "$0.14–$1.44 / hour",
    "Acme's credits",
  ]);
  await expect(terms).toBeInViewport({ ratio: 1 });
  await host.hover();
  await expect(terms).toHaveCount(0);

  // Focus stays in the search field: Escape closes the hovered card only.
  const search = popup.getByPlaceholder("Search computers and sandboxes");
  await expect(search).toBeFocused();
  await info.hover();
  await expect(terms).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(terms).toHaveCount(0);
  await expect(popup).toBeVisible();
  await expect(search).toBeFocused();

  // A host's card and this one are never open together.
  await host.hover();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowRight");
  const hostCard = page.locator('[data-slot="host-choice-card"]');
  await expect(hostCard).toBeVisible();
  await info.hover();
  await expect(terms).toBeVisible();
  await expect(hostCard).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(terms).toHaveCount(0);
  await expect(popup).toBeVisible();

  // A press on a hovered card keeps it; leaving no longer closes it.
  await host.hover();
  await info.hover();
  await expect(terms).toBeVisible();
  await info.click();
  await expect(terms).toBeVisible();
  await host.hover();
  await expect(terms).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(terms).toHaveCount(0);
  await expect(popup).toBeVisible();

  // The other order: a pinned card gives way to a host's hovered card, and
  // focus it held comes back into the picker.
  await info.click();
  await expect(terms).toBeVisible();
  await terms.click();
  await popup.getByRole("option", { name: /^Air/ }).hover();
  await popup.getByRole("button", { name: "Details for Air" }).hover();
  await expect(hostCard).toBeVisible();
  await expect(terms).toHaveCount(0);
  await expect(info).toBeFocused();
});

test("a short window keeps every filter on one line and more than one host in view", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 340 });
  await page.goto(`${fixture("host-switcher-picker-viewport")}?many=1`);
  await page.getByRole("button", { name: /Settings host: Air/ }).click();
  await page.getByRole("button", { name: "Browse all hosts" }).click();

  const filters = page.getByRole("group", { name: "Filter by type" });
  const chips = await filters
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().top),
    );
  expect(chips).toHaveLength(5);
  expect(new Set(chips).size).toBe(1);
  await expect(
    filters.getByRole("button", { name: "Agent sandboxes" }),
  ).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("280 hosts")).toBeInViewport({ ratio: 1 });

  const hostList = page.getByRole("listbox", { name: "Hosts" });
  const rows = hostList.getByRole("option");
  await expect(rows.nth(0)).toBeInViewport({ ratio: 1 });
  await expect(rows.nth(1)).toBeInViewport({ ratio: 1 });
  const listBox = await hostList.boundingBox();
  const secondRow = await rows.nth(1).boundingBox();
  if (listBox === null || secondRow === null)
    throw new Error("the host list did not lay out");
  expect(secondRow.y + secondRow.height).toBeLessThanOrEqual(
    listBox.y + listBox.height,
  );
  await expect(page.getByTestId("settings-host-switcher-add")).toBeInViewport({
    ratio: 1,
  });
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

  const firstName = firstRow.locator('[data-slot="host-choice-name"]');
  await expect(firstName).toBeVisible();
  const fullName = (await firstName.textContent())?.trim() ?? "";
  expect(fullName.length).toBeGreaterThan(100);
  await expect(page.getByRole("option", { name: fullName })).toBeVisible();
  const nameGeometry = await readChoiceNameGeometry(firstName);
  expect(nameGeometry.name.whiteSpace).toBe("nowrap");
  expect(nameGeometry.name.overflowX).toBe("hidden");
  expect(nameGeometry.name.textOverflow).toBe("ellipsis");
  expect(nameGeometry.name.scrollWidth).toBeGreaterThan(
    nameGeometry.name.clientWidth,
  );
  expect(nameGeometry.option.height).toBeLessThan(44);
  expect(nameGeometry.name.left).toBeGreaterThanOrEqual(
    nameGeometry.option.left,
  );
  expect(nameGeometry.name.right).toBeLessThanOrEqual(
    nameGeometry.option.right,
  );
  expect(nameGeometry.name.top).toBeGreaterThanOrEqual(nameGeometry.option.top);
  expect(nameGeometry.name.bottom).toBeLessThanOrEqual(
    nameGeometry.option.bottom,
  );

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

test("hovering a host info button opens the right card after 500ms without moving the row", async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  await openDemoPicker(page, { width: 900, height: 600 }, false);

  const sandbox = hostRow(page, "compact-sandbox");
  const info = sandbox.getByRole("button", {
    name: "Details for Preview sandbox",
  });
  const card = page.locator('[data-slot="host-choice-card"]');
  const selected = hostRow(page, "compact-pro");
  const before = await boxOf(sandbox);

  await sandbox.hover();
  await expect(info).toHaveCSS("opacity", "1");
  await expect(card).toBeHidden();
  await info.hover();
  await page.clock.runFor(499);
  await expect(card).toBeHidden();
  await page.clock.runFor(1);
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("role", "dialog");
  await expect(card).toHaveAccessibleName("Details for Preview sandbox");
  await expect(card).toContainText("Paid from");
  await expect(card).toContainText("Your credits");

  const sandboxBox = await boxOf(sandbox);
  const cardBox = await boxOf(card);
  expect(sandboxBox).toEqual(before);
  expect(cardBox.x).toBeGreaterThanOrEqual(sandboxBox.x + sandboxBox.width);
  expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(900);
  expect(cardBox.y).toBeGreaterThanOrEqual(0);
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(600);
  await expect(
    sandbox.getByRole("option", { name: "Preview sandbox" }),
  ).toHaveAttribute("aria-selected", "false");
  await expect(selected.getByRole("option", { name: "Pro" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(selected.locator("svg.lucide-check")).toHaveCount(1);
  await expect(page.getByTestId("host-switcher-picker-last-action")).toHaveText(
    "none",
  );

  await card.hover();
  await page.clock.runFor(151);
  await expect(card).toBeVisible();
  await expect(
    sandbox.getByRole("option", { name: "Preview sandbox" }),
  ).toHaveAttribute("aria-selected", "false");
  await expect(selected.locator("svg.lucide-check")).toHaveCount(1);

  const local = hostRow(page, "compact-pro");
  const localBadge = local.locator('[data-slot="host-choice-local"]');
  await expect(localBadge).toHaveText("Local");
  await expect(
    hostRow(page, "compact-air").locator('[data-slot="host-choice-local"]'),
  ).toHaveCount(0);
  const localNameBox = await boxOf(
    local.locator('[data-slot="host-choice-name"]'),
  );
  const localBadgeBox = await boxOf(localBadge);
  expect(localBadgeBox.x).toBeGreaterThanOrEqual(
    localNameBox.x + localNameBox.width,
  );

  await page.clock.runFor(200);
  const screenshotPath = testInfo.outputPath("info-host-choice-right-dark.png");
  await page.screenshot({ path: screenshotPath });
  await testInfo.attach("info-host-choice-right-dark", {
    path: screenshotPath,
    contentType: "image/png",
  });
});

test("the card flips to the left of a right-edge host row and stays in the viewport", async ({
  page,
}, testInfo) => {
  await openDemoPicker(page, { width: 1000, height: 700 }, true);
  const row = hostRow(page, "compact-sandbox");
  const info = row.getByRole("button", { name: "Details for Preview sandbox" });
  await info.hover();
  await expect(page.locator('[data-slot="host-choice-card"]')).toBeVisible({
    timeout: 1000,
  });

  const rowBox = await boxOf(row);
  const card = page.locator('[data-slot="host-choice-card"]');
  const cardBox = await boxOf(card);
  expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(rowBox.x);
  expect(cardBox.x).toBeGreaterThanOrEqual(0);
  expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(1000);
  expect(cardBox.y).toBeGreaterThanOrEqual(0);
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(700);

  await nextFrames(page, 3);
  const screenshotPath = testInfo.outputPath("info-host-choice-left-dark.png");
  await page.screenshot({ path: screenshotPath });
  await testInfo.attach("info-host-choice-left-dark", {
    path: screenshotPath,
    contentType: "image/png",
  });
});

test("ArrowRight opens details for a highlighted disabled row and Escape closes details first", async ({
  page,
}) => {
  await openDemoPicker(page, { width: 800, height: 600 }, false);
  const option = page.getByTestId(
    "settings-host-switcher-option-compact-offline",
  );
  const row = hostRow(page, "compact-offline");
  await expect(option).toBeDisabled();
  await expect(option).toHaveAttribute("aria-disabled", "true");

  const search = page.getByRole("combobox", { name: "Search hosts" });
  await search.fill("Build Mac");
  await page.keyboard.press("ArrowDown");
  const optionId = await option.getAttribute("id");
  if (optionId === null) throw new Error("the offline option has no id");
  await expect(search).toHaveAttribute("aria-activedescendant", optionId);
  await expect(row).toHaveAttribute("data-highlighted", "true");
  await page.keyboard.press("ArrowRight");

  const card = page.getByRole("dialog", { name: "Details for Build Mac" });
  await expect(card).toBeVisible();
  await expect(search).toBeFocused();
  await expect(page.getByTestId("host-switcher-picker-last-action")).toHaveText(
    "none",
  );
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(page.getByRole("listbox", { name: "Hosts" })).toBeVisible();
  await expect(search).toBeFocused();
  await expect(page.getByTestId("host-switcher-picker-last-action")).toHaveText(
    "none",
  );
});

test.describe("touch host info", () => {
  test.use({
    viewport: { width: 800, height: 600 },
    hasTouch: true,
    isMobile: true,
  });

  test("tapping the info button toggles details without selecting the host", async ({
    page,
  }) => {
    await openDemoPicker(page, { width: 800, height: 600 }, false);
    const sandbox = hostRow(page, "compact-sandbox");
    const info = sandbox.getByRole("button", {
      name: "Details for Preview sandbox",
    });
    const card = page.getByRole("dialog", {
      name: "Details for Preview sandbox",
    });
    await expect(info).toBeVisible();
    await info.tap();
    await expect(card).toBeVisible();
    await info.tap();
    await expect(card).toBeHidden();
    await expect(
      sandbox.getByRole("option", { name: "Preview sandbox" }),
    ).toHaveAttribute("aria-selected", "false");
    await expect(
      hostRow(page, "compact-pro").getByRole("option", { name: "Pro" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByTestId("host-switcher-picker-last-action"),
    ).toHaveText("none");
  });
});

test("compact rows keep full accessible names, one cue and a selected-only check", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 800, height: 390 });
  await page.goto(`${fixture("host-switcher-picker-viewport")}?demo=1`);
  await page.getByTestId("settings-host-switcher").click();
  await page.getByRole("button", { name: "Browse all hosts" }).click();

  const rows = page.getByRole("listbox", { name: "Hosts" }).getByRole("option");
  await expect(rows).toHaveCount(5);
  const cases = [
    { id: "compact-pro", name: "Pro", selected: true },
    { id: "compact-air", name: "Air", selected: false },
    { id: "compact-sandbox", name: "Preview sandbox", selected: false },
    { id: "compact-offline", name: "Build Mac", selected: false },
    {
      id: "compact-long",
      name: "Remote workstation · East region · Preview environment",
      selected: false,
    },
  ] as const;
  for (const choice of cases) {
    const option = page.getByTestId(
      `settings-host-switcher-option-${choice.id}`,
    );
    const name = option.locator('[data-slot="host-choice-name"]');
    await expect(name).toHaveText(choice.name);
    await expect(page.getByRole("option", { name: choice.name })).toBeVisible();
    await expect(option).toHaveAttribute(
      "aria-selected",
      String(choice.selected),
    );
    if (choice.id === "compact-offline") {
      await expect(option).toBeDisabled();
      await expect(option).toHaveAttribute("aria-disabled", "true");
    }
    expect(
      await option.locator('[data-slot="host-choice-cue"]').count(),
    ).toBeLessThanOrEqual(1);
    const geometry = await readChoiceNameGeometry(name);
    expect(geometry.option.height).toBeLessThan(44);
    expect(geometry.name.left).toBeGreaterThanOrEqual(geometry.option.left);
    expect(geometry.name.right).toBeLessThanOrEqual(geometry.option.right);
    expect(geometry.name.bottom - geometry.name.top).toBeLessThanOrEqual(24);
    expect(geometry.name.whiteSpace).toBe("nowrap");
    expect(geometry.name.overflowX).toBe("hidden");
    expect(geometry.name.textOverflow).toBe("ellipsis");
    if (choice.id === "compact-long") {
      expect(geometry.name.scrollWidth).toBeGreaterThan(
        geometry.name.clientWidth,
      );
    }
  }

  const local = page.getByTestId("settings-host-switcher-option-compact-pro");
  await expect(local.locator('[data-slot="host-choice-local"]')).toHaveText(
    "Local",
  );
  await expect(local).toHaveAccessibleName(/This computer/);
  const sandbox = page.getByTestId(
    "settings-host-switcher-option-compact-sandbox",
  );
  const sandboxDetails = sandbox.locator(
    '[data-slot="host-choice-description"]',
  );
  await expect(sandboxDetails).toContainText("uses your credits");
  await expect(sandboxDetails).toContainText(/\d/u);
  await expect(sandbox.locator('[data-slot="host-choice-cue"]')).toHaveCount(1);
  await expect(local.locator("svg.lucide-check")).toHaveCount(1);
  await expect(page.locator("[role=option] svg.lucide-check")).toHaveCount(1);
  await nextFrames(page, 4);
  const screenshotPath = testInfo.outputPath("compact-host-picker-800x390.png");
  await page.screenshot({ path: screenshotPath });
  await testInfo.attach("compact-host-picker-800x390", {
    path: screenshotPath,
    contentType: "image/png",
  });
});

for (const width of [390, 1280]) {
  test(`a 1.x computer explains its disabled picker row and info at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture("host-switcher-picker-viewport")}?demo=1&old=1`);
    await page.getByTestId("settings-host-switcher").click();
    await page.getByRole("button", { name: "Browse all hosts" }).click();
    const online = hostRow(page, "connectable");
    await expect(online.getByRole("option")).toBeDisabled();
    await expect(hostRow(page, "offline")).toContainText("Offline");
    await expect(online).toContainText("Update required");
    await online.hover();
    await online.getByRole("button", { name: "Details for Linux" }).hover();
    const info = page.getByRole("dialog", { name: "Details for Linux" });
    await expect(info).toContainText("Update required");
    await expect(info).not.toContainText(/Reported reachable|Unavailable/);
  });
}

test("the selected destination shows its distinguishing suffix at 320px", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(fixture("host-picker-composer-footer") + "?destination");
  const trigger = page.getByTestId("task-destination");
  for (const side of ["East", "West"]) {
    const name = "platform-engineering / Production North America " + side;
    if (side === "West") {
      await trigger.click();
      await page.getByRole("menuitem", { name }).click();
    }
    await expect(trigger).toHaveAccessibleName(name);
    const fits = await trigger.evaluate(async (node) => {
      await document.fonts.ready;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return (
        text.left >= Math.max(0, box.left) &&
        text.right <= Math.min(innerWidth, box.right) &&
        text.top >= box.top &&
        text.bottom <= box.bottom
      );
    });
    expect(fits).toBe(true);
  }
});
