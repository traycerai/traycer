import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A notification about a chat leads with that chat's mark: a bot's mascot, the
// worker mark or the thread mark, 16px in the row's 24px slot, with the
// notification's status dot on its corner. `?open=0` leaves the task
// unopened, which draws what the app drew before the mark; the rows must keep
// every other box where that puts it.
//
// Pictures of the list, the Needs you item and the toast are written into the
// test's output folder, named `<after|before>-<list|needs-you|toast>-<width>`.

const WIDTHS = [1280, 390] as const;

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface RowReading {
  readonly entry: Box;
  readonly slot: Box;
  readonly mark: Box | null;
  readonly dot: Box | null;
  readonly title: Box;
  readonly timestamp: Box;
  readonly rail: Box | null;
  readonly markRead: Box | null;
}

interface Probe {
  readonly ready: true;
  readonly showToast: () => void;
  readonly showNotice: (notice: "answer-told" | "app-told") => void;
  readonly opened: () => number;
}

declare global {
  interface Window {
    __notificationMarksProbe?: Probe;
  }
}

const ROW_IDS = ["n-bot", "n-worker", "n-thread", "n-unknown"] as const;
const MARK_TEST_ID: Record<string, string> = {
  "n-bot": "bot-mascot-bot",
  "n-worker": "worker-mark",
  "n-thread": "thread-mark",
};

async function load(page: Page, open: boolean): Promise<void> {
  await page.goto(`${fixture("notification-chat-marks")}?open=${open ? 1 : 0}`);
  await page.waitForFunction(
    () => window.__notificationMarksProbe?.ready === true,
  );
  await expect(page.getByTestId("notification-entry")).toHaveCount(
    ROW_IDS.length,
  );
  await nextFrames(page, 3);
}

async function readRow(page: Page, id: string): Promise<RowReading> {
  return page.evaluate(
    ({ id, markTestId }) => {
      function box(element: Element | null): Box | null {
        if (element === null) return null;
        const rect = element.getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        };
      }
      function need(element: Element | null): Box {
        const found = box(element);
        if (found === null) throw new Error("missing element");
        return found;
      }
      const entry = document.querySelector(
        `[data-notification-id="host:${id}"]`,
      );
      if (entry === null) throw new Error(`no row ${id}`);
      const slot = entry.querySelector("span[aria-hidden].size-6");
      const markElement = entry.querySelector(`[data-testid="${markTestId}"]`);
      return {
        entry: need(entry),
        slot: need(slot),
        mark: box(markElement),
        dot: box(entry.querySelector('[data-testid="notification-mark-dot"]')),
        title: need(entry.querySelector('[data-testid="notification-title"]')),
        timestamp: need(
          entry.querySelector('[data-testid="notification-timestamp"]'),
        ),
        rail: box(
          entry.querySelector('[data-testid="notification-unread-rail"]'),
        ),
        markRead: box(
          entry.querySelector('[data-testid="notification-mark-read"]'),
        ),
      };
    },
    { id, markTestId: MARK_TEST_ID[id] },
  );
}

async function boxOf(part: Locator): Promise<Box> {
  const box = await part.boundingBox();
  if (box === null) throw new Error("The part isn't drawn");
  return box;
}

function inside(inner: Box, outer: Box): boolean {
  return (
    inner.x >= outer.x - 0.5 &&
    inner.y >= outer.y - 0.5 &&
    inner.x + inner.width <= outer.x + outer.width + 0.5 &&
    inner.y + inner.height <= outer.y + outer.height + 0.5
  );
}

function overlaps(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

async function shoot(
  page: Page,
  testInfo: TestInfo,
  testId: string,
  name: string,
): Promise<void> {
  await page
    .getByTestId(testId)
    .screenshot({ path: testInfo.outputPath(name) });
}

async function expectInnerDot(
  dot: Locator,
  tokenClass: "bg-warning" | "bg-destructive",
): Promise<void> {
  const inner = dot.locator("span");
  await expect(inner).toBeVisible();
  const box = await inner.boundingBox();
  expect(box?.width).toBe(6);
  expect(box?.height).toBe(6);
  const colors = await inner.evaluate((element, className) => {
    const probe = document.createElement("span");
    probe.className = className;
    document.body.append(probe);
    const expected = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      actual: getComputedStyle(element).backgroundColor,
      expected,
    };
  }, tokenClass);
  expect(colors.actual).toBe(colors.expected);
}

test.describe("notification chat marks", () => {
  for (const width of WIDTHS) {
    test.describe(`width ${width}`, () => {
      test.use({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });

      test("a marked row keeps its other boxes where the plain row has them", async ({
        page,
      }, testInfo) => {
        await load(page, false);
        const before = new Map<string, RowReading>();
        for (const id of ROW_IDS) before.set(id, await readRow(page, id));
        await shoot(page, testInfo, "marks-list", `before-list-${width}.png`);

        await load(page, true);
        for (const id of ROW_IDS) {
          const after = await readRow(page, id);
          const plain = before.get(id);
          if (plain === undefined) throw new Error(`no reading for ${id}`);
          expect(after.entry, id).toEqual(plain.entry);
          expect(after.slot, id).toEqual(plain.slot);
          expect(after.title, id).toEqual(plain.title);
          expect(after.timestamp, id).toEqual(plain.timestamp);
          expect(after.rail, id).toEqual(plain.rail);
          expect(after.markRead, id).toEqual(plain.markRead);
        }
        expect((await readRow(page, "n-bot")).rail).not.toBeNull();
        expect((await readRow(page, "n-bot")).markRead).not.toBeNull();
        await shoot(page, testInfo, "marks-list", `after-list-${width}.png`);
      });

      test("each mark is 16px in the 24px slot and its dot stays inside the row, clear of the title", async ({
        page,
      }) => {
        await load(page, true);
        for (const id of ["n-bot", "n-worker"]) {
          const reading = await readRow(page, id);
          expect(reading.slot.width, id).toBe(24);
          expect(reading.slot.height, id).toBe(24);
          expect(reading.mark?.width, id).toBe(16);
          expect(reading.mark?.height, id).toBe(16);
          if (reading.mark === null || reading.dot === null) {
            throw new Error(`${id} has no mark or dot`);
          }
          expect(inside(reading.mark, reading.slot), id).toBe(true);
          expect(reading.dot.width, id).toBe(12);
          expect(reading.dot.height, id).toBe(12);
          expect(inside(reading.dot, reading.entry), id).toBe(true);
          expect(overlaps(reading.dot, reading.title), id).toBe(false);
          if (width === 390) {
            const tone = id === "n-bot" ? "needs-you" : "failed";
            const tokenClass = id === "n-bot" ? "bg-warning" : "bg-destructive";
            const dot = page
              .locator(
                `[data-testid="notification-entry"][data-notification-id="host:${id}"]`,
              )
              .getByTestId("notification-mark-dot");
            await expect(dot).toHaveAttribute("data-tone", tone);
            await expectInnerDot(dot, tokenClass);
          }
        }
        const thread = await readRow(page, "n-thread");
        if (thread.mark === null) throw new Error("n-thread has no mark");
        expect(thread.mark.width).toBe(16);
        expect(thread.mark.height).toBe(16);
        expect(inside(thread.mark, thread.slot)).toBe(true);
        expect(thread.dot).toBeNull();
        const unknown = await readRow(page, "n-unknown");
        expect(unknown.dot).toBeNull();
      });

      test("the Needs you item wears the bot's mascot with a needs-you dot", async ({
        page,
      }, testInfo) => {
        await load(page, false);
        await shoot(
          page,
          testInfo,
          "marks-needs-you",
          `before-needs-you-${width}.png`,
        );
        await expect(page.getByTestId("notification-chat-mark")).toHaveCount(0);

        await load(page, true);
        const item = page.getByTestId("marks-needs-you");
        await expect(item.getByTestId("bot-mascot-bot")).toBeVisible();
        await expect(item.getByTestId("notification-mark-dot")).toHaveAttribute(
          "data-tone",
          "needs-you",
        );
        if (width === 390) {
          await expectInnerDot(
            item.getByTestId("notification-mark-dot"),
            "bg-warning",
          );
        }
        await shoot(
          page,
          testInfo,
          "marks-needs-you",
          `after-needs-you-${width}.png`,
        );
      });

      for (const open of [false, true]) {
        test(`the bot's approval toast ${open ? "has" : "has no"} an icon`, async ({
          page,
        }, testInfo) => {
          await load(page, open);
          await page.evaluate(() =>
            window.__notificationMarksProbe?.showToast(),
          );
          const toast = page.locator(
            '[data-sonner-toast][data-mounted="true"]',
          );
          await expect(toast).toBeVisible();
          await nextFrames(page, 3);
          if (open) {
            await expect(toast.locator("[data-icon]")).toBeVisible();
            await expect(
              toast.locator('[data-icon] [data-testid="bot-mascot-bot"]'),
            ).toBeVisible();
          } else {
            await expect(toast.locator("[data-icon]")).toHaveCount(0);
          }
          await toast.screenshot({
            path: testInfo.outputPath(
              `${open ? "after" : "before"}-toast-${width}.png`,
            ),
          });
        });
      }

      for (const { notice, mark, title, button } of [
        {
          notice: "answer-told",
          mark: '[data-testid="bot-mascot-bot"]',
          title: "Incident triage found a cause",
          button: "Open",
        },
        {
          notice: "app-told",
          mark: "img:visible",
          title: "A Sentry admin approved Acme",
          button: "Connect",
        },
      ] as const) {
        test(`${notice}: the button stands below the words, at the toast's end`, async ({
          page,
        }, testInfo) => {
          await load(page, true);
          await page.evaluate(
            (shown) => window.__notificationMarksProbe?.showNotice(shown),
            notice,
          );
          const toast = page.locator(
            '[data-sonner-toast][data-mounted="true"]',
          );
          await expect(toast).toBeVisible();
          await expect(
            toast.locator("[data-icon]").locator(mark),
          ).toBeVisible();
          await nextFrames(page, 3);
          // It slides in, and the boxes below are read one after the other.
          await toast.evaluate((element) =>
            Promise.all(
              element.getAnimations().map((animation) => animation.finished),
            ),
          );

          const action = toast.getByRole("button", {
            name: button,
            exact: true,
          });
          const words = toast.getByRole("button", { name: title });
          const [card, end, text] = await Promise.all(
            [toast, action, words].map((part) => boxOf(part)),
          );
          expect(inside(end, card)).toBe(true);
          expect(inside(text, card)).toBe(true);
          expect(end.y).toBeGreaterThanOrEqual(text.y + text.height);
          const lead = await boxOf(toast.locator("[data-icon]"));
          const middle = (part: Box) => part.y + part.height / 2;
          expect(Math.abs(middle(lead) - middle(text))).toBeLessThanOrEqual(1);
          // As far from the card's edge as the mark is from the other one.
          const gap = card.x + card.width - (end.x + end.width);
          expect(Math.abs(gap - (lead.x - card.x))).toBeLessThanOrEqual(4);
          await toast.screenshot({
            path: testInfo.outputPath(`${notice}-${width}.png`),
          });

          await action.click();
          expect(
            await page.evaluate(() =>
              window.__notificationMarksProbe?.opened(),
            ),
          ).toBe(1);
        });
      }
    });
  }
});
