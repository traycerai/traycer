import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The marks on lists, the dock, reply quotes and dialogs, laid out by real
// Chrome in the dark theme (fixture:
// `src/__tests__/browser/mascot-lists-dock-quotes-dialogs.tsx`): every
// mark keeps the slot its row already had: 14px in the hover card, strip rows,
// search results, active dock, reply bar and quote strip, and in the usage
// table for a thread or worker (a bot's is 16px there); 16px on Home and in the
// Chat usage dialog title; 12px in the queued chip; 14px in the Archive bot
// confirm. Each is centred on the line of its label and kept inside
// the row or chip that holds it, on a desktop and a phone viewport. The Chat
// usage dialog and the Archive bot confirm are checked open, on their own
// pages, so a dialog never covers the gallery.

const BOT = '[data-testid^="bot-mascot-"]';
const THREAD = '[data-testid="thread-mark"]';
const WORKER = '[data-testid="worker-mark"]';
const ANY_MARK = `${BOT}, ${THREAD}, ${WORKER}`;

const VIEWPORTS = [
  { name: "desktop 1280", width: 1280, height: 900 },
  { name: "phone 390", width: 390, height: 844 },
] as const;

const TITLES = {
  bot: "Release helper",
  thread: "Changelog thread",
  worker: "Test fixer",
} as const;
const IDS = { bot: "bot-a", thread: "thread-a", worker: "worker-a" } as const;
const KINDS = ["bot", "thread", "worker"] as const;
type Kind = (typeof KINDS)[number];

const MARKS: Record<Kind, string> = {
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

interface MarkCase {
  readonly where: string;
  readonly mark: string;
  readonly size: number;
  readonly row: (page: Page) => Locator;
  /** The label the mark leads, found from the row. */
  readonly label: (row: Locator) => Locator;
  /** What the mark must stay inside, found from the row. */
  readonly container: (row: Locator) => Locator;
}

function surface(page: Page, name: string): Locator {
  return page.locator(`section[data-surface="${name}"]`);
}

function itemOf(page: Page, name: string, item: string): Locator {
  return surface(page, name).locator(`[data-item="${item}"]`);
}

const selfContainer = (row: Locator): Locator => row;

const CASES: ReadonlyArray<MarkCase> = [
  ...KINDS.map((kind): MarkCase => ({
    where: `n20-hover-card ${kind}`,
    mark: MARKS[kind],
    size: 14,
    row: (page) =>
      surface(page, "n20-hover-card")
        .getByTestId("side-tab-hover-card-agents")
        .locator("li")
        .filter({ hasText: TITLES[kind] }),
    label: (row) => row.locator(".header-tab-title-text"),
    container: selfContainer,
  })),
  ...KINDS.map((kind): MarkCase => ({
    where: `n21-strip-rows ${kind}`,
    mark: MARKS[kind],
    size: 14,
    row: (page) =>
      itemOf(page, "n21-strip-rows", kind).getByTestId(
        `strip-agent-${IDS[kind]}`,
      ),
    label: (row) => row.locator(".header-tab-title-text"),
    container: selfContainer,
  })),
  {
    where: "n21-strip-rows prompt",
    mark: THREAD,
    size: 14,
    row: (page) =>
      itemOf(page, "n21-strip-rows", "prompt").getByTestId(
        "strip-agent-host:approval-thread-a",
      ),
    label: (row) => row.locator(".header-tab-title-text"),
    container: selfContainer,
  },
  ...(["Search", "Hit"] as const).flatMap((prefix) =>
    KINDS.map((kind): MarkCase => ({
      where: `n22-search-results ${prefix} ${kind}`,
      mark: MARKS[kind],
      size: 14,
      row: (page) =>
        surface(page, "n22-search-results")
          .locator("li")
          .filter({ hasText: `${prefix} ${kind}` })
          .last(),
      label: (row) => row.getByText(`${prefix} ${kind}`, { exact: true }),
      container: selfContainer,
    })),
  ),
  ...KINDS.map((kind): MarkCase => ({
    where: `n24-home-focus ${kind}`,
    mark: MARKS[kind],
    size: 16,
    row: (page) =>
      surface(page, "n24-home-focus")
        .locator(
          '[data-testid="home-focus-task-group"][data-epic-id="mascot-lists-epic"] [data-testid="home-focus-task-group-agent"]',
        )
        .filter({ hasText: TITLES[kind] }),
    label: (row) => row.getByTestId("home-focus-row-name"),
    container: selfContainer,
  })),
  ...KINDS.map((kind): MarkCase => ({
    where: `d3-queued-chip ${kind}`,
    mark: MARKS[kind],
    size: 12,
    row: (page) =>
      itemOf(page, "d3-queued-chip", kind).getByTestId(
        "queued-message-sender-badge",
      ),
    label: (row) => row.locator("span.truncate"),
    container: selfContainer,
  })),
  ...KINDS.map((kind): MarkCase => ({
    where: `n32-active-dock ${kind}`,
    mark: MARKS[kind],
    size: 14,
    row: (page) =>
      surface(page, "n32-active-dock").getByRole("button", {
        name: `Open ${TITLES[kind]}`,
      }),
    label: (row) => row.getByText(TITLES[kind], { exact: true }),
    container: selfContainer,
  })),
  {
    where: "b8-reply-bar bot",
    mark: BOT,
    size: 14,
    row: (page) => itemOf(page, "b8-reply-bar", "bot"),
    label: (row) => row.locator("b"),
    container: (row) => row.getByTestId("courier-reply-bar"),
  },
  ...(["block", "sent-text"] as const).map((item): MarkCase => ({
    where: `b9-quote-strip ${item}`,
    mark: BOT,
    size: 14,
    row: (page) => itemOf(page, "b9-quote-strip", item),
    label: (row) => row.locator("b"),
    container: selfContainer,
  })),
  ...KINDS.map((kind): MarkCase => ({
    where: `e1-usage-table ${kind}`,
    mark: MARKS[kind],
    size: kind === "bot" ? 16 : 14,
    row: (page) =>
      surface(page, "e1-usage-table")
        .locator("tr")
        .filter({ hasText: TITLES[kind] }),
    label: (row) => row.getByText(TITLES[kind], { exact: true }),
    container: (row) =>
      row.locator('[data-testid^="usage-chat-breakdown-lead-"]'),
  })),
];

/** Rows that must wear no mark, with what they draw instead where it is checkable. */
interface BareCase {
  readonly where: string;
  readonly row: (page: Page) => Locator;
  readonly instead: ((row: Locator) => Locator) | null;
}

const bareHomeRow =
  (epicId: string, title: string) =>
  (page: Page): Locator =>
    surface(page, "n24-home-focus")
      .locator(
        `[data-testid="home-focus-task-group"][data-epic-id="${epicId}"] [data-testid="home-focus-task-group-agent"]`,
      )
      .filter({ hasText: title });

const BARE: ReadonlyArray<BareCase> = [
  {
    where: "n21-strip-rows sample",
    row: (page) =>
      itemOf(page, "n21-strip-rows", "sample").getByTestId("strip-agent-bot-a"),
    instead: null,
  },
  ...(["Search", "Hit"] as const).map((prefix): BareCase => ({
    where: `n22-search-results ${prefix} closed`,
    row: (page) =>
      surface(page, "n22-search-results")
        .locator("li")
        .filter({ hasText: `${prefix} closed` })
        .last(),
    instead: null,
  })),
  {
    where: "n24-home-focus closed",
    row: bareHomeRow("mascot-lists-closed-epic", "Closed task bot"),
    instead: (row) => row.getByTestId("home-focus-agent-glyph"),
  },
  {
    where: "n24-home-focus unknown surface",
    row: bareHomeRow("mascot-lists-epic", "Unknown surface"),
    instead: (row) => row.getByTestId("home-focus-agent-glyph"),
  },
  {
    where: "d3-queued-chip elsewhere",
    row: (page) =>
      itemOf(page, "d3-queued-chip", "elsewhere").getByTestId(
        "queued-message-sender-badge",
      ),
    instead: (row) => row.locator("svg.lucide-inbox"),
  },
  {
    where: "b8-reply-bar person",
    row: (page) => itemOf(page, "b8-reply-bar", "person"),
    instead: (row) => row.locator("b"),
  },
  ...(["message", "null-target", "bot-side"] as const).map(
    (item): BareCase => ({
      where: `b9-quote-strip ${item}`,
      row: (page) => itemOf(page, "b9-quote-strip", item),
      instead: (row) => row.locator("b"),
    }),
  ),
];

async function openFixture(page: Page, mode: string | null): Promise<void> {
  const url = fixture("mascot-lists-dock-quotes-dialogs");
  await page.goto(mode === null ? url : `${url}?mode=${mode}`);
  await expect(page.locator("html")).toHaveClass(/dark/);
}

async function openGallery(page: Page): Promise<void> {
  await openFixture(page, null);
  await expect(page.locator("section[data-surface]")).toHaveCount(9);
  await nextFrames(page, 3);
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
  expect.soft(inside, `${where} stays inside its row or chip`).toBe(true);
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

/** What one mark must be: its selector and size, its label and what holds it. */
interface MarkExpectation {
  readonly mark: string;
  readonly size: number;
  readonly label: Locator;
  readonly container: Locator;
}

/** One mark: sized, centred on its label, before it and inside its row. */
async function expectMarkOf(
  where: string,
  row: Locator,
  expected: MarkExpectation,
): Promise<void> {
  const { mark, size, label, container } = expected;
  const found = row.locator(mark);
  await expect(found, where).toHaveCount(1);
  const markBox = await box(found);
  expect.soft(markBox.width, `${where} width`).toBeCloseTo(size, 0);
  expect.soft(markBox.height, `${where} height`).toBeCloseTo(size, 0);

  const labelBox = await box(label.first());
  expect
    .soft(
      Math.abs(
        markBox.y + markBox.height / 2 - (labelBox.y + labelBox.height / 2),
      ),
      `${where} centred on its label`,
    )
    .toBeLessThanOrEqual(1.5);
  expect
    .soft(markBox.x + markBox.width, `${where} before its label`)
    .toBeLessThanOrEqual(labelBox.x + 0.5);

  expectInside(markBox, await box(container.first()), where);
}

async function expectMark(page: Page, spec: MarkCase): Promise<void> {
  const row = spec.row(page);
  await expect(row, spec.where).toHaveCount(1);
  await expectMarkOf(spec.where, row, {
    mark: spec.mark,
    size: spec.size,
    label: spec.label(row),
    container: spec.container(row),
  });
}

for (const viewport of VIEWPORTS) {
  test(`every mark is sized, centred on its label and inside its row at ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await openGallery(page);

    for (const spec of CASES) await expectMark(page, spec);

    for (const spec of BARE) {
      const row = spec.row(page);
      await expect(row, spec.where).toHaveCount(1);
      await expect(
        row.locator(ANY_MARK),
        `${spec.where} wears no mark`,
      ).toHaveCount(0);
      if (spec.instead !== null) {
        await expect(
          spec.instead(row).first(),
          `${spec.where} keeps its own glyph`,
        ).toBeVisible();
      }
    }

    // The Usage table keeps the lead slot of a chat the task holds no record
    // for, empty, so every title starts on one line.
    const unrecorded = surface(page, "e1-usage-table")
      .locator("tr")
      .filter({ hasText: "Unrecorded chat" })
      .locator('[data-testid^="usage-chat-breakdown-lead-"]');
    await expect(unrecorded).toHaveCount(1);
    await expect(unrecorded.locator("*")).toHaveCount(0);

    // The status glyphs the marks sit beside stay.
    await expect(
      surface(page, "n20-hover-card").locator("[data-status-glyph]"),
    ).not.toHaveCount(0);
    await expect(
      surface(page, "n32-active-dock").locator(
        'span[aria-hidden="true"].font-mono',
      ),
    ).not.toHaveCount(0);

    await expectNoPageOverflow(page);

    // The whole gallery in view, so the screenshot taken at the end of the
    // test shows every surface.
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

test("the Chat usage dialog draws the bot's mascot in its title at desktop 1280", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openFixture(page, "chat-usage");
  const dialog = page.getByTestId("chat-usage-dialog");
  await expect(dialog).toBeVisible();
  const title = dialog.getByText(`Usage — ${TITLES.bot}`, { exact: true });
  await expect(title).toBeVisible();
  await expect(dialog.locator(ANY_MARK)).toHaveCount(1);
  await nextFrames(page, 3);

  await expectMarkOf("chat-usage title", dialog, {
    mark: BOT,
    size: 16,
    label: title,
    container: dialog,
  });
  await expect(dialog.getByText("this bot's full history")).toBeVisible();

  const overflow = await dialog.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test("the Archive bot confirm draws a mark beside each working chat at desktop 1280", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await openFixture(page, "archive-bot");
  const list = page.getByTestId("archive-bot-working");
  await expect(list).toBeVisible();
  await nextFrames(page, 3);

  const dialog = page.locator('[role="dialog"], [role="alertdialog"]').first();
  const rows = list.locator("li");
  await expect(rows).toHaveCount(3);
  for (const kind of KINDS) {
    const row = rows.filter({ hasText: TITLES[kind] });
    await expect(row, kind).toHaveCount(1);
    await expect(row.locator(".working-dots"), `${kind} spinner`).toHaveCount(
      1,
    );
    await expectMarkOf(`archive-bot ${kind}`, row, {
      mark: MARKS[kind],
      size: 14,
      label: row.getByText(TITLES[kind], { exact: true }),
      container: row,
    });
  }

  const overflow = await dialog.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
