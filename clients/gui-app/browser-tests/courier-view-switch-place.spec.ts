import { expect, test, type Page } from "@playwright/test";
import { readView, settle } from "./support/chat-scroll-oracle";
import {
  openAtRest,
  pointAtTranscript,
  readingOrdinal,
  restHydrated,
  wheel,
} from "./support/chat-scroll-windowed-line";
import { fixture, nextFrames } from "./support/fixtures";

/**
 * Switching a bot's chat between the Focused view and the Detailed view keeps
 * the reader where they are.
 */

const SCROLL = '[data-testid="chat-messages-scroll"]';

async function switchView(
  page: Page,
  view: "bots" | "detailed",
): Promise<void> {
  await page.evaluate((next) => window.__burstProbe.setView(next), view);
  await restHydrated(page);
}

async function wheelTranscript(page: Page, distance: number): Promise<void> {
  const step = Math.sign(distance) * 300;
  const steps = Array.from(
    { length: Math.floor(Math.abs(distance) / 300) },
    () => step,
  );
  const rest = distance % 300;
  await wheel(page, rest === 0 ? steps : [...steps, rest], 3);
  await restHydrated(page);
}

interface Placed {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly viewHeight: number;
}

/** Where message `messageId` stands from the top of the view. */
async function placeOf(page: Page, messageId: string): Promise<Placed> {
  const placed = await page.evaluate(
    ({ scroll, id }) => {
      const node = document.querySelector(scroll);
      const row = node?.querySelector(`[data-message-id="${CSS.escape(id)}"]`);
      if (!node || !row) return null;
      const view = node.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return {
        top: box.top - view.top,
        bottom: box.bottom - view.top,
        height: box.height,
        viewHeight: view.height,
      };
    },
    { scroll: SCROLL, id: messageId },
  );
  if (placed === null) throw new Error(`${messageId} is not drawn`);
  return placed;
}

async function expectInView(page: Page, messageId: string): Promise<void> {
  const { top, bottom, viewHeight } = await placeOf(page, messageId);
  expect(bottom, `${messageId} ends below the top`).toBeGreaterThan(0);
  expect(top, `${messageId} starts above the bottom`).toBeLessThan(viewHeight);
}

/**
 * The first message that starts in the view, which is the place the app keeps.
 * A sliver of the one above it can be left behind by what only the other view
 * draws between the two.
 */
async function topMessageId(page: Page): Promise<string> {
  const id = await page.evaluate((scroll) => {
    const node = document.querySelector(scroll);
    if (node === null) return null;
    const top = node.getBoundingClientRect().top;
    const rows = Array.from(
      node.querySelectorAll<HTMLElement>("[data-message-id]"),
    )
      .filter((row) => row.getBoundingClientRect().top >= top)
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      );
    return rows.at(0)?.dataset.messageId ?? null;
  }, SCROLL);
  if (id === null) throw new Error("no message in view");
  return id;
}

/** The text of the first paragraph the top of the view crosses. */
async function topParagraph(page: Page): Promise<string> {
  return page.evaluate((scroll) => {
    const node = document.querySelector(scroll);
    if (node === null) return "";
    const top = node.getBoundingClientRect().top;
    const first = Array.from(node.querySelectorAll("p"))
      .filter((p) => p.getBoundingClientRect().bottom > top + 1)
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      )
      .at(0);
    return first?.textContent ?? "";
  }, SCROLL);
}

test("a reader scrolled up stays at the same message through both switches", async ({
  page,
}) => {
  await openAtRest(page, "&turns=160&botSends=12&botSendLines=3&view=bots");
  await pointAtTranscript(page);
  await wheelTranscript(page, -3_000);
  const messageId = await topMessageId(page);
  const before = await placeOf(page, messageId);

  for (const view of ["detailed", "bots"] as const) {
    await switchView(page, view);

    await expectInView(page, messageId);
    const after = await placeOf(page, messageId);
    expect(
      Math.abs(after.top - before.top),
      `${messageId} moved in ${view}`,
    ).toBeLessThanOrEqual(before.height);
  }
});

test("a turn the Focused view leaves out gives way to the message above it", async ({
  page,
}) => {
  await openAtRest(page, "&turns=160&botSends=12&botSendLines=3&view=detailed");
  await pointAtTranscript(page);
  await wheelTranscript(page, -3_000);
  // Odd ordinals among the turns are the bot's replies, which Focused omits.
  for (let step = 0; step < 20; step += 1) {
    if (((await readingOrdinal(page)) ?? 0) % 2 === 1) break;
    await wheelTranscript(page, -60);
  }
  const ordinal = await readingOrdinal(page);
  if (ordinal === null || ordinal % 2 !== 1) {
    throw new Error(`not reading an omitted reply: ${String(ordinal)}`);
  }

  await switchView(page, "bots");

  expect(await readingOrdinal(page)).toBe(ordinal - 1);
});

test("a bubble at the end of a long turn keeps its paragraph in view", async ({
  page,
}) => {
  await openAtRest(
    page,
    "&turns=40&botSends=14&botSendLines=3&botWork=25&view=bots",
  );
  await pointAtTranscript(page);
  await wheelTranscript(page, -800);
  const firstLine = /^Update \d+, line 1\.$/;
  for (let step = 0; step < 20; step += 1) {
    if (firstLine.test(await topParagraph(page))) break;
    await wheelTranscript(page, -30);
  }
  const paragraph = await topParagraph(page);
  expect(paragraph).toMatch(firstLine);

  await switchView(page, "detailed");

  await expect(
    page.locator(SCROLL).getByText(paragraph, { exact: true }),
  ).toBeInViewport();
});

/** Holds the view to its end over `frames` frames of a streaming reply. */
async function expectFollowingEnd(page: Page, frames: number): Promise<void> {
  await expect
    .poll(async () => (await readView(page)).mode)
    .toBe("following-end");
  let furthest = 0;
  for (let frame = 0; frame < frames; frame += 1) {
    await nextFrames(page, 1);
    const view = await readView(page);
    expect(view.mode).toBe("following-end");
    furthest = Math.max(furthest, view.fromEnd);
  }
  expect(furthest, "distance from the end").toBeLessThan(2);
}

test("a reader at the end follows a streaming reply through both switches", async ({
  page,
}) => {
  await openAtRest(page, "&turns=160&view=bots");
  await pointAtTranscript(page);
  // Detailed is left scrolled up, then Focused is taken back to its end.
  await switchView(page, "detailed");
  await wheelTranscript(page, -1_500);
  await switchView(page, "bots");
  await wheelTranscript(page, 6_000);
  expect((await settle(page, 12)).mode).toBe("following-end");
  await page.evaluate(() => window.__chatScrollProbe.startStream(40));

  for (const view of ["detailed", "bots"] as const) {
    await page.evaluate((next) => window.__burstProbe.setView(next), view);
    await expectFollowingEnd(page, 40);
  }

  await page.evaluate(() => window.__chatScrollProbe.stopStream());
});

/** How many ranges the find engine has lit as the current match. */
async function litMatches(page: Page): Promise<number> {
  return page.evaluate(() =>
    [...CSS.highlights]
      .filter(([name]) => name.startsWith("traycer-find-active"))
      .reduce((count, [, highlight]) => count + highlight.size, 0),
  );
}

/** The message the lit match stands in. */
async function litMessageId(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const lit = [...CSS.highlights].find(
      ([name, highlight]) =>
        name.startsWith("traycer-find-active") && highlight.size > 0,
    );
    const range = lit === undefined ? undefined : [...lit[1]][0];
    if (!(range instanceof Range)) return null;
    const row =
      range.startContainer.parentElement?.closest("[data-message-id]");
    return row?.getAttribute("data-message-id") ?? null;
  });
}

test("the view switch with find open keeps the place and selects nothing until Enter", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=folded&long=1&find=1`,
  );
  const eye = page.getByTestId("courier-detailed-view-toggle");
  await expect(eye).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await page.evaluate(() => window.__eyeProbe?.openFind());
  const input = page.locator('input[aria-label="Find in tile"]');
  const bar = page.getByTestId("tile-find-bar");
  await input.fill("step");
  await expect(bar).toContainText("of 16");
  await pointAtTranscript(page);
  // Short of the top, where the folded old conversation's line stands.
  await wheel(page, [-200], 3);
  await nextFrames(page, 30);
  const messageId = await topMessageId(page);

  await eye.click();

  await expect(eye).toHaveAttribute("aria-pressed", "true");
  await expect(bar).toContainText("0 of 16");
  await nextFrames(page, 30);
  await expectInView(page, messageId);
  expect(await litMatches(page)).toBe(0);
  const topmost = await topMessageId(page);

  await input.press("Enter");

  await expect.poll(() => litMessageId(page)).toBe(topmost);
});
