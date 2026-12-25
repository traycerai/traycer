import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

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
      readonly connect: (id: string) => void;
      readonly attempts: () => readonly string[];
      readonly rereadPage: () => Promise<void>;
      readonly hold: (request: string) => void;
      readonly release: () => void;
    };
  }
}

const CUSTOM = "server:44444444-0000-4000-8000-00000000000";

const region = (page: Page): Locator =>
  page.getByRole("region", { name: "Connectors" });

const tab = (page: Page, name: RegExp): Locator =>
  page.getByRole("tab", { name });
const yoursTab = (page: Page): Locator => tab(page, /^Your connectors/);
const addTab = (page: Page): Locator => tab(page, /^Add a connector/);
const heading = (page: Page, name: RegExp): Locator =>
  page.getByRole("heading", { name });

/** Waits for the list: its switch, or the heading a lone part has. */
async function ready(page: Page): Promise<void> {
  await expect(
    yoursTab(page)
      .or(heading(page, /^(Your connectors|Add a connector)/))
      .first(),
  ).toBeVisible({ timeout: 30_000 });
}

/** The real Connectors page with `scene` connected. */
async function open(page: Page, scene: string): Promise<void> {
  await page.goto(`${fixture("connector-list")}?scene=${scene}`);
  await ready(page);
}

/** The connectors of one part of the list, open or not, top to bottom. */
function listed(page: Page, part: "yours" | "add"): Locator {
  return region(page).locator(
    `[data-slot=tabs-content][id$="-content-${part}"] > div > ul > li`,
  );
}

const rows = (page: Page): Locator => listed(page, "yours");
const tiles = (page: Page): Locator => listed(page, "add");

/** The part on screen, by the switch. */
async function expectOpen(page: Page, part: "yours" | "add"): Promise<void> {
  const [on, off] =
    part === "yours"
      ? [yoursTab(page), addTab(page)]
      : [addTab(page), yoursTab(page)];
  await expect(on).toHaveAttribute("aria-selected", "true");
  await expect(off).toHaveAttribute("aria-selected", "false");
}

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

  await addTab(page).click();
  await page.getByRole("button", { name: "Data", exact: true }).click();

  await expect(connector(page, "gitlab")).toHaveCount(0);
  await expect(connector(page, "supabase")).toBeVisible();
  expect(await ids(rows(page))).toEqual(before);
});

test("a search looks through rows and tiles, past the category", async ({
  page,
}) => {
  await open(page, "settled");
  await addTab(page).click();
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
  // The page's own pane scrolls, not the document.
  const beyond = await page.evaluate(() => ({
    page: [...document.querySelectorAll("main")].reduce(
      (most, main) => Math.max(most, main.scrollWidth - main.clientWidth),
      0,
    ),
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
    await addTab(page).click();
    await expect(buttonIn(page, "gitlab", "Connect GitLab")).toBeVisible();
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

for (const scene of ["teamsAsked", "teamsFullAsked", "teamsSignInEnded"]) {
  test(`nothing scrolls sideways at 320 px with ${scene}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    await open(page, scene);
    await expect(buttonIn(page, "teams", "Copy request")).toBeVisible();

    await expectNothingBeyond(page);
  });
}

test("focus goes to the open part's tab when Teams' request is cancelled", async ({
  page,
}) => {
  await open(page, "teamsAsked");

  await buttonIn(page, "teams", "Cancel request").press("Enter");

  // Teams' tile is in the part that is not open, so focus waits on the tab.
  await expect(
    page.getByRole("tab", { name: /^Your connectors/ }),
  ).toBeFocused();
});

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

test("closing the list GitHub's tile opened gives focus back to the tile", async ({
  page,
}) => {
  await open(page, "githubKnownBeside");
  await addTab(page).click();
  const connect = buttonIn(page, "github", "Connect GitHub");
  await connect.press("Enter");
  await expect(page.getByRole("dialog").locator(":focus")).toHaveCount(1);

  await page.keyboard.press("Escape");

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(connect).toBeFocused();
  await expect(connect).toBeInViewport({ ratio: 1 });
  await expectOpen(page, "add");
});

test("closing the list GitHub came back with leaves your connectors open", async ({
  page,
}) => {
  await open(page, "githubTripBeside");
  await buttonIn(page, "github", "Add account").click();
  await expect(connector(page, "github")).toContainText("Waiting for GitHub");
  await addTab(page).click();
  await expect(addTab(page)).toBeFocused();

  await page.evaluate(() => {
    window.__connectorList?.answer("status", {
      kind: "result",
      result: { kind: "github-accounts" },
    });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByRole("dialog").locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectOpen(page, "yours");
  // The window gives the focus back to the tab that was pressed, which does
  // not open its part for that.
  const focused = page.locator("[role=tab]:focus");
  await expect(focused).toBeVisible();
  await expectOpen(page, "yours");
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

for (const name of ["Edit", "Disconnect", "Remove"] as const) {
  test(`closing ${name} brings the row it came from back into sight`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 400 });
    await open(page, "twelve");
    // Found by its markup: behind a dialog the row has no role to find it by.
    const more = connector(page, `${CUSTOM}1`).locator("[data-connector-menu]");
    await more.press("Enter");
    await item(page, name).press("Enter");
    const dialog = page.locator("[role=dialog], [role=alertdialog]");
    await expect(dialog).toBeVisible();
    // Behind the dialog, the row ends up out of sight.
    await more.evaluate((button) => {
      const main = button.closest("main");
      if (main === null) return;
      const high = button.getBoundingClientRect().top < main.clientHeight / 2;
      main.scrollTop = high ? main.scrollHeight : 0;
    });
    await expect(more).not.toBeInViewport();

    if (name === "Edit") await page.keyboard.press("Escape");
    else
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await expect(more).toBeFocused();
    await expect(more).toBeInViewport({ ratio: 1 });
  });
}

test("a Connect that ends after the person scrolled away scrolls nothing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await open(page, "twelve");
  await addTab(page).click();
  await connectByKeyboard(page, "gitlab", "GitLab");
  const pane = page.locator("main");
  await pane.hover();
  await page.mouse.wheel(0, 2000);
  await expect(connector(page, "gitlab")).not.toBeInViewport();

  await page.evaluate(() => {
    window.__connectorList?.finish("gitlab", "Acme", 1);
    window.dispatchEvent(new Event("focus"));
  });

  await expect(connector(page, "gitlab")).toContainText("Connected");
  // Focus stayed with the connector, and the page did not go after it.
  await expect(connector(page, "gitlab").locator("button:focus")).toHaveCount(
    1,
  );
  await expect(connector(page, "gitlab")).not.toBeInViewport();
});

const hold = (page: Page, request: string): Promise<void> =>
  page.evaluate((held) => window.__connectorList?.hold(held), request);
const release = (page: Page): Promise<void> =>
  page.evaluate(() => window.__connectorList?.release());

for (const answered of ["at once", "late"]) {
  test(`a service that takes no sign-in, answered ${answered}, opens your connectors on its row`, async ({
    page,
  }) => {
    await open(page, "one");
    await addTab(page).click();
    if (answered === "late") await hold(page, "POST mcp-servers");

    await buttonIn(page, "hugging-face", "Connect Hugging Face").press("Enter");

    await expectOpen(page, "yours");
    if (answered === "late") await release(page);
    await expect(rows(page).and(connector(page, "hugging-face"))).toBeVisible();
    await expect(connector(page, "hugging-face").locator(":focus")).toHaveCount(
      1,
    );
  });
}

test("disconnecting the last service keeps the chosen category", async ({
  page,
}) => {
  await open(page, "slackOnly");
  await addTab(page).click();
  const data = region(page).getByRole("button", { name: "Data", exact: true });
  await data.click();
  await yoursTab(page).click();

  await end(page, "slack", "Slack", "Disconnect");

  await expect(heading(page, /^Add a connector/)).toBeFocused();
  await expect(data).toHaveAttribute("aria-pressed", "true");
});

test("pressing the switch before a saved key's row is read leaves everything", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page, "one");
  await addTab(page).click();
  await buttonIn(page, "square", "Connect Square").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "API key" }).fill("a-square-key");
  await hold(page, "GET mcp-servers");
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await finishDialog(page, /^Square connected/);
  await yoursTab(page).click();
  await addTab(page).click();
  const pane = page.locator("main");
  await pane.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(() => pane.evaluate((main) => main.scrollTop)).toBe(300);

  await release(page);

  await expect(yoursTab(page)).toHaveAccessibleName("Your connectors 2");
  await expectOpen(page, "add");
  await expect(addTab(page)).toBeFocused();
  expect(await pane.evaluate((main) => main.scrollTop)).toBe(300);
});

for (const { from, query, kept } of [
  { from: "Add custom", query: "foo", kept: "" },
  { from: "Add custom", query: "mcp.example", kept: "mcp.example" },
  { from: "as custom", query: "https://mcp.example.test/tools", kept: "" },
]) {
  test(`adding from ${from} while searching "${query}" focuses the new row`, async ({
    page,
  }) => {
    await open(page, "twelve");
    await search(page).fill(query);
    await page.getByRole("button", { name: new RegExp(from) }).click();
    const dialog = page.getByRole("dialog");
    const address = dialog.getByRole("textbox", { name: "Address or command" });
    await address.fill("https://mcp.example.test/tools");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();

    await finishDialog(page, /connected/);

    await expect(search(page)).toHaveValue(kept);
    const added = connector(page, `${CUSTOM}4`);
    await expect(added.locator(":focus")).toHaveCount(1);
    await expect(added).toBeInViewport({ ratio: 1 });
  });
}

for (const { query, kept } of [
  { query: "Acme files", kept: "" },
  { query: "Acme", kept: "Acme" },
]) {
  test(`renaming while searching "${query}" focuses the renamed row`, async ({
    page,
  }) => {
    await open(page, "twelve");
    await search(page).fill(query);
    await buttonIn(page, `${CUSTOM}3`, "More for Acme files").press("Enter");
    await item(page, "Edit").press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Zed reports");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();

    await finishDialog(page, /./);

    await expect(search(page)).toHaveValue(kept);
    await expect(connector(page, `${CUSTOM}3`).locator(":focus")).toHaveCount(
      1,
    );
  });
}

/** The count the switch, or a lone heading, gives a part. */
async function expectCounts(page: Page, yours: number): Promise<void> {
  await expect(rows(page)).toHaveCount(yours);
  await expect(yoursTab(page)).toHaveAccessibleName(
    `Your connectors ${String(yours)}`,
  );
  const toAdd = await tiles(page).count();
  await expect(addTab(page)).toHaveAccessibleName(
    `Add a connector ${String(toAdd)}`,
  );
}

test("opens on your connectors, counting both parts whole", async ({
  page,
}) => {
  await open(page, "twelve");

  await expectOpen(page, "yours");
  await expectCounts(page, 12);
  await expect(connector(page, "gitlab")).toBeHidden();
  await expect(page.getByRole("group", { name: "Category" })).toHaveCount(0);

  const whole = await addTab(page).textContent();
  await addTab(page).click();
  await page.getByRole("button", { name: "Data", exact: true }).click();

  await expect(connector(page, "gitlab")).toHaveCount(0);
  await expect(addTab(page)).toHaveText(whole ?? "");
});

test("opens on your connectors when a webhook is the only one", async ({
  page,
}) => {
  await open(page, "webhooks");

  await expectOpen(page, "yours");
  await expectCounts(page, 1);
  await expect(connector(page, "webhook")).toContainText("1 bot");
  expect(await ids(tiles(page))).not.toContain("webhook");
});

test("with nothing of one's own, those to add show alone", async ({ page }) => {
  await open(page, "empty");

  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(heading(page, /^Add a connector/)).toBeVisible();
  await expect(heading(page, /^Your connectors/)).toHaveCount(0);
  const whole = await heading(page, /^Add a connector/).textContent();

  await page.getByRole("button", { name: "Data", exact: true }).click();

  await expect(connector(page, "gitlab")).toHaveCount(0);
  await expect(heading(page, /^Add a connector/)).toHaveText(whole ?? "");
});

for (const [scene, when] of [
  ["all", "nothing is left to add"],
  ["unreadServices", "the services can't be read"],
]) {
  test(`your connectors show alone when ${when}`, async ({ page }) => {
    await open(page, scene);

    await expect(heading(page, /^Your connectors/)).toBeVisible();
    await expect(page.getByRole("tablist")).toHaveCount(0);
    await expect(heading(page, /^Add a connector/)).toHaveCount(0);
    await expect(rows(page).first()).toBeVisible();
    await expect(heading(page, /^Your connectors/)).toHaveText(
      `Your connectors ${String(await rows(page).count())}`,
    );
  });
}

test("the switch steps aside for a search and comes back as it was", async ({
  page,
}) => {
  await open(page, "settled");
  await addTab(page).click();

  await search(page).fill("git");

  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(page.getByRole("tabpanel")).toHaveCount(0);
  await expect(heading(page, /^Your connectors/)).toHaveText(
    "Your connectors 1",
  );
  await expect(heading(page, /^Add a connector/)).toHaveText(
    "Add a connector 1",
  );
  await expect(connector(page, "github")).toBeVisible();
  await expect(connector(page, "gitlab")).toBeVisible();

  await search(page).fill("");

  await expectOpen(page, "add");
  await expectCounts(page, 6);
});

test("the switch is a tab list the arrow keys move along", async ({ page }) => {
  await open(page, "settled");
  await expect(
    page.getByRole("tabpanel", { name: /^Your connectors/ }),
  ).toBeVisible();

  await yoursTab(page).focus();
  await page.keyboard.press("ArrowRight");

  await expect(addTab(page)).toBeFocused();
  await expectOpen(page, "add");
  await expect(
    page.getByRole("tabpanel", { name: /^Add a connector/ }),
  ).toBeVisible();
  await expect(page.getByRole("tabpanel")).toHaveCount(1);

  // One stop: Tab leaves the switch, and Shift+Tab comes back to the open tab.
  await page.keyboard.press("Tab");
  await expect(page.locator("[role=tablist] :focus")).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await expect(addTab(page)).toBeFocused();

  await page.keyboard.press("ArrowLeft");
  await expect(yoursTab(page)).toBeFocused();
  await expectOpen(page, "yours");
});

test("a pressed tile opens your connectors on its row", async ({ page }) => {
  await open(page, "settled");
  await addTab(page).click();

  await connectByKeyboard(page, "linear", "Linear");

  await expectOpen(page, "yours");
  await expectFocusIn(page, "linear");
  await expect(connector(page, "linear")).toBeInViewport();
});

for (const [address, how] of [
  ["https://none.example/mcp", "with no sign-in"],
  ["https://oauth.example/mcp", "that signs in in the browser"],
]) {
  test(`saving a custom connector ${how} opens your connectors`, async ({
    page,
  }) => {
    await open(page, "settled");
    await addTab(page).click();
    await page.getByRole("button", { name: "Add custom", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Address or command").fill(address);
    await dialog.getByLabel("Address or command").press("Tab");
    await dialog.getByLabel("Name", { exact: true }).fill("Widgets");

    await dialog.getByRole("button", { name: /^(Add|Connect)$/ }).click();

    // A browser sign-in leaves for the browser; a save ends with a dialog.
    if (address.includes("oauth"))
      await expect(dialog.getByRole("status")).toContainText(
        "Finish signing in to Widgets",
      );
    else await finishDialog(page, /connected/);
    // The dialog still holds the page, so the tab is read without its role.
    await expect(page.locator("[role=tab][aria-selected=true]")).toContainText(
      "Your connectors",
    );
    await expect(connector(page, `${CUSTOM}3`)).toBeVisible();
    if (address.includes("oauth"))
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  });
}

/** A save ends with a dialog that says so; the person closes it with Done. */
async function finishDialog(page: Page, title: RegExp): Promise<void> {
  const done = page.getByRole("dialog", { name: title });
  await expect(done).toBeVisible();
  await done.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("saving a key opens your connectors", async ({ page }) => {
  await open(page, "settled");
  await addTab(page).click();
  await buttonIn(page, "square", "Connect Square").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "API key" }).fill("a-square-key");

  await dialog.getByRole("button", { name: "Add", exact: true }).click();

  await finishDialog(page, /^Square connected/);
  await expectOpen(page, "yours");
  await expect(rows(page).and(connector(page, "square"))).toBeVisible();
  await expect(
    connector(page, "square").locator("button:focus"),
  ).toBeInViewport({ ratio: 1 });
});

test("cancelling a key returns to a tile the press did not focus", async ({
  page,
}) => {
  await open(page, "empty");
  const tile = buttonIn(page, "square", "Connect Square");
  // WebKit does not focus a button that is clicked.
  await tile.dispatchEvent("pointerdown");
  await tile.dispatchEvent("click");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await page.evaluate(async () => {
    window.__connectorList?.connect("notion");
    await window.__connectorList?.rereadPage();
  });
  // The dialog still holds the page, so the tab is read without its role.
  await expect(page.locator("[role=tab]").first()).toContainText("1");

  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

  await expect(tile).toBeFocused();
});

test("cancelling a key found by a search returns to its tile in sight", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await open(page, "settled");
  await addTab(page).click();
  await region(page).getByRole("button", { name: "Data", exact: true }).click();
  await search(page).fill("square");
  const tile = buttonIn(page, "square", "Connect Square");
  await tile.click();

  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Cancel", exact: true })
    .click();

  await expect(search(page)).toHaveValue("square");
  await expect(tile).toBeFocused();
  await expect(tile).toBeInViewport({ ratio: 1 });
});

/** Begins to connect Sentry, then opens the page again as `back` ended it. */
async function comeBack(
  page: Page,
  scene: string,
  back: "connected" | "refused",
): Promise<void> {
  await page.goto(`${fixture("connector-list")}?scene=${scene}&back=waiting`);
  await ready(page);
  if ((await addTab(page).count()) > 0) await addTab(page).click();
  await connectByKeyboard(page, "sentry", "Sentry");
  await expect
    .poll(() =>
      page.evaluate(() => window.__connectorList?.attempts().length ?? 0),
    )
    .toBe(1);
  await page.goto(`${fixture("connector-list")}?scene=${scene}&back=${back}`);
  await ready(page);
}

test("coming back from a sign-in opens your connectors", async ({ page }) => {
  await comeBack(page, "empty", "connected");

  await expect(buttonIn(page, "sentry", "More for Sentry")).toBeVisible();
  await expectOpen(page, "yours");
});

test("a sign-in that didn't connect opens on your connectors", async ({
  page,
}) => {
  await comeBack(page, "one", "refused");

  await expect(buttonIn(page, "sentry", "Dismiss")).toBeVisible();
  await expectOpen(page, "yours");
});

for (const [gesture, give] of [
  [
    "a failed Connect is dismissed",
    async (page: Page) => {
      await refuse(page);
      await buttonIn(page, "sentry", "Dismiss").press("Enter");
    },
  ],
  [
    "a Connect is cancelled",
    async (page: Page) => {
      await buttonIn(page, "sentry", "Cancel").press("Enter");
    },
  ],
] as const) {
  test(`when ${gesture}, its tile is shown again with focus`, async ({
    page,
  }) => {
    await open(page, "one");
    await addTab(page).click();
    await connectByKeyboard(page, "sentry", "Sentry");

    await give(page);

    await expect(buttonIn(page, "sentry", "Connect Sentry")).toBeFocused();
    await expectOpen(page, "add");
  });
}

for (const [connector_, category] of [
  ["outside", "All"],
  ["inside", "Data"],
] as const) {
  test(`cancelling a searched Connect ${connector_} the category leaves ${category} chosen`, async ({
    page,
  }) => {
    const [id, name] =
      connector_ === "outside"
        ? ["gitlab", "GitLab"]
        : ["supabase", "Supabase"];
    await open(page, "one");
    await addTab(page).click();
    await page.getByRole("button", { name: "Data", exact: true }).click();
    await search(page).fill(name);
    await connectByKeyboard(page, id, name);

    await buttonIn(page, id, "Cancel").press("Enter");

    await expect(buttonIn(page, id, `Connect ${name}`)).toBeFocused();
    await expectOpen(page, "add");
    await expect(
      page.getByRole("button", { name: category, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  });
}

test("a person's press stays when the Connect they left ends", async ({
  page,
}) => {
  await open(page, "one");
  await addTab(page).click();
  await connectByKeyboard(page, "slack", "Slack");
  await addTab(page).click();

  await page.evaluate(() => {
    window.__connectorList?.finish("slack", "Acme", 3);
    window.dispatchEvent(new Event("focus"));
  });

  await expect(yoursTab(page)).toHaveAccessibleName("Your connectors 2");
  await expect(region(page).locator("+ [role=status]")).toContainText("Slack");
  await expect(buttonIn(page, "slack", "More for Slack")).toHaveCount(0);
  await expectOpen(page, "add");
});

test("a Connect that ends while a search hides its row is still announced", async ({
  page,
}) => {
  await open(page, "one");
  await addTab(page).click();
  await connectByKeyboard(page, "slack", "Slack");
  await search(page).fill("linear");
  await expect(connector(page, "slack")).toHaveCount(0);

  await page.evaluate(() => {
    window.__connectorList?.finish("slack", "Acme", 3);
    window.dispatchEvent(new Event("focus"));
  });

  await expect(region(page).locator("+ [role=status]")).toHaveText(
    "Slack: Connected · Acme",
  );
  await expect(connector(page, "slack")).toHaveCount(0);
});

test("a connector that appears by itself leaves those to add open", async ({
  page,
}) => {
  await open(page, "empty");

  await page.evaluate(async () => {
    window.__connectorList?.connect("notion");
    await window.__connectorList?.rereadPage();
  });

  await expectOpen(page, "add");
  await expect(yoursTab(page)).toHaveAccessibleName("Your connectors 1");
});

/** Chooses `name` in the connector's ⋯ and confirms what it asks. */
async function end(
  page: Page,
  id: string,
  more: string,
  name: "Disconnect" | "Remove",
): Promise<void> {
  await buttonIn(page, id, `More for ${more}`).press("Enter");
  await item(page, name).press("Enter");
  await page
    .getByRole("dialog")
    .or(page.getByRole("alertdialog"))
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .press("Enter");
}

test("disconnecting with others left goes to your connectors' tab", async ({
  page,
}) => {
  await open(page, "settled");

  await end(page, "slack", "Slack", "Disconnect");

  await expect(yoursTab(page)).toHaveAccessibleName("Your connectors 5");
  await expectOpen(page, "yours");
  await expect(yoursTab(page)).toBeFocused();
});

test("disconnecting the last one leaves those to add, on its tile", async ({
  page,
}) => {
  await open(page, "slackOnly");

  await end(page, "slack", "Slack", "Disconnect");

  await expect(buttonIn(page, "slack", "Connect Slack")).toBeFocused();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect(heading(page, /^Add a connector/)).toBeVisible();
});

test("removing the last custom connector goes to the Add heading", async ({
  page,
}) => {
  await open(page, "customOnly");

  await end(page, `${CUSTOM}1`, "Acme files", "Remove");

  await expect(rows(page)).toHaveCount(0);
  await expect(heading(page, /^Add a connector/)).toBeFocused();
  await expect(page.getByRole("tablist")).toHaveCount(0);
});

test("disconnecting during a search goes to the tile found", async ({
  page,
}) => {
  await open(page, "settled");
  await search(page).fill("slack");

  await end(page, "slack", "Slack", "Disconnect");

  await expect(buttonIn(page, "slack", "Connect Slack")).toBeFocused();
});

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

for (const [scene, id, count, control] of [
  ["settled", "slack", "3 bots", /^Release bot/],
  ["openNow", "sentry", "1 bot", "Edit Incident triage"],
] as const) {
  test(`${id}'s open list of bots and its focus stay through a re-read`, async ({
    page,
  }) => {
    await open(page, scene);
    const toggle = buttonIn(page, id, count);
    await toggle.press("Enter");
    // By name: "38 open now" is read later and drawn ahead of "Edit".
    const button = connector(page, id).getByRole("button", { name: control });
    await page.keyboard.press("Tab");
    await button.focus();
    await expect(button).toBeFocused();

    await hold(page, "bots usage.list");
    await page.evaluate(() => {
      void window.__connectorList?.rereadPage();
    });
    await nextFrames(page, 4);

    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(button).toBeFocused();
    await release(page);
    await nextFrames(page, 4);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(button).toBeFocused();
  });
}

for (const after of ["waits", "scrolls"] as const) {
  test(`a saved key's row read late takes focus and ${after === "waits" ? "comes into sight" : "leaves the person's scroll"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await open(page, "twelve");
    await addTab(page).click();
    await buttonIn(page, "square", "Connect Square").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "API key" }).fill("a-square-key");
    await hold(page, "GET connector-services");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    // The save gives up on the held read before it says it is done.
    const done = page.getByRole("dialog", { name: /^Square connected/ });
    await expect(done).toBeVisible({ timeout: 60_000 });
    await done.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const pane = page.locator("main");
    if (after === "scrolls") {
      await pane.hover();
      await page.mouse.wheel(0, -4000);
      await expect.poll(() => pane.evaluate((main) => main.scrollTop)).toBe(0);
    } else {
      // Moved with no act of the person's, so the row arrives out of sight.
      await pane.evaluate((main) => {
        main.scrollTop = 0;
      });
    }

    // Until the services are read, the key is listed under its server alone.
    const row = connector(page, "square");
    await expect(row.and(page.locator("[tabindex]"))).toHaveCount(0);
    await release(page);
    await page.evaluate(() => window.__connectorList?.rereadPage());

    await expect(row.locator("button:focus")).toHaveCount(1);
    await nextFrames(page, 4);
    if (after === "waits") await expect(row).toBeInViewport({ ratio: 1 });
    else await expect(row).not.toBeInViewport();
  });
}
