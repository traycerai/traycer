import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The marks on mentions, references, backlinks and thread headings, laid out
// by real Chrome in the dark theme (fixture:
// `src/__tests__/browser/mascot-mentions-refs-threads.tsx`): a bot's mascot is
// 16px, a thread's and a worker's mark 14px, each centred on the line of its
// label and kept inside the chip or row that holds it, on a desktop and a
// phone viewport.

const BOT = '[data-testid^="bot-mascot-"]';
const THREAD = '[data-testid="thread-mark"]';
const WORKER = '[data-testid="worker-mark"]';

const VIEWPORTS = [
  { name: "desktop 1280", width: 1280, height: 900 },
  { name: "phone 390", width: 390, height: 844 },
] as const;

interface MarkCase {
  readonly surface: string;
  readonly item: string;
  readonly mark: string;
  readonly size: number;
  /** The label the mark leads, found from the item. */
  readonly label: (item: Locator) => Locator;
  /** What the mark must stay inside, found from the item. */
  readonly container: (item: Locator) => Locator;
}

const chipLabel = (item: Locator): Locator =>
  item.locator("span.truncate").first();
const chip = (selector: string) => (item: Locator) => item.locator(selector);

const CASES: ReadonlyArray<MarkCase> = [
  ...(["bot", "thread", "worker"] as const).map((item) => ({
    surface: "m6-mention",
    item,
    mark: item === "bot" ? BOT : item === "thread" ? THREAD : WORKER,
    size: item === "bot" ? 16 : 14,
    label: chipLabel,
    container: chip('[data-composer-chip="mention"]'),
  })),
  ...(["bot", "thread", "worker"] as const).map((item) => ({
    surface: "d4-reference",
    item,
    mark: item === "bot" ? BOT : item === "thread" ? THREAD : WORKER,
    size: item === "bot" ? 16 : 14,
    label: chipLabel,
    container: chip("button[data-agent-reference]"),
  })),
  ...(["bot", "thread", "worker"] as const).map((item) => ({
    surface: "d5-traycer-chat",
    item,
    mark: item === "bot" ? BOT : item === "thread" ? THREAD : WORKER,
    size: item === "bot" ? 16 : 14,
    label: chipLabel,
    container: chip("button"),
  })),
  {
    surface: "d6-located",
    item: "bot",
    mark: BOT,
    size: 16,
    label: chipLabel,
    container: chip("button"),
  },
  {
    surface: "d1d2-a2a-card",
    item: "bot",
    mark: BOT,
    size: 16,
    label: (item) =>
      item
        .locator('[data-testid="a2a-peer-picture"]')
        .locator("xpath=following-sibling::*[1]"),
    container: chip('[data-testid="a2a-peer-picture"]'),
  },
  ...(["bot", "thread", "worker"] as const).map((item) => ({
    surface: "n25-backlink",
    item,
    mark: item === "bot" ? BOT : item === "thread" ? THREAD : WORKER,
    size: item === "bot" ? 16 : 14,
    label: chipLabel,
    container: chip("button"),
  })),
];

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("mascot-mentions-refs-threads"));
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.locator("[data-surface]")).toHaveCount(7);
  await nextFrames(page, 3);
}

function itemOf(page: Page, surface: string, item: string): Locator {
  return page.locator(`[data-surface="${surface}"] [data-item="${item}"]`);
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (found === null)
    throw new Error(`no layout box for ${locator.toString()}`);
  return found;
}

/** The mark sits inside `outer`, to half a pixel. */
function expectInside(
  inner: { x: number; y: number; width: number; height: number },
  outer: { x: number; y: number; width: number; height: number },
  where: string,
): void {
  const inside =
    inner.x >= outer.x - 0.5 &&
    inner.y >= outer.y - 0.5 &&
    inner.x + inner.width <= outer.x + outer.width + 0.5 &&
    inner.y + inner.height <= outer.y + outer.height + 0.5;
  expect.soft(inside, `${where} stays inside its chip or row`).toBe(true);
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

const HEADINGS = [
  { name: "own", label: "Planning helper", id: "n11-own-bot" },
  { name: "teammate", label: "Roadmap helper", id: "n11-their-bot" },
] as const;

/** One mark of a surface: sized, centred on its label and inside its chip. */
async function expectMark(page: Page, spec: MarkCase): Promise<void> {
  const where = `${spec.surface} ${spec.item}`;
  const item = itemOf(page, spec.surface, spec.item);
  const mark = item.locator(spec.mark);
  await expect(mark, where).toHaveCount(1);

  const markBox = await box(mark);
  expect.soft(markBox.width, `${where} width`).toBeCloseTo(spec.size, 0);
  expect.soft(markBox.height, `${where} height`).toBeCloseTo(spec.size, 0);

  const labelBox = await box(spec.label(item));
  const markCentre = markBox.y + markBox.height / 2;
  const labelCentre = labelBox.y + labelBox.height / 2;
  expect
    .soft(Math.abs(markCentre - labelCentre), `${where} centred on its label`)
    .toBeLessThanOrEqual(1.5);

  expectInside(markBox, await box(spec.container(item).first()), where);
}

/** A Threads panel group heading: the bot's mascot before its name, inside the heading. */
async function expectHeading(
  page: Page,
  heading: (typeof HEADINGS)[number],
): Promise<void> {
  const where = `n11-heading ${heading.name}`;
  const surface = page.locator('[data-surface="n11-heading"]');
  const mascot = surface.locator(`[data-testid="bot-mascot-${heading.id}"]`);
  await expect(mascot, where).toHaveCount(1);
  const label = surface.getByText(heading.label, { exact: true });
  const row = mascot.locator(
    'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " min-h-7 ")][1]',
  );

  const mascotBox = await box(mascot);
  const labelBox = await box(label);
  expect.soft(mascotBox.width, `${where} width`).toBeCloseTo(16, 0);
  expect.soft(mascotBox.height, `${where} height`).toBeCloseTo(16, 0);
  expect
    .soft(mascotBox.x + mascotBox.width, `${where} before its name`)
    .toBeLessThanOrEqual(labelBox.x + 0.5);
  const mascotCentre = mascotBox.y + mascotBox.height / 2;
  const labelCentre = labelBox.y + labelBox.height / 2;
  expect
    .soft(Math.abs(mascotCentre - labelCentre), `${where} centred on its name`)
    .toBeLessThanOrEqual(1.5);
  expectInside(mascotBox, await box(row), where);
}

for (const viewport of VIEWPORTS) {
  test(`every mark is sized, centred on its label and inside its chip at ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    });
    await openFixture(page);

    for (const spec of CASES) await expectMark(page, spec);

    const closed = itemOf(page, "d5-traycer-chat", "closed");
    await expect(closed.locator("button svg").first()).toBeVisible();
    for (const mark of [BOT, THREAD, WORKER]) {
      await expect(closed.locator(mark)).toHaveCount(0);
    }

    for (const heading of HEADINGS) await expectHeading(page, heading);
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
