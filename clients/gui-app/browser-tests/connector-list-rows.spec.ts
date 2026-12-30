import { expect, test, type Page } from "@playwright/test";
import {
  addTab,
  box,
  buttonIn,
  connectByKeyboard,
  connector,
  expectButtonsBelow,
  expectNothingBeyond,
  expectOpen,
  heading,
  hold,
  ids,
  item,
  open,
  openSettingsDialog,
  refuse,
  release,
  rows,
} from "./support/connector-list.ts";
import { boxOf, nextFrames, settledLayer } from "./support/fixtures.ts";

/** Ends the open PagerDuty attempt with a refusal. */
async function refusePagerDuty(
  page: Page,
  refusal: Readonly<Record<string, unknown>>,
): Promise<void> {
  await buttonIn(page, "pagerduty", "Reconnect").click();
  await expect(
    connector(page, "pagerduty")
      .getByText("Finish connecting in your browser")
      .first(),
  ).toBeVisible();
  await page.evaluate((result) => {
    window.__connectorList?.answer("status", { kind: "result", result });
    window.dispatchEvent(new Event("focus"));
  }, refusal);
  await expect(buttonIn(page, "pagerduty", "Dismiss")).toBeVisible();
}

/** The row's three spacing units follow the app's text size. */
async function rowInset(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.75,
  );
}

/** PagerDuty's "⋯" or "✕" is at the row's top right, beside the name. */
async function expectCorner(page: Page, control: string): Promise<void> {
  const row = connector(page, "pagerduty");
  const corner = await box(buttonIn(page, "pagerduty", control));
  const name = await box(row.getByText("PagerDuty", { exact: true }).first());
  expect((await box(row)).right - corner.right).toBeCloseTo(
    await rowInset(page),
    1,
  );
  // Level with the name, and off the letters of the line below, which start a
  // few pixels into the line's box.
  expect(
    Math.abs(corner.top + corner.bottom - name.top - name.bottom),
  ).toBeLessThanOrEqual(2);
  expect(corner.bottom - name.bottom).toBeLessThanOrEqual(3.5);
}

/** The block holding the name and state line reaches the row's far padding. */
async function expectWholeWidth(page: Page): Promise<void> {
  const row = connector(page, "pagerduty");
  const block = row.locator("[data-connector-name]").locator("../..");
  expect((await box(row)).right - (await box(block)).right).toBeCloseTo(
    await rowInset(page),
    1,
  );
}

test("in a wide list a refused Switch on puts its buttons below the line, not beside it in pieces", async ({
  page,
}) => {
  await page.setViewportSize({ width: 704, height: 900 });
  await open(page, "pagerDutyWebhookLimit");
  await buttonIn(page, "pagerduty", "Switch on PagerDuty").click();
  const line = connector(page, "pagerduty").getByText(
    "acme already has 10 webhooks, PagerDuty's limit",
  );
  await expect(line).toBeVisible();

  const row = await box(connector(page, "pagerduty"));
  expect(row.right - row.left).toBeGreaterThan(560);
  await expectButtonsBelow(page, line, [
    "1 bot",
    "Open PagerDuty",
    "Switch on PagerDuty",
  ]);
  await expectWholeWidth(page);
});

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
    await expectNothingBeyond(page);
  });

  test(`at ${width}, a refused Connect gives its line the row's width and keeps ✕ beside the name`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "pagerDutyLost");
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
    await open(page, "pagerDutyLost");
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
    await expectNothingBeyond(page);
  });
}

for (const width of [640, 704]) {
  test(`a long Slack status keeps the bot count in its column at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const account =
      "International Product Engineering and Infrastructure Operations";
    await open(page, `settled&slackAccount=${encodeURIComponent(account)}`);
    const slack = connector(page, "slack");
    const status = slack.locator("[data-connector-status]");
    await expect(status).toHaveText(`Connected · ${account}`);
    await page.evaluate(() => document.fonts.ready);
    const bots = await box(buttonIn(page, "slack", "3 bots"));
    const sentry = await box(buttonIn(page, "sentry", "1 bot"));
    expect(bots.top).toBeLessThan((await box(status)).bottom);
    expect(Math.abs(bots.right - sentry.right)).toBeLessThanOrEqual(1);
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
  const menu = await box(buttonIn(page, "slack", "More for Slack"));
  expect(menu.top + menu.bottom).toBe(bots.top + bots.bottom);

  // One healthy account sits under GitHub's name, with its repositories in
  // the status line and actions under the service's menu.
  const github = connector(page, "github");
  const githubName = await box(github.locator("[data-connector-name]"));
  const githubStatus = await box(github.locator("[data-connector-status]"));
  expect(githubStatus.top).toBeGreaterThanOrEqual(githubName.bottom - 1);
  await expect(github).toContainText("12 repositories");
  const accountMenu = await box(buttonIn(page, "github", "More for GitHub"));
  expect(
    Math.abs(
      accountMenu.top + accountMenu.bottom - githubName.top - githubName.bottom,
    ),
  ).toBeLessThanOrEqual(2);
});

for (const [width, scene, beside] of [
  [520, "sentryApprovalEnded", "Reconnect"],
  [390, "sentryApprovalEnded&role=viewer", "1 bot"],
] as const) {
  test(`${scene}: ⋯ is level with the button beside two state lines at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, scene);
    const button = await box(buttonIn(page, "sentry", beside));
    const menu = await box(buttonIn(page, "sentry", "More for Sentry"));

    expect(button.right).toBeLessThanOrEqual(menu.left);
    expect(
      Math.abs(menu.top + menu.bottom - button.top - button.bottom),
    ).toBeLessThanOrEqual(1);
  });
}

for (const [scene, id, name, beside] of [
  ["slackOnly", "slack", "Slack", "3 bots"],
  ["unreadBots", "slack", "Slack", "Bot count unavailable"],
  ["one", "notion", "Notion", null],
  ["services", "notion", "Notion", "Differs on Sam's Mac"],
] as const) {
  test(`${scene}: ⋯ aligns with the name at 320 and the whole label at 704`, async ({
    page,
  }) => {
    await open(page, scene);
    // At the app's root size, the unavailable count fits beside Slack at 320.
    await page.addStyleTag({ content: "html { font-size: 15px }" });
    const row = connector(page, id);
    const menu = buttonIn(page, id, `More for ${name}`);
    const label = row.locator("[data-connector-name]");
    if (beside === null) await expect(row.getByRole("button")).toHaveCount(1);
    else await expect(row.getByText(beside, { exact: true })).toBeVisible();

    for (const width of [320, 704]) {
      await page.setViewportSize({ width, height: 900 });
      const target = await box(width === 320 ? label : label.locator(".."));
      const corner = await box(menu);
      expect(
        Math.abs(corner.top + corner.bottom - target.top - target.bottom),
      ).toBeLessThanOrEqual(2);
    }
  });
}

for (const width of [320, 390, 1152]) {
  test(`at ${width}, a viewer reads whom to ask over the connectors to add`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, "settled&role=viewer");
    const line = page.getByText("Ask an admin to add one", { exact: true });
    await expect(line).toBeHidden();

    await addTab(page).click();

    await expect(line).toBeInViewport({ ratio: 1 });
    const words = await box(line);
    const chips = await box(page.getByRole("group", { name: "Category" }));
    expect(words.top).toBeGreaterThanOrEqual((await box(addTab(page))).bottom);
    expect(words.bottom).toBeLessThanOrEqual(chips.top);
    expect(words.left).toBe(chips.left);
    await expectNothingBeyond(page);
  });
}

test("a viewer with nothing connected reads it under the heading everyone has", async ({
  page,
}) => {
  await open(page, "empty&role=viewer");

  const title = await box(heading(page, /^Add a connector/));
  const line = await box(
    page.getByText("Ask an admin to add one", { exact: true }),
  );
  expect(line.top).toBeGreaterThanOrEqual(title.bottom);
  expect(line.left).toBe(title.left);
});

test("a refused connection is on the tab the page opens on", async ({
  page,
}) => {
  await open(page, "slackOnly");
  await addTab(page).click();
  await connectByKeyboard(page, "sentry", "Sentry");
  await refuse(page);

  await expectOpen(page, "yours");
  expect((await ids(rows(page)))[0]).toBe("sentry");
  await expect(
    connector(page, "sentry")
      .getByText("Sentry refused the connection")
      .first(),
  ).toBeInViewport({ ratio: 1 });
});

test("on a desktop ⋯ stays in the line of buttons", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, "pagerDutyWebhookOff");

  await expect(buttonIn(page, "pagerduty", "More for PagerDuty")).not.toHaveCSS(
    "position",
    "absolute",
  );
});

for (const [scene, id, count, control] of [
  ["settled", "slack", "3 bots", /^Edit Release bot/],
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

for (const width of [390, 1440]) {
  test(`Linear offers tools alone before and after sign-in at ${String(width)} px`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await open(page, "linearTools");
    const linear = connector(page, "linear");
    await connectByKeyboard(page, "linear", "Linear");
    const prepares = await page.evaluate(() =>
      window.__connectorList?.prepares(),
    );
    expect(prepares).toMatchObject([
      {
        provider: "mcp",
        selection: {
          catalogueId: "linear",
          part: "tools",
          offer: { events: null },
        },
      },
    ]);
    expect(prepares?.[0].selection).not.toHaveProperty("continueTo");
    await page.evaluate(() => {
      window.__connectorList?.finish("linear", "Acme", 0);
      window.dispatchEvent(new Event("focus"));
    });
    await expect(linear.getByText("Connected", { exact: true })).toBeVisible();
    await expect(linear.getByText(/New bot|No bots|Retry|Waiting/)).toHaveCount(
      0,
    );
    await buttonIn(page, "linear", "More for Linear").click();
    const menu = await settledLayer(page, page.getByRole("menu"));
    await expect(linear).toBeInViewport({ ratio: 1 });
    await expect(menu).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("menuitem")).toHaveText([
      "Tools",
      "Disconnect for Acme Team",
    ]);
    expect(
      await page.evaluate(() => window.__connectorList?.toastCount()),
    ).toBe(0);
    expect(errors).toEqual([]);
  });
}

for (const [surface, width] of [
  ["Settings", 1280],
  ["Settings", 640],
  ["Settings", 390],
  ["Settings", 350],
  ["Settings", 320],
  ["standalone", 390],
] as const) {
  test(`Discord pause and resume keep the bot controls usable in ${surface} at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    if (surface === "standalone") await open(page, "discordPause");
    else await openSettingsDialog(page, "discordPause");
    const row = connector(page, "discord");
    await buttonIn(page, "discord", "1 bot").click();
    // A bot below the fold only loads its menu when it comes into view.
    const name = row.getByText("Checkout Reviewer", { exact: true });
    await name.scrollIntoViewIfNeeded();
    const edit = buttonIn(page, "discord", "Edit Checkout Reviewer");
    const menu = buttonIn(page, "discord", "More for Checkout Reviewer");
    await edit.hover();
    await menu.click();
    const action = (name: string) =>
      item(page, name).or(page.getByRole("button", { name, exact: true }));
    await expect(action("Pause")).toBeVisible();
    await action("Pause").click();
    const paused = row.getByText("Paused", { exact: true });
    const resume = action("Resume");

    await expect(paused).toBeVisible();
    const title = await boxOf(name);
    const status = await boxOf(paused);
    if (width < 640)
      expect(status.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    await menu.scrollIntoViewIfNeeded();
    const menuBox = await box(menu);
    expect(
      menuBox.left >= title.x + title.width || menuBox.bottom <= title.y,
    ).toBe(true);
    expect(menuBox.right).toBeLessThanOrEqual((await box(edit)).right);
    for (const button of [edit, menu]) {
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(
        await button.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    }
    await edit.hover();
    await menu.click();
    await resume.click();
    await expect(paused).toHaveCount(0);
    await expect(menu).toBeFocused();
    await edit.hover();
    await menu.click();
    await expect(action("Remove from Discord")).toBeVisible();
  });
}

test("Discord reads places once when an expanded bot leaves and returns to view", async ({
  page,
}) => {
  await open(page, "discordPause");
  const reads = () =>
    page.evaluate(() => window.__connectorList?.placesReads());
  expect(await reads()).toBe(0);
  await buttonIn(page, "discord", "1 bot").click();
  const more = buttonIn(page, "discord", "More for Checkout Reviewer");
  await expect(more).toBeVisible();
  expect(await reads()).toBe(1);
  const bot = more.locator("xpath=ancestor::li[1]");
  await bot.evaluate((element) => {
    element.style.transform = "translateY(200vh)";
  });
  await expect(bot).not.toBeInViewport();
  await nextFrames(page, 3);
  await bot.evaluate((element) => {
    element.style.removeProperty("transform");
  });
  await expect(bot).toBeInViewport();
  await nextFrames(page, 3);
  expect(await reads()).toBe(1);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`connector words in a split Settings pane, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 390, height: 850 });
    await open(page, "narrowRows&jira=connected&jira-second=none&failJiraList");
    // Settings occupies half the window when another pane is open.
    await page.addStyleTag({ content: "#root { width: 50% }" });
    const jira = connector(page, "atlassian");
    const slack = connector(page, "slack");
    const name = jira.locator("[data-connector-name]");
    const account = slack.locator("[data-connector-status]");
    await expect(name).toHaveText("Atlassian (Jira, Confluence)");
    await expect(account).toHaveText("Connected · one-atlas-z8n1l-production");
    await page.evaluate(() => document.fonts.ready);
    for (const [row, label] of [
      [jira, name],
      [slack, account],
    ] as const) {
      await expect(label).toHaveCSS("text-overflow", "ellipsis");
      const tooltip = page.getByRole("tooltip");
      const fullText = await label.innerText();
      await label.hover();
      await expect(tooltip).toHaveText(fullText);
      await page.keyboard.press("Escape");
      await page.mouse.move(0, 0);
      await expect(tooltip).toHaveCount(0);
      await row.press("Tab");
      await expect(label).toBeFocused();
      await expect(tooltip).toHaveText(fullText);
      await expect(label).toHaveAccessibleName(fullText);
      await expect(label).toHaveAccessibleDescription("");
      await page.keyboard.press("Escape");
      await expect(tooltip).toHaveCount(0);
    }
    await expect(buttonIn(page, "atlassian", "1 bot")).toBeVisible();
    await expect(slack.getByText("Bot count unavailable")).toBeVisible();
    for (const width of [390, 640, 1280]) {
      await page.setViewportSize({ width, height: 850 });
      for (const row of [jira, slack]) {
        expect(
          await row.evaluate((el) => el.scrollWidth - el.clientWidth),
        ).toBe(0);
      }
    }
    await expect(name).not.toHaveJSProperty("tabIndex", 0);
    await expect(account).not.toHaveJSProperty("tabIndex", 0);
  });
}

test.describe("connector labels on touch screens", () => {
  test.use({ hasTouch: true });

  for (const colorScheme of ["light", "dark"] as const) {
    test(`shows the whole connector name and account without a tooltip, ${colorScheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 390, height: 850 });
      await open(
        page,
        "narrowRows&jira=connected&jira-second=none&failJiraList",
      );
      await page.addStyleTag({ content: "#root { width: 50% }" });
      await page.evaluate(() => document.fonts.ready);
      const name = connector(page, "atlassian").locator(
        "[data-connector-name]",
      );
      const account = connector(page, "slack").locator(
        "[data-connector-status]",
      );
      await expect(name).toHaveText("Atlassian (Jira, Confluence)");
      await expect(account).toHaveText(
        "Connected · one-atlas-z8n1l-production",
      );
      for (const width of [390, 640, 1280]) {
        await page.setViewportSize({ width, height: 850 });
        for (const label of [name, account]) {
          await expect(label).toBeVisible();
          await expect(label).not.toHaveJSProperty("tabIndex", 0);
          expect(
            await label.evaluate(
              (el) =>
                el.scrollWidth > el.clientWidth ||
                el.scrollHeight > el.clientHeight,
            ),
          ).toBe(false);
        }
      }
    });
  }
});
