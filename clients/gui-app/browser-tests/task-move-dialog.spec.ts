import { expect, test } from "@playwright/test";

import { fixture, nextFrames, settledLayer } from "./support/fixtures.ts";

test.use({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });

async function open(page: import("@playwright/test").Page, state: string) {
  await page.goto(`${fixture("task-move-dialog")}?state=${state}&theme=dark`);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await nextFrames(page, 6);
  return dialog;
}

async function openTask(page: import("@playwright/test").Page, state: string) {
  await page.goto(`${fixture("task-move-dialog")}?state=${state}&theme=dark`);
  await nextFrames(page, 6);
}

test("answering the offline choice enables Move on the single-screen review", async ({
  page,
}) => {
  const dialog = await open(page, "choices");
  const move = dialog.getByTestId("task-move-start");
  await expect(dialog.getByTestId("task-move-choices-left")).toHaveText(
    "1 choice left",
  );
  await expect(move).toBeDisabled();
  await expect(dialog.getByTestId("task-move-git")).toContainText(
    "web-storefront · 3 uncommitted files, 1 unpushed commit",
  );
  await expect(dialog.getByTestId("task-move-slack-warning")).toContainText(
    "Slack #checkout-alerts may pause unless Acme Platform connects Slack first.",
  );

  await dialog.getByRole("radio", { name: /Move last synced copy/ }).click();
  await expect(move).toBeEnabled();
});

test("breadcrumb Integrations & secrets sub-view shows surgical Slack link-out", async ({
  page,
}) => {
  const dialog = await open(page, "details");
  await expect(dialog.getByTestId("task-move-crumb")).toHaveText(
    "Move to Acme Platform",
  );
  await expect(dialog.getByTestId("task-move-open-connectors")).toHaveCount(1);
  await expect(dialog).toContainText("STRIPE_SECRET_KEY");
  await expect(dialog).toContainText("Figma");
  await expect(dialog).toContainText("2 already configured in Acme Platform");
});

test("a shared bot over the size limit blocks the move", async ({ page }) => {
  const dialog = await open(page, "blocker");
  await expect(
    dialog.getByRole("heading", {
      name: "“Checkout Flow Redesign” can’t move yet",
    }),
  ).toBeVisible();
  await expect(dialog.getByTestId("task-move-blocker")).toBeVisible();
  await expect(dialog.getByTestId("task-move-start")).toHaveCount(0);
  await expect(dialog.getByTestId("task-move-choices-left")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Open chat" })).toBeVisible();
});

test("a person-local blocker uses the task title and offers no choices", async ({
  page,
}) => {
  const dialog = await open(page, "person-local");
  await expect(dialog.getByRole("button", { name: "Decline" })).toBeEnabled();
  const blocker = dialog.getByTestId("task-move-blocker");
  await expect(blocker).toContainText("You and everyone in Acme Platform (1)");
  await expect(blocker).toContainText(
    "Personal MacBook Pro isn’t in Personal yet",
  );
  await expect(
    dialog.getByRole("heading", {
      name: "“Checkout Flow Redesign” can’t move yet",
    }),
  ).toBeVisible();
  await expect(dialog.getByTestId("task-move-start")).toHaveCount(0);
  await expect(dialog.getByTestId("task-move-choices-left")).toHaveCount(0);
});

for (const theme of ["light", "dark"] as const) {
  test(`keyboard rechecks keep focus and announce each result in ${theme} mode`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("task-move-dialog")}?state=keyboard-recheck&theme=${theme}`,
    );
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const check = dialog.getByRole("button", { name: "Check again" });
    await expect(check).toHaveText("Check again");
    await check.focus();
    await page.keyboard.down("Enter");
    await expect(dialog.getByText("Checking this move…")).toBeVisible();
    await expect(check).toBeFocused();
    await page.keyboard.up("Enter");
    await expect(
      dialog.getByText("Checked. Personal MacBook Pro isn’t in Personal yet"),
    ).toBeVisible();
    await expect(check).toBeFocused();

    await page.keyboard.down("Enter");
    await expect(dialog.getByText("Checking this move…")).toBeVisible();
    await expect(check).toBeFocused();
    await page.keyboard.up("Enter");
    await expect(
      dialog.getByText("Checked. The task isn’t in the cloud yet"),
    ).toBeVisible();
    await expect(dialog.locator('[data-slot="dialog-title"]')).toBeFocused();
    await check.focus();
    await page.keyboard.down("Enter");
    await expect(dialog.getByText("Checking this move…")).toBeVisible();
    await page.keyboard.up("Enter");
    await expect(dialog.getByTestId("task-move-start")).toBeEnabled();
    await expect(dialog.locator('[data-slot="dialog-title"]')).toBeFocused();
  });
}

for (const state of ["checking", "clean", "outdated"]) {
  test(`draws the ${state} state`, async ({ page }) => {
    const dialog = await open(page, state);
    if (state === "clean") {
      await expect(dialog.getByTestId("task-move-start")).toBeEnabled();
    }
    if (state === "checking") {
      await expect(dialog.getByTestId("task-move-checking")).toBeVisible();
    }
    if (state === "outdated") {
      await expect(dialog).toContainText("needs an update");
    }
  });
}

test("the moving dialog shows concise progress and bot statuses", async ({
  page,
}) => {
  await openTask(page, "moving");
  const dialog = page.getByRole("dialog", {
    name: "Moving “Checkout Flow Redesign”",
  });
  await expect(dialog.getByTestId("task-move-moved-count")).toHaveText(
    "2 of 3 saved",
  );
  await expect(dialog.getByTestId("task-move-agent-status")).toHaveText([
    "Copied",
    "Still answering",
    "Copying…",
  ]);
  await expect(
    dialog.getByRole("button", { name: "Cancel move" }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Hide" })).toBeVisible();
});

test("a hidden move leaves a bar over the read-only task", async ({ page }) => {
  await openTask(page, "hidden");
  await expect(page.getByTestId("task-move-hidden-bar")).toContainText(
    "Moving to Acme Platform: saving the latest work",
  );
  await expect(page.getByRole("button", { name: "Show" })).toBeFocused();
});

test("landed task renders toast and persistent setup strip popover instead of a Done modal", async ({
  page,
}) => {
  await openTask(page, "landed");
  await expect(page.getByTestId("task-move-setup-strip")).toContainText(
    "Moved to Acme Platform",
  );
  await page.getByTestId("task-move-review-setup").click();
  await expect(page.getByTestId("task-move-setup-popover")).toContainText(
    "Setup in Acme Platform",
  );
  await expect(page.getByTestId("task-move-open-secrets")).toBeVisible();
  await expect(page.getByTestId("task-move-open-connectors")).toBeVisible();
  await expect(page.getByTestId("task-move-open-bot-settings")).toBeVisible();
});

test("Team -> Person request picker renders display names and roles without emails", async ({
  page,
}) => {
  const dialog = await open(page, "person");
  await expect(dialog).toContainText("Move “Checkout Flow Redesign”");
  await expect(dialog.getByTestId("task-move-member")).toHaveCount(3);
  await expect(dialog).not.toContainText("@");
});

test("recipient screen enables Decline immediately and guards physical host secrets", async ({
  page,
}) => {
  const dialog = await open(page, "accept");
  await expect(dialog).toContainText("Move “Checkout Flow Redesign”");
  await expect(dialog.getByTestId("task-move-decline")).toBeEnabled();
  await expect(dialog.getByTestId("task-move-start")).toHaveText(
    "Accept and move",
  );
  await expect(dialog).toContainText(
    "Check STRIPE_SECRET_KEY on Personal MacBook Pro",
  );
  await expect(dialog).not.toContainText("Add variable");
});

test("person-local Open Settings button keeps the small button metrics", async ({
  page,
}) => {
  const dialog = await open(page, "person-local");
  const settings = dialog.getByRole("button", { name: "Open Settings" });
  const rootSize = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  const box = await settings.boundingBox();
  expect(box?.height).toBeCloseTo(1.75 * rootSize, 1);
  await expect(settings).toHaveCSS("padding-left", `${0.625 * rootSize}px`);
  await expect(settings).toHaveCSS("padding-right", `${0.625 * rootSize}px`);
  await expect(settings).toHaveCSS("font-size", `${0.875 * rootSize}px`);
});

test("blocked requests distinguish cancelling your own from declining someone else’s", async ({
  page,
}) => {
  const other = await open(page, "person-local");
  const buttons = other.locator('[data-slot="dialog-footer"] button');
  await expect(buttons).toHaveText(["Decline", "Close", "Check again"]);
  await expect(buttons.first()).toHaveAttribute("data-variant", "ghost");
  const own = await open(page, "self-request");
  const actions = own.locator('[data-slot="dialog-footer"] button');
  await expect(actions).toHaveText(["Cancel", "Check again"]);
  await expect(actions.first()).toHaveAttribute("data-variant", "ghost");
});

test("a waiting request renders the recipient strip", async ({ page }) => {
  await openTask(page, "waiting");
  const bar = page.getByTestId("task-move-request-bar");
  await expect(bar).toContainText(
    "Jordan Lee asked you to take over this task from Acme Platform",
  );
  await expect(bar.getByRole("button", { name: "Open request" })).toBeVisible();
});

test("a request that ended while open says so cleanly", async ({ page }) => {
  const dialog = await open(page, "request-ended");
  await expect(dialog.getByTestId("task-move-request-closed")).toHaveText(
    "This request is no longer open.",
  );
});

test("team-source omits raw emails and sub-agents discloses private visibility", async ({
  page,
}) => {
  const teamDialog = await open(page, "team-source");
  await expect(teamDialog).toContainText("Dana Whitfield");
  await expect(teamDialog).not.toContainText("priya@contoso.com");

  const subDialog = await open(page, "sub-agents");
  await expect(
    subDialog.getByTestId("task-move-private-under-shared"),
  ).toContainText("1 private sub-bot under shared bots will move");
});

test("walks review, Move, progress, and non-blocking Moved toast", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  await page.goto(`${fixture("task-move-dialog")}?state=walk&theme=dark`);
  await page.getByTestId("task-move-start").click();
  await expect(page.getByTestId("task-move-cancel")).toBeVisible();
  const status = page.getByRole("dialog").getByRole("status");
  await expect(status).toHaveText("Saving the latest work");
  for (const title of [
    "Saving the latest work",
    "Copying the chats",
    "Handing over to Acme Platform",
    "Handing over to Acme Platform",
  ]) {
    await page.clock.runFor(1_100);
    await expect(status).toHaveText(title);
  }
  await page.clock.runFor(1_100);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.clock.resume();
  await expect(page.getByText("Moved to Acme Platform")).toBeVisible();
});

const boxStates = [
  "choices",
  "clean",
  "details",
  "checking",
  "blocker",
  "outdated",
  "team-source",
  "sub-agents",
  "person-local",
  "person",
  "accept",
  "request-ended",
  "moving",
  "copying",
  "stop",
  "undoing",
  "undo-long",
  "finish-long",
  "stuck",
  "finishing",
  "handover",
  "offline",
] as const;

const progressSteps = new Map([
  ["moving", "Save the latest work"],
  ["stop", "Save the latest work"],
  ["stuck", "Save the latest work"],
  ["offline", "Save the latest work"],
  ["copying", "Copy the chats"],
  ["handover", "Hand over to Acme Platform"],
  ["finish-long", "Hand over to Acme Platform"],
  ["finishing", "Hand over to Acme Platform"],
]);

async function expectDialogState(
  content: import("@playwright/test").Locator,
  state: string,
) {
  const header = content.locator('[data-slot="dialog-header"]');
  if (state === "undoing" || state === "undo-long") {
    await expect(content.getByRole("button", { name: "Hide" })).toBeEnabled();
    await expect(content.getByRole("status")).toHaveText(
      "Putting everything back",
    );
    await expect(header).toContainText("Cancelling the move");
    return;
  }
  const step = progressSteps.get(state);
  if (step === undefined) {
    await expect(header).toContainText(
      state === "blocker" || state === "person-local"
        ? "“Checkout Flow Redesign” can’t move yet"
        : "Move “Checkout Flow Redesign”",
    );
    return;
  }
  await expect(content.locator('[aria-current="step"]')).toContainText(step);
  await expect(header).toContainText("Moving “Checkout Flow Redesign”");
  if (state === "offline") {
    await expect(content).toContainText("Waiting for Home Linux");
    await expect(content.getByRole("status")).toContainText(
      "Home Linux went offline",
    );
  }
}

for (const state of boxStates) {
  test(`keeps the ${state} move box in one size at all four viewports`, async ({
    page,
  }) => {
    const content = await open(page, state);
    await expectDialogState(content, state);
    const header = content.locator('[data-slot="dialog-header"]');
    const footer = content.locator('[data-slot="dialog-footer"]');
    const rootFontSize = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    for (const viewport of [
      { width: 1180, height: 880, phone: false },
      { width: 1180, height: 620, phone: false },
      { width: 390, height: 740, phone: true },
      { width: 390, height: 560, phone: true },
    ]) {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await nextFrames(page, 2);
      await settledLayer(page, content);
      const box = await content.boundingBox();
      const head = await header.boundingBox();
      const foot = await footer.boundingBox();
      if (box === null || head === null || foot === null)
        throw new Error("move box was not laid out");
      if (viewport.phone) {
        expect(box.width).toBe(viewport.width);
        expect(box.height).toBe(viewport.height);
      } else {
        expect(box.width).toBe(42 * rootFontSize);
        expect(box.height).toBe(
          Math.min(44 * rootFontSize, viewport.height - 2 * rootFontSize),
        );
      }
      expect(head.y).toBeCloseTo(box.y, 1);
      expect(head.height).toBe(4.75 * rootFontSize);
      expect(foot.height).toBe(4 * rootFontSize);
      expect(foot.y + foot.height).toBeCloseTo(box.y + box.height, 0);
      if (state === "checking") {
        const after = content.getByText(/^After/);
        await expect(after).toHaveCount(1);
        expect(
          await after.evaluate((el) => el.getBoundingClientRect().height),
        ).toBeLessThanOrEqual(rootFontSize * 2.5 + 1);
      }
      const strip = content.locator('[data-slot="task-move-strip"]');
      if (await strip.count()) {
        expect(
          await strip.evaluate((el) => el.scrollHeight - el.clientHeight),
        ).toBe(0);
      }
      for (const region of [
        content,
        content.getByRole("group", { name: "Details", exact: true }),
      ]) {
        expect(
          await region.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
        ).toBe(0);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(viewport.width);
    }

    if (state === "details") {
      const toggle = page.getByTestId("task-move-already-configured-toggle");
      await toggle.focus();
      await toggle.click();
      await expect(toggle).toBeFocused();
      const after = await content.boundingBox();
      expect(after?.width).toBe(390);
      expect(after?.height).toBe(560);
      await expect(toggle).toBeInViewport({ ratio: 1 });
      const body = page.getByTestId("task-move-setup-details");
      expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
        0,
      );
    }
  });
}

test("progress fills a task surface smaller than the dialog", async ({
  page,
}) => {
  const dialog = await open(page, "moving");
  const layer = page.getByTestId("task-move-layer");
  await layer.evaluate((el) => {
    el.style.width = "440px";
    el.style.height = "420px";
  });
  await settledLayer(page, dialog);
  expect(await dialog.boundingBox()).toEqual(await layer.boundingBox());
});

test("the review can scroll from the keyboard and the margin arrow clears at the end", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const dialog = await open(page, "choices");
  const body = dialog.getByTestId("task-move-overview");
  const cue = body.locator("..").locator(":scope > svg");
  await expect(body).toHaveAttribute("tabindex", "0");
  await expect(cue).toBeVisible();
  await body.press("End");
  await expect(cue).toBeHidden();
  expect(
    await body.evaluate(
      (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
    ),
  ).toBeLessThanOrEqual(1);
});

test("the phone progress footer clears the safe bottom inset", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 740 });
  for (const state of ["layout-people", "layout-overview"]) {
    const dialog = await open(page, state);
    await settledLayer(page, dialog);
    const footer = dialog.locator('[data-slot="dialog-footer"]');
    const box = await footer.boundingBox();
    if (!box) throw new Error("missing footer");
    expect(box.y + box.height).toBeCloseTo(740, 0);
    expect(box.height).toBeCloseTo(4 * 20 + 28, 0);
    await expect(footer).toHaveCSS("padding-bottom", "28px");
    const action = await footer.getByRole("button").last().boundingBox();
    if (!action) throw new Error("missing footer action");
    const border = await footer.evaluate((el) => el.clientTop);
    expect(action.y + action.height / 2).toBeCloseTo(
      box.y + border + (80 - border) / 2,
      1,
    );
    if (state === "layout-people") {
      await page.getByTestId("task-move-layer").evaluate((el) => {
        el.style.height = "620px";
      });
      await expect(footer).toHaveCSS("padding-bottom", "0px");
      await expect(footer).toHaveCSS("height", "80px");
    }
  }
});

test("shortens the recipient in the note and keeps the complete name in the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const dialog = await open(page, "layout-strip");
  const source = dialog
    .locator('[data-slot="dialog-header"]')
    .getByText("Acme Platform", { exact: true });
  expect(await source.evaluate((el) => el.clientWidth)).toBeGreaterThan(30);
  const note = dialog.locator('[aria-live="polite"]');
  await expect(dialog.getByTestId("task-move-request")).toContainText(
    "van der Westhuizen",
  );
  await expect(note).toContainText("Alexandria");
  await expect(note).not.toContainText("van der Westhuizen");
  expect(await note.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(
    0,
  );
});

test("caps a request strip at forty percent for very large text and scrolls it from the keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 350 });
  const longDialog = await open(page, "person");
  await page.addStyleTag({ content: "html {font-size: 26px !important}" });
  await nextFrames(page, 3);
  const longStrip = longDialog.locator('[aria-live="polite"]');
  const longBox = await longDialog.boundingBox();
  const stripBox = await longStrip.boundingBox();
  if (longBox === null || stripBox === null)
    throw new Error("missing request strip layout");
  const header = await longDialog
    .locator('[data-slot="dialog-header"]')
    .boundingBox();
  const footer = await longDialog
    .locator('[data-slot="dialog-footer"]')
    .boundingBox();
  if (header === null || footer === null)
    throw new Error("missing fixed bands");
  expect(footer.y + footer.height).toBeCloseTo(longBox.y + longBox.height, 0);
  expect(stripBox.height).toBeLessThanOrEqual(
    (longBox.height - header.height - footer.height) * 0.4 + 1,
  );
  await expect(longStrip).toHaveAttribute("tabindex", "0");
  expect(
    await longStrip.evaluate((el) => el.scrollHeight > el.clientHeight),
  ).toBe(true);
  await longStrip.focus();
  await longStrip.press("End");
  await expect
    .poll(() => longStrip.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  expect(
    await longDialog.locator('[data-slot="dialog-footer"]').boundingBox(),
  ).toEqual(footer);
});

for (const width of [390, 360, 300]) {
  test(`fixed action labels fit at ${width}px with 20px text`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: Math.max(360, width), height: 740 });
    const moving = width === 300;
    const dialog = await open(page, moving ? "moving" : "accept");
    await page.addStyleTag({ content: "html {font-size: 20px !important}" });
    if (moving)
      await page.getByTestId("task-move-layer").evaluate((el) => {
        el.style.width = "300px";
        el.style.height = "560px";
      });
    await nextFrames(page, 3);
    const label = dialog
      .getByTestId(moving ? "task-move-cancel" : "task-move-start")
      .locator("span")
      .last();
    expect(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
    const footer = dialog.locator('[data-slot="dialog-footer"]');
    expect(await footer.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
  });
}

test("keeps long person routes readable and leaves the unknown source out", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const people = await open(page, "layout-people");
  const title = people.locator('[data-slot="dialog-title"]');
  await expect(people.locator('[data-slot="dialog-header"]')).toContainText(
    "Alexandria Extremely Long Familyname",
  );
  await expect(people.locator('[data-slot="dialog-header"]')).toContainText(
    "Jordan Theodore Verylongname",
  );
  await expect(
    people.locator('[data-slot="dialog-header"] span[aria-hidden="true"]'),
  ).toHaveText(["A", "J"]);
  expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
  expect(await title.getAttribute("title")).toBe(await title.textContent());
  const header = people.locator('[data-slot="dialog-header"]');
  expect(await header.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
  const unknown = await open(page, "layout-unknown");
  const headerText = await unknown
    .locator('[data-slot="dialog-header"]')
    .innerText();
  expect(headerText).not.toContain("Personal");
  expect(headerText).toContain("Acme Platform");
  const loading = await open(page, "layout-loading");
  await expect(
    loading.locator('[data-slot="dialog-header"] [data-slot="skeleton"]'),
  ).toHaveCount(2);
});

test("keeps breadcrumb step and footer controls fitted at large text size", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const dialog = await open(page, "layout-crumb");
  const breadcrumb = dialog.getByTestId("task-move-crumb");
  const step = dialog.getByText("Integrations & secrets", { exact: true });
  expect(await step.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
  const crumbText = breadcrumb.locator("span.truncate");
  expect(
    await crumbText.evaluate((el) => el.scrollWidth > el.clientWidth),
  ).toBe(true);
  const overview = await open(page, "layout-overview");
  const overviewButtons = overview
    .locator('[data-slot="dialog-footer"]')
    .getByRole("button");
  await expect(overviewButtons).toHaveCount(2);
  const widths = await overviewButtons.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().width),
  );
  expect(Math.abs((widths[0] ?? 0) - (widths[1] ?? 0))).toBeLessThanOrEqual(1);
  await expect(overviewButtons.first()).toHaveText("Cancel");
  const label = overviewButtons.last().locator("span").last();
  await expect(label).toHaveCSS("text-overflow", "ellipsis");
  expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
  expect(
    await overviewButtons
      .first()
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
});

test("preserves deliberate middle scrolling and keeps a focused control visible after resize", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const dialog = await open(page, "layout-crumb");
  const body = dialog.getByTestId("task-move-setup-details");
  const control = dialog.getByTestId("task-move-already-configured-toggle");
  await control.focus();
  await expect(control).toBeInViewport();
  await body.evaluate((el) => {
    el.scrollTop = 0;
  });
  await nextFrames(page, 3);
  await expect(control).not.toBeInViewport();
  await page.setViewportSize({ width: 390, height: 520 });
  await nextFrames(page, 3);
  expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(control).toBeFocused();
  await expect(control).not.toBeInViewport();

  await body.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(control).toBeInViewport({ ratio: 1 });
  await nextFrames(page, 3);
  await page.setViewportSize({ width: 390, height: 390 });
  await nextFrames(page, 3);
  await expect(control).toBeInViewport({ ratio: 1 });
  expect(await dialog.evaluate((el) => el.scrollTop)).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
