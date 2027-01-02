import { expect, test } from "@playwright/test";

import { fixture, nextFrames, settledLayer } from "./support/fixtures.ts";

test.use({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });

async function open(page: import("@playwright/test").Page, state: string) {
  await page.goto(
    `${fixture("task-move-dialog")}?state=${state === "review-outdated-confirmed" ? "review-outdated" : state}&theme=dark`,
  );
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await nextFrames(page, 6);
  if (state === "review-outdated-confirmed")
    await dialog.getByRole("checkbox", { name: /Move .* as saved on/ }).check();
  if (state === "review-left")
    await dialog.getByRole("button", { name: /^Stays/ }).click();
  if (state === "review-private")
    await dialog.getByRole("button", { name: /Add private bots/ }).click();
  return dialog;
}

async function openTask(page: import("@playwright/test").Page, state: string) {
  await page.goto(`${fixture("task-move-dialog")}?state=${state}&theme=dark`);
  await nextFrames(page, 6);
}

test("a saved-copy answer enables Move on the review", async ({ page }) => {
  const dialog = await open(page, "review-outdated");
  const move = dialog.getByTestId("task-move-start");
  await expect(move).toBeDisabled();
  const savedCopy = dialog.getByRole("checkbox", {
    name: /Move .* as saved on/,
  });
  await expect(savedCopy).toBeVisible();
  await savedCopy.check();
  await expect(move).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 560 });
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: /api-dev-sandbox/ }).click();
  await expect(savedCopy).toBeChecked();
  await expect(move).toHaveAccessibleDescription(
    /lost for good.*Earlier bot changes.*Bots wait until it’s on.*team credits/,
  );
  await expect(dialog.getByRole("combobox")).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByText(/Uses team credits/)).toBeInViewport({
    ratio: 1,
  });
  const strip = dialog.locator('[data-slot="task-move-strip"]');
  const readOnly = strip.locator("p").filter({
    hasText: /Earlier bot changes/,
  });
  const [stripBox, readOnlyBox] = await Promise.all([
    strip.boundingBox(),
    readOnly.boundingBox(),
  ]);
  if (stripBox === null || readOnlyBox === null)
    throw new Error("review strip or read-only warning was not laid out");
  expect(readOnlyBox.y).toBeGreaterThanOrEqual(stripBox.y);
  expect(readOnlyBox.y + readOnlyBox.height).toBeLessThanOrEqual(
    stripBox.y + stripBox.height,
  );
});

for (const viewport of [
  { width: 390, height: 420, inset: 0, shared: false },
  { width: 390, height: 350, inset: 0, shared: true },
  { width: 667, height: 320, inset: 0, shared: true },
  { width: 767, height: 320, inset: 0, shared: true },
  { width: 768, height: 320, inset: 0, shared: true },
  { width: 844, height: 310, inset: 0, shared: true },
  { width: 390, height: 350, inset: 28, shared: true },
]) {
  test(`move warnings fit at ${viewport.width} × ${viewport.height} with large text and ${viewport.inset}px inset`, async ({
    page,
  }) => {
    const { width, height, inset } = viewport;
    await page.setViewportSize({ width, height });
    for (const state of ["review-outdated", "review-rich"]) {
      const dialog = await open(page, state);
      await page.addStyleTag({
        content: `html {font-size: 20px !important; --spacing-safe-bottom: ${inset}px !important}`,
      });
      await settledLayer(page, dialog);
      const footer = dialog.locator('[data-slot="dialog-footer"]');
      const readOnly = dialog
        .locator("p")
        .filter({ hasText: /Earlier bot changes/ });
      const body = dialog.getByRole("group", { name: "Details", exact: true });
      const cue = body.locator("..").locator(":scope > svg");
      await expect(cue).toBeVisible();
      await expect(footer).toHaveCSS("padding-bottom", `${inset}px`);
      const foot = await footer.boundingBox();
      const box = await dialog.boundingBox();
      const note = await readOnly.boundingBox();
      if (!foot || !box || !note) throw new Error("missing move dialog bounds");
      expect(foot.y + foot.height).toBeCloseTo(box.y + box.height, 0);
      expect(note.y + note.height).toBeLessThanOrEqual(foot.y);
      const warnings = viewport.shared
        ? dialog.locator("[data-slot=move-flow]")
        : dialog.locator("[data-slot=move-warning-scroll]");
      if (state === "review-outdated") {
        const savedCopy = dialog.getByRole("checkbox", {
          name: /Move .* as saved on/,
        });
        if (viewport.shared) {
          const update = dialog.getByText(/is too old/).locator("..");
          await update.evaluate((el) => el.scrollIntoView({ block: "center" }));
          await expect(update).toBeInViewport({ ratio: 1 });
        }
        const label = dialog
          .locator("label")
          .filter({ hasText: /newer messages are lost/ });
        await label.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await expect(label).toBeInViewport({ ratio: 1 });
        await expect(savedCopy).toBeInViewport({ ratio: 1 });
        await savedCopy.click();
        await expect(savedCopy).toBeChecked();
        await expect(savedCopy).toBeInViewport({ ratio: 1 });
        await expect(dialog.getByTestId("task-move-start")).toBeEnabled();
      } else {
        for (const warning of [
          dialog.getByText(/private chats? of/),
          dialog.getByText(/Running commands stop/),
        ]) {
          await warning.evaluate((el) =>
            el.scrollIntoView({ block: "center" }),
          );
          await expect(warning).toBeInViewport({ ratio: 1 });
        }
      }
      expect(await warnings.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      if (viewport.shared) {
        await warnings.press("End");
        await expect(cue).toBeHidden();
      }
      await expect(readOnly).toBeInViewport({ ratio: 1 });
      expect(await readOnly.boundingBox()).toEqual(note);
      expect(await footer.boundingBox()).toEqual(foot);
    }
  });
}

test("scroll handoff preserves Details keyboard navigation across layout switches", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 350 });
  const dialog = await open(page, "review-outdated");
  await page.addStyleTag({ content: "html {font-size:20px !important}" });
  await settledLayer(page, dialog);
  const flow = dialog.locator('[data-slot="move-flow"]');
  const details = dialog.getByRole("group", { name: "Details", exact: true });
  await expect(dialog.getByRole("heading")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(flow).toBeFocused();
  await page.keyboard.press("End");
  await expect
    .poll(() =>
      flow.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
    )
    .toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 390, height: 420 });
  await expect(details).toBeFocused();
  await expect
    .poll(() =>
      details.evaluate(
        (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
      ),
    )
    .toBeLessThanOrEqual(1);
  await page.keyboard.press("Home");
  await expect.poll(() => details.evaluate((el) => el.scrollTop)).toBe(0);
  await page.setViewportSize({ width: 390, height: 350 });
  await expect(flow).toBeFocused();
  await expect.poll(() => flow.evaluate((el) => el.scrollTop)).toBe(0);
  await page.keyboard.press("End");
  await expect
    .poll(() => flow.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
});

for (const change of ["inset", "resize"]) {
  test(`scroll handoff preserves the reading position through ${change} changes`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 390 });
    const dialog = await open(page, "review-rich");
    await page.addStyleTag({ content: "html {font-size:20px !important}" });
    await settledLayer(page, dialog);
    const details = dialog.getByRole("group", { name: "Details", exact: true });
    const flow = dialog.locator('[data-slot="move-flow"]');
    for (const [from, to, offset, inset] of [
      [details, flow, 400, 40],
      [flow, details, 720, 0],
    ] as const) {
      await expect(from).toHaveAttribute("tabindex", "0");
      await from.evaluate((el, value) => {
        el.scrollTop = value;
      }, offset);
      await expect(dialog.getByRole("heading")).toBeFocused();
      if (change === "inset")
        await page.evaluate(
          (value) =>
            document.documentElement.style.setProperty(
              "--spacing-safe-bottom",
              value + "px",
            ),
          inset,
        );
      else await page.setViewportSize({ width: 390, height: 390 - inset });
      await expect(to).toHaveAttribute("tabindex", "0");
      await expect.poll(() => to.evaluate((el) => el.scrollTop)).toBe(offset);
    }
  });
}

test("scroll handoff reveals a focused warning after restoring the reading position", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 350 });
  const dialog = await open(page, "review-outdated");
  await page.addStyleTag({ content: "html {font-size:20px !important}" });
  await settledLayer(page, dialog);
  const flow = dialog.locator('[data-slot="move-flow"]');
  const details = dialog.getByRole("group", { name: "Details", exact: true });
  const checkbox = dialog.getByRole("checkbox", {
    name: /Move .* as saved on/,
  });
  const label = dialog
    .locator("label")
    .filter({ hasText: /newer messages are lost for good/ });
  await checkbox.focus();
  await page.keyboard.press("Space");
  await expect(label).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 420 });
  await expect(details).toHaveAttribute("tabindex", "0");
  await settledLayer(page, dialog);
  await expect
    .poll(() =>
      details.evaluate(
        (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
      ),
    )
    .toBeLessThanOrEqual(1);
  await expect(checkbox).toBeFocused();
  await expect(label).toBeInViewport({ ratio: 1 });
  await details.evaluate((el) => {
    el.scrollTop = 400;
  });
  await page.setViewportSize({ width: 390, height: 350 });
  await expect(flow).toHaveAttribute("tabindex", "0");
  await expect(checkbox).toBeFocused();
  await expect(checkbox).toBeInViewport({ ratio: 1 });
  await expect(label).toBeInViewport({ ratio: 1 });
});

test("resizing respects a reader who scrolled away from a focused warning", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 350 });
  const dialog = await open(page, "review-outdated");
  await page.addStyleTag({ content: "html {font-size:20px !important}" });
  await settledLayer(page, dialog);
  const flow = dialog.locator('[data-slot="move-flow"]');
  const checkbox = dialog.getByRole("checkbox", {
    name: /Move .* as saved on/,
  });
  await checkbox.focus();
  await expect(checkbox).toBeInViewport({ ratio: 1 });
  await flow.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(checkbox).not.toBeInViewport();
  await page.setViewportSize({ width: 390, height: 352 });
  await settledLayer(page, dialog);
  await expect(checkbox).toBeFocused();
  await expect(checkbox).not.toBeInViewport();
  expect(await flow.evaluate((el) => el.scrollTop)).toBe(0);
  await page.setViewportSize({ width: 390, height: 420 });
  await expect(flow).toHaveAttribute("tabindex", "-1");
  await expect(checkbox).toBeFocused();
  await expect(checkbox).toBeInViewport({ ratio: 1 });
});

test("the setup disclosure names what will need setup and links to Slack", async ({
  page,
}) => {
  const dialog = await open(page, "review-connector");
  await expect(
    dialog.getByRole("button", { name: /To set up/ }),
  ).toHaveAttribute("aria-expanded", "true");

  await expect(dialog).toContainText("STRIPE_SECRET_KEY");
  await expect(dialog).toContainText("Figma");
  await expect(
    dialog.getByRole("button", { name: /Connect now/ }),
  ).toBeVisible();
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

test("the offline question and review keep the same box, focus and answers on Back", async ({
  page,
}) => {
  const dialog = await open(page, "choices");
  const box = await dialog.boundingBox();
  const next = dialog.getByRole("button", { name: "Continue" });
  await expect(next).toBeDisabled();
  await expect(dialog.getByRole("radio", { checked: true })).toHaveCount(0);
  const saved = dialog.getByRole("radio", {
    name: /Move .*Newer messages are lost for good/,
  });
  await saved.click();
  await next.press("Enter");
  await expect(dialog.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(dialog.getByTestId("task-move-start")).toBeEnabled();
  expect(await dialog.boundingBox()).toEqual(box);
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(saved).toBeChecked();
  await expect(dialog.getByRole("heading", { level: 2 })).toBeFocused();
});

test("the chat limit fits between the offline question and review on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const dialog = await open(page, "size");
  const box = await dialog.boundingBox();
  const next = dialog.getByRole("button", { name: "Continue" });
  await dialog.getByRole("radio", { name: /Move the saved copies/ }).click();
  await next.click();
  await expect(dialog.getByRole("heading", { level: 2 })).toBeFocused();
  await expect(next).toBeDisabled();
  const root = dialog.getByRole("checkbox", { name: /Find the p99/ });
  await root.press("Space");
  await expect(root).not.toBeChecked();
  await next.click();
  await expect(dialog.getByText("Last step")).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(box);
  const back = dialog.getByRole("button", { name: "Back" });
  await back.click();
  await expect(root).not.toBeChecked();
  await back.click();
  await expect(
    dialog.getByRole("radio", { name: /Move the saved copies/ }),
  ).toBeChecked();
});

test("simple and full reviews show different supported facts", async ({
  page,
}) => {
  const simple = await open(page, "review-small");
  const table = simple.getByRole("table");
  await expect(
    table.getByRole("columnheader", { name: /After Acme Platform/ }),
  ).toBeVisible();
  await expect(
    table.getByRole("columnheader", { name: /Now Personal/ }),
  ).toBeVisible();
  await expect(table.getByRole("rowheader")).toHaveText([
    "Owns and pays",
    "Can open it",
    "Can move it",
    "Bots run on",
  ]);
  await expect(simple).not.toContainText("Maya Chen");

  const full = await open(page, "review-rich");
  await expect(full.getByRole("table")).toHaveCount(1);
  const access = full.getByText("3 people lose access");
  const people = full.getByText("Maya Chen, Kai Li and Belle Roy", {
    exact: true,
  });
  await expect(people).toBeHidden();
  await access.press("Enter");
  await expect(people).toBeVisible();
  await expect(full.getByTestId("task-move-start")).toHaveAccessibleDescription(
    /1 private chat of Checkout Architect.*Running commands stop for Checkout Architect.*Cancelling won’t restart them.*access and links/,
  );
  await expect(full).toContainText("Its newer messages are lost for good.");
  await expect(full.getByRole("button", { name: /Stays/ })).toBeVisible();
});

test("private, kept, shared and team-to-team reviews show their own rows", async ({
  page,
}) => {
  const added = await open(page, "review-private");

  await expect(
    added.getByRole("checkbox", { name: /Flame graph scratch/ }),
  ).toBeChecked();

  const stays = await open(page, "review-left");
  const staysRow = stays.getByRole("button", { name: /Stays/ });

  await expect(staysRow).toHaveAttribute("aria-expanded", "true");
  await expect(stays).toContainText("3 uncommitted files");

  const shared = await open(page, "review-shared");
  await expect(shared).toContainText("everyone in Acme Platform as Editor");

  const teams = await open(page, "review-teams");
  await expect(teams).toContainText("Meridian Labs");
});

test("self-return, offline, old-copy, Slack and computer collision states keep their guards", async ({
  page,
}) => {
  const back = await open(page, "review-return");
  await expect(back.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(
    back.getByRole("button", { name: "Move to Personal" }),
  ).toBeVisible();

  const offline = await open(page, "review-return-off");
  await expect(
    offline.getByRole("checkbox", { name: /Move .* as saved on/ }),
  ).toBeVisible();

  const slack = await open(page, "review-connector");
  await expect(
    slack.getByRole("button", { name: /Connect now/ }),
  ).toBeVisible();
  const connected = await open(page, "review-connector-ready");
  await expect(connected).toContainText("Connected");

  const collision = await open(page, "review-host-conflict");
  await expect(collision.getByTestId("task-move-start")).toBeDisabled();
});

test("the recipient review and phone review use the correct mode and viewport", async ({
  page,
}) => {
  const accept = await open(page, "review-request");
  await expect(accept.getByRole("button", { name: "Decline" })).toBeVisible();
  await expect(accept.getByTestId("task-move-start")).toHaveText(
    "Accept and move",
  );

  await page.setViewportSize({ width: 390, height: 740 });
  const phone = await open(page, "review-rich");
  const box = await phone.boundingBox();
  expect(box?.width).toBe(390);
  expect(box?.height).toBe(740);
});

for (const state of ["checking", "review-small"]) {
  test(`draws the ${state} state`, async ({ page }) => {
    const dialog = await open(page, state);
    if (state === "review-small") {
      await expect(dialog.getByTestId("task-move-start")).toBeEnabled();
    }
    if (state === "checking") {
      await expect(dialog.getByTestId("task-move-checking")).toBeVisible();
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

test("the You radio joins arrow navigation and keeps the Personal choice local at large text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 740 });
  const dialog = await open(page, "person-off");
  await page.addStyleTag({ content: "html {font-size:20px !important}" });
  await settledLayer(page, dialog);
  await expect(dialog.getByText(/lost for good/)).toBeInViewport({ ratio: 1 });
  const members = dialog.getByRole("radiogroup", { name: "Member" });
  await expect(members.getByRole("radio")).toHaveCount(3);
  const self = members.getByRole("radio", {
    name: "You Admin · no request needed",
  });
  const alex = members.getByRole("radio", { name: /Alex Rivera/ });
  await alex.press("ArrowUp");
  await expect(self).toBeFocused();
  await expect(self).toBeChecked();
  await expect(self).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByText("Only you", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Continue" })).toBeEnabled();
  await expect(dialog.getByText(/Home Linux is off/)).toHaveCount(0);
  await self.press("ArrowDown");
  await expect(alex).toBeChecked();
  await expect(dialog.getByText("Time to answer")).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Send request" }),
  ).toBeEnabled();
});

for (const [width, height, size] of [
  [375, 400, 20],
  [390, 350, 20],
  [390, 350, 26],
] as const) {
  test(`the active member clears the access warning at ${width} by ${height} with ${size}px text`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const dialog = await open(page, "person-off");
    await page.addStyleTag({ content: `html{font-size:${size}px !important}` });
    await settledLayer(page, dialog);
    const radios = dialog.getByRole("radio");
    await radios.nth(1).press("ArrowUp");
    await expect(radios.first()).toBeChecked();
    for (const index of [1, 2]) {
      await page.keyboard.press("ArrowDown");
      const radio = radios.nth(index);
      await expect(radio).toBeChecked();
      await expect(radio).toBeFocused();
      await nextFrames(page, 3);
      expect(
        await radio.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el.contains(
            document.elementFromPoint(
              box.x + box.width / 2,
              box.y + box.height / 2,
            ),
          );
        }),
      ).toBe(true);
    }
  });
}

test("keeps the loss of access visible while scrolling past the offline computer", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 420 });
  const dialog = await open(page, "person-off");
  const send = dialog.getByRole("button", { name: "Send request" });
  await expect(send).toHaveAccessibleDescription(
    /If Alex accepts, you and everyone else in Acme Platform lose access.*Home Linux is off.*lost for good/,
  );
  const warning = dialog.getByText(/If Alex accepts, you and everyone else/);
  const retry = dialog.getByRole("button", { name: "Check again" });
  const access = await warning.boundingBox();
  const offline = await dialog
    .getByText(/Home Linux is off/)
    .first()
    .boundingBox();
  if (!access || !offline) throw new Error("Missing person warnings");
  expect(access.y + access.height).toBeLessThanOrEqual(offline.y);
  await retry.focus();
  await expect(retry).toBeInViewport({ ratio: 1 });
  await dialog
    .getByText("Work goes on meanwhile.", { exact: false })
    .scrollIntoViewIfNeeded();
  await expect(warning).toBeInViewport({ ratio: 1 });
  await expect(send).toBeEnabled();
});

test("recipient screen enables Decline immediately and guards physical host secrets", async ({
  page,
}) => {
  const dialog = await open(page, "accept");
  await expect(dialog).toContainText("Everyone in Acme Platform (3)");
  await expect(dialog).toContainText("Move “Checkout Flow Redesign”");
  await expect(dialog.getByTestId("task-move-decline")).toBeEnabled();
  await expect(dialog.getByTestId("task-move-start")).toHaveText(
    "Accept and move",
  );
  await dialog.getByRole("button", { name: /To set up/ }).click();
  await expect(
    dialog.getByRole("listitem").filter({ hasText: "STRIPE_SECRET_KEY" }),
  ).toContainText("Check on Personal MacBook Pro");
  await expect(dialog).not.toContainText("Add variable");
});

test("a waiting request offers cancellation and Close before the picker", async ({
  page,
}) => {
  const dialog = await open(page, "blocked-request");
  await expect(dialog).toContainText("Everyone in Acme Platform (3)");
  await expect(dialog.getByText("A request is waiting")).toBeVisible();
  await expect(dialog).toContainText("Alex Rivera has until");
  await expect(
    dialog.getByRole("button", { name: "Cancel request" }),
  ).toBeVisible();
  await expect(dialog.locator('[data-slot="dialog-footer"] button')).toHaveText(
    ["Close"],
  );
  await expect(dialog.getByRole("radio")).toHaveCount(0);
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

test("keeps a 300-character title from covering a short task", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 256 });
  await openTask(page, "waiting-long");
  const bar = page.getByTestId("task-move-request-bar");
  await expect(bar).toContainText(/….*until .* to accept/);
  expect(await bar.evaluate((el) => el.clientHeight)).toBeLessThan(128);
  await expect(bar.getByRole("button", { name: "Review" })).toBeInViewport({
    ratio: 1,
  });
});

for (const [role, action] of [
  ["waiting", "Review"],
  ["sender", "Cancel request"],
  ["observer", null],
  ["declined", null],
  ["expired", null],
] as const) {
  test(`shows the whole request line for ${role} on a phone`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 740 });
    await openTask(page, role);
    const bar = page.getByTestId("task-move-request-bar");
    await expect(bar).toBeInViewport({ ratio: 1 });
    await expect(bar).toContainText(
      role === "expired" || role === "declined"
        ? /stays with Acme Platform/
        : /until \d+ \w+ to accept/,
    );
    const text = bar.locator("p");
    expect(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
      0,
    );
    if (action)
      await expect(bar.getByRole("button", { name: action })).toBeInViewport({
        ratio: 1,
      });
    else await expect(bar.getByRole("button")).toHaveCount(0);
  });
}

test("a request that ended while open says so cleanly", async ({ page }) => {
  const dialog = await open(page, "request-ended");
  await expect(dialog.getByTestId("task-move-request-closed")).toHaveText(
    "This request is no longer open.",
  );
});

test("an ending focuses its title, keeps setup open, and returns focus to the task", async ({
  page,
}) => {
  const dialog = await open(page, "end-full");
  await expect(
    dialog.getByRole("heading", { name: /has moved/ }),
  ).toBeFocused();
  await dialog.getByRole("button", { name: "Choose: Bot folders" }).click();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("sample-composer")).toBeFocused();
});

test("a long ending keeps its footer reachable in a 20px low window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 320 });
  const dialog = await open(page, "end-large");
  await page.addStyleTag({ content: "html {font-size:20px !important}" });
  await settledLayer(page, dialog);
  const footer = dialog.locator('[data-slot="dialog-footer"]');
  await expect(dialog.getByRole("button", { name: "Done" })).toBeInViewport({
    ratio: 1,
  });
  const scroll = dialog.locator('[data-testid="task-move-end"]');
  await expect(scroll).toHaveAttribute("tabindex", "0");
  await scroll.press("End");
  await expect
    .poll(() => scroll.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await expect(footer).toBeInViewport({ ratio: 1 });
});

test("team-source omits raw emails and sub-agents discloses private visibility", async ({
  page,
}) => {
  const teamDialog = await open(page, "team-source");
  await expect(teamDialog).toContainText("Dana Whitfield");
  await expect(teamDialog).not.toContainText("priya@contoso.com");

  const subDialog = await open(page, "sub-agents");
  await expect(
    subDialog.locator('[data-slot="move-warning-scroll"]'),
  ).toContainText("1 private chat of Checkout Architect");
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
  "review-small",
  "review-rich",
  "review-private",
  "review-left",
  "review-setup",
  "review-shared",
  "review-teams",
  "review-return",
  "review-return-off",
  "review-outdated",
  "review-outdated-confirmed",
  "review-connector",
  "review-connector-ready",
  "review-host-conflict",
  "review-request",
  "choices",
  "size",
  "blocker",
  "checking",
  "person-local",
  "blocked-request",
  "person",
  "person-off",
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
  "end-simple",
  "end-full",
  "end-saved",
  "end-large",
  "end-back",
  "end-waiting",
  "end-failed",
  "end-unknown",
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

async function expectMoveEnd(
  content: import("@playwright/test").Locator,
  state: string,
) {
  if (state === "end-failed" || state === "end-unknown") {
    await expect(
      content.getByRole("heading", { name: "The move didn’t finish" }),
    ).toBeVisible();
    await expect(content).toContainText("Everything is back as it was");
    await expect(
      content.getByRole("button", { name: "Try again" }),
    ).toBeVisible();
    await expect(
      content.locator('[data-slot="dialog-footer"]').getByRole("button", {
        name: "Close",
      }),
    ).toBeVisible();
    if (state === "end-unknown") {
      await expect(content).toContainText("We don’t know why");
      await expect(content).not.toContainText("Home Linux went offline");
    } else {
      await expect(content).toContainText("Home Linux went offline");
    }
  } else {
    await expect(
      content.getByRole("heading", { name: /has moved/ }),
    ).toBeVisible();
    await expect(content).toContainText("Set up next");
    if (state === "end-full") {
      await expect(content).toContainText("Model");
      await expect(content).toContainText("Asks on its next message");
    }
    if (state === "end-saved")
      await expect(content).toContainText(/saved copies/i);
    if (state === "end-large") await expect(content).toContainText("24 bots");
    if (state === "end-back") await expect(content).toContainText("Personal");
    if (state === "end-waiting") {
      await expect(content).toContainText("arrive when Home Linux is on");
      await expect(content).toContainText(
        "You can read the bots’ chats until they arrive.",
      );
    }
  }
  if (state !== "end-failed" && state !== "end-unknown")
    await expect(content.getByRole("button", { name: "Done" })).toBeVisible();
}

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
    if (state.startsWith("end-")) return expectMoveEnd(content, state);
    await expect(header).toContainText(
      state === "blocker" ||
        state === "person-local" ||
        state === "blocked-request"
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
    if (state.startsWith("review-")) {
      await expect(
        content.getByRole("table", { name: "What changes" }),
      ).toBeVisible();
    }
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
      if (state === "checking" || state.startsWith("review-")) {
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

    if (state === "review-setup")
      await expect(
        content.getByRole("button", { name: /To set up/ }),
      ).toHaveAttribute("aria-expanded", "true");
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
  const dialog = await open(page, "review-rich");
  const body = dialog.getByTestId("task-move-overview");
  const cue = body.locator("..").locator(":scope > svg");
  await expect(body).toHaveAttribute("tabindex", "0");
  await expect(cue).toBeVisible();
  const edge = dialog.locator('[data-slot="task-move-strip"]');
  const normalBorder = await dialog
    .locator('[data-slot="dialog-footer"]')
    .evaluate((el) => getComputedStyle(el).borderTopColor);
  const muted = await edge.evaluate((el) => getComputedStyle(el).color);
  expect(muted).not.toBe(normalBorder);
  await expect(edge).toHaveCSS("border-top-color", muted);
  await body.press("End");
  await expect(cue).toBeHidden();
  await expect(edge).toHaveCSS("border-top-color", normalBorder);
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

for (const [width, height, size] of [
  [320, 256, 20],
  [390, 350, 26],
] as const) {
  test(`a compact access warning leaves the picker usable at ${width} by ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    for (const state of ["person-off", "person"]) {
      const dialog = await open(page, state);
      await page.addStyleTag({
        content: `html {font-size:${size}px !important}`,
      });
      await settledLayer(page, dialog);
      const flow = dialog.locator('[data-slot="move-flow"]');
      expect(
        await flow.evaluate((el) => el.clientHeight),
      ).toBeGreaterThanOrEqual(size);
      const note = dialog.getByText(
        "If they accept, everyone else loses access.",
      );
      await expect(note).toBeInViewport({ ratio: 1 });
      const control =
        state === "person-off"
          ? dialog.getByRole("button", { name: "Check again" })
          : dialog.getByRole("radio").last();
      await control.focus();
      await expect(control).toBeInViewport({ ratio: 1 });
      await expect(note).toBeInViewport({ ratio: 1 });
      if (state === "person-off") {
        const access = await note.boundingBox();
        const retry = await control.boundingBox();
        if (!access || !retry) throw new Error("Missing compact warnings");
        expect(access.y + access.height).toBeLessThanOrEqual(retry.y);
      }
      await expect(
        dialog.getByRole("button", { name: "Send request" }),
      ).toBeInViewport({ ratio: 1 });
    }
  });
}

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

test("keeps the Computer selector and setup disclosure fitted at large text size", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const dialog = await open(page, "layout-crumb");
  const computer = dialog.getByRole("combobox", { name: "Computer" });
  await expect(computer).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(
    0,
  );
  const after = dialog
    .getByRole("columnheader", { name: /After Meridian/ })
    .locator("span.truncate");
  await expect(after).toHaveCSS("text-overflow", "ellipsis");
  expect(await after.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
    true,
  );
  const overview = await open(page, "layout-overview");
  const overviewButtons = overview
    .locator('[data-slot="dialog-footer"]')
    .getByRole("button");
  await expect(overviewButtons).toHaveCount(2);
  const widths = await overviewButtons.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().width),
  );
  expect(Math.abs((widths[0] ?? 0) - (widths[1] ?? 0))).toBeLessThanOrEqual(1);
  await expect(overviewButtons.first()).toHaveText("Back");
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

test("opens the setup disclosure by keyboard and preserves its focus after resize", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 560 });
  const dialog = await open(page, "review-rich");
  const body = dialog.getByTestId("task-move-overview");
  const control = dialog.getByRole("button", { name: /To set up/ });
  await control.focus();
  await expect(control).toBeInViewport();
  await control.press("Enter");
  await expect(control).toHaveAttribute("aria-expanded", "true");
  await page.setViewportSize({ width: 390, height: 520 });
  await nextFrames(page, 3);
  await expect(control).toBeFocused();
  await expect(control).toBeInViewport({ ratio: 1 });
  expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

for (const viewport of [
  { width: 390, height: 350, inset: 28 },
  { width: 767, height: 320, inset: 0 },
  { width: 768, height: 320, inset: 0 },
  { width: 844, height: 310, inset: 0 },
  { width: 390, height: 420, inset: 0 },
]) {
  test(`keyboard warning reaches the saved-copy checkbox at ${viewport.width} × ${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    const dialog = await open(page, "review-outdated");
    await page.addStyleTag({
      content: `html {font-size:20px !important; --spacing-safe-bottom:${viewport.inset}px !important}`,
    });
    const checkbox = dialog.getByRole("checkbox", {
      name: /Move .* as saved on/,
    });
    const label = dialog
      .locator("label")
      .filter({ hasText: /newer messages are lost for good/ });
    await settledLayer(page, dialog);
    await expect(dialog.getByRole("heading")).toBeFocused();
    for (
      let i = 0;
      i < 12 &&
      !(await checkbox.evaluate((el) => el === document.activeElement));
      i += 1
    )
      await page.keyboard.press("Tab");
    await expect(checkbox).toBeFocused();
    await expect(checkbox).toBeInViewport({ ratio: 1 });
    await expect(label).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Space");
    await expect(checkbox).toBeChecked();
    await expect(dialog.getByTestId("task-move-start")).toBeEnabled();
    await expect(checkbox).toBeInViewport({ ratio: 1 });
    await expect(label).toBeInViewport({ ratio: 1 });
  });
}

for (const control of ["checkbox", "Check again"]) {
  test(`keyboard warning preserves ${control} focus through inset and height switches`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 390 });
    const dialog = await open(page, "review-outdated");
    await page.addStyleTag({ content: "html {font-size:20px !important}" });
    await settledLayer(page, dialog);
    const checkbox = dialog.getByRole("checkbox", {
      name: /Move .* as saved on/,
    });
    const label = dialog
      .locator("label")
      .filter({ hasText: /newer messages are lost for good/ });
    const current =
      control === "checkbox"
        ? checkbox
        : dialog.getByRole("button", { name: "Check again" });
    const next =
      control === "checkbox"
        ? dialog.getByRole("button", { name: "Cancel" })
        : checkbox;
    await current.focus();
    if (control === "checkbox") await page.keyboard.press("Space");
    for (const [height, inset] of [
      [390, 28],
      [390, 0],
      [350, 0],
      [390, 0],
    ] as const) {
      await page.setViewportSize({ width: 390, height });
      await page.evaluate(
        (value) =>
          document.documentElement.style.setProperty(
            "--spacing-safe-bottom",
            value + "px",
          ),
        inset,
      );
      await expect(dialog.locator('[data-slot="dialog-footer"]')).toHaveCSS(
        "padding-bottom",
        `${inset}px`,
      );
      await nextFrames(page, 2);
      await expect(current).toBeFocused();
      await expect(current).toBeInViewport({ ratio: 1 });
      if (control === "checkbox") {
        await expect(label).toBeInViewport({ ratio: 1 });
        await expect(checkbox).toBeChecked();
      }
      await page.keyboard.press("Tab");
      await expect(next).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(current).toBeFocused();
    }
  });
}

test("Shift+Tab from the result title reaches its last button and Escape closes it", async ({
  page,
}) => {
  const dialog = await open(page, "end-full");
  await page.evaluate(() => {
    const other = document.createElement("button");
    other.textContent = "Other task";
    document.body.prepend(other);
  });
  await settledLayer(page, dialog);
  await page.keyboard.press("Shift+Tab");
  await expect(
    dialog.getByRole("button", { name: "Close", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Other task" }).click();
});
