import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// "Listening in Slack" in the bot's settings and as the phone's sheet: it
// never scrolls sideways, and under long names a level and a count stay whole.
// A picture of each is saved with the test's output path.

const BOT_ID = "bot-row-idle";

async function openChannels(page: Page, listening: string): Promise<Locator> {
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&theme=dark&settings-channels=one&settings-mentions=linear&settings-slack-app=connected&settings-listening=${listening}`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page
    .locator(`[data-testid="task-panel-bot-row"][data-chat-id="${BOT_ID}"]`)
    .getByTestId(`epic-sidebar-more-${BOT_ID}`)
    .click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  const settings = page.getByRole("dialog", {
    name: "Release helper settings",
  });
  await settings.getByRole("tab", { name: "Channels" }).click();
  return settings;
}

async function openListening(page: Page, listening: string): Promise<Locator> {
  const settings = await openChannels(page, listening);
  await settings.getByRole("button", { name: "Slack settings" }).click();
  const panel = page.getByRole("dialog", { name: "Listening in Slack" });
  await expect(panel).toBeVisible();
  return panel;
}

/** How far each match's text runs past its own box. */
function cutBy(matches: Locator): Promise<readonly number[]> {
  return matches.evaluateAll((nodes) =>
    nodes.map((node) => node.scrollWidth - node.clientWidth),
  );
}

/** How far the panel, or a scroller in it, can be pushed sideways. */
function sideways(panel: Locator): Promise<number> {
  return panel.evaluate((root) =>
    Math.max(
      ...[root, ...root.querySelectorAll("*")]
        .filter((node) =>
          ["auto", "scroll"].includes(getComputedStyle(node).overflowX),
        )
        .map((node) => node.scrollWidth - node.clientWidth),
      0,
    ),
  );
}

test("GitHub shows both repository names under one long owner", async ({
  page,
}) => {
  await page.goto(
    `${fixture("task-panel-bot-row")}?settings-dialog&settings-mentions=github&settings-title=QA+GitHub+Two`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await page.getByTestId(`epic-sidebar-more-${BOT_ID}`).click();
  await page.getByTestId(`task-panel-bot-edit-${BOT_ID}`).click();
  await page.getByRole("tab", { name: "Channels" }).click();
  await page.getByRole("button", { name: "GitHub settings" }).click();
  const panel = page.getByRole("dialog", { name: "Listening in GitHub" });
  const triggers = panel.getByRole("list", { name: "Triggers" });
  for (const repo of ["web", "api"]) {
    const row = triggers.getByRole("listitem").filter({
      has: page.getByRole("combobox", {
        name: `New issues, a-long-organization-name/${repo}`,
      }),
    });
    const title = row.getByText(`${repo} · New issues`, { exact: true });
    await expect(title).toBeVisible();
    expect(await cutBy(title)).toEqual([0]);
  }
});

for (const form of [
  { width: 1280, height: 800, label: "dialog" },
  { width: 390, height: 844, label: "sheet" },
]) {
  test.describe(`what a bot hears in the ${form.label}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    for (const listening of ["set", "long", "none"]) {
      test(`fits with ${listening} places`, async ({ page }, testInfo) => {
        const panel = await openListening(page, listening);
        const none = listening === "none";
        const last = panel.getByText(
          none ? "In no channels yet" : "5 channels, 12 threads",
        );
        await expect(last).toBeVisible();
        const who = panel.getByRole("combobox", { name: "Who can message" });
        await expect(who).toBeVisible();
        const people = panel.getByRole("region", {
          name: "People you answered about",
        });
        await expect(people).toHaveCount(listening === "long" ? 1 : 0);
        await nextFrames(page, 6);
        await page.screenshot({
          path: testInfo.outputPath(`${form.label}-${listening}.png`),
        });
        expect(await sideways(panel)).toBe(0);
        // Two places leave the way to the full list in sight.
        if (listening !== "long")
          await expect(last).toBeInViewport({ ratio: 1 });

        const levels = panel.getByRole("combobox", { name: /^What it hears/ });
        await expect(levels).toHaveCount(none ? 0 : 2);
        const whole = [
          ...(await cutBy(panel)),
          ...(await cutBy(levels)),
          ...(await cutBy(panel.getByText(/posts in 24 h$/))),
          // A thread's channel is cut before its receiver.
          ...(await cutBy(panel.getByText("A Traycer thread"))),
        ];
        expect(Math.max(...whole)).toBeLessThanOrEqual(0);
      });
    }

    test("is only read by an owner who may not change connectors", async ({
      page,
    }, testInfo) => {
      const panel = await openListening(page, "refused");
      await expect(
        panel.getByRole("list", { name: "What it hears" }),
      ).toBeVisible();
      await expect(panel.getByText("Who can message")).toBeHidden();
      const levels = panel.getByRole("combobox", { name: /^What it hears/ });
      await expect(levels).toHaveText(["Everything", "People’s replies"]);
      for (const level of await levels.all())
        await expect(level).toBeDisabled();
      await nextFrames(page, 6);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-refused.png`),
      });
    });

    if (form.label === "sheet")
      test("leaves a gap above when it is taller than the phone", async ({
        page,
      }) => {
        await page.setViewportSize({ width: form.width, height: 480 });
        const panel = await openListening(page, "long");
        await expect(
          panel.getByRole("list", { name: "What it hears" }),
        ).toBeVisible();
        await expect.poll(async () => (await panel.boundingBox())?.y).toBe(28);
      });

    test("answers a press anywhere across the Slack row", async ({ page }) => {
      const settings = await openChannels(page, "set");
      const slack = settings.getByRole("button", { name: "Slack settings" });
      await expect(slack).toBeVisible();
      const unanswered = await slack.evaluate((control) => {
        const row = control.parentElement;
        if (!row) return null;
        const box = row.getBoundingClientRect();
        const across = Array.from({ length: 19 }, (_, index) =>
          document.elementFromPoint(
            box.left + (box.width * (index + 1)) / 20,
            box.top + box.height / 2,
          ),
        );
        // The row's own button covers whatever is no other control.
        return across.filter((hit) => !hit?.closest("a, button")).length;
      });
      expect(unanswered).toBe(0);
    });

    test("fits with every channel and thread", async ({ page }, testInfo) => {
      const panel = await openListening(page, "long");
      await panel
        .getByRole("button", { name: "5 channels, 12 threads" })
        .click();
      await expect(panel.getByRole("list", { name: "Threads" })).toBeVisible();
      await nextFrames(page, 6);
      await page.screenshot({
        path: testInfo.outputPath(`${form.label}-all.png`),
      });
      expect(Math.max(...(await cutBy(panel)))).toBeLessThanOrEqual(0);
      expect(await sideways(panel)).toBe(0);
    });
  });
}
