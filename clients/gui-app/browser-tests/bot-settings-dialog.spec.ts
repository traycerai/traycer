import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

const BOT_ID = "bot-row-idle";

type MentionFixture =
  | false
  | "linear"
  | "linear-tools"
  | "jira"
  | "jira-taken"
  | "jira-update-taken";

type BotRowConnectorProbe = {
  readonly connectorOperations: () => ReadonlyArray<string>;
};

function connectorOperationsInPage(): ReadonlyArray<string> {
  const probe = (window as Window & { __botRowProbe?: BotRowConnectorProbe })
    .__botRowProbe;
  return probe?.connectorOperations() ?? [];
}

async function loadFixture(
  page: Page,
  settingsMentions: MentionFixture,
): Promise<Locator> {
  const service = settingsMentions === "linear" ? "linear" : "jira";
  let mentionQuery = "";
  if (settingsMentions === "linear-tools")
    mentionQuery = "&settings-linear-tools";
  else if (settingsMentions !== false)
    mentionQuery = `&settings-mentions=${service}`;
  const takenQuery =
    settingsMentions === "jira-taken" ? "&settings-name-taken=1" : "";
  const updateTakenQuery =
    settingsMentions === "jira-update-taken"
      ? "&settings-name-update-taken=1"
      : "";
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog${mentionQuery}${takenQuery}${updateTakenQuery}`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  return page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`);
}

async function openSettings(
  page: Page,
  settingsMentions: MentionFixture,
): Promise<Locator> {
  await (await loadFixture(page, settingsMentions)).click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const dialog = page.getByRole("dialog", { name: "Release helper settings" });
  await expect(dialog).toBeVisible();
  // A bot in no chat service opens on Channels.
  await expect(
    dialog.getByRole("tab", {
      name: settingsMentions === false ? "Profile" : "Channels",
    }),
  ).toHaveAttribute("aria-selected", "true");
  if (settingsMentions === false)
    await expect(dialog.getByLabel("Name")).toBeVisible();
  await nextFrames(page, 3);
  return dialog;
}

async function openDialogWithHeldChannelRead(
  page: Page,
  state: "cached" | "unresolved",
): Promise<Locator> {
  const channelState =
    state === "cached" ? "settings-cached-channels" : "settings-held-channels";
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&${channelState}&settings-mentions=jira`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`)
    .click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const dialog = page.getByRole("dialog").filter({
    has: page.getByRole("tablist", { name: "Edit bot" }),
  });
  await expect(dialog).toBeVisible();
  await expect
    .poll(() => page.evaluate(connectorOperationsInPage))
    .toContain("channels.list");
  await expect
    .poll(() =>
      page.evaluate(() => window.__botRowProbe?.channelRefreshFetching() ?? 0),
    )
    .toBeGreaterThan(0);
  return dialog;
}

async function expectFocusInside(dialog: Locator): Promise<void> {
  await expect
    .poll(() =>
      dialog.evaluate((surface) => surface.contains(document.activeElement)),
    )
    .toBe(true);
}

async function releaseChannelReadAndWait(page: Page): Promise<void> {
  await page.evaluate(() => window.__botRowProbe?.releaseChannelRefresh());
  await expect
    .poll(() =>
      page.evaluate(() => window.__botRowProbe?.channelRefreshFetching() ?? 0),
    )
    .toBe(0);
}

async function openSlackSubmenu(dialog: Locator, page: Page): Promise<Locator> {
  await dialog.getByRole("tab", { name: "Channels" }).click();
  await dialog.getByRole("button", { name: "Slack", exact: true }).click();
  const submenu = page.getByRole("dialog", { name: "Slack" });
  await expect(submenu).toBeVisible();
  await expect(submenu).toHaveAttribute("data-channel-submenu", "");
  return submenu;
}

async function expectInsideEditor(
  editor: Locator,
  submenu: Locator,
): Promise<void> {
  await expect(submenu).toBeInViewport({ ratio: 1 });
  const [bounds, panel] = await Promise.all([boxOf(editor), boxOf(submenu)]);
  expect(panel.x).toBeGreaterThanOrEqual(bounds.x);
  expect(panel.y).toBeGreaterThanOrEqual(bounds.y);
  expect(panel.x + panel.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  expect(panel.y + panel.height).toBeLessThanOrEqual(bounds.y + bounds.height);
}

async function expectNoHorizontalOverflow(dialog: Locator): Promise<void> {
  const sizes = await dialog.evaluate((surface) => {
    const scrollContainers = Array.from(surface.querySelectorAll("*"))
      .filter((element) => {
        const style = getComputedStyle(element);
        return style.overflowY === "auto" || style.overflowY === "scroll";
      })
      .map((element) => ({
        tagName: element.tagName,
        className: String(element.className),
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      }));
    return {
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth,
      surfaceClientWidth: surface.clientWidth,
      surfaceScrollWidth: surface.scrollWidth,
      scrollContainers,
    };
  });
  expect(sizes.document).toBeLessThanOrEqual(sizes.viewport);
  expect(sizes.surfaceScrollWidth).toBeLessThanOrEqual(
    sizes.surfaceClientWidth,
  );
  for (const container of sizes.scrollContainers) {
    expect(
      container.scrollWidth,
      `${container.tagName}.${container.className}`,
    ).toBeLessThanOrEqual(container.clientWidth);
  }
}

/** Holds a control to a finger's size, with all of it answering to the control. */
async function expectTouchTarget(target: Locator): Promise<void> {
  const size = await target.evaluate((node) => {
    const { left, top, right, bottom, width, height } =
      node.getBoundingClientRect();
    const corners = [
      [left + 4, top + 4],
      [right - 4, top + 4],
      [left + 4, bottom - 4],
      [right - 4, bottom - 4],
    ];
    return {
      width,
      height,
      ownsCorners: corners.every(([x, y]) =>
        node.contains(document.elementFromPoint(x, y)),
      ),
    };
  });
  expect(size.width).toBeGreaterThanOrEqual(44);
  expect(size.height).toBeGreaterThanOrEqual(44);
  expect(size.ownsCorners).toBe(true);
}

/** A finger's tap near a control's corner, away from what it draws. */
async function tapCorner(cdp: CDPSession, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("nothing to tap");
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + 6, y: box.y + 6 }],
  });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

for (const viewport of [
  { width: 390, height: 844, kind: "sheet" },
  { width: 768, height: 900, kind: "dialog" },
  { width: 1280, height: 800, kind: "dialog" },
]) {
  test.describe(`Edit bot at ${String(viewport.width)} px`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test(`opens as a ${viewport.kind} with Profile selected and all three tabs`, async ({
      page,
    }) => {
      const dialog = await openSettings(page, false);

      await expect(
        dialog.getByRole("tablist", { name: "Edit bot" }),
      ).toHaveCount(1);
      await expect(dialog.getByRole("tab", { name: "Channels" })).toBeVisible();
      await expect(dialog.getByRole("tab", { name: "Triggers" })).toBeVisible();
      await expect(dialog.getByLabel("Description")).toBeVisible();
      await expect(dialog.getByText("Skills", { exact: true })).toBeVisible();
      await expect(
        dialog.getByRole("region", { name: "Channels" }),
      ).toHaveCount(0);
      await expect(
        dialog.getByRole("region", { name: "Triggers" }),
      ).toHaveCount(0);

      const expectedSurface =
        viewport.kind === "sheet" ? "sheet-content" : "dialog-content";
      await expect(dialog).toHaveAttribute("data-slot", expectedSurface);
      await expectNoHorizontalOverflow(dialog);
    });

    test("switches between Channels and Triggers without horizontal overflow", async ({
      page,
    }) => {
      const dialog = await openSettings(page, false);

      await dialog.getByRole("tab", { name: "Channels" }).click();
      await expect(
        dialog.getByRole("region", { name: "Channels" }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Add to Slack" }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(dialog);

      await dialog.getByRole("tab", { name: "Triggers" }).click();
      await expect(
        dialog.getByRole("region", { name: "Triggers" }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(dialog);

      await dialog.getByRole("tab", { name: "Profile" }).click();
      await expect(dialog.getByLabel("Name")).toBeVisible();
      await expectNoHorizontalOverflow(dialog);
    });

    test("Linear opens its listening settings and offers Copy under More", async ({
      page,
    }) => {
      const dialog = await openSettings(page, "linear");
      const settings = dialog.getByRole("button", { name: "Linear settings" });
      await settings.press("Enter");
      const panel = page.getByRole("dialog", { name: "Linear", exact: true });
      await expect(
        panel.getByRole("button", { name: "Teams All teams" }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(panel);
      await page.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      if (viewport.kind === "dialog") await expect(settings).toBeFocused();

      await dialog.getByRole("button", { name: "More for Linear" }).click();
      await expect(
        page.getByRole(viewport.kind === "sheet" ? "button" : "menuitem", {
          name: "Copy @Release reviewer",
          exact: true,
        }),
      ).toBeVisible();
      const operations = await page.evaluate(connectorOperationsInPage);
      expect(operations).toContain("linear-app.get");
      expect(operations).not.toContain("mention-name.get");
    });

    test("loads mention names only when editing from the Jira service submenu", async ({
      page,
    }) => {
      const dialog = await openSettings(page, "jira");
      await dialog.getByRole("tab", { name: "Channels" }).click();
      const jira = dialog.getByRole("button", {
        name: "Jira",
        exact: true,
      });
      await expect(jira).toBeVisible();
      const mentionReads = () =>
        page
          .evaluate(connectorOperationsInPage)
          .then(
            (operations) =>
              operations.filter((op) => op === "mention-name.get").length,
          );
      await expect.poll(mentionReads).toBe(0);

      await jira.click();
      const submenu = page.getByRole("dialog", { name: "Jira" });
      await expect(submenu).toBeVisible();
      await expect(
        submenu.getByRole("button", {
          name: "Copy @traycerai Release helper 2",
        }),
      ).toBeVisible();
      await expect(
        submenu.getByRole("button", { name: "Edit mention name" }),
      ).toHaveCount(1);
      await submenu.getByRole("button", { name: "Edit mention name" }).click();
      await expect(
        submenu.getByRole("textbox", { name: "Mention name" }),
      ).toHaveValue("Release helper 2");
      await expect.poll(mentionReads).toBe(1);
      await expectNoHorizontalOverflow(submenu);
    });

    test("checks and sends an edited mention name on Enter", async ({
      page,
    }) => {
      const dialog = await openSettings(page, "jira");
      await dialog.getByRole("button", { name: "Jira", exact: true }).click();
      const submenu = page.getByRole("dialog", { name: "Jira" });
      await submenu.getByRole("button", { name: "Edit mention name" }).click();
      const input = submenu.getByRole("textbox", { name: "Mention name" });
      await input.fill("Release helper 3");
      await input.press("Enter");
      const sent = () =>
        page
          .evaluate(connectorOperationsInPage)
          .then((operations) => [
            operations.filter((op) => op === "mention-name.check").length,
            operations.filter((op) => op === "mention-name.update").length,
          ]);
      await expect.poll(sent).toEqual([1, 1]);
      await expect(submenu).toBeVisible();
    });

    if (viewport.kind === "dialog") {
      test("keeps the submenu open when Enter checks a new name, and Escape returns to its row", async ({
        page,
      }) => {
        const dialog = await openSettings(page, "jira");
        await dialog.getByRole("tab", { name: "Channels" }).click();
        const row = dialog.getByRole("button", {
          name: "Jira",
          exact: true,
        });
        await row.click();
        const submenu = page.getByRole("dialog", { name: "Jira" });
        await submenu
          .getByRole("button", { name: "Edit mention name" })
          .click();
        const input = submenu.getByRole("textbox", { name: "Mention name" });
        await input.fill("Release helper 3");
        await input.press("Enter");

        // The input makes way for the new name once the check has answered.
        await expect(input).toHaveCount(0);
        await nextFrames(page, 2);
        await expect(submenu).toHaveAttribute("data-state", "open");
        await expect(submenu.getByText("Release helper 3")).toBeVisible();

        await page.keyboard.press("Escape");

        await expect(submenu).toHaveCount(0);
        await expect(dialog).toBeVisible();
        await expect(row).toBeFocused();
      });
    }

    for (const { refused, fixtureName, updates } of [
      { refused: "the check", fixtureName: "jira-taken", updates: 0 },
      { refused: "the update", fixtureName: "jira-update-taken", updates: 1 },
    ] as const) {
      test(`keeps a mention name ${refused} finds taken in its own menu`, async ({
        page,
      }) => {
        const dialog = await openSettings(page, fixtureName);
        await dialog.getByRole("button", { name: "Jira", exact: true }).click();
        const submenu = page.getByRole("dialog", { name: "Jira" });
        await submenu
          .getByRole("button", { name: "Edit mention name" })
          .click();
        const input = submenu.getByRole("textbox", { name: "Mention name" });
        await input.fill("Occupied");
        await input.press("Enter");

        await expect(
          submenu.getByText("Taken in Jira · Traycer"),
        ).toBeVisible();
        await expect(submenu).toBeVisible();
        const operations = await page.evaluate(connectorOperationsInPage);
        expect(
          operations.filter((op) => op === "mention-name.check"),
        ).toHaveLength(1);
        expect(
          operations.filter((op) => op === "mention-name.update"),
        ).toHaveLength(updates);
      });
    }

    test("keeps the footer actions inside the editor surface", async ({
      page,
    }) => {
      const dialog = await openSettings(page, false);
      const buttons = ["Cancel", "Save"].map((name) =>
        dialog.getByRole("button", { name, exact: true }),
      );
      for (const button of buttons) {
        await expect(button).toBeVisible();
        await expect(button).toBeDisabled();
      }

      const boxes = await Promise.all(
        buttons.map(async (button) => {
          const box = await button.boundingBox();
          if (box === null)
            throw new Error("A footer button has no layout box");
          return box;
        }),
      );
      const dialogBox = await dialog.boundingBox();
      if (dialogBox === null) throw new Error("The editor has no layout box");
      const centres: number[] = [];
      for (const box of boxes) {
        expect(box.x).toBeGreaterThanOrEqual(dialogBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(
          dialogBox.x + dialogBox.width,
        );
        expect(box.y).toBeGreaterThanOrEqual(dialogBox.y);
        expect(box.y + box.height).toBeLessThanOrEqual(
          dialogBox.y + dialogBox.height,
        );
        centres.push(box.y + box.height / 2);
      }
      expect(Math.max(...centres) - Math.min(...centres)).toBeLessThanOrEqual(
        2,
      );
      await expectNoHorizontalOverflow(dialog);
    });

    test("leaves focus on the window when Cancel turns itself off", async ({
      page,
    }) => {
      const dialog = await openSettings(page, false);
      await dialog.getByLabel("Name").fill("Release captain");
      const cancel = dialog.getByRole("button", {
        name: "Cancel",
        exact: true,
      });

      await cancel.click();

      await expect(cancel).toBeDisabled();
      await expect(dialog).toBeFocused();
    });

    for (const closeWith of ["Close", "Escape"] as const) {
      test(`returns focus to the menu opener when ${closeWith} closes the editor`, async ({
        page,
      }) => {
        const more = await loadFixture(page, false);
        const elsewhere = page
          .locator(
            `[data-testid="task-panel-bot-row"]:not([data-chat-id="${BOT_ID}"])`,
          )
          .first()
          .getByRole("button", { name: /^Bot actions for / });
        await elsewhere.focus();
        await expect(elsewhere).toBeFocused();

        await more.evaluate((element) => {
          if (element instanceof HTMLElement) {
            element.dispatchEvent(
              new PointerEvent("pointerdown", {
                bubbles: true,
                cancelable: true,
                button: 0,
                pointerType: "mouse",
              }),
            );
          }
        });
        await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog.locator(":focus")).toHaveCount(1);

        if (closeWith === "Close") {
          await dialog
            .getByRole("button", { name: "Close", exact: true })
            .click();
        } else {
          await page.keyboard.press("Escape");
        }
        await expect(dialog).toBeHidden();
        await expect(more).toBeFocused();
      });
    }
  });
}

test.describe("desktop Slack channel submenu", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("leaves a Jira name edit for the Slack row in one click after one check", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=slack&settings-mentions=jira`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`)
      .click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    await editor.getByRole("tab", { name: "Channels" }).click();
    await editor.getByRole("button", { name: "Jira", exact: true }).click();
    const jira = page.getByRole("dialog", { name: "Jira" });
    await jira.getByRole("button", { name: "Edit mention name" }).click();
    await jira
      .getByRole("textbox", { name: "Mention name" })
      .fill("Release helper 3");

    await editor.getByRole("button", { name: "Slack", exact: true }).click();

    await expect(page.getByRole("dialog", { name: "Slack" })).toBeVisible();
    await expect(jira).toBeHidden();
    const operations = await page.evaluate(connectorOperationsInPage);
    expect(operations.filter((op) => op === "mention-name.check")).toHaveLength(
      1,
    );
  });

  test("opens inside the editor, sends nested Starts on choices as they are made, and keeps the Profile draft", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=slack`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const more = page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`);
    await more.click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    await expect(editor).toBeVisible();
    await editor.getByRole("textbox", { name: "Name" }).fill("Release captain");
    await editor.getByRole("tab", { name: "Channels" }).click();
    const slackRow = editor.getByRole("button", { name: "Slack", exact: true });
    const rowBefore = await slackRow.boundingBox();
    if (rowBefore === null) throw new Error("The Slack row has no layout box");
    const before = await editor.boundingBox();
    if (before === null) throw new Error("The editor has no layout box");

    const submenu = await openSlackSubmenu(editor, page);
    await expectInsideEditor(editor, submenu);
    await expect
      .poll(async () => {
        const box = await submenu.boundingBox();
        if (box === null) return Number.POSITIVE_INFINITY;
        return Math.abs(box.y - rowBefore.y);
      })
      .toBeLessThanOrEqual(2);
    await expect(submenu.getByRole("button", { name: "Done" })).toHaveCount(0);
    await expect(
      submenu.getByRole("button", { name: "Close Slack" }),
    ).toBeVisible();
    const afterOpen = await editor.boundingBox();
    expect(afterOpen).toEqual(before);

    const starts = submenu.getByRole("button", {
      name: "Starts on for #general: Mention",
    });
    await starts.click();
    const choices = page.getByRole("group", { name: "Starts on for #general" });
    await choices.getByRole("checkbox", { name: "Every message" }).check();
    await choices.getByRole("checkbox", { name: "Emoji" }).check();
    const emoji = choices.getByRole("textbox", { name: "Emoji" });
    await emoji.fill("eyes");
    await emoji.press("Enter");
    await expect(submenu).toBeVisible();
    await expect(
      submenu.getByRole("button", { name: /Starts on for #general:/ }),
    ).toContainText(":eyes:");
    await page.keyboard.press("Escape");
    await expect(choices).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(submenu).toBeHidden();

    await editor.getByRole("button", { name: "Slack", exact: true }).click();
    const reopened = page.getByRole("dialog", { name: "Slack" });
    await expect(reopened).toBeVisible();
    await reopened.getByRole("button", { name: "Add channel" }).click();
    const channelPicker = page.getByRole("dialog", {
      name: "Add channel",
      exact: true,
    });
    await channelPicker
      .getByRole("button", { name: "#incidents", exact: true })
      .click();
    await expect(
      reopened.getByRole("button", {
        name: "Starts on for #incidents: Mention",
      }),
    ).toBeVisible();
    await expect(
      reopened.getByRole("button", { name: /Starts on for #general:/ }),
    ).toContainText(":eyes:");
    await reopened.getByRole("button", { name: "Close Slack" }).click();
    await editor.getByRole("button", { name: "Slack", exact: true }).click();
    const reopenedAfterAdd = page.getByRole("dialog", { name: "Slack" });
    await expect(reopenedAfterAdd).toBeVisible();
    await expect(
      reopenedAfterAdd.getByRole("button", {
        name: "Starts on for #incidents: Mention",
      }),
    ).toBeVisible();
    await expect(
      reopenedAfterAdd.getByRole("button", { name: /Starts on for #general:/ }),
    ).toContainText(":eyes:");
    await expect(
      reopenedAfterAdd.getByRole("button", { name: "Done" }),
    ).toHaveCount(0);
    await editor.getByRole("tab", { name: "Profile" }).click();
    await expect(reopenedAfterAdd).toBeHidden();
    await expect(editor.getByRole("textbox", { name: "Name" })).toHaveValue(
      "Release captain",
    );
    await expect(
      page.getByRole("button", { name: "Save", exact: true }),
    ).toBeEnabled();
    const operations = await page.evaluate(connectorOperationsInPage);
    expect(operations).toContain("bindings.update");
    expect(operations).toContain("bindings.create");
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  });

  test("keeps panels inside a shifted editor and the tabs reachable", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=one&settings-jira-app=connected&settings-jira-panel=full&settings-jira-triggers=3&settings-mentions=jira`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const more = page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`);
    await more.click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    await expect(editor).toBeVisible();
    await editor.evaluate((element) => {
      if (element instanceof HTMLElement) element.style.left = "70%";
    });
    const submenu = await openSlackSubmenu(editor, page);
    await expectInsideEditor(editor, submenu);
    await submenu.getByRole("button", { name: "Close Slack" }).click();

    await editor.getByRole("button", { name: "Jira settings" }).click();
    const jira = page.getByRole("dialog", { name: "Jira" });
    await expect(jira.getByText("Status changes in SUP Support")).toBeVisible();
    const triggers = editor.getByRole("tab", { name: "Triggers" });
    await triggers.click();
    await expect(triggers).toHaveAttribute("aria-selected", "true");
    await expect(jira).toBeHidden();
  });

  test("keeps eight channel rules in the submenu's own scroll container", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=eight`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const more = page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`);
    await more.click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    const submenu = await openSlackSubmenu(editor, page);
    await expect(
      submenu.getByRole("button", { name: /Starts on for #/ }),
    ).toHaveCount(8);
    const scrollContainer = submenu.locator("[data-channel-scroll]");
    await expect(scrollContainer).toBeVisible();
    const scrolls = await scrollContainer.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      };
    });
    expect(scrolls.scrollHeight).toBeGreaterThan(scrolls.clientHeight);
    await page.mouse.move(
      scrolls.x + scrolls.width / 2,
      scrolls.y + scrolls.height / 2,
    );
    await page.mouse.wheel(0, 500);
    await expect
      .poll(() => scrollContainer.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await expect(
      submenu.getByRole("button", { name: /Starts on for #channel-8/ }),
    ).toBeInViewport();
    await submenu.getByRole("button", { name: "Close Slack" }).click();
  });
});

test("uses cached bot channels while their refresh is pending and keeps a picked tab", async ({
  page,
}) => {
  const dialog = await openDialogWithHeldChannelRead(page, "cached");
  const channels = dialog.getByRole("tab", { name: "Channels" });
  const triggers = dialog.getByRole("tab", { name: "Triggers" });
  await expect(channels).toHaveAttribute("aria-selected", "true");
  await expectFocusInside(dialog);

  await triggers.click();
  await releaseChannelReadAndWait(page);
  await expect(triggers).toHaveAttribute("aria-selected", "true");
  await expectFocusInside(dialog);
});

test("waits without choosing a tab, then sticks to Profile after the held read times out", async ({
  page,
}) => {
  const dialog = await openDialogWithHeldChannelRead(page, "unresolved");
  const profile = dialog.getByRole("tab", { name: "Profile" });
  const channels = dialog.getByRole("tab", { name: "Channels" });
  await expect(profile).not.toHaveAttribute("aria-selected", "true");
  await expect(channels).not.toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByLabel("Name")).toHaveCount(0);
  await expectFocusInside(dialog);

  await expect(profile).toHaveAttribute("aria-selected", "true", {
    timeout: 2_000,
  });
  await releaseChannelReadAndWait(page);
  await expect(profile).toHaveAttribute("aria-selected", "true");
  await expectFocusInside(dialog);
});

test.describe("clamped and phone Slack channel submenu", () => {
  test("keeps the submenu inside the editor at 768 by 600", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 600 });
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=slack`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const more = page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`);
    await more.click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    await editor.getByRole("tab", { name: "Channels" }).click();
    const submenu = await openSlackSubmenu(editor, page);
    await expectInsideEditor(editor, submenu);
    await submenu.getByRole("button", { name: "Close Slack" }).click();
  });

  test("keeps the phone service in a bottom sheet and retains the editor draft", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=slack`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const more = page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`);
    await more.click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    await editor.getByRole("textbox", { name: "Name" }).fill("Phone draft");
    await editor.getByRole("tab", { name: "Channels" }).click();
    await editor.getByRole("button", { name: "Slack", exact: true }).click();
    const service = page.getByRole("dialog", { name: "Slack" });
    await expect(service).toBeVisible();
    await expect(service).toHaveAttribute("data-slot", "sheet-content");
    await expect(service).toBeInViewport({ ratio: 1 });
    await expect(service).not.toHaveAttribute("data-channel-submenu", "");
    await service.getByRole("button", { name: "Done" }).click();
    await expect(editor.getByRole("tab", { name: "Channels" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await editor.getByRole("tab", { name: "Profile" }).click();
    await expect(editor.getByRole("textbox", { name: "Name" })).toHaveValue(
      "Phone draft",
    );
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  });
});

test.describe("phone Channels list", () => {
  test("gives the Teams switch and copy button touch targets of their own", async ({
    page,
  }) => {
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=every`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`)
      .click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    await editor.getByRole("tab", { name: "Channels" }).click();
    const teams = editor.getByRole("switch", { name: "Teams" });
    await expect(teams).toBeChecked();

    // Touch goes on only now: it hides the row menu the steps above press.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await expect
      .poll(() =>
        page.evaluate(() => window.matchMedia("(pointer: coarse)").matches),
      )
      .toBe(true);
    await nextFrames(page, 5);
    await expectNoHorizontalOverflow(editor);

    const dialogs = page.locator('[role="dialog"]');
    await expect(dialogs).toHaveCount(1);
    const copy = editor.getByRole("button", {
      name: "Copy @Traycer Release helper",
    });
    await copy.scrollIntoViewIfNeeded();
    await expectTouchTarget(copy);
    await tapCorner(cdp, copy);
    await expect(editor.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect(dialogs).toHaveCount(1);

    const label = teams.locator("xpath=..");
    await expectTouchTarget(label);
    await tapCorner(cdp, label);
    // The tap reached the switch: its change is sent.
    await expect
      .poll(async () =>
        (await page.evaluate(connectorOperationsInPage)).filter((op) =>
          op.endsWith(".update"),
        ),
      )
      .toHaveLength(1);
    await expect(dialogs).toHaveCount(1);
  });
});

test.describe("a Channels change and its answer", () => {
  async function openChannels(page: Page, query: string): Promise<Locator> {
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=${query}`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`)
      .click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    await editor.getByRole("tab", { name: "Channels" }).click();
    return editor;
  }

  test("gives a switch its focus back once a slow answer turns it on again", async ({
    page,
  }) => {
    const editor = await openChannels(page, "every&settings-slow-writes");
    const slack = editor.getByRole("switch", { name: "Slack" });
    await slack.click();
    await expect(slack).toBeDisabled();
    await expect(slack).not.toBeFocused();

    await page.evaluate(() => {
      (
        window as Window & {
          __botRowProbe?: { readonly releaseWrites: () => void };
        }
      ).__botRowProbe?.releaseWrites();
    });

    await expect(slack).toBeEnabled();
    await expect(slack).toBeFocused();
  });

  test("brings the failure line into view under a long list", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 480 });
    const editor = await openChannels(page, "every");

    // The fixture's server refuses a channel write.
    await editor.getByRole("switch", { name: "Slack" }).click();

    await expect(editor.getByText("Couldn't save Channels.")).toBeInViewport();
  });
});

test.describe("Local computer channels and triggers", () => {
  async function openLocalSettings(
    page: Page,
    teamAvailable: boolean,
  ): Promise<Locator> {
    const teamQuery = teamAvailable ? "&settings-local-team" : "";
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-local&settings-webhooks=none${teamQuery}`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    const more = page
      .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
      .getByTestId(`epic-sidebar-more-${BOT_ID}`);
    await more.click();
    await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("tablist", { name: "Edit bot" }),
    });
    await expect(editor).toBeVisible();
    return editor;
  }

  async function expectMoveRequest(
    page: Page,
    purpose: string,
    teamAvailable: boolean,
  ): Promise<void> {
    const move = page.getByRole("dialog", { name: /Move MacBook Pro to/ });
    await expect(move).toBeVisible();
    await expect(move).toContainText(purpose);
    if (teamAvailable) {
      await expect(
        move.getByRole("heading", { name: "Move MacBook Pro to…" }),
      ).toBeVisible();
    } else {
      await expect(
        move.getByRole("heading", { name: "Move MacBook Pro to Personal" }),
      ).toBeVisible();
    }
    await move.getByRole("button", { name: "Not now", exact: true }).click();
    await expect(move).toBeHidden();
  }

  test("desktop Local offers Slack and Telegram; Slack opens the team chooser", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const editor = await openLocalSettings(page, true);
    await editor.getByRole("tab", { name: "Channels" }).click();
    const slack = editor.getByRole("button", {
      name: "Add to Slack",
      exact: true,
    });
    await expect(slack).toBeVisible();
    await expect(
      editor.getByRole("button", { name: "Add to Telegram", exact: true }),
    ).toBeVisible();

    await slack.click();
    await expectMoveRequest(page, "To add this bot to Slack", true);
    await expect(slack).toBeVisible();
  });

  test("phone Local Slack opens a direct Personal move", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const editor = await openLocalSettings(page, false);
    await editor.getByRole("tab", { name: "Channels" }).click();
    const slack = editor.getByRole("button", {
      name: "Add to Slack",
      exact: true,
    });
    await expect(slack).toBeVisible();

    await slack.click();
    await expectMoveRequest(page, "To add this bot to Slack", false);
    await expect(slack).toBeVisible();
  });

  test("desktop Local offers Webhook and GitHub trigger tiles", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const editor = await openLocalSettings(page, true);
    await editor.getByRole("tab", { name: "Triggers" }).click();
    const webhook = editor.getByRole("button", {
      name: "Webhook",
      exact: true,
    });
    const github = editor.getByRole("button", {
      name: "GitHub",
      exact: true,
    });
    await expect(webhook).toBeVisible();
    await expect(github).toBeVisible();

    await webhook.click();
    await expectMoveRequest(page, "To add a webhook to this bot", true);
    await expect(webhook).toBeVisible();
  });

  test("phone Local GitHub opens a direct Personal move", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const editor = await openLocalSettings(page, false);
    await editor.getByRole("tab", { name: "Triggers" }).click();
    const github = editor.getByRole("button", {
      name: "GitHub",
      exact: true,
    });
    await expect(github).toBeVisible();

    await github.click();
    await expectMoveRequest(page, "To add a GitHub trigger to this bot", false);
    await expect(github).toBeVisible();
  });
});

for (const width of [390, 1440]) {
  test(`Channels omits tools-only Linear on a server without bot apps at ${String(width)} px`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width, height: 844 });
    await page.clock.install();
    const calls: string[] = [];
    await page.route("**/api/connector-bindings/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.includes("/channels/linear-app")) {
        calls.push(path);
        await route.fulfill({ status: 404 });
        return;
      }
      const replies: Readonly<Record<string, unknown>> = {
        channels: {
          channels: [{ provider: "slack", state: "not_connected" }],
          mayChange: true,
        },
        descriptors: { providers: [] },
        mentions: { mentions: [], canEdit: true },
        "chat-services": { bots: [] },
      };
      const key = path.slice("/api/connector-bindings/".length);
      await route.fulfill({ json: replies[key] });
    });
    const dialog = await openSettings(page, "linear-tools");
    await expect(
      dialog.getByRole("button", { name: "Add to Slack" }),
    ).toBeVisible();
    await page.waitForFunction(
      "window.__botRowProbe?.readingSettings() === false",
    );
    const channels = dialog.getByRole("region", { name: "Channels" });
    await expect(channels).not.toContainText(/Linear|Retry|Waiting/);
    await expect(channels.getByRole("button", { name: /Linear/ })).toHaveCount(
      0,
    );
    await expectNoHorizontalOverflow(dialog);
    await page.clock.fastForward(61_000);
    await page.waitForFunction(
      "window.__botRowProbe?.readingSettings() === false",
    );
    expect(calls).toEqual(["/api/connector-bindings/channels/linear-app"]);
    await expect(channels).not.toContainText(/Linear|Retry|Waiting/);
    expect(await page.evaluate("window.__botRowProbe.toastCount()")).toBe(0);
    expect(errors).toEqual([]);
  });
}
