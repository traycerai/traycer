import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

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
  await expect(dialog.getByTestId("task-move-blocker")).toBeVisible();
  await expect(dialog.getByTestId("task-move-start")).toBeDisabled();
});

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
  const dialog = page.getByRole("dialog", { name: "Moving to Acme Platform…" });
  await expect(dialog.getByTestId("task-move-moved-count")).toHaveText(
    "1 of 3 chats ready",
  );
  await expect(dialog.getByTestId("task-move-agent-status")).toHaveText([
    "Ready",
    "Finishing turn",
    "Moving",
  ]);
  await expect(
    dialog.getByRole("button", { name: "Cancel move" }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Hide" })).toBeVisible();
});

test("a hidden move leaves a bar over the read-only task", async ({ page }) => {
  await openTask(page, "hidden");
  await expect(page.getByTestId("task-move-hidden-bar")).toContainText(
    "Moving to Acme Platform · 1 of 3 chats",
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
  await expect(dialog).toContainText(
    "Move “Checkout Flow Redesign” to a person",
  );
  await expect(dialog).toContainText(
    "all team chats in this task move with it",
  );
  await expect(dialog.getByTestId("task-move-member")).toHaveCount(3);
  await expect(dialog).not.toContainText("@");
});

test("merged Take over? recipient screen enables Decline immediately and guards physical host secrets", async ({
  page,
}) => {
  const dialog = await open(page, "accept");
  await expect(dialog).toContainText("Take over “Checkout Flow Redesign”?");
  await expect(dialog).toContainText("All team chats in the task move with it");
  await expect(dialog).toContainText("Acme Platform loses access");
  await expect(dialog.getByTestId("task-move-decline")).toBeEnabled();
  await expect(dialog.getByTestId("task-move-start")).toHaveText(
    "Accept and move",
  );
  await expect(dialog).toContainText(
    "Check STRIPE_SECRET_KEY on Personal MacBook Pro",
  );
  await expect(dialog).not.toContainText("Add variable");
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
  for (let step = 0; step < 5; step += 1) {
    await page.clock.runFor(1_100);
  }
  await expect(page.getByText("Moved to Acme Platform")).toBeVisible();
});
