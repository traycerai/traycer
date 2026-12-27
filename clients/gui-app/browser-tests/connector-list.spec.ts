import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";
import {
  CUSTOM,
  addTab,
  heading,
  ready,
  open,
  rows,
  tiles,
  expectOpen,
  ids,
  connector,
  buttonIn,
  item,
  search,
  expectFocusIn,
  connectByKeyboard,
  refuse,
  expectNothingBeyond,
  hold,
  release,
} from "./support/connector-list";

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
      readonly requests: () => readonly string[];
      readonly createdTrigger: () => unknown;
      readonly failBindingCreate: () => void;
      readonly loseBindingCreateAnswer: () => void;
      readonly pagerDutyServices: (
        first: readonly { readonly key: string; readonly label: string }[],
        later: readonly { readonly key: string; readonly label: string }[],
      ) => void;
    };
  }
}

async function openSettingsDialog(page: Page, scene: string): Promise<void> {
  await page.goto(
    `${fixture("connector-settings-dialog")}?scene=${scene}&environment=Studio`,
  );
  await expect(page.getByRole("dialog")).toBeVisible();
  await ready(page);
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

test("Escape clears connector search before the Settings dialog closes", async ({
  page,
}) => {
  await openSettingsDialog(page, "settled");
  const dialog = page.getByRole("dialog");
  const searchBox = search(page);
  await searchBox.fill("slack");

  await searchBox.press("Escape");

  await expect(searchBox).toHaveValue("");
  await expect(dialog).toBeVisible();

  await searchBox.press("Escape");

  await expect(dialog).toHaveCount(0);
});

for (const width of [610, 475, 425, 390, 320]) {
  test(`Settings Connectors keeps its heading and counted tabs clear at ${String(width)} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await openSettingsDialog(page, "slackOnly");
    const dialog = page.getByRole("dialog");
    const connectorHeader = heading(page, /^Connectors/).locator(
      "xpath=ancestor::header[1]",
    );
    const searchBox = search(page);

    const headerText = (await connectorHeader.textContent()) ?? "";
    expect(headerText.match(/Studio/gu)).toHaveLength(1);
    expect((await boxOf(connectorHeader)).y).toBeLessThan(
      (await boxOf(searchBox)).y,
    );
    await expectOpen(page, "yours");
    const tabs = dialog.getByRole("tab");
    await expect(tabs).toHaveCount(2);
    for (const tab of await tabs.all()) {
      expect(
        await tab.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
    }
    await expect(tabs.nth(0)).toHaveAccessibleName("Your connectors 1");
    await expect(tabs.nth(1)).toHaveAccessibleName(/^Add a connector \d+$/u);
    await expectNothingBeyond(page);
  });
}

test("Add custom restores keyboard-visible focus for Escape and Cancel only", async ({
  page,
}) => {
  await openSettingsDialog(page, "settled");
  const addCustom = page.getByRole("button", {
    name: "Add custom",
    exact: true,
  });
  const dialogs = page.locator('[role="dialog"]');
  const tabTo = async (target: Locator): Promise<void> => {
    for (let count = 0; count < 60; count += 1) {
      if (
        await target.evaluate((element) => element === document.activeElement)
      )
        return;
      await page.keyboard.press("Tab");
    }
    throw new Error(`Tab did not reach ${target.toString()}`);
  };
  const keyboardVisible = (target: Locator): Promise<boolean> =>
    target.evaluate((element) => element.matches(":focus-visible"));

  await search(page).focus();
  await page.keyboard.press("Tab");
  await expect(addCustom).toBeFocused();
  expect(await keyboardVisible(addCustom)).toBe(true);
  await page.keyboard.press("Enter");
  await expect(dialogs).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(dialogs).toHaveCount(1);
  await expect(addCustom).toBeFocused();
  expect(await keyboardVisible(addCustom)).toBe(true);

  await page.keyboard.press("Enter");
  const nested = dialogs.last();
  const cancel = nested.getByRole("button", { name: "Cancel", exact: true });
  await tabTo(cancel);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(addCustom).toBeFocused();
  expect(await keyboardVisible(addCustom)).toBe(true);

  await addCustom.click();
  await expect(dialogs).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(dialogs).toHaveCount(1);
  await expect(addCustom).toBeFocused();
  expect(await keyboardVisible(addCustom)).toBe(false);

  await page.keyboard.press("Enter");
  await expect(dialogs).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(dialogs).toHaveCount(1);
  await expect(addCustom).toBeFocused();
  expect(await keyboardVisible(addCustom)).toBe(true);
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
  await expectNothingBeyond(page);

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
  await expectNothingBeyond(page);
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

  await expect(buttonIn(page, "sentry", "Open the page again")).toBeFocused();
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
  await addTab(page).click();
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
  const openAgain = buttonIn(page, "sentry", "Open the page again");
  await expect(openAgain).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(trouble).toBeFocused();
  await expect(openAgain).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(item(page, "Open again")).toHaveCount(0);
  await expect(item(page, "Copy link")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trouble).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);

  await page.keyboard.press("Enter");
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
  await buttonIn(page, "github", "More for GitHub").click();
  await item(page, "Add account").click();
  await expect(connector(page, "github")).toContainText(
    "Finish connecting in your browser",
  );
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

  const more = buttonIn(page, "github", "More for GitHub");
  await more.press("Enter");
  await expect(item(page, "Add account")).toBeFocused();
  await page.keyboard.press("ArrowDown");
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
  await expect(item(page, "Disconnect for Acme Team")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);

  await page.keyboard.press("Enter");
  await expect(item(page, "Tools")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(item(page, "Disconnect for Acme Team")).toBeFocused();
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

for (const name of ["Edit", "Disconnect for Acme Team", "Remove"] as const) {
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
    await page.clock.install();
    await hold(page, "GET connector-services");
    await dialog.getByRole("button", { name: "Add", exact: true }).click();
    const done = page.getByRole("dialog", { name: /^Square connected/ });
    // The save waits for the held services read and its retry. Jump one
    // request deadline at a time so the retry can start between jumps.
    await expect
      .poll(async () => {
        await page.clock.fastForward(15_000);
        return done.isVisible();
      })
      .toBe(true);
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
