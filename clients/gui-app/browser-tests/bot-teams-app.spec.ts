import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture } from "./support/fixtures.ts";

// A bot's Teams row in Edit bot, in the states with the longest lines and the
// most buttons, in the dialog and in the phone's sheet: nothing is drawn past
// the row's edge, and its way out or its "⋯" stands in line with the other
// rows' "⋯". On a phone the buttons with words stand under the line. The list
// of teams opens inside the dialog and keeps the focus, and over the sheet on
// a phone.

const PHONE = { width: 390, height: 844 };

const STATES: ReadonlyArray<{
  readonly name: string;
  readonly line: string;
  readonly button: string;
  readonly last: string;
  /** Beside its buttons in the dialog, not on a phone. */
  readonly oneLine: boolean;
}> = [
  {
    name: "admin",
    line: "Waiting for a Global admin",
    button: "Ask for less access",
    last: "Cancel",
    oneLine: true,
  },
  {
    name: "cannot-add",
    line: "Sam Lee can't add apps to Teams.",
    button: "Copy request",
    last: "Dismiss",
    oneLine: false,
  },
  {
    name: "removed",
    line: "Removed in Teams · comes back with no teams",
    button: "Add again",
    last: "Dismiss",
    oneLine: false,
  },
  {
    name: "each-approved",
    line: "Approved · Teams can take hours to show it",
    button: "Add to a team",
    last: "More for Teams",
    oneLine: false,
  },
];

async function open(page: Page, state: string): Promise<void> {
  await page.goto(`${fixture("bot-teams-app")}?theme=dark&state=${state}`);
}

function linesOf(text: Locator): Promise<number> {
  return text.evaluate((node) => {
    const tops = new Set<number>();
    // The boxes around the words start above them, so only words count.
    const words = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (words.nextNode() !== null) {
      const range = document.createRange();
      range.selectNodeContents(words.currentNode);
      for (const { top } of range.getClientRects()) tops.add(top);
    }
    return tops.size;
  });
}

for (const { name, line, button, last, oneLine } of STATES)
  for (const phone of [false, true])
    test(`${name} fits ${phone ? "a phone" : "the dialog"}`, async ({
      page,
    }) => {
      if (phone) await page.setViewportSize(PHONE);
      await open(page, name);
      const channels = page.getByRole("region", { name: "Channels" });
      const status = channels.getByText(line, { exact: true });
      await expect(status).toBeVisible();
      // The dialog grows as it opens.
      await page.waitForFunction("document.getAnimations().length === 0");
      const list = await boxOf(channels);
      const text = await boxOf(status);
      const word = await boxOf(channels.getByRole("button", { name: button }));
      const end = await boxOf(
        channels.getByRole("button", { name: last, exact: true }),
      );
      const other = await boxOf(
        channels.getByRole("button", { name: "More for GitHub" }),
      );
      expect(word.x + word.width).toBeLessThanOrEqual(list.x + list.width);
      expect(end.x + end.width).toBeCloseTo(other.x + other.width, 0);
      if (phone) expect(word.y).toBeGreaterThanOrEqual(text.y + text.height);
      else {
        expect(word.y).toBeLessThan(text.y + text.height);
        if (oneLine) expect(await linesOf(status)).toBe(1);
      }
    });

test("the list of teams opens inside the dialog and takes the focus", async ({
  page,
}) => {
  await open(page, "on");
  await page.getByRole("button", { name: "More for Teams" }).click();
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitem", { name: "Change teams" }).click();
  // A pointer that crosses the closing menu makes the menu take the focus.
  await page.mouse.move(0, 0);
  await expect(menu).toBeHidden();
  const list = page.getByRole("dialog", { name: "Teams with @Reviewer" });
  await expect(list).toBeVisible();
  await expect(page.locator("[data-channel-submenu]:focus-within")).toHaveCount(
    1,
  );
  const editor = await boxOf(
    page.getByRole("dialog", { name: "Reviewer", exact: true }),
  );
  const box = await boxOf(list);
  expect(box.x).toBeGreaterThanOrEqual(editor.x);
  expect(box.x + box.width).toBeLessThanOrEqual(editor.x + editor.width);
});

test("a list of teams that is due as the dialog opens stays open", async ({
  page,
}) => {
  await open(page, "pick");
  const editor = page.getByRole("dialog", { name: "Reviewer", exact: true });
  await expect(editor.locator(":focus")).toHaveCount(1);
  await expect(
    page.getByRole("dialog", { name: "Add @Reviewer to" }),
  ).toBeVisible();
});

test("the list of teams covers the phone's sheet", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, "pick");
  const list = page.getByRole("dialog", { name: "Add @Reviewer to" });
  const add = list.getByRole("button", { name: "Add", exact: true });
  await expect(add).toBeDisabled();
  await list.getByRole("checkbox", { name: "Engineering" }).click();
  await expect(add).toBeEnabled();
  const box = await boxOf(add);
  expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
});

for (const phone of [false, true])
  test(`Listening in Teams opens ${phone ? "over the phone's sheet" : "inside the dialog"}`, async ({
    page,
  }) => {
    await page.setViewportSize(phone ? PHONE : { width: 600, height: 450 });
    await open(page, "on");
    await page.getByRole("button", { name: "Teams settings" }).click();
    const panel = page.getByRole("dialog", { name: "Listening in Teams" });
    await expect(panel).toBeVisible();
    await expect(
      panel.getByRole("combobox", { name: "Who can message" }),
    ).toBeVisible();
    await expect(panel.getByText("Everywhere")).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "2 teams, 6 channels" }),
    ).toBeVisible();
    const overflow = await panel.evaluate((root) =>
      Math.max(
        ...[root, ...root.querySelectorAll("*")]
          .filter((node) =>
            ["auto", "scroll"].includes(getComputedStyle(node).overflowX),
          )
          .map((node) => node.scrollWidth - node.clientWidth),
        0,
      ),
    );
    expect(overflow).toBe(0);
    if (!phone) {
      const editor = await boxOf(
        page.getByRole("dialog", { name: "Reviewer", exact: true }),
      );
      const box = await boxOf(panel);
      expect(box.x).toBeGreaterThanOrEqual(editor.x);
      expect(box.x + box.width).toBeLessThanOrEqual(editor.x + editor.width);
      await page.getByRole("button", { name: "More for Teams" }).click();
      await page.getByRole("menuitem", { name: "Change teams" }).click();
      await expect(panel).toBeHidden();
      await expect(
        page.getByRole("dialog", { name: "Teams with @Reviewer" }),
      ).toBeVisible();
    }
  });

test("the count opens the channels under their teams", async ({ page }) => {
  await open(page, "listening");
  const panel = page.getByRole("dialog", { name: "Listening in Teams" });
  await panel.getByRole("button", { name: "2 teams, 6 channels" }).click();

  await expect(panel.getByRole("heading", { level: 3 })).toHaveText([
    "Engineering",
    "Marketing",
  ]);
});

test("a long team name is cut before its channels' names", async ({ page }) => {
  await open(page, "listening-long-team");
  const panel = page.getByRole("dialog", { name: "Listening in Teams" });
  const channels = ["Alerts", "Releases"].map((name) =>
    panel.getByText(name, { exact: true }),
  );
  for (const channel of channels) await expect(channel).toBeVisible();
  await page.waitForFunction(() => document.getAnimations().length === 0);

  const cut = (node: Element) => node.scrollWidth > node.clientWidth;
  const right = await panel.evaluate(
    (node) => node.getBoundingClientRect().right,
  );
  for (const channel of channels) {
    expect(await channel.evaluate(cut)).toBe(false);
    // The team's name is the span before the separator's.
    const team = channel.locator("xpath=preceding-sibling::span[2]");
    expect(await team.evaluate(cut)).toBe(true);
  }
  const furthest = await panel.evaluate((root) =>
    Math.max(
      ...[...root.querySelectorAll("*")].map(
        (node) => node.getBoundingClientRect().right,
      ),
    ),
  );
  expect(furthest).toBeLessThanOrEqual(right);
});

for (const { name, detail, cut } of [
  {
    name: "listening-set",
    detail: "· everything in Engineering › Alerts",
    cut: false,
  },
  { name: "soon", detail: "· Teams can take hours to show it", cut: false },
  { name: "long-line", detail: "· everything in Customer support", cut: true },
])
  for (const width of [1440, PHONE.width])
    test(`${name} keeps its line to one at ${String(width)} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.clock.install();
      await open(page, name);
      if (name === "listening-set" && width === PHONE.width)
        await page
          .getByRole("dialog", { name: "Listening in Teams" })
          .getByRole("button", { name: "Close" })
          .click();
      const status = page.locator("[data-service=teams]").getByRole("status");
      await expect(status).toContainText(detail);
      await page.waitForFunction("document.getAnimations().length === 0");

      expect(await linesOf(status)).toBe(1);
      const ends = await status
        .getByText(detail)
        .last()
        .evaluate((node) => node.scrollWidth > node.clientWidth);
      // A phone has no room for the shorter ones either.
      if (width === 1440) expect(ends).toBe(cut);
      // The row's button lies over the line, so the pointer is moved there.
      const box = await status.boundingBox();
      if (box === null) throw new Error("the status line is not drawn");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      if (cut) {
        await expect(page.getByRole("tooltip")).toContainText(detail);
        return;
      }
      if (width !== 1440) return;
      // Past the delay a label would have taken to open.
      await page.clock.runFor(1_000);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    });

test("listening-set shows the channel on the Teams row and in the panel", async ({
  page,
}) => {
  await open(page, "listening-set");
  await expect(
    page
      .getByRole("region", { name: "Channels" })
      .getByText("@Reviewer · everything in Engineering › Alerts", {
        exact: true,
      }),
  ).toBeVisible();
  const panel = page.getByRole("dialog", { name: "Listening in Teams" });
  await expect(panel).toBeVisible();
  await expect(panel.getByText("Engineering › Alerts")).toBeVisible();
  await expect(panel.getByText("Set by Priya Shah")).toBeVisible();
});

test("mentions-only row still opens Listening in Teams and marks Change teams", async ({
  page,
}) => {
  await open(page, "mentions-only");
  await expect(
    page
      .getByRole("region", { name: "Channels" })
      .getByText("@Reviewer · mentions only", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Teams settings" }).click();
  const panel = page.getByRole("dialog", { name: "Listening in Teams" });
  await expect(panel).toBeVisible();
  await expect(
    panel.getByRole("combobox", { name: "Who can message" }),
  ).toBeVisible();

  await open(page, "change-teams-mentions-only");
  await expect(
    page
      .getByRole("region", { name: "Channels" })
      .getByText("@Reviewer · mentions only in Marketing", { exact: true }),
  ).toBeVisible();
  const teamsPanel = page.getByRole("dialog", { name: "Teams with @Reviewer" });
  await expect(
    teamsPanel
      .locator("li", { hasText: "Marketing" })
      .getByText("Mentions only"),
  ).toBeVisible();
  await expect(
    teamsPanel
      .locator("li", { hasText: "Engineering" })
      .getByText("Mentions only"),
  ).toHaveCount(0);
});
