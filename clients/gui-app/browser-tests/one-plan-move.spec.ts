import { expect, test } from "@playwright/test";
import { boxOf, fixture, waitForFiniteAnimations } from "./support/fixtures.ts";

test("a long team comparison table scrolls between fixed controls within the safe viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(fixture("one-plan-move"));
  const dialog = page.getByRole("dialog", { name: "Move Studio to Acme" });
  const body = dialog.getByTestId("one-plan-move-review-body");
  const title = dialog.getByRole("heading", {
    name: "Move Studio to Acme",
  });
  const confirm = dialog.getByRole("button", { name: "Move to Acme" });
  const table = body.getByRole("table");
  const last = table.getByRole("rowheader", { name: "Tool 24", exact: true });
  await expect(table.getByRole("columnheader")).toHaveText([
    "Setting",
    "Now",
    "After the move",
  ]);
  await expect(table.getByRole("rowheader")).toHaveText(
    Array.from(
      { length: 24 },
      (_, index) => `Tool ${String(index + 1).padStart(2, "0")}`,
    ),
  );
  await expect(confirm).toBeVisible();
  const waitForLayout = async (): Promise<void> => {
    await dialog.evaluate(async (node) => {
      await document.fonts.ready;
      await Promise.all(
        node.getAnimations().map((animation) => animation.finished),
      );
    });
  };
  await waitForLayout();

  const bounds = await boxOf(dialog);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(1280);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(720);
  const top = await boxOf(title);
  const bottom = await boxOf(confirm);
  await expect(last).not.toBeInViewport();
  await body.hover();
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await boxOf(title)).toEqual(top);
  expect(await boxOf(confirm)).toEqual(bottom);
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(confirm).toBeInViewport({ ratio: 1 });

  await page.setViewportSize({ width: 640, height: 480 });
  for (const left of [60, 0]) {
    await page.evaluate((inset) => {
      const { style } = document.documentElement;
      style.setProperty("--safe-area-inset-left", String(inset) + "px");
      style.setProperty("--safe-area-inset-right", String(60 - inset) + "px");
    }, left);
    await waitForLayout();
    const landscape = await boxOf(dialog);
    expect(landscape.x).toBeGreaterThanOrEqual(left);
    expect(landscape.x + landscape.width).toBeLessThanOrEqual(580 + left);
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
  }
});

test("a Personal review keeps provider lines together, below the provider on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${fixture("one-plan-move")}?screen=3`);
  const dialog = page.getByRole("dialog", {
    name: "Move Studio-MacBook-Pro to Personal",
  });
  const shared = dialog.getByTestId("one-plan-move-section-move");
  const stay = dialog.getByTestId("one-plan-move-section-stay");
  await expect(dialog.getByRole("heading", { level: 3 })).toHaveText([
    "Shared with your computers in Personal",
    "Stays the same on this Mac",
  ]);
  await expect(
    shared.getByTestId("move-group-opencode").getByRole("listitem"),
  ).toHaveText("Turned on");
  await expect(
    shared.getByTestId("move-group-cursor").getByRole("listitem"),
  ).toHaveText("Turned on");
  const claude = stay.getByTestId("move-group-claude");
  await expect(claude.locator(":scope > span > svg")).toBeVisible();
  await expect(claude.getByRole("listitem")).toHaveText([
    "Uses the Claude Code installed on this Mac",
    "ANTHROPIC_API_KEY stays cleared",
  ]);
  await expect(
    stay.getByTestId("move-group-codex").getByRole("listitem"),
  ).toHaveText([
    "Uses the Codex installed on this Mac",
    "Connectors: node_repl, computer-use (off)",
  ]);
  await expect(
    stay.getByTestId("move-group-opencode").getByRole("listitem"),
  ).toHaveText("Connected to OpenAI");
  await waitForFiniteAnimations(page);
  const name = claude.getByText("Claude Code", { exact: true });
  const details = claude.getByRole("list");
  expect((await boxOf(details)).x).toBeGreaterThan((await boxOf(name)).x);
  await page.setViewportSize({ width: 390, height: 844 });
  await waitForFiniteAnimations(page);
  const phoneName = await boxOf(name);
  const phoneDetails = await boxOf(details);
  expect(phoneDetails.x).toBe(phoneName.x);
  expect(phoneDetails.y).toBeGreaterThanOrEqual(phoneName.y + phoneName.height);
  const bounds = await boxOf(dialog);
  expect(bounds.y + bounds.height).toBe(844);
  await expect(
    dialog.getByRole("button", { name: "Move to Personal" }),
  ).toBeInViewport({ ratio: 1 });
});

test("each provider expands and folds its own connectors", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${fixture("one-plan-move")}?connectors=1`);
  const dialog = page.getByRole("dialog");
  const stay = dialog.getByTestId("one-plan-move-section-stay");
  const names = [
    "animate",
    "animation-vocabulary",
    "apple-design",
    "better-accessibility",
    "better-colors",
    "better-interface",
    "better-layout",
    "better-typography",
    "better-ui",
    "better-writing",
    "break",
    "break-ui",
    "design-engineering",
    "explain-interface",
    "find-animation-opportunities",
    "improve-animations",
    "incident-review",
    "interface-review",
    "mobile-native",
    "pick-ui-library",
    "prototype",
    "query-planner",
    "release-notes",
    "rex",
    "review-animations",
    "sentry-cli",
    "test-audit",
    "thermo-nuclear-code-quality-review",
    "variant",
    "write-changelog",
  ].sort();
  const providers = [
    ["claude", "Claude Code"],
    ["codex", "Codex"],
    ["copilot", "Copilot"],
    ["cursor", "Cursor"],
    ["opencode", "OpenCode"],
  ] as const;
  for (const [provider, label] of providers) {
    const group = stay.getByTestId(`move-group-${provider}`);
    await expect(group.locator(":scope > span:not([aria-hidden])")).toHaveText(
      label,
    );
    await expect(group.getByText(/and 25 more$/u)).toBeVisible();
    const listName = `${label} · Connectors · Stays the same on this Mac`;
    const show = group.getByRole("button", {
      name: `Show all · ${listName}`,
      exact: true,
    });
    const last = group.getByText("write-changelog", { exact: true });
    await expect(last).toHaveCount(0);
    await expect(show).toBeVisible();
    const folded = await boxOf(stay);
    await show.focus();
    await page.keyboard.press("Enter");
    const list = group.getByRole("list", { name: listName, exact: true });
    await expect(list).toBeFocused();
    await expect(list.getByRole("listitem")).toHaveText(names);
    await expect(
      stay.getByRole("list", { name: /· Connectors ·/u }),
    ).toHaveCount(1);
    await expect(stay.getByRole("button", { expanded: false })).toHaveCount(
      providers.length - 1,
    );
    const less = group.getByRole("button", {
      name: `Show less · ${listName}`,
      exact: true,
      expanded: true,
    });
    await expect(less).toHaveAttribute(
      "aria-controls",
      await list.evaluate((node) => node.id),
    );
    expect((await boxOf(stay)).height - folded.height).toBeLessThan(270);
    await page.keyboard.press("End");
    await expect(last).toBeInViewport({ ratio: 1 });
    expect(await list.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press("Tab");
    await expect(less).toBeFocused();
    await expect(
      dialog.getByRole("button", { name: "Move to Personal" }),
    ).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Enter");
    await expect(show).toBeFocused();
    await expect(last).toHaveCount(0);
  }
});

test("phone move keeps its footer above the bottom inset with square lower corners", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${fixture("one-plan-move")}?screen=18`);
  await page.evaluate(() => {
    document.documentElement.style.setProperty(
      "--safe-area-inset-bottom",
      "44px",
    );
  });
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "Move to Personal" });
  await expect(confirm).toBeVisible();
  await waitForFiniteAnimations(page);
  const footer = dialog.locator('[data-slot="dialog-footer"]');
  await expect(footer).toHaveCSS("border-bottom-left-radius", "0px");
  await expect(footer).toHaveCSS("border-bottom-right-radius", "0px");
  // A square footer must also paint through the sheet's rounded clip.
  expect(
    await footer.evaluate((el) =>
      [1, window.innerWidth - 1].map((x) =>
        el.contains(document.elementFromPoint(x, window.innerHeight - 1)),
      ),
    ),
  ).toEqual([true, true]);
  const bounds = await boxOf(confirm);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(800);
});

test("choice variables are named radio groups and respond to keyboard input", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${fixture("one-plan-move")}?screen=4`);
  const dialog = page.getByRole("dialog", {
    name: "Move Work-MacBook to Personal",
  });
  const ghHost = dialog.getByRole("radiogroup", { name: "GH_HOST" });
  const nodeOptions = dialog.getByRole("radiogroup", { name: "NODE_OPTIONS" });
  await expect(
    dialog
      .getByTestId("move-group-shared:variable")
      .locator(":scope > span > svg"),
  ).toBeVisible();
  await expect(nodeOptions).toBeVisible();
  await expect(ghHost).toBeVisible();
  const personal = ghHost.getByRole("radio", { name: /Use Personal's/u });
  const keep = ghHost.getByRole("radio", { name: /Keep this Mac's/u });
  await personal.focus();
  await expect(personal).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(keep).toBeChecked();
  await page.keyboard.press("Tab");
  const next = nodeOptions.getByRole("radio", { name: /Use Personal's/u });
  await expect(next).toBeFocused();
  await expect(next).toBeChecked();
  await page.keyboard.press("ArrowDown");
  await expect(
    nodeOptions.getByRole("radio", { name: /Keep this Mac's/u }),
  ).toBeChecked();
  await expect(keep).toBeChecked();
  const label = "Variables · Shared with your computers in Personal";
  const variables = dialog.getByTestId("move-group-shared:variable");
  await expect(
    variables.getByText("AWS_REGION, BROWSER, DEBUG and 9 more", {
      exact: true,
    }),
  ).toBeVisible();
  await variables
    .getByRole("button", { name: `Show all · ${label}`, exact: true })
    .click();
  await expect(
    variables.getByRole("list", { name: label }).getByRole("listitem"),
  ).toHaveText([
    "AWS_REGION",
    "BROWSER",
    "DEBUG",
    "EDITOR",
    "GIT_EDITOR",
    "LANG",
    "LC_ALL",
    "PAGER",
    "PS1",
    "TERM",
    "TZ",
    "VISUAL",
  ]);
});

test("move footer note keeps a consistent computed size and remains the dialog description", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const fontSizes: string[] = [];
  for (const screen of [3, 15, 16]) {
    await page.goto(`${fixture("one-plan-move")}?screen=${screen}`);
    const dialog = page.getByRole("dialog");
    const note = dialog.getByTestId("one-plan-move-footer-note");
    await expect(note).toBeVisible();
    fontSizes.push(
      await note.evaluate((node) => getComputedStyle(node).fontSize),
    );
    if (screen === 16) {
      await expect(dialog).toHaveAccessibleDescription(
        "You can move it back later.",
      );
    }
  }
  expect(new Set(fontSizes).size).toBe(1);
});

test("leaving a team lists the installed and custom CLIs the computer stops using", async ({
  page,
}) => {
  await page.goto(`${fixture("one-plan-move")}?screen=team-to-local`);
  const removed = page.getByTestId("one-plan-move-section-depart");
  await expect(
    removed.getByText("Removed from this computer", { exact: true }),
  ).toBeVisible();
  for (const cli of [
    "the Claude Code installed on this computer",
    "the Codex installed on this computer",
    "/usr/bin/true",
  ]) {
    await expect(
      removed.getByText(`No longer uses ${cli}`, { exact: true }),
    ).toBeVisible();
  }
});

const longName = "W".repeat(32);
for (const [route, title] of [
  ["connect", `Connect ${longName}`],
  ["picker", `Move ${longName} to…`],
] as const) {
  test(`${route} keeps a long computer name inside the dialog on a phone`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(fixture("one-plan-move") + `?${route}=1`);
    const dialog = page.getByRole("dialog");
    const heading = dialog.getByRole("heading", {
      name: title,
    });
    await expect(heading).toBeVisible();
    await waitForFiniteAnimations(page);
    const bounds = await heading.evaluate(async (node) => {
      await document.fonts.ready;
      const text = document.createRange();
      text.selectNodeContents(node);
      const rect = text.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    });
    const frame = await boxOf(dialog);
    expect(bounds.left).toBeGreaterThanOrEqual(frame.x);
    expect(bounds.right).toBeLessThanOrEqual(
      Math.min(320, frame.x + frame.width),
    );
  });
}
