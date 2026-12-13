import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { OPEN_HOVER_CARD } from "./support/hover-card.ts";

// The bot's mascot and the chat marks on the communication graph, the PR
// owners, the browser driver actions and the command palette, laid out by real
// Chrome in the dark theme (fixture:
// `src/__tests__/browser/mascot-graph-owners-palette.tsx`): a bot's mascot
// keeps the slot size its surface already had, and a thread's and a worker's
// mark the same: 14px on the graph node and detail header, the PR owner
// overflow rows, the hover card's host header and the desktop driver action;
// 12px on the PR owner label and chips and the plain hover tooltip; 16px in
// the phone's driver action and the palette. Each is centred on its label and
// kept inside the node, chip, row or button that holds it, on a desktop and a
// phone viewport. The palette is its
// own page (`?mode=palette`), since its dialog portals.

const BOT = 'svg[data-slot="bot-mascot"]';
const THREAD = '[data-testid="thread-mark"]';
const WORKER = '[data-testid="worker-mark"]';
const ANY_MARK = `${BOT}, ${THREAD}, ${WORKER}`;

const VIEWPORTS = [
  { name: "desktop 1280", width: 1280, height: 900 },
  { name: "phone 390", width: 390, height: 844 },
] as const;

type Kind = "bot" | "thread" | "worker";
const KINDS: ReadonlyArray<Kind> = ["bot", "thread", "worker"];
const MARK: Readonly<Record<Kind, string>> = {
  bot: BOT,
  thread: THREAD,
  worker: WORKER,
};

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null)
    throw new Error(`no layout box for ${locator.toString()}`);
  return found;
}

/** The mark sits inside `outer`, to half a pixel. */
function expectInside(inner: Box, outer: Box, where: string): void {
  const inside =
    inner.x >= outer.x - 0.5 &&
    inner.y >= outer.y - 0.5 &&
    inner.x + inner.width <= outer.x + outer.width + 0.5 &&
    inner.y + inner.height <= outer.y + outer.height + 0.5;
  expect.soft(inside, `${where} stays inside its container`).toBe(true);
}

/**
 * One mark: the only one in `scope`, `size` square, inside `container`, and
 * centred on `label`'s line - or on the container itself when it is a button
 * with no label.
 */
async function expectMark(args: {
  readonly where: string;
  readonly scope: Locator;
  readonly mark: string;
  readonly size: number;
  readonly label: Locator | null;
  readonly container: Locator;
}): Promise<void> {
  const { where, scope, size } = args;
  await expect(scope.locator(ANY_MARK), where).toHaveCount(1);
  const mark = scope.locator(args.mark);
  await expect(mark, where).toHaveCount(1);

  const markBox = await box(mark);
  expect.soft(markBox.width, `${where} width`).toBeCloseTo(size, 0);
  expect.soft(markBox.height, `${where} height`).toBeCloseTo(size, 0);

  const containerBox = await box(args.container);
  const around =
    args.label === null ? containerBox : await box(args.label.first());
  expect
    .soft(
      Math.abs(markBox.y + markBox.height / 2 - (around.y + around.height / 2)),
      `${where} centred vertically`,
    )
    .toBeLessThanOrEqual(1.5);
  expectInside(markBox, containerBox, where);
}

function surface(page: Page, name: string): Locator {
  return page.locator(`[data-surface="${name}"]`);
}

function item(page: Page, name: string, which: string): Locator {
  return surface(page, name).locator(`[data-item="${which}"]`);
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("mascot-graph-owners-palette"));
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("[data-surface]")).toHaveCount(5);
  await nextFrames(page, 3);
}

async function expectGraph(page: Page): Promise<void> {
  for (const kind of KINDS) {
    const node = item(page, "n28-graph-node", kind);
    await expectMark({
      where: `n28 node ${kind}`,
      scope: node,
      mark: MARK[kind],
      size: 14,
      label: node.locator("span.truncate"),
      container: node.locator('button[data-testid^="comm-graph-node-"]'),
    });

    const header = item(page, "n29-graph-detail", kind).locator("header");
    await expectMark({
      where: `n29 header ${kind}`,
      scope: header,
      mark: MARK[kind],
      size: 14,
      label: header.locator("span.min-w-0.truncate"),
      container: header,
    });
  }
  await expect(
    item(page, "n28-graph-node", "stub").locator(ANY_MARK),
  ).toHaveCount(0);
}

async function expectPrOwners(page: Page): Promise<void> {
  for (const kind of KINDS) {
    const label = item(page, "n26-pr-owners", `label-${kind}`);
    await expectMark({
      where: `n26 label ${kind}`,
      scope: label,
      mark: MARK[kind],
      size: 12,
      label: label.locator("span.truncate"),
      container: label.locator("span").first(),
    });
  }

  const chips = item(page, "n26-pr-owners", "chips").locator(
    '[data-testid="pr-owner-badge"]',
  );
  await expect(chips).toHaveCount(3);
  for (const [index, kind] of KINDS.entries()) {
    const chip = chips.nth(index);
    await expectMark({
      where: `n26 chip ${kind}`,
      scope: chip,
      mark: MARK[kind],
      size: 12,
      label: chip.locator("span.truncate"),
      container: chip,
    });
  }

  const unopenable = item(page, "n26-pr-owners", "unopenable").locator(
    '[data-testid="pr-owner-unopenable"]',
  );
  await expectMark({
    where: "n26 unopenable chip",
    scope: unopenable,
    mark: BOT,
    size: 12,
    label: unopenable.locator("span.truncate"),
    container: unopenable,
  });

  const overflow = item(page, "n26-pr-owners", "overflow");
  await expect(overflow.locator('[data-testid="pr-owner-badge"]')).toHaveCount(
    3,
  );
  await overflow.locator('[data-testid="pr-owner-overflow"]').click();
  const list = page.locator('[data-testid="pr-owner-overflow-list"]');
  const rows = list.locator('[data-testid="pr-owner-row"]');
  await expect(rows).toHaveCount(5);
  // The entrance animation sits on the ancestor [data-slot="popover-content"];
  // await its animations before measuring rows inside the list.
  await list.evaluate((el) => {
    const popover = el.closest('[data-slot="popover-content"]') ?? el;
    return Promise.all(
      popover.getAnimations({ subtree: true }).map((a) => a.finished),
    );
  });
  await nextFrames(page, 2);
  const kinds: Kind[] = [];
  for (let index = 0; index < 5; index += 1) {
    const row = rows.nth(index);
    const kind = await rowKind(row);
    kinds.push(kind);
    await expectMark({
      where: `n26 overflow row ${String(index)}`,
      scope: row,
      mark: MARK[kind],
      size: 14,
      label: row.locator("span.truncate"),
      container: row,
    });
  }
  // The bot, its thread and its three workers, in whatever order the tree lists them.
  expect(kinds.toSorted()).toEqual([
    "bot",
    "thread",
    "worker",
    "worker",
    "worker",
  ]);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
}

/** The kind of mark a row wears, whatever order the tree lists its rows in. */
async function rowKind(row: Locator): Promise<Kind> {
  if ((await row.locator(BOT).count()) > 0) return "bot";
  if ((await row.locator(THREAD).count()) > 0) return "thread";
  return "worker";
}

const HOVERS: ReadonlyArray<{
  readonly which: string;
  readonly kind: Kind;
  readonly title: string;
}> = [
  { which: "label-bot", kind: "bot", title: "Release helper" },
  { which: "label-thread", kind: "thread", title: "Changelog thread" },
  { which: "label-worker", kind: "worker", title: "Test fixer" },
  { which: "card-bot", kind: "bot", title: "Release helper" },
  { which: "card-thread", kind: "thread", title: "Changelog thread" },
  { which: "card-worker", kind: "worker", title: "Test fixer" },
];

async function expectHovers(page: Page): Promise<void> {
  for (const hover of HOVERS) {
    const trigger = item(page, "n31-hover", hover.which).getByRole("button");
    await trigger.hover();
    const card = page.locator(OPEN_HOVER_CARD);
    await expect(card, hover.which).toHaveCount(1);
    await card.evaluate((el) =>
      Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
    );
    await expectMark({
      where: `n31 ${hover.which}`,
      scope: card,
      mark: MARK[hover.kind],
      size: hover.which.startsWith("card-") ? 14 : 12,
      label: card.getByText(hover.title, { exact: true }),
      container: card,
    });
    await page.mouse.move(0, 0);
    await expect(card, `${hover.which} closes`).toHaveCount(0);
  }
}

async function expectBrowserDrivers(page: Page): Promise<void> {
  const desktop = item(page, "n27-browser-drivers", "desktop");
  const mobile = item(page, "n27-browser-drivers", "mobile");
  // A driver shows once the same chat has driven the tab past the delay.
  await expect(
    desktop.locator('button[aria-label^="Open driving agent"]'),
  ).toHaveCount(5);
  await expect(
    mobile.locator('button[aria-label^="Open driving agent"]'),
  ).toHaveCount(5);

  const single: ReadonlyArray<readonly [string, Kind]> = [
    ["bot", "bot"],
    ["thread", "thread"],
    ["worker", "worker"],
  ];
  for (const [tab, kind] of single) {
    const desktopButton = desktop.locator(
      `[data-testid="epic-browser-sidebar-row-gp-tab-${tab}"] button[aria-label^="Open driving agent"]`,
    );
    await expectMark({
      where: `n27 desktop ${tab}`,
      scope: desktopButton,
      mark: MARK[kind],
      size: 14,
      label: null,
      container: desktopButton,
    });
    await expect(desktopButton.locator("svg.lucide-bot")).toHaveCount(0);
  }
  const mobileBot = mobile.locator(
    '[data-testid="switcher-browser-driver-gp-tab-bot"]',
  );
  await expectMark({
    where: "n27 mobile bot",
    scope: mobileBot,
    mark: BOT,
    size: 16,
    label: null,
    container: mobileBot,
  });
  await expect(mobileBot.locator("svg.lucide-bot")).toHaveCount(0);
  for (const kind of ["thread", "worker"] as const) {
    const button = mobile.locator(
      `[data-testid="switcher-browser-driver-gp-tab-${kind}"]`,
    );
    await expectMark({
      where: `n27 mobile ${kind}`,
      scope: button,
      mark: MARK[kind],
      size: 16,
      label: null,
      container: button,
    });
  }

  // Several chats drive the tab, or the chat is another host's: the Bot glyph.
  const glyphOnly: ReadonlyArray<Locator> = [
    desktop.locator(
      '[data-testid="epic-browser-sidebar-row-gp-tab-multi"] button[aria-label^="Open driving agent"]',
    ),
    desktop.locator(
      '[data-testid="epic-browser-sidebar-row-gp-tab-stranger"] button[aria-label^="Open driving agent"]',
    ),
    mobile.locator('[data-testid="switcher-browser-driver-gp-tab-multi"]'),
    mobile.locator('[data-testid="switcher-browser-driver-gp-tab-stranger"]'),
  ];
  for (const button of glyphOnly) {
    await expect(button.locator("svg.lucide-bot")).toHaveCount(1);
    await expect(button.locator(ANY_MARK)).toHaveCount(0);
  }
}

for (const viewport of VIEWPORTS) {
  test(`every mark is sized, centred on its label and inside its container at ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await openFixture(page);

    await expectGraph(page);
    await expectBrowserDrivers(page);
    await expectPrOwners(page);
    await expectHovers(page);
    await expectNoPageOverflow(page);

    // The pointer away and every overlay shut, then the whole gallery in
    // view, so the screenshot taken at the end of the test shows every
    // surface.
    await page.mouse.move(0, 0);
    await expect(page.locator(OPEN_HOVER_CARD)).toHaveCount(0);
    const fullHeight = await page.evaluate(
      () => document.documentElement.scrollHeight,
    );
    await page.setViewportSize({
      width: viewport.width,
      height: Math.max(viewport.height, fullHeight),
    });
    await nextFrames(page, 2);
  });
}

test("each bot's mascot leads its label in the command palette's Bots group", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${fixture("mascot-graph-owners-palette")}?mode=palette`);
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByRole("combobox")).toBeVisible();

  const group = page.locator("[cmdk-group]").filter({
    has: page.getByText("Bots", { exact: true }),
  });
  const rows = group.getByRole("option");
  await expect(rows).toHaveCount(2);
  await nextFrames(page, 3);

  for (const name of ["Release helper", "Planning helper"]) {
    const row = group.getByRole("option").filter({ hasText: name });
    const label = row.getByText(name, { exact: true });
    await expect(row.locator(BOT), name).toHaveCount(1);
    const mascot = row.locator(BOT);

    const mascotBox = await box(mascot);
    const labelBox = await box(label);
    expect.soft(mascotBox.width, `${name} width`).toBeCloseTo(16, 0);
    expect.soft(mascotBox.height, `${name} height`).toBeCloseTo(16, 0);
    expect
      .soft(mascotBox.x + mascotBox.width, `${name} before its label`)
      .toBeLessThanOrEqual(labelBox.x + 0.5);
    expect
      .soft(
        Math.abs(
          mascotBox.y +
            mascotBox.height / 2 -
            (labelBox.y + labelBox.height / 2),
        ),
        `${name} centred on its label`,
      )
      .toBeLessThanOrEqual(1.5);
    expectInside(mascotBox, await box(row), name);
  }
  await expectNoPageOverflow(page);
});
