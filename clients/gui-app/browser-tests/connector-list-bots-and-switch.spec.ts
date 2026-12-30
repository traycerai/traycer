import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  addTab,
  box,
  buttonIn,
  connectByKeyboard,
  connector,
  expectButtonsBelow,
  expectNothingBeyond,
  hold,
  item,
  open,
  openSettingsDialog,
  rows,
  tiles,
  yoursTab,
} from "./support/connector-list.ts";
import { boxOf, nextFrames, settledLayer } from "./support/fixtures.ts";

test("a row's tint plays once, not again when its part is opened again", async ({
  page,
}) => {
  await open(page, "one");
  await addTab(page).click();
  await connectByKeyboard(page, "slack", "Slack");
  await page.evaluate(() => {
    window.__connectorList?.finish("slack", "Acme", 3);
    window.dispatchEvent(new Event("focus"));
  });
  await expect(buttonIn(page, "slack", "More for Slack")).toBeVisible();
  const row = connector(page, "slack");
  const playing = (): Promise<number> =>
    row.evaluate((element) => element.getAnimations().length);
  await row.evaluate((element) =>
    Promise.all(element.getAnimations().map((each) => each.finished)),
  );

  await addTab(page).click();
  await yoursTab(page).click();
  await nextFrames(page, 2);

  expect(await playing()).toBe(0);
});

/** Scrolls the page's pane to its end. */
async function scrollToEnd(page: Page): Promise<void> {
  await page.locator("main").evaluate((main) => {
    main.scrollTop = main.scrollHeight;
  });
  await nextFrames(page, 2);
}

/** The band that keeps the switch: its bottom edge is where the list shows. */
const bar = (page: Page): Locator => page.getByRole("tablist").locator("..");

/** Whether everything painted inside the band is the band's own. */
function covers(page: Page): Promise<boolean> {
  return bar(page).evaluate((band) => {
    // Nothing shows through a band that paints no colour of its own.
    const ground = getComputedStyle(band).backgroundColor;
    if (/^rgba\(.*, 0\)$|^transparent$/.test(ground)) return false;
    const box = band.getBoundingClientRect();
    const across = [2, box.width / 4, box.width / 2, box.width - 2];
    const down = [2, box.height / 2, box.height - 2];
    return across.every((x) =>
      down.every((y) =>
        band.contains(document.elementFromPoint(box.x + x, box.y + y)),
      ),
    );
  });
}

/** How far below the switch's band `target` starts; negative is under it. */
async function below(page: Page, target: Locator): Promise<number> {
  const band = await boxOf(bar(page));
  return (await boxOf(target)).y - (band.y + band.height);
}

for (const [width, height] of [
  [1280, 800],
  [1280, 500],
  [390, 844],
]) {
  const size = `${String(width)}x${String(height)}`;

  test(`the switch stays in sight and opaque while the list scrolls at ${size}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, "twelve");
    // Your connectors is taller than every one of these windows.
    const pane = page.locator("main");
    expect(
      await pane.evaluate((main) => main.scrollHeight - main.clientHeight),
    ).toBeGreaterThan(0);
    const natural = (await boxOf(bar(page))).y;
    await scrollToEnd(page);

    // It rides up with the page until it reaches the top, and stays there.
    const scrolled = await pane.evaluate((main) => main.scrollTop);
    expect(scrolled).toBeGreaterThan(0);
    await expect(yoursTab(page)).toBeInViewport({ ratio: 1 });
    expect((await boxOf(bar(page))).y).toBeCloseTo(
      Math.max(0, natural - scrolled),
      0,
    );
    expect(await covers(page)).toBe(true);

    // The other part starts at its top at once, and so does this one again.
    await addTab(page).click();
    await nextFrames(page, 2);
    const chips = await below(
      page,
      page.getByRole("group", { name: "Category" }),
    );
    expect(chips).toBeGreaterThanOrEqual(0);
    expect(chips).toBeLessThan(24);

    await scrollToEnd(page);
    await yoursTab(page).click();
    await nextFrames(page, 2);
    const first = await below(page, rows(page).first());
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(24);

    await scrollToEnd(page);
    await addTab(page).click();
    await nextFrames(page, 2);
    const chipsAgain = await below(
      page,
      page.getByRole("group", { name: "Category" }),
    );
    expect(chipsAgain).toBeGreaterThanOrEqual(0);
    expect(chipsAgain).toBeLessThan(24);
  });

  test(`what takes focus is never under the switch at ${size}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, "twelve");
    await addTab(page).click();
    await tiles(page).last().getByRole("button").focus();

    // Backwards, up through every tile and chip, to the switch.
    const under: string[] = [];
    let steps = 0;
    for (; steps < 80; steps += 1) {
      await page.keyboard.press("Shift+Tab");
      const found = await page.evaluate(() => {
        const list = document.querySelector("[role=tablist]");
        const focused = document.activeElement;
        if (list === null || focused === null || list.contains(focused))
          return null;
        const band = list.parentElement?.getBoundingClientRect().bottom ?? 0;
        return {
          name: focused.getAttribute("aria-label") ?? focused.textContent,
          under: focused.getBoundingClientRect().top < band - 0.5,
        };
      });
      if (found === null) break;
      if (found.under) under.push(found.name);
    }
    expect(under).toEqual([]);
    expect(steps).toBeGreaterThan(await tiles(page).count());
    await expect(addTab(page)).toBeFocused();

    // Forwards again, down the whole of your connectors.
    await yoursTab(page).click();
    const count = await rows(page).count();
    const last = rows(page).nth(count - 1);
    await last.getByRole("button").first().focus();
    for (let back = 0; back < 40; back += 1) {
      await page.keyboard.press("Shift+Tab");
      if ((await page.locator("[role=tablist] :focus").count()) > 0) break;
      expect(await below(page, page.locator(":focus"))).toBeGreaterThanOrEqual(
        -0.5,
      );
    }
  });
}

test("Disconnect keeps its buttons in view, however many bots it names", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await open(page, "manyBots");
  await expect(buttonIn(page, "discord", "30 bots")).toBeVisible();

  await buttonIn(page, "discord", "More for Discord").click();
  await item(page, "Disconnect for Acme Team").click();

  const dialog = await settledLayer(page, page.getByRole("dialog"));
  const names = dialog.getByRole("listitem");
  await expect(names).toHaveCount(30);
  for (const name of ["Cancel", "Disconnect"]) {
    const button = dialog.getByRole("button", { name, exact: true });
    await expect(button).toBeInViewport({ ratio: 1 });
    // Every check a press makes, the hit test included, without pressing.
    await button.click({ trial: true });
  }
  // The names' parent is the part of the dialog that scrolls.
  const scroller = dialog.getByRole("list").locator("..");
  await expect(scroller).toHaveCSS("overflow-y", "auto");
  for (const part of [dialog, scroller]) {
    expect(
      await part.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  }
  await expect(names.last()).not.toBeInViewport();
  await names.last().scrollIntoViewIfNeeded();
  await expect(names.last()).toBeInViewport({ ratio: 1 });
});

test("a bot's row stays inside its connector on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, "openNow");
  await buttonIn(page, "sentry", "1 bot").click();

  const row = connector(page, "sentry");
  const rowBox = await row.boundingBox();
  if (rowBox === null) throw new Error("The connector has no box");
  for (const part of [
    row.getByText("Incident triage", { exact: true }),
    row.getByText("All projects · Issue created · All levels"),
    buttonIn(page, "sentry", "Edit Incident triage"),
  ]) {
    await expect(part).toBeVisible();
    const box = await part.boundingBox();
    if (box === null) throw new Error("A part of the row has no box");
    expect(box.x).toBeGreaterThanOrEqual(rowBox.x);
    expect(box.x + box.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
  }
  for (const scroller of [row, page.locator("html")]) {
    expect(
      await scroller.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  }
});

for (const width of [320, 360, 390]) {
  test(`Settings keeps the bot name inside the edit row beside More at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openSettingsDialog(page, "discordPause");
    await buttonIn(page, "discord", "1 bot").click();
    const title = "Checkout Reviewer";
    const name = connector(page, "discord").getByText(title, { exact: true });
    const edit = buttonIn(page, "discord", `Edit ${title}`);
    const more = buttonIn(page, "discord", `More for ${title}`);
    await expect(more).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const text = await box(name);
    const button = await box(edit);
    const menu = await box(more);
    expect(
      await name.evaluate(
        (node) =>
          node.scrollHeight <= node.clientHeight && node.clientWidth > 0,
      ),
    ).toBe(true);
    expect(button.top).toBeLessThanOrEqual(text.top);
    expect(button.left).toBeLessThanOrEqual(text.left);
    expect(button.bottom).toBeGreaterThanOrEqual(text.bottom);
    expect(menu.left >= text.right || menu.bottom <= text.top).toBe(true);
    expect(menu.right).toBeLessThanOrEqual(button.right);
    await expectNothingBeyond(page);
    await edit.click({ trial: true });
    await edit.press("Tab");
    await expect(more).toBeFocused();
    await more.click();
    await expect(
      page.getByText("Remove from Discord", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Pause", { exact: true })).toBeVisible();
  });
}

test("a long bot name in Settings takes at most two lines and keeps its full text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await openSettingsDialog(page, "manyBots");
  await buttonIn(page, "discord", "30 bots").click();
  const name = connector(page, "discord").getByText(/^acme_production/u);
  await expect(name).toBeVisible();
  const title = await name.innerText();
  await expect(buttonIn(page, "discord", `Edit ${title}`)).toBeVisible();
  const lines = await name.evaluate(
    (node) =>
      node.getBoundingClientRect().height /
      parseFloat(getComputedStyle(node).lineHeight),
  );
  expect(lines).toBeCloseTo(2, 1);
});

test("a bot picked for a connector leaves focus off the page body", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "noBots");
  await buttonIn(page, "sentry", "Add a bot").click();

  await page
    .getByRole("menu", { name: "Add Sentry to a bot" })
    .getByRole("menuitem", { name: /Incident triage/u })
    .click();

  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator("body")).not.toBeFocused();
});

for (const { surface, width, row, search: field } of [
  { surface: "popover", width: 1280, row: "option", search: "combobox" },
  { surface: "sheet", width: 390, row: "button", search: "searchbox" },
] as const)
  test(`PagerDuty's ${surface} of bots has a search, a tick and New bot`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyBots");
    await buttonIn(page, "pagerduty", "1 bot").click();
    const botRow = connector(page, "pagerduty")
      .getByRole("listitem")
      .filter({ hasText: "Incident triage" });
    const edit = await box(buttonIn(page, "pagerduty", "Edit Incident triage"));
    const botBox = await box(botRow);
    expect(botBox.bottom - edit.bottom).toBeCloseTo(edit.top - botBox.top);
    await buttonIn(page, "pagerduty", "Add a bot").click();
    const picker = await settledLayer(
      page,
      page.getByRole("dialog", { name: "Add PagerDuty to a bot" }),
    );
    const has = picker.getByRole(row, { name: /^Incident triage/u });
    const newBot = picker.getByRole(row, { name: "New bot" });

    await expect(has).toBeDisabled();
    await expect(has).toContainText("On-call");
    await expect(picker.getByRole(row, { name: /Added$/u })).toHaveCount(1);
    await expect(newBot).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath(`bots-${surface}.png`) });

    await picker.getByRole(field, { name: "Search bots" }).fill("check");
    await expect(has).toHaveCount(0);
    await expect(
      picker.getByRole(row, { name: /^Code review/u }),
    ).toBeVisible();
    await picker.getByRole(field, { name: "Search bots" }).fill("zebra");
    await expect(picker.getByText("No bots match “zebra”")).toBeVisible();
    await page.screenshot({
      path: info.outputPath(`bots-none-${surface}.png`),
    });
    await expectNothingBeyond(page);

    await newBot.click();

    await expect(
      page.getByRole("dialog", { name: "New bot: choose a task" }),
    ).toBeVisible();
    await expect(picker).toHaveCount(0);
  });

for (const { surface, width, row } of [
  { surface: "desktop", width: 1280, row: "option" },
  { surface: "phone", width: 390, row: "button" },
] as const) {
  test(`Undo leaves PagerDuty's bots open while they are read again, ${surface}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyIncident");
    const pagerDuty = connector(page, "pagerduty");
    const before = pagerDuty.getByText("Incident triage", { exact: true });
    const added = pagerDuty.getByText("Code review", { exact: true });
    await buttonIn(page, "pagerduty", "1 bot").click();
    await buttonIn(page, "pagerduty", "Add a bot").click();
    const picker = page.getByRole("dialog", { name: "Add PagerDuty to a bot" });
    await picker.getByRole(row, { name: /^Code review/u }).click();
    await expect(picker.getByText("Which service?")).toBeVisible();
    const services = picker.getByRole("listbox");
    await expect(services.getByRole("option").last()).toHaveText(
      "All services",
    );
    const checkout = services.getByRole("option", { name: "checkout-api" });
    await page.screenshot({
      path: info.outputPath(`undo-which-service-${surface}.png`),
    });
    await page.evaluate(() =>
      window.__connectorList?.loseBindingCreateAnswer(),
    );
    await checkout.click();
    const undo = buttonIn(page, "pagerduty", "Undo");
    await expect(undo).toBeVisible();
    await page.screenshot({ path: info.outputPath(`undo-1-${surface}.png`) });
    if (surface === "phone") {
      for (const size of phoneSizes) {
        await setPhoneSize(page, size);
        await expectButtonsBelow(page, added, [
          "Try an incident",
          "Edit Code review",
          "Undo",
        ]);
        await expectNothingBeyond(page);
      }
    }
    await hold(page, "bots usage.list");

    await undo.click();

    await expect(undo).toHaveCount(0);
    await expect(before).toBeVisible();
    await expect(added).toBeVisible();
    await expect(buttonIn(page, "pagerduty", "2 bots")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await page.screenshot({ path: info.outputPath(`undo-2-${surface}.png`) });

    await page.evaluate(() => window.__connectorList?.release());

    await expect(added).toHaveCount(0);
    await expect(before).toBeVisible();
    await page.screenshot({ path: info.outputPath(`undo-3-${surface}.png`) });
  });

  test(`a failed service add leaves PagerDuty's bot choice open, ${surface}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyIncident");
    await buttonIn(page, "pagerduty", "1 bot").click();
    await buttonIn(page, "pagerduty", "Add a bot").click();
    const picker = page.getByRole("dialog", { name: "Add PagerDuty to a bot" });
    await picker.getByRole(row, { name: /^Code review/u }).click();
    const checkout = picker.getByRole("option", { name: "checkout-api" });
    await page.evaluate(() => window.__connectorList?.failBindingCreate());

    await checkout.click();

    await expect(checkout).toBeEnabled();
    await expect(picker.getByText("Which service?")).toBeVisible();
    await checkout.click();
    await expect(buttonIn(page, "pagerduty", "Undo")).toBeVisible();
  });

  test(`Back returns from PagerDuty services to the bot choices, ${surface}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyIncident");
    await buttonIn(page, "pagerduty", "1 bot").click();
    await buttonIn(page, "pagerduty", "Add a bot").click();
    const picker = page.getByRole("dialog", { name: "Add PagerDuty to a bot" });
    await picker.getByRole(row, { name: /^Code review/u }).click();
    await picker.getByRole("button", { name: "Back" }).click();

    await expect(
      picker.getByRole(row, { name: /^Code review/u }),
    ).toBeVisible();
    await expect(picker.getByRole(row, { name: "New bot" })).toBeVisible();
    await expect(picker.getByText("Which service?")).toHaveCount(0);
  });

  test(`one fully read PagerDuty service adds directly from Settings, ${surface}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyIncident");
    await page.evaluate(() =>
      window.__connectorList?.pagerDutyServices(
        [{ key: "service:PCHECK", label: "checkout-api" }],
        [],
      ),
    );
    await buttonIn(page, "pagerduty", "1 bot").click();
    await buttonIn(page, "pagerduty", "Add a bot").click();
    const picker = page.getByRole("dialog", { name: "Add PagerDuty to a bot" });
    await picker.getByRole(row, { name: /^Code review/u }).click();

    await expect(buttonIn(page, "pagerduty", "Undo")).toBeVisible();
    await expect(picker.getByText("Which service?")).toHaveCount(0);
    expect(
      await page.evaluate(() => window.__connectorList?.createdTrigger()),
    ).toEqual({
      kind: "incident.triggered",
      parameters: { serviceIds: ["PCHECK"] },
    });
  });

  test(`a failed single-service add does not repeat after a Settings resize, ${surface}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyIncident");
    await page.evaluate(() =>
      window.__connectorList?.pagerDutyServices(
        [{ key: "service:PCHECK", label: "checkout-api" }],
        [],
      ),
    );
    await page.evaluate(() => window.__connectorList?.failBindingCreate());
    await buttonIn(page, "pagerduty", "1 bot").click();
    await buttonIn(page, "pagerduty", "Add a bot").click();
    const picker = page.getByRole("dialog", { name: "Add PagerDuty to a bot" });
    await picker.getByRole(row, { name: /^Code review/u }).click();
    await expect(
      picker.getByRole("option", { name: "checkout-api" }),
    ).toBeVisible();
    await page.setViewportSize({
      width: surface === "phone" ? 1280 : 390,
      height: 844,
    });
    await expect(
      picker.getByRole(surface === "phone" ? "option" : "button", {
        name: /^Code review/u,
      }),
    ).toBeVisible();
    await expect(buttonIn(page, "pagerduty", "Undo")).toHaveCount(0);
    const createsAfterResize = await page.evaluate(
      () =>
        window.__connectorList
          ?.requests()
          .filter((request) => request === "bots bindings.create").length,
    );
    expect(createsAfterResize).toBe(1);
  });

  test(`Settings waits for the complete PagerDuty service list, ${surface}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyIncident");
    await page.evaluate(() =>
      window.__connectorList?.pagerDutyServices(
        [{ key: "service:PCHECK", label: "checkout-api" }],
        [{ key: "service:PPAY", label: "payments" }],
      ),
    );
    await buttonIn(page, "pagerduty", "1 bot").click();
    await buttonIn(page, "pagerduty", "Add a bot").click();
    const picker = page.getByRole("dialog", { name: "Add PagerDuty to a bot" });
    await picker.getByRole(row, { name: /^Code review/u }).click();

    await expect(picker.getByText("Which service?")).toBeVisible();
    await expect(
      picker.getByRole("option", { name: "checkout-api" }),
    ).toBeVisible();
    await expect(
      picker.getByRole("option", { name: "payments" }),
    ).toBeVisible();
    await expect(picker.getByRole("option").last()).toHaveText("All services");
    await expect(buttonIn(page, "pagerduty", "Undo")).toHaveCount(0);
  });

  test(`a second service press waits for the first Settings add, ${surface}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyIncident");
    await buttonIn(page, "pagerduty", "1 bot").click();
    await buttonIn(page, "pagerduty", "Add a bot").click();
    const picker = page.getByRole("dialog", { name: "Add PagerDuty to a bot" });
    await picker.getByRole(row, { name: /^Code review/u }).click();
    const checkout = picker.getByRole("option", { name: "checkout-api" });
    await page.evaluate(() =>
      window.__connectorList?.hold("bots bindings.create"),
    );

    await checkout.click();

    await expect(checkout).toHaveAttribute("aria-disabled", "true");
    await checkout.dispatchEvent("click");
    const creates = await page.evaluate(
      () =>
        window.__connectorList
          ?.requests()
          .filter((request) => request === "bots bindings.create").length,
    );
    expect(creates).toBe(1);
    await expect(buttonIn(page, "pagerduty", "Undo")).toHaveCount(0);
    await page.evaluate(() => window.__connectorList?.release());
    await expect(buttonIn(page, "pagerduty", "Undo")).toBeVisible();
  });

  test(`each row a bot received from PagerDuty says what happened, ${surface}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "pagerDutyIncident");
    await buttonIn(page, "pagerduty", "1 bot").click();
    await connector(page, "pagerduty")
      .getByRole("button", { name: /^Last incident/u })
      .click();
    const list = page.getByRole("dialog", { name: /Incident triage/u });

    await expect(list.getByRole("listitem")).toContainText([
      "Resolved · High · checkout-api",
      "Acknowledged · High · checkout-api",
      "Triggered · High · checkout-api",
      "Missed · 1 was still open",
      "Low · search",
    ]);
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: info.outputPath(`received-${surface}-${colorScheme}.png`),
        animations: "disabled",
      });
    }
  });
}

const phoneSizes = [15, 20].flatMap((font) =>
  [320, 325, 390].map((width) => ({ width, font })),
);

async function setPhoneSize(
  page: Page,
  size: { width: number; font: number },
): Promise<void> {
  await page.setViewportSize({ width: size.width, height: 844 });
  const root = page.locator("html");
  await root.evaluate((node, font) => {
    node.style.fontSize = font;
  }, `${size.font}px`);
  await expect(root).toHaveCSS("font-size", `${size.font}px`);
}

for (const [scene, id, title, actions] of [
  [
    "pagerDutyPaused",
    "pagerduty",
    "Incident triage",
    ["Resume Incident triage", "Edit Incident triage"],
  ],
  [
    "gitlabTriggers",
    "gitlab",
    "Release notes",
    ["Edit Release notes", "More for Release notes"],
  ],
  ["manyBots", "discord", /^acme_production/u, [/^Edit acme_production/u]],
] as const) {
  test(`${scene}: only text buttons that would crowd a bot's name move below it`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await open(page, scene);
    await buttonIn(
      page,
      id,
      scene === "manyBots" ? "30 bots" : "1 bot",
    ).click();
    const bot = connector(page, id)
      .getByRole("listitem")
      .filter({ hasText: title });
    const name = bot.getByText(title, { exact: true });
    await expect(name).toBeVisible();
    for (const size of phoneSizes) {
      await setPhoneSize(page, size);
      const text = await box(name);
      if (scene === "manyBots")
        expect(text.right - text.left).toBeGreaterThan(100);
      expect(
        await name.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      const row = await box(bot);
      const stack =
        row.right - row.left <
        size.font * (scene === "pagerDutyPaused" ? 18 : 14);
      for (const action of actions) {
        const control = await box(
          bot.getByRole("button", { name: action, exact: true }),
        );
        if (scene !== "pagerDutyPaused") {
          expect(control.left).toBeGreaterThanOrEqual(row.left);
          expect(control.right).toBeLessThanOrEqual(row.right);
          if (action === "More for Release notes")
            expect(control.left).toBeGreaterThanOrEqual(text.right);
          else {
            expect(control.left).toBeLessThanOrEqual(text.left);
            expect(control.right).toBeGreaterThanOrEqual(text.right);
          }
          continue;
        }
        if (stack) {
          const lastLine = await box(bot.getByText("Paused", { exact: true }));
          expect(control.top).toBeGreaterThanOrEqual(lastLine.bottom);
        } else {
          expect(control.left).toBeGreaterThanOrEqual(text.right);
          expect(
            Math.abs(control.top + control.bottom - text.top - text.bottom),
          ).toBeLessThanOrEqual(2);
        }
      }
      if (size.font === 20 && size.width === 320)
        await bot.screenshot({ path: info.outputPath("large.png") });
      await expectNothingBeyond(page);
    }
  });
}

for (const [width, height] of [
  [1152, 844],
  [390, 844],
  [320, 800],
] as const) {
  test(`at ${width}, a paused bot stays in PagerDuty's list and goes on from there`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await open(page, "pagerDutyPaused");
    await buttonIn(page, "pagerduty", "1 bot").click();
    const row = connector(page, "pagerduty");
    const resume = buttonIn(page, "pagerduty", "Resume Incident triage");
    const edit = buttonIn(page, "pagerduty", "Edit Incident triage");

    await expect(row.getByText("Paused", { exact: true })).toBeVisible();
    await expect(row.getByText(/Last incident/u)).toHaveCount(0);
    expect((await box(resume)).top).toBe((await box(edit)).top);
    await expectNothingBeyond(page);
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.screenshot({
        path: info.outputPath(`paused-${width}-${colorScheme}.png`),
        animations: "disabled",
      });
    }

    await resume.press("Enter");

    await expect(row.getByText(/Last incident/u)).toBeVisible();
    await expect(resume).toHaveCount(0);
    await expect(edit).toBeFocused();
  });
}
