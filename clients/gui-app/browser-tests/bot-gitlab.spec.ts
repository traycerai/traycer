import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// A bot's GitLab in its settings, one picture per board, in the dialog and in
// the phone's sheets: a row fits its width and ends at its own padding, and
// what opens over the settings is whole and inside the viewport.

const BOT_ID = "bot-row-idle";

interface Form {
  readonly width: number;
  readonly height: number;
  readonly phone: boolean;
}

const FORMS: ReadonlyArray<Form> = [
  { width: 1440, height: 900, phone: false },
  { width: 390, height: 844, phone: true },
];

/** The phone's own boards, which name their pictures. */
const PHONE_BOARDS: Readonly<Record<string, string>> = {
  "b-channels": "p-channels",
  "b-menu": "p-botmenu",
  "b-hears": "p-hears",
};

async function picture(
  page: Page,
  form: Form,
  board: string,
  outputPath: (name: string) => string,
): Promise<void> {
  const name = form.phone ? (PHONE_BOARDS[board] ?? board) : board;
  // What the last press left under the pointer is not the board's.
  await page.mouse.move(0, 0);
  await nextFrames(page, 6);
  // Sheets, dialogs and menus slide or fade in.
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished),
    ),
  );
  await page.screenshot({
    path: outputPath(`${name}-${String(form.width)}.png`),
  });
}

/** The bot's Channels, on the server `scene` names. */
async function openChannels(
  page: Page,
  form: Form,
  scene: string,
): Promise<Locator> {
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&theme=dark&settings-bot-name=Reviewer&settings-slack-app=connected&settings-slack-app-name=Reviewer&settings-gitlab=${scene}`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`)
    .click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const settings = page.getByRole("dialog").filter({
    has: page.getByRole("tablist", { name: "Edit bot" }),
  });
  await settings.getByRole("tab", { name: "Channels" }).click();
  // Slack is in, so the other services wait behind the list's last row.
  await expect(
    settings.getByRole("button", { name: "Add", exact: true }),
  ).toBeVisible();
  // Touch goes on only now: it hides the row menu the steps above press.
  if (form.phone) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    await page.waitForFunction(
      'window.matchMedia("(pointer: coarse)").matches',
    );
  }
  return settings;
}

/** GitLab's row, once the bot's name on it is read. */
function gitlabRow(settings: Locator): Locator {
  return settings
    .getByRole("region", { name: "Channels" })
    .locator("div.relative.grid")
    .filter({ hasText: "GitLab" });
}

/**
 * `row` has no sideways overflow, its last control ends at its right padding
 * and its status stops before the controls.
 */
async function expectRowFits(row: Locator): Promise<void> {
  const sizes = await row.evaluate((element) => {
    const controls = element.lastElementChild?.previousElementSibling ?? null;
    const status = element.querySelector('[role="status"]');
    const last =
      controls === null
        ? undefined
        : [...controls.querySelectorAll("button")].at(-1);
    if (controls === null || status === null || last === undefined) return null;
    const padding = Number.parseFloat(getComputedStyle(element).paddingRight);
    return {
      overflow: element.scrollWidth - element.clientWidth,
      padding,
      gap:
        element.getBoundingClientRect().right -
        last.getBoundingClientRect().right,
      underControls:
        status.getBoundingClientRect().right -
        controls.getBoundingClientRect().left,
    };
  });
  if (sizes === null) throw new Error("the row has no status and control");
  expect(sizes.overflow).toBeLessThanOrEqual(0);
  // A phone's icon button reaches 4px into the padding, to line its icon up.
  expect(sizes.gap).toBeGreaterThanOrEqual(sizes.padding - 4);
  expect(sizes.gap).toBeLessThanOrEqual(sizes.padding + 1);
  expect(sizes.underControls).toBeLessThanOrEqual(0);
}

/** GitLab's row reads `says`, and fits the settings' width. */
async function expectRow(
  page: Page,
  form: Form,
  settings: Locator,
  expected: { readonly says: string; readonly control: string },
): Promise<void> {
  const row = gitlabRow(settings);
  await expect(row.getByRole("status")).toContainText(expected.says);
  await expectRowFits(row);
  await expectWhole(page, settings);
  if (form.phone)
    await expectTall(row.getByRole("button", { name: expected.control }));
}

/** `surface` lies inside the viewport and nothing in it is cut. */
async function expectWhole(page: Page, surface: Locator): Promise<void> {
  await expect(surface).toBeInViewport({ ratio: 1 });
  const cut = await surface.evaluate((root) =>
    [root, ...root.querySelectorAll("*")].flatMap((element) => {
      const style = getComputedStyle(element);
      // One pixel wide is text for a screen reader alone.
      if (element.clientWidth <= 1 || style.display === "inline") return [];
      const sideways = element.scrollWidth - element.clientWidth;
      const clips = style.overflowX !== "visible";
      const box = element.getBoundingClientRect();
      const outside = box.right - root.getBoundingClientRect().right;
      return (clips && sideways > 0) || outside > 0.5
        ? [`${element.tagName} ${element.textContent}`]
        : [];
    }),
  );
  expect(cut, page.url()).toEqual([]);
}

/** Every one of `controls`, and at least one, is tall enough for a finger. */
async function expectTall(controls: Locator): Promise<void> {
  await expect(controls).not.toHaveCount(0);
  for (const control of await controls.all()) {
    const { height } = await boxOf(control);
    expect(
      height,
      (await control.textContent()) ?? undefined,
    ).toBeGreaterThanOrEqual(44);
  }
}

/** Boards that show the list alone. */
const ROWS = [
  { board: "b-channels", scene: "channels", says: "@reviewer-acme" },
  { board: "b-back", scene: "channels", says: "@reviewer-acme" },
  { board: "b-many", scene: "many", says: "3 projects" },
  { board: "b-ended", scene: "ended", says: "GitLab ended the access" },
  { board: "b-two-env", scene: "two-env", says: "@reviewer-acme-2" },
];

/** Boards that show GitLab's row with its panel open. */
const PANELS = [
  {
    board: "b-hears-none",
    scene: "channels",
    says: "@reviewer-acme",
    shows: "Mentions",
  },
  {
    board: "b-hears",
    scene: "hears",
    says: "@reviewer-acme",
    shows: "Pipeline watch",
  },
  {
    board: "b-many-names",
    scene: "many",
    says: "3 projects",
    shows: "@reviewer-docs",
  },
  { board: "b-one", scene: "one", says: "only in acme/web", shows: "Mentions" },
  {
    board: "b-paused",
    scene: "paused",
    says: "1 paused",
    shows: "Failed pipelines",
  },
  {
    board: "b-gone",
    scene: "gone",
    says: "acme/docs isn't connected",
    shows: "Not connected",
  },
  {
    board: "b-add-some",
    scene: "add-some",
    says: "not in acme/infra",
    shows: "Try again",
  },
  {
    board: "who-list",
    scene: "who-list",
    says: "@reviewer-acme",
    shows: "Dan Kim",
  },
  {
    board: "who-only",
    scene: "who-only",
    says: "@reviewer-acme",
    shows: "Who can message",
  },
];

/** GitLab's panel, opened from its row. */
async function openPanel(
  page: Page,
  settings: Locator,
  shows: string,
): Promise<Locator> {
  await gitlabRow(settings)
    .getByRole("button", { name: "GitLab settings" })
    .click();
  const panel = page.getByRole("dialog", { name: "GitLab" });
  await expect(panel).toContainText(shows);
  await expect(
    panel.getByRole("combobox", { name: "Who can message" }),
  ).toBeVisible();
  return panel;
}

/** How many lines are drawn between the Mentions row and what is below it. */
async function linesUnderMentions(panel: Locator): Promise<number> {
  return panel.getByText("Mentions", { exact: true }).evaluate((title) => {
    let lines = 0;
    for (
      let box = title.parentElement;
      box !== null && box.getAttribute("role") !== "dialog";
      box = box.parentElement
    ) {
      if (parseFloat(getComputedStyle(box).borderBottomWidth) > 0) lines += 1;
      const next = box.nextElementSibling;
      // The button in the row has a border of its own.
      if (
        next !== null &&
        next.tagName !== "BUTTON" &&
        next.getClientRects().length > 0 &&
        parseFloat(getComputedStyle(next).borderTopWidth) > 0
      )
        lines += 1;
    }
    return lines;
  });
}

/** Opens the tiles and presses GitLab's. */
async function addToGitlab(settings: Locator): Promise<void> {
  await settings.getByRole("button", { name: "Add", exact: true }).click();
  await settings.getByRole("button", { name: "Add to GitLab" }).click();
}

const FAILURES = [
  {
    board: "b-add-down",
    scene: "add-down",
    says: "GitLab isn't responding",
    offers: "Try again",
  },
  {
    board: "b-add-limit",
    scene: "add-limit",
    says: "acme has no room for another bot name",
    offers: "Open GitLab",
  },
  {
    board: "b-add-role",
    scene: "add-role",
    says: "Only an Owner of acme can add bots",
    offers: "Try again",
  },
];

/** The window GitLab's ⋯ menu opens on `choose`. */
async function openWindow(
  page: Page,
  form: Form,
  scene: string,
  choose: string,
): Promise<Locator> {
  const settings = await openChannels(page, form, scene);
  await gitlabRow(settings)
    .getByRole("button", { name: "More for GitLab" })
    .click();
  await page
    .getByRole(form.phone ? "button" : "menuitem", { name: choose })
    .click();
  return choose === "Change name"
    ? page.getByRole("dialog", { name: "Name on GitLab" })
    : page.getByTestId("confirm-destructive-dialog");
}

async function shootWindow(
  page: Page,
  form: Form,
  window: Locator,
  shot: {
    readonly board: string;
    readonly outputPath: (name: string) => string;
  },
): Promise<void> {
  await picture(page, form, shot.board, shot.outputPath);
  await expectWhole(page, window);
}

for (const form of FORMS) {
  test.describe(`a bot's GitLab at ${String(form.width)}px`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    test.describe("row", () => {
      for (const { board, scene, says } of ROWS) {
        test(board, async ({ page }, testInfo) => {
          const settings = await openChannels(page, form, scene);
          await expectRow(page, form, settings, {
            says,
            control: "More for GitLab",
          });
          await picture(page, form, board, (name) => testInfo.outputPath(name));
        });
      }
    });

    test.describe("menu", () => {
      test("b-menu", async ({ page }, testInfo) => {
        const settings = await openChannels(page, form, "channels");
        await gitlabRow(settings)
          .getByRole("button", { name: "More for GitLab" })
          .click();
        const menu = form.phone
          ? page
              .getByRole("dialog")
              .filter({
                has: page.getByRole("button", { name: "Remove from GitLab" }),
              })
              .last()
          : page.getByRole("menu");
        await expect(menu).toContainText("Remove from GitLab");
        await picture(page, form, "b-menu", (name) =>
          testInfo.outputPath(name),
        );
        await expectWhole(page, menu);
        if (form.phone)
          await expectTall(
            menu.getByRole("button", { name: /Copy|Change|Remove/u }),
          );
      });
    });

    test.describe("tiles", () => {
      for (const { board, scene } of [
        { board: "b-add", scene: "add" },
        { board: "b-off", scene: "off" },
      ]) {
        test(board, async ({ page }, testInfo) => {
          const settings = await openChannels(page, form, scene);
          await settings
            .getByRole("button", { name: "Add", exact: true })
            .click();
          const tile = settings.getByRole("button", { name: "Add to GitLab" });
          await expect(tile).toBeEnabled();
          await picture(page, form, board, (name) => testInfo.outputPath(name));
          await expectWhole(page, settings);
          if (form.phone) await expectTall(tile);
        });
      }
    });

    test.describe("adding", () => {
      test("b-adding", async ({ page }, testInfo) => {
        const settings = await openChannels(page, form, "adding");
        await addToGitlab(settings);
        await expect(gitlabRow(settings).getByRole("status")).toContainText(
          "Adding to GitLab",
        );
        await picture(page, form, "b-adding", (name) =>
          testInfo.outputPath(name),
        );
        await expectWhole(page, settings);
      });

      test("b-waiting", async ({ page }, testInfo) => {
        const settings = await openChannels(page, form, "off");
        await addToGitlab(settings);
        const row = gitlabRow(settings);
        await expectRow(page, form, settings, {
          says: "Waiting for GitLab",
          control: "Cancel",
        });
        await expect(
          row.getByRole("button", { name: "Having trouble?" }),
        ).toBeVisible();
        await picture(page, form, "b-waiting", (name) =>
          testInfo.outputPath(name),
        );
      });
    });

    test.describe("failures", () => {
      for (const { board, scene, says, offers } of FAILURES) {
        test(board, async ({ page }, testInfo) => {
          const settings = await openChannels(page, form, scene);
          await addToGitlab(settings);
          await expectRow(page, form, settings, { says, control: "Dismiss" });
          await expect(
            gitlabRow(settings).getByRole("button", { name: offers }),
          ).toBeVisible();
          await picture(page, form, board, (name) => testInfo.outputPath(name));
        });
      }
    });

    test.describe("windows", () => {
      for (const { board, scene, choose, shows } of [
        {
          board: "b-name",
          scene: "channels",
          choose: "Change name",
          shows: "Name on GitLab",
        },
        {
          board: "b-remove",
          scene: "hears",
          choose: "Remove from GitLab",
          shows: "Its 2 triggers stop.",
        },
      ]) {
        test(board, async ({ page }, testInfo) => {
          const window = await openWindow(page, form, scene, choose);
          await expect(window).toContainText(shows);
          await shootWindow(page, form, window, {
            board,
            outputPath: (name) => testInfo.outputPath(name),
          });
        });
      }

      test("b-name-taken", async ({ page }, testInfo) => {
        const window = await openWindow(page, form, "channels", "Change name");
        await window.getByRole("textbox", { name: "Name" }).fill("review");
        await window.getByRole("button", { name: "Save" }).click();
        await expect(window.getByRole("alert")).toContainText(
          "@review-acme is taken on GitLab",
        );
        await shootWindow(page, form, window, {
          board: "b-name-taken",
          outputPath: (name) => testInfo.outputPath(name),
        });
        if (form.phone) await expectTall(window.getByRole("button"));
      });
    });

    test.describe("triggers", () => {
      test("b-new-one", async ({ page }, testInfo) => {
        const settings = await openChannels(page, form, "channels");
        await settings.getByRole("tab", { name: "Triggers" }).click();
        await settings.getByRole("button", { name: "Add by hand" }).click();
        await settings.getByRole("button", { name: "GitLab" }).click();
        await settings.getByTestId("bot-trigger-scope-gitlab").click();
        await page.getByRole("option", { name: "acme/web" }).click();
        const failed = settings.getByRole("checkbox", {
          name: "Failed pipelines",
        });
        await failed.click();
        await expect(failed).toBeChecked();
        await picture(page, form, "b-new-one", (name) =>
          testInfo.outputPath(name),
        );
        await expectWhole(page, settings);
      });
    });

    test.describe("chat", () => {
      test("c-done", async ({ page }, testInfo) => {
        await page.goto(`${fixture("trigger-proposal-card")}?gitlab-connected`);
        const card = page.getByText("GitLab connected");
        await expect(card).toBeInViewport({ ratio: 1 });
        await picture(page, form, "c-done", (name) =>
          testInfo.outputPath(name),
        );
      });
    });

    test.describe("panel", () => {
      for (const { board, scene, says, shows } of PANELS) {
        test(board, async ({ page }, testInfo) => {
          const settings = await openChannels(page, form, scene);
          await expectRow(page, form, settings, {
            says,
            control: "More for GitLab",
          });
          const panel = await openPanel(page, settings, shows);
          await picture(page, form, board, (name) => testInfo.outputPath(name));
          await expectWhole(page, panel);
          if (form.phone) {
            await expectTall(
              panel.getByRole("button", {
                name: /^Mentions: |: On$|Try again/u,
              }),
            );
          }
        });
      }

      test("one line sets off who can message", async ({ page }) => {
        const settings = await openChannels(page, form, "who-only");
        const panel = await openPanel(page, settings, "Mentions");
        expect(await linesUnderMentions(panel)).toBe(1);
      });

      test("who-refused", async ({ page }, testInfo) => {
        const settings = await openChannels(page, form, "who-refused");
        await gitlabRow(settings)
          .getByRole("button", { name: "GitLab settings" })
          .click();
        const panel = page.getByRole("dialog", { name: "GitLab" });
        await expect(
          panel.getByRole("button", { name: "Mentions: All projects" }),
        ).toBeEnabled();
        await expect.poll(() => linesUnderMentions(panel)).toBe(0);
        await expect(panel.getByText("Who can message")).toBeHidden();
        await picture(page, form, "who-refused", (name) =>
          testInfo.outputPath(name),
        );
        await expectWhole(page, panel);
      });

      test("b-pause", async ({ page }, testInfo) => {
        const settings = await openChannels(page, form, "hears");
        const panel = await openPanel(page, settings, "Failed pipelines");
        await panel
          .getByRole("button", { name: "Failed pipelines: On" })
          .click();
        const menu = page.getByRole("menu");
        await expect(
          menu.getByRole("menuitemradio", { name: "On" }),
        ).toBeChecked();
        await picture(page, form, "b-pause", (name) =>
          testInfo.outputPath(name),
        );
        await expectWhole(page, menu);
        await menu.getByRole("menuitemradio", { name: "Paused" }).click();
        await expect(
          panel.getByRole("button", { name: "Failed pipelines: Paused" }),
        ).toBeEnabled();
      });

      test("b-where", async ({ page }, testInfo) => {
        const settings = await openChannels(page, form, "channels");
        const panel = await openPanel(page, settings, "Mentions");
        await panel
          .getByRole("button", { name: "Mentions: All projects" })
          .click();
        const places = page.getByRole("menu");
        await expect(places).toContainText("acme/design");
        await picture(page, form, "b-where", (name) =>
          testInfo.outputPath(name),
        );
        await expectWhole(page, places);
      });
    });
  });
}
