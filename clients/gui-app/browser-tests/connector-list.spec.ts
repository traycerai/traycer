import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __connectorList?: {
      readonly answer: (
        operation: string,
        answer: {
          readonly kind: "result";
          readonly result: Readonly<Record<string, unknown>>;
        },
      ) => void;
      readonly finish: (id: string, account: string, bots: number) => void;
      readonly holdBots: () => () => void;
    };
  }
}

const CUSTOM = "server:44444444-0000-4000-8000-00000000000";

/** The real Connectors page with `scene` connected. */
async function open(page: Page, scene: string): Promise<void> {
  await page.goto(`${fixture("connector-list")}?scene=${scene}`);
  await expect(
    page.getByRole("heading", { name: /^(Add a connector|Ask an admin)/ }),
  ).toBeVisible({ timeout: 30_000 });
}

/** The connectors of the list under `heading`, top to bottom. */
function listed(page: Page, heading: RegExp): Locator {
  return page
    .getByRole("region", { name: "Connectors" })
    .locator(":scope > div")
    .filter({ has: page.getByRole("heading", { name: heading }) })
    .locator(":scope > ul > li");
}

const rows = (page: Page): Locator => listed(page, /^Your connectors/);
const tiles = (page: Page): Locator => listed(page, /^Add a connector/);

async function ids(list: Locator): Promise<(string | null)[]> {
  return list.evaluateAll((items) =>
    items.map((item) => item.getAttribute("data-connector")),
  );
}

function connector(page: Page, id: string): Locator {
  return page.locator(`li[data-connector="${id}"]`);
}

function buttonIn(page: Page, id: string, name: string): Locator {
  return connector(page, id).getByRole("button", { name, exact: true });
}

const item = (page: Page, name: string): Locator =>
  page.getByRole("menuitem", { name, exact: true });

const search = (page: Page): Locator =>
  page.getByRole("searchbox", { name: "Search connectors" });

/** Focus is somewhere in the connector's tile or row. */
async function expectFocusIn(page: Page, id: string): Promise<void> {
  await expect(connector(page, id).locator(":focus")).toHaveCount(1);
}

/** Presses the connector's tile from the keyboard and waits for its row. */
async function connectByKeyboard(
  page: Page,
  id: string,
  name: string,
): Promise<void> {
  await buttonIn(page, id, `Connect ${name}`).press("Enter");
  await expect(
    connector(page, id).getByText(`Waiting for ${name}`).first(),
  ).toBeVisible();
}

/** The server refuses the open attempt, and the person comes back. */
async function refuse(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__connectorList?.answer("status", {
      kind: "result",
      result: {
        kind: "refused",
        code: "connector_provider_refused",
        reason: null,
      },
    });
    window.dispatchEvent(new Event("focus"));
  });
}

test("rows and tiles come in their own order", async ({ page }) => {
  await open(page, "settled");

  await expect
    .poll(() => ids(rows(page)))
    .toEqual([
      `${CUSTOM}1`,
      "github",
      "notion",
      "slack",
      "sentry",
      `${CUSTOM}2`,
    ]);
  expect((await ids(tiles(page))).slice(0, 5)).toEqual([
    "gitlab",
    "linear",
    "atlassian",
    "teams",
    "discord",
  ]);
});

test("the category filter leaves the rows alone", async ({ page }) => {
  await open(page, "settled");
  await expect(rows(page)).toHaveCount(6);
  const before = await ids(rows(page));

  await page.getByRole("button", { name: "Data", exact: true }).click();

  await expect(connector(page, "gitlab")).toHaveCount(0);
  await expect(connector(page, "supabase")).toBeVisible();
  expect(await ids(rows(page))).toEqual(before);
});

test("a search looks through rows and tiles, past the category", async ({
  page,
}) => {
  await open(page, "settled");
  await page.getByRole("button", { name: "Data", exact: true }).click();

  await search(page).fill("git");

  await expect.poll(() => ids(tiles(page))).toEqual(["gitlab"]);
  expect((await ids(rows(page)))[0]).toBe("github");
  await expect(connector(page, "slack")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Category" })).toHaveCount(0);
});

test("bots that couldn't be read show as unknown, with nothing to open", async ({
  page,
}) => {
  await open(page, "unreadBots");

  await expect(
    connector(page, "slack").getByText("Unknown", { exact: true }),
  ).toBeVisible();
  await expect(
    connector(page, "slack").getByRole("button", { name: /bots/iu }),
  ).toHaveCount(0);
});

/** How far the page scrolls sideways, and what of a connector sticks out. */
function beyondViewport(page: Page) {
  return page.evaluate(() => ({
    page:
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
    connectors: [...document.querySelectorAll("li[data-connector] *")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          (box.left < -0.5 || box.right > window.innerWidth + 0.5)
        );
      })
      .map((element) => element.textContent),
  }));
}

for (const width of [320, 390, 768, 1280]) {
  test(`nothing scrolls sideways at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "settled");
    await expect(buttonIn(page, "slack", "3 bots")).toBeVisible();

    expect(await beyondViewport(page)).toEqual({ page: 0, connectors: [] });
  });
}

/** Sentry's row in each of its states, with the buttons that row must show. */
const SENTRY_SCENES = [
  {
    scene: "sentryAsked",
    line: "Waiting for a Sentry admin · Acme",
    buttons: ["Copy message", "Cancel"],
  },
  {
    scene: "sentryAsked&asked=teammate",
    line: "Waiting for a Sentry admin · Acme",
    buttons: ["Cancel"],
  },
  {
    scene: "sentryAsked&role=viewer",
    line: "Waiting for a Sentry admin · Acme",
    buttons: [],
  },
  {
    scene: "sentryLinkEnded",
    line: "The link has ended · Acme",
    buttons: ["Copy new message", "Cancel"],
  },
  {
    scene: "sentryApproved",
    line: "A Sentry admin approved Acme",
    buttons: ["Connect", "Cancel"],
  },
  { scene: "sentryLost", line: "Not connected", buttons: ["Reconnect"] },
  {
    scene: "sentryApprovalEnded",
    line: "Sentry approval ended",
    buttons: ["Reconnect"],
  },
];

for (const { scene, line, buttons } of SENTRY_SCENES) {
  test(`${scene}: Sentry stands above Slack and fits at 390 px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await open(page, scene);
    await expect(
      connector(page, "sentry").getByText(line, { exact: true }),
    ).toBeVisible();
    for (const name of buttons)
      await expect(buttonIn(page, "sentry", name)).toBeInViewport({ ratio: 1 });

    const order = await ids(rows(page));
    expect(order.filter((id) => id === "sentry" || id === "slack")).toEqual([
      "sentry",
      "slack",
    ]);
    for (const button of await connector(page, "sentry")
      .getByRole("button")
      .all())
      await expect(button).toBeInViewport({ ratio: 1 });
    expect(await beyondViewport(page)).toEqual({ page: 0, connectors: [] });
  });
}

test("PagerDuty's webhook is switched on from the keyboard on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await open(page, "pagerDutyWebhookOff");
  const row = connector(page, "pagerduty");
  const line = row.getByText("Webhook switched off in PagerDuty", {
    exact: true,
  });
  const bots = buttonIn(page, "pagerduty", "1 bot");
  await expect(line).toBeVisible();
  await expect(bots).toBeVisible();
  const [lineBox, botsBox] = [
    await line.boundingBox(),
    await bots.boundingBox(),
  ];
  // The buttons leave the line the row's whole width.
  expect(botsBox?.y).toBeGreaterThanOrEqual(
    (lineBox?.y ?? 0) + (lineBox?.height ?? Number.POSITIVE_INFINITY),
  );
  for (const button of await row.getByRole("button").all())
    await expect(button).toBeInViewport({ ratio: 1 });
  expect((await ids(rows(page)))[0]).toBe("pagerduty");
  expect(await beyondViewport(page)).toEqual({ page: 0, connectors: [] });

  await buttonIn(page, "pagerduty", "Switch on PagerDuty").press("Enter");

  await expect(row.getByText("Connected · acme")).toBeVisible();
  await expectFocusIn(page, "pagerduty");
});

test("the message for a PagerDuty admin fits a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await open(page, "empty");
  await connectByKeyboard(page, "pagerduty", "PagerDuty");

  await page.evaluate(() => {
    window.__connectorList?.answer("status", {
      kind: "result",
      result: {
        kind: "refused",
        code: "connector_provider_refused",
        reason: "app_not_installed",
        approvalUrl: `https://app.pagerduty.com/oauth_apps/${"traycer".repeat(12)}`,
        accounts: { signedIn: "acme" },
      },
    });
    window.dispatchEvent(new Event("focus"));
  });

  const row = connector(page, "pagerduty");
  await expect(
    row.getByText("Can you install Traycer in our PagerDuty account (acme)?", {
      exact: false,
    }),
  ).toBeInViewport({ ratio: 1 });
  for (const button of await row.getByRole("button").all())
    await expect(button).toBeInViewport({ ratio: 1 });
  expect(await beyondViewport(page)).toEqual({ page: 0, connectors: [] });
});

test("focus stays in Sentry's row when it turns out an admin has to approve", async ({
  page,
}) => {
  await open(page, "empty");
  await connectByKeyboard(page, "sentry", "Sentry");

  await page.evaluate(() => {
    window.__connectorList?.answer("status", {
      kind: "result",
      result: { kind: "awaiting_approval" },
    });
    window.dispatchEvent(new Event("focus"));
  });

  await expect(
    connector(page, "sentry").getByText("Waiting for a Sentry admin · Acme", {
      exact: true,
    }),
  ).toBeVisible();
  await expectFocusIn(page, "sentry");
  await expect(connector(page, "sentry")).toBeInViewport();
});

test("Copy new message keeps focus on its button", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "sentryLinkEnded");

  await buttonIn(page, "sentry", "Copy new message").press("Enter");

  await expect(
    connector(page, "sentry").getByText("Waiting for a Sentry admin · Acme", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(buttonIn(page, "sentry", "Copied")).toBeFocused();
});

test("focus goes from a pressed tile to its row, and back on Cancel", async ({
  page,
}) => {
  await open(page, "empty");

  await connectByKeyboard(page, "sentry", "Sentry");

  await expect(buttonIn(page, "sentry", "Having trouble?")).toBeFocused();
  await expect(connector(page, "sentry")).toBeInViewport();
  await buttonIn(page, "sentry", "Cancel").press("Enter");
  await expect(buttonIn(page, "sentry", "Connect Sentry")).toBeFocused();
});

test("focus stays on a failed row, and returns to the tile on Dismiss", async ({
  page,
}) => {
  await open(page, "empty");
  await connectByKeyboard(page, "sentry", "Sentry");

  await refuse(page);

  await expect(
    connector(page, "sentry")
      .getByText("Sentry refused the connection")
      .first(),
  ).toBeVisible();
  await expectFocusIn(page, "sentry");
  await buttonIn(page, "sentry", "Dismiss").press("Enter");
  await expect(buttonIn(page, "sentry", "Connect Sentry")).toBeFocused();
});

test("focus stays on the row when the connector connects", async ({ page }) => {
  await open(page, "empty");
  await connectByKeyboard(page, "slack", "Slack");

  await page.evaluate(() => {
    window.__connectorList?.finish("slack", "Acme", 3);
    window.dispatchEvent(new Event("focus"));
  });

  await expect(buttonIn(page, "slack", "More for Slack")).toBeVisible();
  await expectFocusIn(page, "slack");
});

test("a row lights up when its connector has just connected", async ({
  page,
}) => {
  await open(page, "settled");
  await connectByKeyboard(page, "pagerduty", "PagerDuty");

  await page.evaluate(() => {
    window.__connectorList?.finish("pagerduty", "acme", 0);
    window.dispatchEvent(new Event("focus"));
  });

  const row = connector(page, "pagerduty");
  await expect(row.getByText("Connected · acme")).toBeVisible();
  await expect(row).toHaveCSS("animation-name", "connector-row-connected");
  await expect(connector(page, "slack")).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(row).toHaveCSS("animation-name", "none");
});

test("Having trouble? works from the keyboard, and Enter return code puts focus in the field", async ({
  page,
}) => {
  await open(page, "empty");
  await connectByKeyboard(page, "sentry", "Sentry");
  const trouble = buttonIn(page, "sentry", "Having trouble?");
  await expect(trouble).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(item(page, "Open again")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trouble).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);

  await page.keyboard.press("Enter");
  await expect(item(page, "Open again")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "Copy link")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "Enter return code")).toBeFocused();
  await page.keyboard.press("Enter");
  // A pointer resting over the closing menu must not take focus back.
  await page.mouse.move(0, 0);
  const field = connector(page, "sentry").getByLabel("Return code");
  await expect(field).toBeFocused();

  // Connect is disabled until a code is recognised, so Tab goes to Back.
  await page.keyboard.press("Tab");
  await expect(buttonIn(page, "sentry", "Back")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field).toHaveCount(0);
  await expectFocusIn(page, "sentry");
});

test("a row's ⋯ menu works from the keyboard and gets focus back", async ({
  page,
}) => {
  await open(page, "settled");
  const more = buttonIn(page, "slack", "More for Slack");

  await more.press("Enter");
  await expect(item(page, "Tools")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "Disconnect")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);

  await page.keyboard.press("Enter");
  await expect(item(page, "Tools")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "Disconnect")).toBeFocused();
  await page.keyboard.press("Enter");
  // Disconnect asks first, with focus on the way out.
  const dialog = page.getByRole("dialog").or(page.getByRole("alertdialog"));
  await expect(
    dialog.getByRole("button", { name: "Cancel", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
});

test("closing Tools gives focus back to the row's ⋯", async ({ page }) => {
  await open(page, "settled");
  const more = buttonIn(page, "slack", "More for Slack");
  await more.press("Enter");
  await expect(item(page, "Tools")).toBeFocused();

  await page.keyboard.press("Enter");
  await page.mouse.move(0, 0);
  const close = connector(page, "slack").getByRole("button", {
    name: /^Close/,
  });
  await expect(connector(page, "slack").locator(":focus")).toHaveCount(1);
  await expect(more).not.toBeFocused();
  await close.first().press("Enter");

  await expect(more).toBeFocused();
});

test("the bots button opens and closes the list under its row, and keeps the focus", async ({
  page,
}) => {
  await open(page, "settled");
  const bots = buttonIn(page, "slack", "3 bots");
  const first = buttonIn(page, "slack", "Release bot");

  await bots.press("Enter");

  await expect(first).toBeVisible();
  await expect(bots).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(first).toHaveCount(0);
  await expect(bots).toBeFocused();
});

test("closing a dialog gives focus back to what opened it", async ({
  page,
}) => {
  await open(page, "customs");
  const more = buttonIn(page, `${CUSTOM}1`, "More for Acme");
  await more.press("Enter");
  await expect(item(page, "Edit")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();

  const add = page.getByRole("button", { name: "Add custom", exact: true });
  await add.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
});

test("Disconnect keeps its buttons in view, however many bots it names", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await open(page, "manyBots");
  await expect(buttonIn(page, "linear", "30 bots")).toBeVisible();

  await buttonIn(page, "linear", "More for Linear").click();
  await item(page, "Disconnect").click();

  const dialog = page.getByRole("dialog");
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

test("a bot picked for a connector leaves focus off the page body", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "noBots");
  await buttonIn(page, "sentry", "Add to a bot").click();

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
    await buttonIn(page, "pagerduty", "Add to a bot").click();
    const picker = page.getByRole("dialog", { name: "Add PagerDuty to a bot" });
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
    expect(await beyondViewport(page)).toEqual({ page: 0, connectors: [] });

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
    await buttonIn(page, "pagerduty", "Add to a bot").click();
    await page
      .getByRole("dialog", { name: "Add PagerDuty to a bot" })
      .getByRole(row, { name: /^Code review/u })
      .click();
    const undo = buttonIn(page, "pagerduty", "Undo");
    await expect(undo).toBeVisible();
    await page.screenshot({ path: info.outputPath(`undo-1-${surface}.png`) });
    const release = await page.evaluateHandle(() => {
      if (window.__connectorList === undefined) throw new Error("no page");
      return window.__connectorList.holdBots();
    });

    await undo.click();

    await expect(undo).toHaveCount(0);
    await expect(before).toBeVisible();
    await expect(added).toBeVisible();
    await expect(buttonIn(page, "pagerduty", "2 bots")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await page.screenshot({ path: info.outputPath(`undo-2-${surface}.png`) });

    await release.evaluate((answer) => answer());

    await expect(added).toHaveCount(0);
    await expect(before).toBeVisible();
    await page.screenshot({ path: info.outputPath(`undo-3-${surface}.png`) });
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
      "Missed · 1 still open",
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

/** Ends the open PagerDuty attempt with a refusal. */
async function refusePagerDuty(
  page: Page,
  refusal: Readonly<Record<string, unknown>>,
): Promise<void> {
  await buttonIn(page, "pagerduty", "Connect PagerDuty").click();
  await expect(
    connector(page, "pagerduty").getByText("Waiting for PagerDuty").first(),
  ).toBeVisible();
  await page.evaluate((result) => {
    window.__connectorList?.answer("status", { kind: "result", result });
    window.dispatchEvent(new Event("focus"));
  }, refusal);
  await expect(buttonIn(page, "pagerduty", "Dismiss")).toBeVisible();
}

async function box(
  locator: Locator,
): Promise<{ top: number; bottom: number; left: number; right: number }> {
  const at = await locator.boundingBox();
  if (at === null) throw new Error("not drawn");
  return {
    top: at.y,
    bottom: at.y + at.height,
    left: at.x,
    right: at.x + at.width,
  };
}

/** PagerDuty's "⋯" or "✕" is at the row's top right, beside the name. */
async function expectCorner(page: Page, control: string): Promise<void> {
  const row = connector(page, "pagerduty");
  const corner = await box(buttonIn(page, "pagerduty", control));
  const name = await box(row.getByText("PagerDuty", { exact: true }).first());
  expect(Math.round((await box(row)).right - corner.right)).toBe(12);
  // Level with the name, and off the letters of the line below, which start a
  // few pixels into the line's box.
  expect(
    Math.abs(corner.top + corner.bottom - name.top - name.bottom),
  ).toBeLessThanOrEqual(2);
  expect(corner.bottom - name.bottom).toBeLessThanOrEqual(3.5);
}

/** The state line, and that no button stands beside it. */
async function expectButtonsBelow(
  page: Page,
  line: Locator,
  buttons: readonly string[],
): Promise<void> {
  const words = await box(line);
  for (const name of buttons)
    expect(
      (await box(buttonIn(page, "pagerduty", name))).top,
    ).toBeGreaterThanOrEqual(words.bottom);
}

/** The block holding the name and state line reaches the row's far padding. */
async function expectWholeWidth(page: Page): Promise<void> {
  const row = connector(page, "pagerduty");
  const block = row.locator("[data-connector-name]").locator("../..");
  expect(Math.round((await box(row)).right - (await box(block)).right)).toBe(
    12,
  );
}

for (const width of [390, 320]) {
  test(`at ${width}, a stopped webhook keeps ⋯ beside the name and its buttons in one row below`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "pagerDutyWebhookOff");
    const line = connector(page, "pagerduty").getByText(
      "Webhook switched off in PagerDuty",
    );

    await expectCorner(page, "More for PagerDuty");
    await expectButtonsBelow(page, line, ["1 bot", "Switch on PagerDuty"]);
    expect((await box(buttonIn(page, "pagerduty", "1 bot"))).top).toBe(
      (await box(buttonIn(page, "pagerduty", "Switch on PagerDuty"))).top,
    );
    expect(await beyondViewport(page)).toEqual({ page: 0, connectors: [] });
  });

  test(`at ${width}, a refused Connect gives its line the row's width and keeps ✕ beside the name`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "empty");
    await refusePagerDuty(page, {
      kind: "refused",
      code: "connector_account_mismatch",
      reason: null,
      accounts: { signedIn: "globex", connected: "acme" },
    });
    const line = connector(page, "pagerduty").getByText(
      /^You signed in to globex/,
    );

    await expectCorner(page, "Dismiss");
    await expectButtonsBelow(page, line, ["Try again"]);
    await expectWholeWidth(page);
    // The line runs on under "✕" without touching it.
    const cross = buttonIn(page, "pagerduty", "Dismiss").locator("svg");
    expect((await box(cross)).bottom).toBeLessThanOrEqual(
      (await box(line)).top,
    );
  });

  test(`at ${width}, buttons that need two rows leave ✕ at the top`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "empty");
    await refusePagerDuty(page, {
      kind: "refused",
      code: "connector_provider_refused",
      reason: "service_permission",
      accounts: { signedIn: "acme" },
    });

    await expectCorner(page, "Dismiss");
    await expectWholeWidth(page);
    await expectButtonsBelow(
      page,
      connector(page, "pagerduty").getByText(
        "A PagerDuty admin has to connect this",
      ),
      ["Copy message", "Try again"],
    );
    expect(await beyondViewport(page)).toEqual({ page: 0, connectors: [] });
  });
}

test("a row that fits a phone keeps its bots beside its name", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await open(page, "settled");
  const name = await box(
    connector(page, "slack").getByText("Slack", { exact: true }),
  );

  const bots = await box(buttonIn(page, "slack", "3 bots"));
  expect(bots.top).toBeLessThan(name.bottom + 8);
  // "⋯" stays level with the button before it, on GitHub's account line too.
  const repositories = await box(buttonIn(page, "github", "12 repositories"));
  for (const [id, before] of [
    ["slack", bots],
    ["github", repositories],
  ] as const) {
    const menu = await box(
      connector(page, id).locator("[data-connector-menu]").last(),
    );
    expect(menu.top + menu.bottom).toBe(before.top + before.bottom);
  }
});

test("on a desktop ⋯ stays in the line of buttons", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "pagerDutyWebhookOff");

  await expect(buttonIn(page, "pagerduty", "More for PagerDuty")).not.toHaveCSS(
    "position",
    "absolute",
  );
});
