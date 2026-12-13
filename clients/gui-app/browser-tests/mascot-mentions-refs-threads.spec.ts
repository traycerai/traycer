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
  await expect(page.locator("[data-surface]")).toHaveCount(8);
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
): void {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect(inner.x + inner.width).toBeLessThanOrEqual(
    outer.x + outer.width + 0.5,
  );
  expect(inner.y + inner.height).toBeLessThanOrEqual(
    outer.y + outer.height + 0.5,
  );
}

async function expectNoPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

for (const viewport of VIEWPORTS) {
  test.describe(`marks at ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    for (const spec of CASES) {
      test(`${spec.surface} ${spec.item}: sized, centred on its label and inside its chip`, async ({
        page,
      }) => {
        await openFixture(page);
        const item = itemOf(page, spec.surface, spec.item);
        const mark = item.locator(spec.mark);
        await expect(mark).toHaveCount(1);

        const markBox = await box(mark);
        expect(markBox.width).toBeCloseTo(spec.size, 0);
        expect(markBox.height).toBeCloseTo(spec.size, 0);

        const labelBox = await box(spec.label(item));
        const markCentre = markBox.y + markBox.height / 2;
        const labelCentre = labelBox.y + labelBox.height / 2;
        expect(Math.abs(markCentre - labelCentre)).toBeLessThanOrEqual(1.5);

        expectInside(markBox, await box(spec.container(item).first()));
        await expectNoPageOverflow(page);
      });
    }

    test("d5-traycer-chat closed: keeps the default icon and no mark", async ({
      page,
    }) => {
      await openFixture(page);
      const item = itemOf(page, "d5-traycer-chat", "closed");
      await expect(item.locator("button svg").first()).toBeVisible();
      await expect(item.locator(BOT)).toHaveCount(0);
      await expect(item.locator(THREAD)).toHaveCount(0);
      await expect(item.locator(WORKER)).toHaveCount(0);
    });

    for (const heading of [
      { name: "own", label: "Planning helper", id: "n11-own-bot" },
      { name: "teammate", label: "Roadmap helper", id: "n11-their-bot" },
    ]) {
      test(`n11-heading ${heading.name}: the bot's mascot is 16px, before its name, inside the heading`, async ({
        page,
      }) => {
        await openFixture(page);
        const surface = page.locator('[data-surface="n11-heading"]');
        const mascot = surface.locator(
          `[data-testid="bot-mascot-${heading.id}"]`,
        );
        await expect(mascot).toHaveCount(1);
        const label = surface.getByText(heading.label, { exact: true });
        const row = mascot.locator(
          'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " min-h-7 ")][1]',
        );

        const mascotBox = await box(mascot);
        const labelBox = await box(label);
        expect(mascotBox.width).toBeCloseTo(16, 0);
        expect(mascotBox.height).toBeCloseTo(16, 0);
        expect(mascotBox.x + mascotBox.width).toBeLessThanOrEqual(
          labelBox.x + 0.5,
        );
        const mascotCentre = mascotBox.y + mascotBox.height / 2;
        const labelCentre = labelBox.y + labelBox.height / 2;
        expect(Math.abs(mascotCentre - labelCentre)).toBeLessThanOrEqual(1.5);
        expectInside(mascotBox, await box(row));
        await expectNoPageOverflow(page);
      });
    }
  });
}
