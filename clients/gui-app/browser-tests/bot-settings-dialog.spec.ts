import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

const BOT_ID = "bot-row-idle";

async function loadFixture(page: Page): Promise<Locator> {
  await page.goto(`${fixture("task-panel-bot-row")}?settings-dialog`);
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  return page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`);
}

async function openSettings(page: Page): Promise<Locator> {
  await (await loadFixture(page)).click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const dialog = page.getByRole("dialog");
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

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog");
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
      const dialog = await openSettings(page);

      await expect(
        dialog.getByRole("tablist", { name: "Edit bot" }),
      ).toHaveCount(1);
      await expect(dialog.getByRole("tab", { name: "Channels" })).toBeVisible();
      await expect(dialog.getByRole("tab", { name: "Triggers" })).toBeVisible();
      await expect(dialog.getByLabel("Description")).toBeVisible();
      await expect(
        dialog.getByRole("region", { name: "Channels" }),
      ).toHaveCount(0);
      await expect(
        dialog.getByRole("region", { name: "Triggers" }),
      ).toHaveCount(0);

      const expectedSurface =
        viewport.kind === "sheet" ? "sheet-content" : "dialog-content";
      await expect(dialog).toHaveAttribute("data-slot", expectedSurface);
      await expectNoHorizontalOverflow(page);
    });

    test("switches between Channels and Triggers without horizontal overflow", async ({
      page,
    }) => {
      const dialog = await openSettings(page);

      await dialog.getByRole("tab", { name: "Channels" }).click();
      await expect(
        dialog.getByRole("region", { name: "Channels" }),
      ).toBeVisible();
      await expect(
        dialog.getByRole("button", { name: "Connect Slack" }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await dialog.getByRole("tab", { name: "Triggers" }).click();
      await expect(
        dialog.getByRole("region", { name: "Triggers" }),
      ).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await dialog.getByRole("tab", { name: "Profile" }).click();
      await expect(dialog.getByLabel("Name")).toBeVisible();
      await expectNoHorizontalOverflow(page);
    });

    test("keeps the footer actions inside the editor surface", async ({
      page,
    }) => {
      const dialog = await openSettings(page);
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
      await expectNoHorizontalOverflow(page);
    });

    for (const closeWith of ["Cancel", "Escape"] as const) {
      test(`returns focus to the menu opener when ${closeWith} closes the editor`, async ({
        page,
      }) => {
        const more = await loadFixture(page);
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
    const writes = (
      await page.evaluate<string[]>(() => {
        const probeWindow = window as Window & {
          readonly __botRowProbe?: {
            readonly connectorOperations: () => ReadonlyArray<string>;
          };
        };
        const operations = probeWindow.__botRowProbe?.connectorOperations();
        return operations === undefined ? [] : [...operations];
      })
    ).filter(
      (operation) =>
        !operation.endsWith(".list") &&
        operation !== "audience.get" &&
        operation !== "picture.get" &&
        operation !== "webhook.get" &&
        operation !== "options.list",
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

  test("opens Teams from Add channel beside its picker and the Add channel button", async ({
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
    await editor.getByRole("tab", { name: "Channels" }).click();
    const addChannel = editor.getByRole("button", { name: "Add channel" });
    const addBox = await addChannel.boundingBox();
    if (addBox === null) throw new Error("Add channel has no layout box");
    await addChannel.click();
    const picker = page.getByRole("dialog", { name: "Add channel" });
    await expect(picker).toBeVisible();
    await expect
      .poll(async () => {
        const box = await picker.boundingBox();
        if (box === null) return Number.POSITIVE_INFINITY;
        return Math.abs(box.y - addBox.y);
      })
      .toBeLessThanOrEqual(2);
    const teams = picker.getByRole("button", { name: "Teams", exact: true });
    await teams.click();
    const teamMenu = page.getByRole("dialog", { name: "Teams" });
    await expect(teamMenu).toBeVisible();
    await expect(teamMenu).toHaveAttribute("data-channel-submenu", "");
    await expect(
      teamMenu.getByRole("button", { name: "Close Teams" }),
    ).toBeVisible();
    await expect
      .poll(async () => {
        const box = await teamMenu.boundingBox();
        if (box === null) return Number.POSITIVE_INFINITY;
        return Math.abs(box.y - addBox.y);
      })
      .toBeLessThanOrEqual(2);
    await expectAnchoredGap(editor, teamMenu, "right");
    await expect(picker).toBeHidden();
    await teamMenu.getByRole("button", { name: "Close Teams" }).click();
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
