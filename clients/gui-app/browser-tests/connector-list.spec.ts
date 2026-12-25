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
    };
  }
}

const CUSTOM = "server:44444444-0000-4000-8000-00000000000";

/** The real Connectors page with `scene` connected. */
async function open(page: Page, scene: string): Promise<void> {
  await page.goto(`${fixture("connector-list")}?scene=${scene}`);
  await expect(
    page.getByRole("heading", { name: /^Add a connector/ }),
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

/** Nothing in the page's connectors, or in an open window, is past its edge. */
async function expectNothingBeyond(page: Page): Promise<void> {
  const beyond = await page.evaluate(() => ({
    page:
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
    content: [
      ...document.querySelectorAll(
        "li[data-connector] *, [role='dialog'], [role='dialog'] *",
      ),
    ]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return (
          box.width > 0 &&
          (box.left < -0.5 || box.right > window.innerWidth + 0.5)
        );
      })
      .map((element) => element.textContent),
  }));
  expect(beyond).toEqual({ page: 0, content: [] });
}

for (const width of [320, 390, 768, 1280]) {
  test(`nothing scrolls sideways at ${String(width)} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "settled");
    await expect(buttonIn(page, "slack", "3 bots")).toBeVisible();
    await expectNothingBeyond(page);

    // GitHub's row in each state an account can be in.
    await open(page, "github");
    await expect(
      connector(page, "github").getByText("acme-infra").first(),
    ).toBeVisible();
    await expectNothingBeyond(page);
  });
}

for (const size of [
  { width: 390, height: 640 },
  { width: 1280, height: 600 },
]) {
  test(`GitHub's long lists scroll inside their window at ${String(size.width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await open(page, "githubKnown");
    await buttonIn(page, "github", "Connect GitHub").click();
    const accounts = page.getByRole("dialog");
    await expect(
      accounts.getByRole("button", { name: "Cancel", exact: true }),
    ).toBeInViewport({ ratio: 1 });
    await expectNothingBeyond(page);
    const lastAccount = accounts.getByText("acme-30", { exact: true });
    await expect(lastAccount).not.toBeInViewport();
    await lastAccount.scrollIntoViewIfNeeded();
    await expect(lastAccount).toBeInViewport({ ratio: 1 });
    await expect(
      accounts.getByRole("button", { name: "Cancel", exact: true }),
    ).toBeInViewport({ ratio: 1 });

    await open(page, "githubLinked");
    await buttonIn(page, "github", "412 repositories").click();
    const repositories = page.getByRole("dialog");
    const done = repositories.getByRole("button", {
      name: "Done",
      exact: true,
    });
    await expect(done).toBeInViewport({ ratio: 1 });
    await expectNothingBeyond(page);
    const more = repositories.getByText("and 112 more", { exact: true });
    await expect(more).not.toBeInViewport();
    await more.scrollIntoViewIfNeeded();
    await expect(more).toBeInViewport({ ratio: 1 });
    await expect(done).toBeInViewport({ ratio: 1 });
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
    await expectNothingBeyond(page);
  });
}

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

test("GitHub's list takes focus, and gives it back to Connect", async ({
  page,
}) => {
  await open(page, "githubKnown");
  const connect = buttonIn(page, "github", "Connect GitHub");
  await connect.press("Enter");
  await expect(page.getByRole("dialog").locator(":focus")).toHaveCount(1);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(connect).toBeFocused();
});

test("an account's windows give focus back to what opened them", async ({
  page,
}) => {
  await open(page, "githubLinked");
  const names = buttonIn(page, "github", "412 repositories");
  await names.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(names).toBeFocused();

  const more = buttonIn(page, "github", "More for acme");
  await more.press("Enter");
  await expect(item(page, "Change repositories")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "Agents")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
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
