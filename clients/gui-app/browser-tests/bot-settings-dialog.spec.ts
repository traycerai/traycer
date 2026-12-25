import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const BOT_ID = "bot-row-idle";

type MentionFixture =
  | false
  | "linear"
  | "linear-taken"
  | "linear-update-taken"
  | "gitlab";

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
  let provider = "";
  if (
    typeof settingsMentions === "string" &&
    settingsMentions.startsWith("linear")
  ) {
    provider = "linear";
  } else if (settingsMentions === "gitlab") {
    provider = "gitlab";
  }
  const mentionQuery = provider ? `&settings-mentions=${provider}` : "";
  const takenQuery =
    settingsMentions === "linear-taken" ? "&settings-name-taken=1" : "";
  const updateTakenQuery =
    settingsMentions === "linear-update-taken"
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
  const dialog = page.getByRole("dialog", { name: "Chat settings" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "Profile" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(dialog.getByLabel("Name")).toBeVisible();
  await nextFrames(page, 3);
  return dialog;
}

async function openSlackSubmenu(dialog: Locator, page: Page): Promise<Locator> {
  await dialog.getByRole("tab", { name: "Channels" }).click();
  await dialog.getByRole("button", { name: "Slack", exact: true }).click();
  const submenu = page.getByRole("dialog", { name: "Slack" });
  await expect(submenu).toBeVisible();
  await expect(submenu).toHaveAttribute("data-channel-submenu", "");
  return submenu;
}

async function expectAnchoredGap(
  editor: Locator,
  submenu: Locator,
  side: "right" | "left",
): Promise<void> {
  const gap = async (): Promise<number> => {
    const [editorBox, submenuBox] = await Promise.all([
      editor.boundingBox(),
      submenu.boundingBox(),
    ]);
    if (editorBox === null || submenuBox === null) return Number.NaN;
    return side === "right"
      ? submenuBox.x - (editorBox.x + editorBox.width)
      : editorBox.x - (submenuBox.x + submenuBox.width);
  };
  await expect.poll(gap).toBeGreaterThanOrEqual(6);
  await expect.poll(gap).toBeLessThanOrEqual(10);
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
        dialog.getByRole("button", { name: "Connect Slack" }),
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

    test("loads mention names only when editing from the Linear service submenu", async ({
      page,
    }) => {
      const dialog = await openSettings(page, "linear");
      await dialog.getByRole("tab", { name: "Channels" }).click();
      const linear = dialog.getByRole("button", {
        name: "Linear",
        exact: true,
      });
      await expect(linear).toBeVisible();
      const mentionReads = () =>
        page
          .evaluate(connectorOperationsInPage)
          .then(
            (operations) =>
              operations.filter((op) => op === "mention-name.get").length,
          );
      await expect.poll(mentionReads).toBe(0);

      await linear.click();
      const submenu = page.getByRole("dialog", { name: "Linear" });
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

    test("checks and saves an edited mention name while the submenu is open", async ({
      page,
    }) => {
      const dialog = await openSettings(page, "linear");
      await dialog.getByRole("tab", { name: "Channels" }).click();
      await dialog.getByRole("button", { name: "Linear", exact: true }).click();
      const submenu = page.getByRole("dialog", { name: "Linear" });
      await submenu.getByRole("button", { name: "Edit mention name" }).click();
      const input = submenu.getByRole("textbox", { name: "Mention name" });
      await input.fill("Release helper 3");
      if (viewport.kind === "sheet") {
        await submenu
          .getByRole("button", { name: "Done", exact: true })
          .click();
        await expect(submenu).not.toBeVisible();
      }
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(dialog).not.toBeVisible();
      const operations = await page.evaluate(connectorOperationsInPage);
      expect(
        operations.filter((op) => op === "mention-name.check"),
      ).toHaveLength(1);
      expect(
        operations.filter((op) => op === "mention-name.update"),
      ).toHaveLength(1);
    });

    if (viewport.kind === "dialog") {
      test("keeps the submenu open when Enter checks a new name, and Escape returns to its row", async ({
        page,
      }) => {
        const dialog = await openSettings(page, "linear");
        await dialog.getByRole("tab", { name: "Channels" }).click();
        const row = dialog.getByRole("button", {
          name: "Linear",
          exact: true,
        });
        await row.click();
        const submenu = page.getByRole("dialog", { name: "Linear" });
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

    test("keeps a taken workspace name open when Save checks the active editor", async ({
      page,
    }) => {
      const dialog = await openSettings(page, "linear-taken");
      await dialog.getByRole("tab", { name: "Channels" }).click();
      await dialog.getByRole("button", { name: "Linear", exact: true }).click();
      const submenu = page.getByRole("dialog", { name: "Linear" });
      await submenu.getByRole("button", { name: "Edit mention name" }).click();
      await submenu
        .getByRole("textbox", { name: "Mention name" })
        .fill("Occupied");
      if (viewport.kind === "sheet") {
        await submenu
          .getByRole("button", { name: "Done", exact: true })
          .click();
      } else {
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
      }
      await expect(
        submenu.getByText("Taken in Linear · Traycer"),
      ).toBeVisible();
      await expect(submenu).toBeVisible();
      const operations = await page.evaluate(connectorOperationsInPage);
      expect(
        operations.filter((op) => op === "mention-name.check"),
      ).toHaveLength(1);
      expect(
        operations.filter((op) => op === "mention-name.update"),
      ).toHaveLength(0);
    });

    test("returns to the owning submenu when the Save-time name update is taken", async ({
      page,
    }) => {
      const dialog = await openSettings(page, "linear-update-taken");
      await dialog.getByRole("tab", { name: "Channels" }).click();
      await dialog.getByRole("button", { name: "Linear", exact: true }).click();
      let submenu = page.getByRole("dialog", { name: "Linear" });
      await submenu.getByRole("button", { name: "Edit mention name" }).click();
      await submenu
        .getByRole("textbox", { name: "Mention name" })
        .fill("Release helper 3");
      await submenu
        .getByRole("textbox", { name: "Mention name" })
        .press("Enter");
      await expect(
        submenu.getByRole("button", { name: "Edit mention name" }),
      ).toBeVisible();
      if (viewport.kind === "sheet") {
        await submenu
          .getByRole("button", { name: "Done", exact: true })
          .click();
        await expect(submenu).not.toBeVisible();
        await dialog.getByRole("tab", { name: "Profile" }).click();
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
      } else {
        await dialog.getByRole("tab", { name: "Profile" }).click();
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
      }
      submenu = page.getByRole("dialog", { name: "Linear" });
      await expect(
        submenu.getByText("Taken in Linear · Traycer"),
      ).toBeVisible();
      if (viewport.kind === "dialog") {
        await expect(
          dialog.getByRole("tab", { name: "Channels" }),
        ).toHaveAttribute("aria-selected", "true");
      }
      const operations = await page.evaluate(connectorOperationsInPage);
      expect(
        operations.filter((op) => op === "mention-name.update"),
      ).toHaveLength(1);
    });

    test("groups GitLab projects by workspace label in the service submenu", async ({
      page,
    }) => {
      const dialog = await openSettings(page, "gitlab");
      await dialog.getByRole("tab", { name: "Channels" }).click();
      await dialog.getByRole("button", { name: "GitLab", exact: true }).click();
      const submenu = page.getByRole("dialog", { name: "GitLab" });
      await expect(submenu).toBeVisible();
      await expect(
        submenu.getByText("Workspace One", { exact: true }),
      ).toBeVisible();
      await expect(
        submenu.getByText("Workspace Two", { exact: true }),
      ).toBeVisible();
      await expect(
        submenu.getByRole("button", { name: "Edit mention name" }),
      ).toHaveCount(2);
      await expectNoHorizontalOverflow(submenu);
    });

    test("keeps the footer actions inside the editor surface", async ({
      page,
    }) => {
      const dialog = await openSettings(page, false);
      await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled();
      const buttons = ["Archive bot", "Delete bot", "Cancel", "Save"].map(
        (name) => dialog.getByRole("button", { name, exact: true }),
      );
      for (const button of buttons) await expect(button).toBeVisible();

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
      await expect(
        dialog.getByRole("button", { name: "Delete bot", exact: true }),
      ).toBeEnabled();
      await expectNoHorizontalOverflow(dialog);
    });

    for (const closeWith of ["Cancel", "Escape"] as const) {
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

        if (closeWith === "Cancel") {
          await dialog
            .getByRole("button", { name: "Cancel", exact: true })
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

  test("leaves a Linear name edit for the Slack row in one click after one check", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-panel-bot-row")}?settings-dialog&settings-channels=slack&settings-mentions=linear`,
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
    await editor.getByRole("button", { name: "Linear", exact: true }).click();
    const linear = page.getByRole("dialog", { name: "Linear" });
    await linear.getByRole("button", { name: "Edit mention name" }).click();
    await linear
      .getByRole("textbox", { name: "Mention name" })
      .fill("Release helper 3");

    await editor.getByRole("button", { name: "Slack", exact: true }).click();

    await expect(page.getByRole("dialog", { name: "Slack" })).toBeVisible();
    await expect(linear).toBeHidden();
    const operations = await page.evaluate(connectorOperationsInPage);
    expect(operations.filter((op) => op === "mention-name.check")).toHaveLength(
      1,
    );
  });

  test("opens outside the editor on the right, edits nested Starts on choices, and closes outside without saving", async ({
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
    await expectAnchoredGap(editor, submenu, "right");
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
    await choices.getByRole("textbox", { name: "Emoji" }).fill("eyes");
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
    const writes = (await page.evaluate(connectorOperationsInPage)).filter(
      (operation) =>
        !operation.endsWith(".list") &&
        operation !== "picture.get" &&
        operation !== "webhook.get" &&
        operation !== "options.list" &&
        operation !== "slack-app.get" &&
        operation !== "teams-app.get",
    );
    expect(writes).toEqual([]);
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  });

  test("flips the submenu to the editor's left when the editor is shifted right", async ({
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
    await editor.evaluate((element) => {
      if (element instanceof HTMLElement) element.style.left = "70%";
    });
    const submenu = await openSlackSubmenu(editor, page);
    await expectAnchoredGap(editor, submenu, "left");
    await submenu.getByRole("button", { name: "Close Slack" }).click();
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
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
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  });
});

test.describe("clamped and phone Slack channel submenu", () => {
  test("clamps to the left viewport edge when neither side fits at 768 px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 900 });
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
    await expect
      .poll(async () => (await submenu.boundingBox())?.x ?? Number.NaN)
      .toBeGreaterThanOrEqual(10);
    await expect
      .poll(async () => (await submenu.boundingBox())?.x ?? Number.NaN)
      .toBeLessThanOrEqual(14);
    await submenu.getByRole("button", { name: "Close Slack" }).click();
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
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
  test("gives the Discord switch and copy button touch targets of their own", async ({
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
    const discord = editor.getByRole("switch", { name: "Discord" });
    await expect(discord).toBeChecked();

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
    const copy = editor.getByRole("button", { name: "Copy /traycer" });
    await copy.scrollIntoViewIfNeeded();
    await expectTouchTarget(copy);
    await tapCorner(cdp, copy);
    await expect(editor.getByRole("button", { name: "Copied" })).toBeVisible();
    await expect(dialogs).toHaveCount(1);

    const label = discord.locator("xpath=..");
    await expectTouchTarget(label);
    await tapCorner(cdp, label);
    await expect(discord).not.toBeChecked();
    await expect(dialogs).toHaveCount(1);
  });
});
