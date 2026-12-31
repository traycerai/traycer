import { expect, test, type Page } from "@playwright/test";
import { readView, settle } from "./support/chat-scroll-oracle";
import {
  open,
  openAtRest,
  pointAtTranscript,
  readingOrdinal,
  restHydrated,
  wheel,
} from "./support/chat-scroll-windowed-line";
import { installFrameReader } from "./support/painted-frames";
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
 * The first message that `starts` in the view, or the first that `shows` at all,
 * which is where find begins. They differ while a message above is cut by
 * the top of the view.
 */
async function topMessageId(
  page: Page,
  by: "starts" | "shows",
): Promise<string> {
  const id = await page.evaluate(
    ({ scroll, by }) => {
      const node = document.querySelector(scroll);
      if (node === null) return null;
      const top = node.getBoundingClientRect().top;
      const rows = Array.from(
        node.querySelectorAll<HTMLElement>("[data-message-id]"),
      )
        .filter((row) => {
          const box = row.getBoundingClientRect();
          return by === "starts" ? box.top >= top : box.bottom >= top + 1;
        })
        .sort(
          (a, b) =>
            a.getBoundingClientRect().top - b.getBoundingClientRect().top,
        );
      return rows.at(0)?.dataset.messageId ?? null;
    },
    { scroll: SCROLL, by },
  );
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

/** The saved position belongs to the row crossing the 49px reading line.
 * The next row starting in view can move by an entire intervening reply
 * when Detailed reveals it. Not the probe's `readingRow`, the first row that
 * shows: that is the row above while one ends between the top and the line. */
async function readingMessageId(page: Page): Promise<string> {
  const id = await page.evaluate((scroll) => {
    const node = document.querySelector(scroll);
    if (!node) throw new Error("missing transcript");
    const line = node.getBoundingClientRect().top + 49;
    const row = Array.from(
      node.querySelectorAll<HTMLElement>("[data-message-id]"),
    ).find((element) => {
      const box = element.getBoundingClientRect();
      return box.top <= line && box.bottom > line;
    });
    return row?.dataset.messageId;
  }, SCROLL);
  if (!id) throw new Error("no message crosses the reading line");
  return id;
}

test("a reader scrolled up stays at the same message through both switches", async ({
  page,
}) => {
  await openAtRest(page, "&turns=160&botSends=12&botSendLines=3&view=bots");
  await pointAtTranscript(page);
  await wheelTranscript(page, -3_000);
  const messageId = await readingMessageId(page);
  const before = await placeOf(page, messageId);

  for (const view of ["detailed", "bots"] as const) {
    await switchView(page, view);

    await expectInView(page, messageId);
    const after = await placeOf(page, messageId);
    expect(
      Math.abs(after.top - before.top),
      `${messageId} moved in ${view}`,
    ).toBeLessThanOrEqual(before.height);
    expect(await readingMessageId(page)).toBe(messageId);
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

/** How far down the view the paragraph reading `text` starts, if drawn. */
async function paragraphTop(page: Page, text: string): Promise<number | null> {
  return page.evaluate(
    ({ scroll, wanted }) => {
      const node = document.querySelector(scroll);
      const paragraph = Array.from(node?.querySelectorAll("p") ?? []).find(
        (p) => p.textContent === wanted,
      );
      if (!node || !paragraph) return null;
      return (
        paragraph.getBoundingClientRect().top - node.getBoundingClientRect().top
      );
    },
    { scroll: SCROLL, wanted: text },
  );
}

test("a reader in a long turn's own work goes to the bubble above it", async ({
  page,
}) => {
  await openAtRest(
    page,
    "&turns=40&botSends=12&botTurnSends=4&botSendLines=5&botWork=12&view=detailed",
  );
  await pointAtTranscript(page);
  // Up to the third send of a turn, then on into the work before it. The steps
  // are shorter than the view, so none passes over the send.
  const thirdSend = page
    .locator(SCROLL)
    .getByText("Update 10.2, line 1.", { exact: true });
  await wheelTranscript(page, -20_000);
  for (let step = 0; step < 60; step += 1) {
    if ((await thirdSend.count()) > 0) break;
    await wheelTranscript(page, -500);
  }
  await expect(thirdSend).toBeAttached();
  await wheelTranscript(page, -2_000);
  expect(await topParagraph(page)).toMatch(/^Reply /);

  await switchView(page, "bots");

  expect(await topParagraph(page)).toBe("Update 10.1, line 1.");
  expect((await readView(page)).mode).toBe("free-scrolling");
});

test("a switch right after a scroll keeps the line being read", async ({
  page,
}) => {
  await openAtRest(
    page,
    "&turns=40&botSends=12&botTurnSends=6&botSendLines=9&botWork=12&view=bots",
  );
  await pointAtTranscript(page);
  await wheelTranscript(page, -600);
  // One task after the scroll event, sooner than the app notes the paragraph
  // being read by itself. Waited for from before the wheel turns.
  const switched = await page.evaluateHandle((scroll) => {
    const node = document.querySelector(scroll);
    if (node === null) throw new Error("no transcript");
    const switchAfterScroll = async () => {
      await new Promise((done) =>
        node.addEventListener("scroll", done, { once: true }),
      );
      await new Promise((done) => setTimeout(done, 0));
      const top = node.getBoundingClientRect().top;
      const first = Array.from(node.querySelectorAll("p")).find(
        (p) => p.getBoundingClientRect().top >= top,
      );
      window.__burstProbe.setView("detailed");
      return first === undefined
        ? null
        : {
            text: first.textContent,
            top: first.getBoundingClientRect().top - top,
          };
    };
    return { line: switchAfterScroll() };
  }, SCROLL);
  await page.mouse.wheel(0, -170);
  const line = await switched.evaluate((read) => read.line);
  if (line === null) throw new Error("no line in view");

  await restHydrated(page);

  const after = await paragraphTop(page, line.text);
  if (after === null) throw new Error(`${line.text} is not drawn`);
  expect(Math.abs(after - line.top), `${line.text} moved`).toBeLessThanOrEqual(
    40,
  );
});

/**
 * Leaves the Focused view a little above its end, then takes the Detailed view
 * far up into messages that stay unloaded while the reader switches back.
 * Returns the line the Focused view was left at.
 */
async function readIntoUnloadedMessages(
  page: Page,
  query: string,
): Promise<string> {
  await open(page, `&turns=300&botSends=12&botSendLines=3&view=bots${query}`);
  await nextFrames(page, 60);
  await settle(page, 12);
  await pointAtTranscript(page);
  await wheelTranscript(page, -800);
  const leftAt = await topParagraph(page);
  await switchView(page, "detailed");
  await wheelTranscript(page, 6_000);
  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  // Past the 80 loaded rows even if the text moves no farther than the wheel
  // turns.
  await wheel(
    page,
    Array.from({ length: 10 }, () => -3_000),
    1,
  );
  // The list still draws and places rows for some frames after the last turn.
  await settle(page, 12);
  const reading = await page.evaluate(() =>
    window.__chatScrollProbe.readingRow(),
  );
  expect(reading?.placeholder).toBe(true);
  return leftAt;
}

async function switchWhileUnloaded(
  page: Page,
  latency: number,
  order: number | { olderFirst: string; previous: number } | null,
): Promise<void> {
  const detailed = await page.locator(SCROLL).elementHandle();
  await page.evaluate(() => window.__burstProbe.setView("bots"));
  await page.waitForFunction((oldView) => !oldView.isConnected, detailed);
  await page.evaluate(
    ({ latency, order }) => {
      const probe = window.__chatScrollProbe;
      probe.setHydrationLatency(latency);
      if (order === null) probe.releaseRanges();
      else if (typeof order === "number") probe.resumeRangesFrom(order);
      else {
        // The request covering the reading line can arrive after the switch.
        // Answer through that batch, then hold the next one for the adjustment.
        const deliver = (): void => {
          if (probe.isPlaceholder(order.olderFirst) === false) return;
          probe.releaseRangeBatch();
          requestAnimationFrame(deliver);
        };
        // The viewport request can start at the reading line. Include the
        // preceding question in this batch so it takes the day heading.
        probe.holdOrdinal(order.previous);
        deliver();
        probe.holdOrdinal(null);
      }
    },
    { latency, order },
  );
  await restHydrated(page);
}

interface RowPlace {
  readonly ordinal: number;
  readonly top: number;
}

/** The rows that show in the view, loaded or not, from the top down. */
async function rowsInView(page: Page): Promise<RowPlace[]> {
  return page.evaluate((scroll) => {
    const node = document.querySelector(scroll);
    if (node === null) return [];
    const view = node.getBoundingClientRect();
    return Array.from(
      node.querySelectorAll<HTMLElement>("[data-message-id], [data-ordinal]"),
    )
      .flatMap((row) => {
        const id = row.dataset.messageId;
        const ordinal =
          id === undefined
            ? Number(row.dataset.ordinal)
            : window.__chatScrollProbe.ordinalOf(id);
        const box = row.getBoundingClientRect();
        return ordinal === null ||
          box.bottom < view.top + 1 ||
          box.top > view.bottom
          ? []
          : [{ ordinal, top: box.top - view.top }];
      })
      .sort((a, b) => a.top - b.top);
  }, SCROLL);
}

for (const { latency, olderPageFirst } of [
  { latency: 50, olderPageFirst: false },
  { latency: 100, olderPageFirst: false },
  { latency: 50, olderPageFirst: true },
]) {
  test(`a reader in messages not loaded yet lands there in the other view (${String(latency)} ms${olderPageFirst ? ", older page first" : ""})`, async ({
    page,
  }) => {
    await readIntoUnloadedMessages(page, "");
    // Down to a message of the person's, which both views draw, just across the
    // top. The odd ordinals between are the bot's replies, which Focused omits.
    const nextOfPerson = async () =>
      (await rowsInView(page)).find(
        ({ ordinal, top }) => ordinal % 2 === 0 && top >= 0,
      );
    await expect
      .poll(async () => {
        const found = await nextOfPerson();
        if (found === undefined) {
          // A reply can fill the view. The message it answers is above it.
          await wheel(page, [-300], 3);
          await settle(page, 12);
        }
        return found;
      })
      .toBeDefined();
    const next = await nextOfPerson();
    if (next === undefined)
      throw new Error("no message of the person's in view");
    await wheel(page, [Math.round(next.top) + 10], 3);
    await settle(page, 12);
    const before = (await rowsInView(page)).at(0);
    if (before === undefined) throw new Error("no row at the reading line");
    expect(before.ordinal).toBe(next.ordinal);
    const key = `message-${String(next.ordinal)}`;
    expect(
      await page.evaluate(
        (id) => window.__chatScrollProbe.isPlaceholder(id),
        key,
      ),
    ).toBe(true);

    // A cold message can open the day until the page above it arrives.
    // Keep the text where it first painted in either delivery order.
    await installFrameReader(page);
    const track = await page.evaluateHandle(
      ({ scroll, key, ordinal, latency, olderPageFirst }) => {
        let adjusted: boolean | null = null;
        const frames: { row: number; text: number; heading: boolean }[] = [];
        // Nothing in view needs the rows above. Ask for them so the wait below can finish.
        const requestEarlier = (): void => {
          const probe = window.__chatScrollProbe;
          for (let row = ordinal - 4; row < ordinal; row += 1)
            probe.holdOrdinal(row);
          probe.holdOrdinal(null);
        };
        // The list can adjust scrollTop after its last style write. Replay
        // that adjustment after the first paint and keep the next batch
        // back until the following frame so it cannot mask a jump.
        const adjustAfterFirstPaint = (
          node: Element | null,
          frame: number,
        ): void => {
          if (adjusted !== null || !node || !frames[frame - 1]) return;
          const probe = window.__chatScrollProbe;
          const from = node.scrollTop;
          const fromEnd = node.scrollHeight - node.clientHeight;
          const to = from + 8;
          node.scrollTop = to;
          adjusted = node.scrollTop === to && probe.pendingRestore() !== null;
          node.dispatchEvent(
            new CustomEvent("legend-list-scroller-moved", {
              detail: { from, fromEnd, to, intended: to, cause: "offset" },
            }),
          );
          requestAnimationFrame(() => {
            requestEarlier();
            probe.releaseRanges();
          });
        };
        const stop = window.__inEveryFrame((frame) => {
          const node = document.querySelector(scroll);
          const row = node?.querySelector(
            `[data-message-id="${CSS.escape(key)}"]`,
          );
          const text = row?.querySelector("p");
          if (!text && !frames.length) return;
          // In the target-first cases, wait for its first paint before
          // answering requests for the earlier messages.
          if (olderPageFirst) adjustAfterFirstPaint(node, frame);
          else if (!frames.length) {
            requestEarlier();
            window.__chatScrollProbe.releaseRangesIn(latency);
          }
          const top = node?.getBoundingClientRect().top ?? NaN;
          frames[frame] = {
            row: (row?.getBoundingClientRect().top ?? NaN) - top,
            text: (text?.getBoundingClientRect().top ?? NaN) - top,
            heading: !!row?.querySelector("[data-courier-day-heading]"),
          };
        });
        return () => {
          stop();
          if (olderPageFirst && !adjusted)
            throw new Error("No list adjustment during the pending restore");
          return frames.filter(Boolean);
        };
      },
      { scroll: SCROLL, key, ordinal: next.ordinal, latency, olderPageFirst },
    );
    await switchWhileUnloaded(
      page,
      latency,
      olderPageFirst
        ? { olderFirst: key, previous: next.ordinal - 2 }
        : next.ordinal,
    );
    // Wait for both earlier messages, including the one that takes the
    // heading from the first predecessor.
    await page.waitForFunction((ordinal) => {
      const probe = window.__chatScrollProbe;
      return (
        probe.pendingRestore() === null &&
        probe
          .hydratedRange()
          ?.spans.some(
            (span) =>
              span.fromOrdinal <= ordinal - 4 && span.toOrdinal > ordinal,
          )
      );
    }, next.ordinal);
    await settle(page, 12);
    const frames = await track.evaluate((finish) => finish());
    const first = frames.at(0);
    if (!first) throw new Error("the message never painted");
    expect(Math.abs(first.row - before.top)).toBeLessThanOrEqual(40);
    expect(first.heading).toBe(!olderPageFirst);
    expect(frames.at(-1)?.heading).toBe(false);
    const tops = frames.map((frame) => frame.text);
    expect(
      Math.max(...tops) - Math.min(...tops),
      `${key} paragraph tops by frame: ${tops.join(", ")}`,
    ).toBeLessThanOrEqual(1);
    await expectInView(page, key);
    expect((await readView(page)).mode).toBe("free-scrolling");
  });
}

test("the other view opens where it was for a row with no name", async ({
  page,
}) => {
  const leftAt = await readIntoUnloadedMessages(page, "&skeletonChunkMs=60000");
  expect((await readView(page)).reading?.messageId).toBeNull();

  await switchWhileUnloaded(page, 50, null);

  expect(await topParagraph(page)).toBe(leftAt);
});

/** The view follows a streaming reply for `frames` frames, and is at its end
 *  after them. The list's height can jump for one frame while a view opens. */
async function expectFollowingEnd(page: Page, frames: number): Promise<void> {
  await expect
    .poll(async () => (await readView(page)).mode)
    .toBe("following-end");
  for (let frame = 0; frame < frames; frame += 1) {
    await nextFrames(page, 1);
    expect((await readView(page)).mode).toBe("following-end");
  }
  await expect
    .poll(async () => (await readView(page)).fromEnd, {
      message: "distance from the end",
    })
    .toBeLessThan(2);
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
  // Its landing is over once the match is lit; until then it takes the page
  // back from a wheel.
  await expect.poll(() => litMatches(page)).toBe(1);
  await pointAtTranscript(page);
  // Short of the top, where the folded old conversation's line stands.
  await wheel(page, [-200], 3);
  await nextFrames(page, 30);
  const messageId = await topMessageId(page, "starts");

  await eye.click();

  await expect(eye).toHaveAttribute("aria-pressed", "true");
  await expect(bar).toContainText("0 of 16");
  await nextFrames(page, 30);
  await expectInView(page, messageId);
  expect(await litMatches(page)).toBe(0);
  const topmost = await topMessageId(page, "shows");

  await input.press("Enter");

  await expect.poll(() => litMessageId(page)).toBe(topmost);
});
