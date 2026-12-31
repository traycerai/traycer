import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

// In a bot's conversation every bubble, the person's and the bot's, shows its
// send time inside it, at the bottom-right. Whether it shares the last line of
// text or takes a line of its own, and whether anything moves when a bubble
// is hovered or the host accepts the last message, are claims about boxes,
// so a real browser decides them.

interface Box {
  readonly left: number;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-bubble-time")}${query}`);
  await page.waitForFunction(() => window.__bubbleTime?.ready === true);
  await expect(page.getByText("Sure, on it.")).toBeVisible();
  await expect(page.getByText("A short note")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

async function boxOf(target: Locator): Promise<Box> {
  const found = await target.boundingBox();
  if (found === null) throw new Error("the element has no box");
  return {
    left: found.x,
    top: found.y,
    bottom: found.y + found.height,
    height: found.height,
  };
}

/** The bot's bubble that holds `text`. */
function bubbleHolding(page: Page, text: string): Locator {
  return page.locator("[data-courier-bubble]").filter({ hasText: text });
}

/**
 * The rows' heights once the list has measured them: read a frame at a time
 * until five frames in a row agree, so a row still being measured is not
 * taken for one that moved.
 */
function settledRowHeights(page: Page): Promise<ReadonlyArray<number>> {
  return page.evaluate(async () => {
    const read = (): ReadonlyArray<number> =>
      [...document.querySelectorAll("[data-row-key]")].map(
        (row) => row.getBoundingClientRect().height,
      );
    let previous = read();
    for (let agreeing = 0, frames = 0; agreeing < 5; frames += 1) {
      if (frames > 300) throw new Error("the rows never settled");
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
      const now = read();
      agreeing = now.join() === previous.join() ? agreeing + 1 : 0;
      previous = now;
    }
    return previous;
  });
}

/** A status written as visible text; the hidden live region is not counted. */
function visibleStatus(page: Page): Locator {
  return page
    .getByText(/^(Sending|Setting up|Sent · waiting for)/u)
    .and(page.locator(":not(.sr-only)"));
}

function rowHeights(page: Page): Promise<ReadonlyArray<number>> {
  return page
    .locator("[data-row-key]")
    .evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().height),
    );
}

const VIEWPORTS = [
  { name: "desktop 1280x900", use: { viewport: { width: 1280, height: 900 } } },
  {
    name: "phone 390 wide",
    use: {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    },
  },
] as const;

for (const { name, use } of VIEWPORTS) {
  test.describe(name, () => {
    test.use(use);

    test("every bubble has a stamp holding a <time datetime>, the sending one too, with a bar and no status", async ({
      page,
    }) => {
      await open(page, "");

      // Counted by what makes a bubble, not by the stamp's own marks: the
      // bot's, and the person's.
      const bubbles = await page
        .locator("[data-courier-bubble], [data-user-message-display]")
        .count();
      expect(bubbles).toBeGreaterThan(1);
      const stamps = page.getByTestId("courier-bubble-stamp");
      await expect(stamps).toHaveCount(bubbles);
      await expect(stamps.locator("time")).toHaveCount(bubbles);
      for (const time of await stamps.locator("time").all()) {
        await expect(time).toHaveAttribute("datetime", /^\d{4}-\d\d-\d\dT/);
      }
      // The last message is not accepted: its stamp reads its time like the
      // others, and the bar marks it as on its way.
      await expect(stamps.last().locator("time")).toHaveCount(1);
      await expect(page.getByTestId("courier-sending-bar")).toHaveCount(1);
      await expect(visibleStatus(page)).toHaveCount(0);
    });

    test("a short bubble keeps its time on the text's line", async ({
      page,
    }) => {
      await open(page, "");
      const bubble = bubbleHolding(page, "Sure, on it.");
      await bubble.scrollIntoViewIfNeeded();

      // Read in one task, so a list still settling cannot move one box
      // between two reads.
      const read = await bubble.evaluate((node) => {
        const text = [...node.querySelectorAll("*")].find(
          (element) =>
            element.children.length === 0 &&
            element.textContent === "Sure, on it.",
        );
        const stamp = node.querySelector("[data-testid=courier-bubble-stamp]");
        if (text === undefined || stamp === null) throw new Error("no text");
        const style = getComputedStyle(node);
        const box = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, height: rect.height };
        };
        return {
          text: box(text),
          stamp: box(stamp),
          bubbleHeight: node.getBoundingClientRect().height,
          padding:
            parseFloat(style.paddingTop) +
            parseFloat(style.paddingBottom) +
            parseFloat(style.borderTopWidth) +
            parseFloat(style.borderBottomWidth),
        };
      });
      expect(read.stamp.top).toBeLessThan(read.text.bottom);
      expect(read.stamp.bottom).toBeGreaterThan(read.text.top);
      expect(read.bubbleHeight).toBeLessThanOrEqual(
        read.text.height + read.padding + 1,
      );
    });

    test("a bubble ending on a code block puts its time below the block", async ({
      page,
    }) => {
      await open(page, "");
      const bubble = bubbleHolding(page, "Here it is:");
      await bubble.scrollIntoViewIfNeeded();

      const read = await bubble.evaluate((node) => {
        const code = node.querySelector("pre");
        const stamp = node.querySelector("[data-testid=courier-bubble-stamp]");
        if (code === null || stamp === null) throw new Error("no code");
        return {
          codeBottom: code.getBoundingClientRect().bottom,
          stampTop: stamp.getBoundingClientRect().top,
        };
      });
      expect(read.stampTop).toBeGreaterThanOrEqual(read.codeBottom);
    });

    test("a bubble ending on a three-deep list keeps its time below the last words", async ({
      page,
    }) => {
      await open(page, "");
      const bubble = bubbleHolding(page, "Third level of the list");
      await bubble.scrollIntoViewIfNeeded();

      const read = await bubble.evaluate((node) => {
        const stamp = node.querySelector("[data-testid=courier-bubble-stamp]");
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        let lastText: Text | null = null;
        for (let next = walker.nextNode(); next; next = walker.nextNode()) {
          if (
            next instanceof Text &&
            next.data.trim() !== "" &&
            !stamp?.contains(next)
          ) {
            lastText = next;
          }
        }
        if (stamp === null || lastText === null) throw new Error("no text");
        const range = document.createRange();
        range.selectNodeContents(lastText);
        const words = range.getBoundingClientRect();
        const time = stamp.getBoundingClientRect();
        return {
          text: lastText.data.trim(),
          words: { top: words.top, bottom: words.bottom },
          overlaps:
            time.left < words.right &&
            time.right > words.left &&
            time.top < words.bottom &&
            time.bottom > words.top,
          stampTop: time.top,
        };
      });
      expect(read.text).toBe("Third level of the list");
      expect(read.overlaps).toBe(false);
      expect(read.stampTop).toBeGreaterThanOrEqual(read.words.bottom);
    });

    test("the last row keeps its height when the host accepts the message", async ({
      page,
    }) => {
      await open(page, "");
      const last = page.locator("[data-row-key]").last();
      await settledRowHeights(page);
      const before = (await boxOf(last)).height;

      await page.evaluate(() => {
        window.__bubbleTime?.accept();
      });

      await expect(page.getByTestId("courier-sending-bar")).toHaveCount(0);
      await expect(last.locator("time")).toHaveCount(1);
      await nextFrames(page, 3);
      expect((await boxOf(last)).height).toBe(before);
    });

    test("?timestamps=hidden shows no time and no status, and still the bar", async ({
      page,
    }) => {
      await open(page, "?timestamps=hidden");

      await expect(page.getByTestId("courier-sending-bar")).toHaveCount(1);
      await expect(visibleStatus(page)).toHaveCount(0);
      await expect(page.locator("time")).toHaveCount(0);
    });
  });
}

declare global {
  interface Window {
    __plainCodeHeight?: number;
  }
}

for (const { reply, query, language } of [
  { reply: "a reply without a turn ID", query: "", language: "ts" },
  {
    reply: "an unsupported language in a turn",
    query: "?unsupported",
    language: "haskell",
  },
]) {
  test(`${reply} keeps its code block height when highlighting loads`, async ({
    page,
  }) => {
    // The grammar can finish before open() returns. Capture the plain block
    // in the commit that inserts it, even if it lasts less than a frame.
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const block = document.querySelector(
          "[data-courier-bubble] [data-quote-code-block]",
        );
        if (!block?.querySelector("pre:not(.shiki)")) return;
        window.__plainCodeHeight = block.getBoundingClientRect().height;
        observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await open(page, query);
    const bubble = bubbleHolding(page, "Here it is:");
    const block = bubble.locator("[data-quote-code-block]").first();
    await expect(block).toHaveAttribute("data-language", language);
    await expect(
      bubble.locator('[data-language="ts"] pre.shiki'),
    ).toBeVisible();
    if (language === "haskell")
      await expect(block.locator("pre:not(.shiki)")).toBeVisible();
    const plain = await page.evaluate(() => window.__plainCodeHeight);
    expect(plain).toBeGreaterThan(0);
    expect((await boxOf(block)).height).toBe(plain);
  });
}

test("highlighted and plain code show at the block's own code size", async ({
  page,
}) => {
  await open(page, "?unsupported");
  const bubble = bubbleHolding(page, "Here it is:");
  for (const pre of ["pre.shiki", "pre:not(.shiki)"]) {
    // --text-code: the default 12px code size times 1.0833.
    await expect(bubble.locator(`${pre} code`)).toHaveCSS(
      "font-size",
      /^(13|12\.99\d*)px$/u,
    );
  }
});

test("plain code is drawn in the theme's text color", async ({ page }) => {
  await open(page, "?unsupported");
  const code = bubbleHolding(page, "Here it is:").locator(
    "pre:not(.shiki) code",
  );
  const foreground = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--color-foreground)";
    document.body.append(probe);
    const { color } = getComputedStyle(probe);
    probe.remove();
    return color;
  });
  await expect(
    bubbleHolding(page, "Here it is:").locator("pre.shiki"),
  ).toBeVisible();
  await expect(code).toHaveCSS("color", foreground);
});

test.describe("desktop hover", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("no row changes height when a bubble is hovered", async ({ page }) => {
    await open(page, "");
    const before = await settledRowHeights(page);
    const row = page
      .locator("[data-row-key]")
      .filter({ hasText: "Sure, on it." });

    await bubbleHolding(page, "Sure, on it.").hover();
    // The actions are interactive, not just laid out, once the hover landed.
    const reply = row.getByRole("button", { name: "Reply" }).first();
    await expect(reply).toBeVisible();
    await expect
      .poll(() =>
        reply.evaluate((node) => {
          const style = getComputedStyle(node);
          return style.opacity === "1" && style.pointerEvents !== "none";
        }),
      )
      .toBe(true);
    await nextFrames(page, 3);

    expect(await rowHeights(page)).toEqual(before);
  });
});

/** A sentence repeated and cut to a length, so one more character moves the wrap. */
const SENTENCE =
  "The build runs the unit suite and then the browser suite once each, and the report lists anything slower than before. ";

interface Settling {
  readonly length: number;
  readonly flips: number;
  readonly heightChanges: number;
}

/**
 * For each length from `from` to `to`, gives the last message that text and
 * watches its row for a few frames, counting how often Show more comes or
 * goes and how often the row's height changes. Run in one `evaluate`, a frame
 * at a time, so a long sweep stays inside the test's budget.
 */
function unsettledLengths(
  page: Page,
  range: { readonly from: number; readonly to: number },
): Promise<ReadonlyArray<Settling>> {
  return page.evaluate(
    async ({ from, to, sentence, frames }) => {
      const frame = (): Promise<void> =>
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      // The disclosure by its name: "Message details" is also aria-expanded.
      const hasShowMore = (row: Element): boolean =>
        [...row.querySelectorAll("button")].some((button) =>
          /Show (more|less)/u.test(
            button.getAttribute("aria-label") ?? button.textContent,
          ),
        );
      const rows = document.querySelectorAll("[data-row-key]");
      if (rows.length === 0) throw new Error("no row");
      const last = rows[rows.length - 1];
      const unsettled: Settling[] = [];
      for (let length = from; length <= to; length += 1) {
        window.__bubbleTime?.setLastText(
          sentence
            .repeat(Math.ceil(length / sentence.length) + 1)
            .slice(0, length)
            .trimEnd(),
        );
        await frame();
        await frame();
        let toggle = hasShowMore(last);
        let height = last.getBoundingClientRect().height;
        let flips = 0;
        let heightChanges = 0;
        for (let seen = 0; seen < frames; seen += 1) {
          await frame();
          const now = hasShowMore(last);
          const nowHeight = last.getBoundingClientRect().height;
          if (now !== toggle) flips += 1;
          if (nowHeight !== height) heightChanges += 1;
          toggle = now;
          height = nowHeight;
        }
        if (flips > 0 || heightChanges > 0) {
          unsettled.push({ length, flips, heightChanges });
        }
      }
      return unsettled;
    },
    { ...range, sentence: SENTENCE, frames: 10 },
  );
}

// A person's message just under the clamp's height used to flip Show more on
// and off every frame, because the room kept for the time depended on it.
const CLAMP_BANDS = [
  {
    name: "phone 390 wide",
    use: {
      viewport: { width: 390, height: 900 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    },
    range: { from: 174, to: 190 },
  },
  {
    name: "desktop 1000 wide",
    use: { viewport: { width: 1000, height: 900 } },
    range: { from: 380, to: 398 },
  },
] as const;

for (const { name, use, range } of CLAMP_BANDS) {
  test.describe(`${name}, a message around the clamp`, () => {
    test.use(use);

    test("neither flips Show more nor moves its row, accepted", async ({
      page,
    }) => {
      await open(page, "");
      await page.evaluate(() => {
        window.__bubbleTime?.accept();
      });
      await expect(page.getByTestId("courier-sending-bar")).toHaveCount(0);

      expect(await unsettledLengths(page, range)).toEqual([]);
    });
  });
}

/**
 * The height of the last row for each length from `from` to `to`, once the
 * frame after the text lands has settled it.
 */
function lastRowHeights(
  page: Page,
  range: { readonly from: number; readonly to: number },
): Promise<ReadonlyArray<number>> {
  return page.evaluate(
    async ({ from, to, sentence }) => {
      const frame = (): Promise<void> =>
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      const rows = document.querySelectorAll("[data-row-key]");
      if (rows.length === 0) throw new Error("no row");
      const last = rows[rows.length - 1];
      const heights: number[] = [];
      const textOf = (length: number): string =>
        sentence
          .repeat(Math.ceil(length / sentence.length) + 1)
          .slice(0, length)
          .trimEnd();
      // The first text of a sweep lands over whatever the row held before.
      window.__bubbleTime?.setLastText(textOf(from));
      for (let seen = 0; seen < 4; seen += 1) await frame();
      for (let length = from; length <= to; length += 1) {
        window.__bubbleTime?.setLastText(textOf(length));
        await frame();
        heights.push(last.getBoundingClientRect().height);
      }
      return heights;
    },
    { ...range, sentence: SENTENCE },
  );
}

// While the message is on its way its bubble holds its time and the bar, so a
// message the host accepts does not change height, whatever its length wraps
// to, whatever the state and whatever the clock's width.
const ACCEPT_CASES = [
  { name: "Sending", query: "", locale: "en-US" },
  {
    name: "Setting up",
    query: "?status=Setting%20up",
    locale: "en-US",
  },
  { name: "Waiting", query: "?status=Sent", locale: "en-US" },
  { name: "Sending, a 24-hour clock", query: "", locale: "de-DE" },
] as const;

for (const { name, query, locale } of ACCEPT_CASES) {
  test.describe(`phone 390 wide, ${name}`, () => {
    test.use({
      viewport: { width: 390, height: 900 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
      locale,
    });

    test("the last row has the same height at every length once the host accepts the message", async ({
      page,
    }) => {
      await open(page, query);
      await expect(page.getByTestId("courier-sending-bar")).toHaveCount(1);
      const range = { from: 10, to: 200 };
      const sending = await lastRowHeights(page, range);

      await page.evaluate(() => {
        window.__bubbleTime?.accept();
      });
      await expect(page.getByTestId("courier-sending-bar")).toHaveCount(0);
      const accepted = await lastRowHeights(page, range);

      const moved = sending.flatMap((before, index) =>
        before === accepted[index]
          ? []
          : [{ length: range.from + index, before, after: accepted[index] }],
      );
      expect(moved).toEqual([]);
    });
  });
}

test.describe("desktop, a bubble ending on a quote", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("keeps its quote's closing mark and puts its time on a line after the quote", async ({
    page,
  }) => {
    await open(page, "");
    const bubble = bubbleHolding(page, "Nothing runs slower than before.");
    await bubble.scrollIntoViewIfNeeded();

    const read = await bubble.evaluate((node) => {
      const paragraph = node.querySelector("blockquote p");
      const stamp = node.querySelector("[data-testid=courier-bubble-stamp]");
      if (!paragraph || !stamp) throw new Error("no quote");
      const text = document.createRange();
      text.selectNodeContents(paragraph);
      return {
        after: getComputedStyle(paragraph, "::after").content,
        textBottom: text.getBoundingClientRect().bottom,
        stampTop: stamp.getBoundingClientRect().top,
      };
    });
    expect(read.after).toBe("close-quote");
    expect(read.stampTop).toBeGreaterThanOrEqual(read.textBottom);
  });
});

test.describe("phone 390 wide, times hidden", () => {
  test.use({
    viewport: { width: 390, height: 500 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("a reader scrolled up keeps the row they read when the host accepts", async ({
    page,
  }) => {
    await open(page, "?timestamps=hidden");
    await settledRowHeights(page);
    const list = page.getByTestId("chat-messages-scroll");
    const last = page.locator("[data-row-key]").last();
    const reading = page
      .locator("[data-row-key]")
      .filter({ hasText: "Sure, on it." });

    // A reader's own wheel: a script's scrollTop on a list pinned to its end
    // is taken back by the list's follow latch.
    const frame = await boxOf(list);
    await page.mouse.move(frame.left + 100, frame.top + frame.height / 2);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -3000 }], 0);
    // The last row is out of view, below the list's frame, or unmounted.
    await expect
      .poll(async () =>
        (await last.count()) === 0
          ? true
          : (await boxOf(last)).top > frame.bottom,
      )
      .toBe(true);
    await expect(reading).toBeVisible();
    const before = (await boxOf(reading)).top;

    await page.evaluate(() => {
      window.__bubbleTime?.accept();
    });
    await expect(page.getByTestId("courier-sending-bar")).toHaveCount(0);
    // The row that carried the bar may be unmounted: a short window with
    // nothing to await, in which a release that jumps what is read would show.
    await nextFrames(page, 5);

    expect(Math.abs((await boxOf(reading)).top - before)).toBeLessThanOrEqual(
      1,
    );
  });

  test("a message of 177 characters shows Show more only while its text is clipped", async ({
    page,
  }) => {
    await open(page, "?timestamps=hidden");
    await page.evaluate((text) => {
      window.__bubbleTime?.setLastText(text);
    }, SENTENCE.repeat(2).slice(0, 177).trimEnd());
    await nextFrames(page, 6);
    await expect(page.getByTestId("courier-sending-bar")).toHaveCount(1);

    await page.evaluate(() => {
      window.__bubbleTime?.accept();
    });
    await expect(page.getByTestId("courier-sending-bar")).toHaveCount(0);
    await nextFrames(page, 10);

    const read = await page
      .locator("[data-row-key]")
      .last()
      .evaluate((row) => {
        const content = row.querySelector("[data-chat-find-unit]");
        if (content === null) throw new Error("no content");
        const toggles = [...row.querySelectorAll("button")].filter((button) =>
          /Show (more|less)/u.test(button.textContent),
        );
        return {
          toggles: toggles.length,
          clipped: content.scrollHeight > content.clientHeight,
        };
      });
    expect(read.toggles === 0 || read.clipped).toBe(true);
  });
});
