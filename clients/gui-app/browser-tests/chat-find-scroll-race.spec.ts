import { expect, test, type JSHandle, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";
import { findBox, openFindFixture, reading } from "./support/page-find.ts";

/**
 * Real-browser coverage for the in-chat Find scrolling race
 * (`use-chat-find-controller.ts`'s `requestFindReveal`/`scheduleFindRevealStep`
 * gate against `issueFreeTimelineNavigation`'s `afterSettle`/`onCancelled`):
 * against `chat-find-scroll-model.tsx`'s real `ChatMessages` + `TileFindScope`
 * + `TileFindBar`, with real `requestAnimationFrame`/`scrollIntoView` timing
 * instead of a mocked `scrollToLocation`.
 *
 * The claim is the exact matched SENTENCE, not the find unit it lives in: a
 * needle reply's unit is one whole text segment, built far taller than the
 * fixture's viewport (`NEEDLE_UNIT_FILLER_PARAGRAPHS`), so a reveal that
 * lands only SOME part of the unit in view - the original bug's symptom -
 * is a real, catchable miss here, not a pass. One test drives both the
 * initial reveal and the find-next hop in sequence, so the heavy initial
 * app load (an unbundled dev-server boot of the real app) is paid once.
 */

declare global {
  interface Window {
    __chatFindScrollProbe?: { openFind: () => void };
  }
}

const SCROLL = '[data-testid="chat-messages-scroll"]';
const FIND_INPUT = 'input[aria-label="Find in tile"]';
const NEEDLE = "glimmerfrost";
const NEAR_SENTENCE =
  "The glimmerfrost marker sits inside this sentence, near turn five.";
const FAR_SENTENCE =
  "The glimmerfrost marker also sits inside this sentence, far below.";
/** Frames sampled per landing check: long enough to both catch the real
 *  settle and give a late, wrong correction room to show up. */
const LANDING_SAMPLE_FRAMES = 45;
/** The fixture's `composerOverlayHeight`. */
const MESSAGE_BOX_HEIGHT = 160;

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(fixture("chat-find-scroll-model"));
  await nextFrames(page, 6);
}

async function openFindAndSearch(page: Page, query: string): Promise<void> {
  await page.evaluate(() => window.__chatFindScrollProbe?.openFind());
  const input = page.locator(FIND_INPUT);
  await expect(input).toBeVisible();
  await input.fill(query);
  // Chat debounces a typed, non-empty query (`TYPED_FIND_QUERY_DEBOUNCE_MS`)
  // before it searches. Waiting for the real result-count label is the
  // actual "search completed" signal - not a guessed delay past the
  // debounce window.
  await expect(page.getByText(/^\d+ of \d+$/)).toBeVisible();
}

/**
 * Samples, once per animation frame for `frames` frames, whether `sentence`'s
 * own paragraph element sits FULLY inside the chat scroller's bounds (not
 * merely intersecting it, and not just its enclosing find unit). Sampled
 * entirely in-page so frame timing is real, not round-tripped through the
 * test process.
 */
async function sampleSentenceFullyInsideScroller(
  page: Page,
  sentence: string,
  frames: number,
): Promise<boolean[]> {
  return page.evaluate(
    async ({ sentence, frames, scrollSelector }) => {
      const scroller = document.querySelector<HTMLElement>(scrollSelector);
      if (scroller === null) throw new Error("no chat scroller mounted");
      // The far row can still be virtualized out of the DOM for the first
      // frame or two right after the hop issues - re-resolved every frame,
      // not looked up once, so that window counts as "not yet landed"
      // rather than a hard failure.
      const findTarget = (): HTMLElement | undefined =>
        Array.from(scroller.querySelectorAll("p")).find(
          (p) => p.textContent === sentence,
        );
      const samples: boolean[] = [];
      await new Promise<void>((resolve) => {
        let remaining = frames;
        const tick = (): void => {
          const target = findTarget();
          if (target === undefined) {
            samples.push(false);
          } else {
            const scrollerRect = scroller.getBoundingClientRect();
            const rect = target.getBoundingClientRect();
            samples.push(
              rect.top >= scrollerRect.top - 0.5 &&
                rect.bottom <= scrollerRect.bottom + 0.5,
            );
          }
          remaining -= 1;
          if (remaining <= 0) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      return samples;
    },
    { sentence, frames, scrollSelector: SCROLL },
  );
}

/**
 * Asserts the sampled window lands the sentence fully inside the scroller
 * and HOLDS it there for the rest of the window - a late re-issue that
 * scrolls it back out (a false, transient "landed") fails this exactly as
 * surely as never landing at all.
 */
function assertLandsAndHolds(samples: readonly boolean[]): void {
  const landedAt = samples.indexOf(true);
  expect(
    landedAt,
    `never landed in ${samples.length} frames`,
  ).toBeGreaterThanOrEqual(0);
  const afterLanding = samples.slice(landedAt);
  expect(
    afterLanding.every(Boolean),
    `left the scroller again after landing at frame ${landedAt}: ${JSON.stringify(samples)}`,
  ).toBe(true);
}

/**
 * Why the current match cannot be read where it stands, or `null` when it can.
 * `around` is words that stand around the expected match: the count label
 * changes before the new match is painted, while the last one is still lit.
 * Hit testing is what sees the find bar, the button to the latest message, a
 * fold's edge and an ellipsis alike. The message box is not in the fixture:
 * `MESSAGE_BOX_HEIGHT` is the room the page leaves for it.
 */
async function whatHidesTheMatch(
  page: Page,
  around: string,
): Promise<string | null> {
  return page.evaluate(
    ({ around, scrollSelector, boxHeight }) => {
      const active = [...CSS.highlights].find(([name]) =>
        name.startsWith("traycer-find-active"),
      )?.[1];
      const range = active === undefined ? undefined : [...active][0];
      if (!(range instanceof Range)) return "no match is painted";
      const scroller = document.querySelector<HTMLElement>(scrollSelector);
      const parent = range.startContainer.parentElement;
      if (scroller === null || parent === null) return "no transcript";
      if (!range.startContainer.textContent?.includes(around))
        return "another match is still the lit one";
      const { left, right, top, bottom } = range.getBoundingClientRect();
      if (right === left) return "the match is not drawn";
      if (bottom > scroller.getBoundingClientRect().bottom - boxHeight)
        return "under the message box";
      for (const x of [left + 1, right - 1]) {
        const hit = document.elementFromPoint(x, (top + bottom) / 2);
        if (hit !== parent)
          return `covered by ${hit?.outerHTML.slice(0, 120) ?? "nothing"}`;
      }
      return null;
    },
    { around, scrollSelector: SCROLL, boxHeight: MESSAGE_BOX_HEIGHT },
  );
}

test("every match ends where it can be read", async ({ page }) => {
  await open(page);
  await openFindAndSearch(page, "emberquill");
  // The chat opens at its end, with every match above.
  for (const [place, around] of [
    ["4 of 4", "Midway"],
    ["1 of 4", "about the"],
    ["2 of 4", "ends it"],
    ["3 of 4", "is folded"],
  ]) {
    await expect(page.getByText(place, { exact: true })).toBeVisible();
    await expect
      .poll(() => whatHidesTheMatch(page, around), { message: place })
      .toBeNull();
    await page.locator(FIND_INPUT).press("Enter");
  }
});

for (const [chat, turns] of [
  ["a chat that does not fill the view", 1],
  ["a long chat", 14],
] as const) {
  test(`a match in the first message of ${chat} can be read, and the message never moves for find`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(`${fixture("chat-find-scroll-model")}?turns=${turns}`);
    await nextFrames(page, 6);
    const first = page.getByText("Question 0:");
    await page.locator(SCROLL).evaluate((scroller) => {
      scroller.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -1, bubbles: true }),
      );
      scroller.scrollTop = 0;
    });
    await expect(first).toBeInViewport();
    const before = await first.boundingBox();
    const expectUnmoved = async (): Promise<void> => {
      await nextFrames(page, 10);
      expect(await first.boundingBox()).toEqual(before);
    };
    const openFindBar = async (): Promise<void> => {
      await page.evaluate(() => window.__chatFindScrollProbe?.openFind());
      await expect(page.locator(FIND_INPUT)).toBeVisible();
      await expectUnmoved();
    };

    await openFindBar();

    await openFindAndSearch(page, "Question 0");
    await expect.poll(() => whatHidesTheMatch(page, "Question 0")).toBeNull();
    await expectUnmoved();

    await page.getByRole("button", { name: "Close find" }).click();
    await expect(page.locator(FIND_INPUT)).toBeHidden();
    await expectUnmoved();

    await openFindBar();
  });
}

/** The painted current match's words, and the message they are in. */
async function litMatch(
  page: Page,
): Promise<{ readonly words: string; readonly messageId: string } | null> {
  return page.evaluate(() => {
    const active = [...CSS.highlights].find(([name]) =>
      name.startsWith("traycer-find-active"),
    )?.[1];
    const range = active === undefined ? undefined : [...active][0];
    if (!(range instanceof Range)) return null;
    const message =
      range.startContainer.parentElement?.closest<HTMLElement>(
        "[data-message-id]",
      );
    const messageId = message?.dataset.messageId;
    return messageId === undefined
      ? null
      : { words: range.toString(), messageId };
  });
}

async function expectLitWords(page: Page, typed: string): Promise<void> {
  await expect
    .poll(async () => (await litMatch(page))?.words.toLowerCase())
    .toBe(typed.toLowerCase());
}

interface LetterWatch {
  readonly stop: () => readonly number[];
}

/**
 * Samples, once per animation frame until stopped, the top of the first letter
 * of the match that is lit now. It holds on to the text node, not the
 * highlight, which may be painted anew between frames.
 */
async function watchLitLetter(page: Page): Promise<JSHandle<LetterWatch>> {
  return page.evaluateHandle((): LetterWatch => {
    const active = [...CSS.highlights].find(([name]) =>
      name.startsWith("traycer-find-active"),
    )?.[1];
    const range = active === undefined ? undefined : [...active][0];
    if (!(range instanceof Range)) throw new Error("no match is painted");
    const { startContainer, startOffset } = range;
    const letter = document.createRange();
    const tops: number[] = [];
    let frame = 0;
    const sample = (): void => {
      letter.setStart(startContainer, startOffset);
      letter.setEnd(startContainer, startOffset + 1);
      tops.push(letter.getBoundingClientRect().top);
      frame = requestAnimationFrame(sample);
    };
    sample();
    return {
      stop: () => {
        cancelAnimationFrame(frame);
        return tops;
      },
    };
  });
}

test("typing a word keeps the current match in the same message", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => window.__chatFindScrollProbe?.openFind());
  const input = page.locator(FIND_INPUT);
  await expect(input).toBeVisible();

  const messages: string[] = [];
  let typed = "";
  for (const letter of "Question") {
    typed += letter;
    await input.press(letter);
    // The lit words growing to what is typed is this letter's search, landed.
    await expectLitWords(page, typed);
    const lit = await litMatch(page);
    messages.push(lit?.messageId ?? "nothing lit");
  }

  // "Qu" is also in the "quick" of the reply above the question, so the match
  // moves on once, at the third letter, and rests there.
  const settled = messages.slice(2);
  expect(settled).toEqual(settled.map(() => settled[0]));
});

test("typing more of a match that stays never moves it, in any frame", async ({
  page,
}) => {
  await open(page);
  for (const [start, rest] of [
    // A short sentence in a reply far taller than the view.
    ["glimmerfrost", " mark"],
    // A note's line, cut by an ellipsis until the match is in it.
    ["about the emb", "erq"],
  ] as const) {
    await openFindAndSearch(page, start);
    await expectLitWords(page, start);
    await nextFrames(page, LANDING_SAMPLE_FRAMES);

    let typed: string = start;
    for (const letter of rest) {
      typed += letter;
      const watch = await watchLitLetter(page);
      await page.locator(FIND_INPUT).press(letter === " " ? "Space" : letter);
      await expectLitWords(page, typed);
      // Room for a late correction to show.
      await nextFrames(page, 20);
      const tops = await watch.evaluate((running) => running.stop());
      await watch.dispose();

      expect(tops.length).toBeGreaterThan(10);
      expect(
        tops.filter((top) => top !== tops[0]),
        `"${typed}" moved the match: ${tops.join(" ")}`,
      ).toEqual([]);
    }
  }
});

for (const [view, turns, query, first, next] of [
  ["conversation", 1, "what about this", "1 of 3", "2 of 3"],
  ["detailed", 14, NEEDLE, "2 of 2", "1 of 2"],
] as const) {
  test(`reopening Find in ${view} view counts the kept words and Enter goes to the next match`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await openFindFixture(
      page,
      `${fixture("chat-find-scroll-model")}?view=${view}&turns=${turns}`,
      {},
    );
    const input = findBox(page);
    await page.keyboard.press("ControlOrMeta+f");
    await expect(input).toBeFocused();
    await input.fill(query);
    await expect(reading(page)).toHaveText(first);
    if (turns > 1) await expect(page.getByText(FAR_SENTENCE)).toBeInViewport();

    await input.press("Escape");
    await expect(input).toBeHidden();
    await page.keyboard.press("ControlOrMeta+f");
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(query);
    await expect(reading(page)).toHaveText(first);
    await expectLitWords(page, query);
    await page.keyboard.press("Enter");
    await expect(reading(page)).toHaveText(next);
    if (turns > 1) {
      await expect(page.getByText(NEAR_SENTENCE)).toBeInViewport();
      await expect(page.getByText(FAR_SENTENCE)).not.toBeInViewport();
    }
  });
}

test("reveals the matched sentence nearest above the reader, holds it there, and a find-next hop to a second, distant occurrence does the same", async ({
  page,
}) => {
  await open(page);
  const scroll = page.locator(SCROLL);
  await expect(scroll).toBeVisible();

  // The chat opens at its end, with both occurrences above.
  await expect(page.getByText(FAR_SENTENCE)).not.toBeInViewport();

  await openFindAndSearch(page, NEEDLE);

  const farSamples = await sampleSentenceFullyInsideScroller(
    page,
    FAR_SENTENCE,
    LANDING_SAMPLE_FRAMES,
  );
  assertLandsAndHolds(farSamples);

  // After the first match lands and holds through the full 45-frame sample,
  // Enter requests the other occurrence in a different row farther up, which
  // must issue and land a brand-new real scroll.
  await page.locator(FIND_INPUT).press("Enter");

  const nearSamples = await sampleSentenceFullyInsideScroller(
    page,
    NEAR_SENTENCE,
    LANDING_SAMPLE_FRAMES,
  );
  assertLandsAndHolds(nearSamples);

  // The far occurrence scrolled out of view behind the hop - proof this is
  // a real second navigation, not a stale paint left over from the first.
  await expect(page.getByText(FAR_SENTENCE)).not.toBeInViewport();
});
