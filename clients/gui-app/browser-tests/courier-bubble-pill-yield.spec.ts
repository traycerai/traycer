import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, capsuleOf, groupOf } from "./support/courier-bubble-line.ts";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const BUBBLE = "[data-courier-bubble], [data-courier-bubble-box]";
const CONTROLS =
  'a[href], button, summary, input, select, textarea, [role="button"], [role="link"], [data-courier-author-name], [data-courier-capsule-stop]';

async function openRoom(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("courier-bubble-line-room")}${query}`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator(SCROLLER)).toBeVisible();
  await nextFrames(page, 6);
}

async function alignTop(
  page: Page,
  target: Locator,
  top: number,
): Promise<void> {
  if ((await target.count()) === 0) {
    const scroller = page.locator(SCROLLER);
    await scroller.evaluate((element) => (element.scrollTop = 0));
    // The offset resets before the virtual list mounts its first rows.
    await expect(
      scroller.locator('[data-row-key][data-message-id="message-0"]').first(),
    ).toBeInViewport();
    await expect
      .poll(
        async () => {
          if (await target.isVisible()) return true;
          await scroller.evaluate((element) =>
            element.scrollBy({ top: element.clientHeight / 2 }),
          );
          return false;
        },
        {
          intervals: [100],
          message: "The transcript did not render the target while scrolling",
        },
      )
      .toBe(true);
  }
  await expect(target).toBeVisible();
  const delta = await target.evaluate((element, desiredTop) => {
    const scroller = element.closest('[data-testid="chat-messages-scroll"]');
    if (!(scroller instanceof HTMLElement)) throw new Error("no transcript");
    return element.getBoundingClientRect().top - desiredTop;
  }, top);
  await page.locator(SCROLLER).evaluate((element, scrollBy) => {
    element.scrollTop += scrollBy;
  }, delta);
  // Callers move the pointer by coordinates as soon as the row settles.
  let previousTop: number | undefined;
  await expect
    .poll(async () => {
      const currentTop = await target.evaluate(
        (element) => element.getBoundingClientRect().top,
      );
      const settled = currentTop === previousTop;
      previousTop = currentTop;
      return settled && Math.abs(currentTop - top) <= 1;
    })
    .toBe(true);
}

async function alignBubble(
  page: Page,
  text: string,
  top: number,
): Promise<{
  readonly group: Locator;
  readonly bubble: Locator;
  readonly line: Locator;
}> {
  const group = groupOf(page, text);
  const bubble = group.locator(BUBBLE).first();
  await alignTop(page, bubble, top);
  return { group, bubble, line: capsuleOf(group) };
}

async function clickAt(page: Page, x: number, y: number): Promise<void> {
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}

async function expectCapsuleShown(line: Locator): Promise<void> {
  await expect
    .poll(() => line.evaluate((element) => getComputedStyle(element).opacity))
    .toBe("1");
}

async function rowHeights(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll<HTMLElement>("[data-row-key]")).map(
        (row) => [
          row.getAttribute("data-row-key") ?? "",
          row.getBoundingClientRect().height,
        ],
      ),
    ),
  );
}

async function linkKeyIntersections(
  page: Page,
): Promise<ReadonlyArray<{ readonly link: string; readonly key: string }>> {
  return page.evaluate(() => {
    const overlaps: { link: string; key: string }[] = [];
    const links = document.querySelectorAll<HTMLAnchorElement>(
      "[data-courier-bubble] a[href]",
    );
    const lines = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid="courier-bubble-line"]',
      ),
    ).filter(
      (line) =>
        line.isConnected && getComputedStyle(line).visibility === "visible",
    );
    const keyHitsLink = (key: HTMLElement, linkRect: DOMRect): boolean => {
      const keyRect = key.getBoundingClientRect();
      const left = Math.max(keyRect.left, linkRect.left);
      const right = Math.min(keyRect.right, linkRect.right);
      const top = Math.max(keyRect.top, linkRect.top);
      const bottom = Math.min(keyRect.bottom, linkRect.bottom);
      if (right <= left || bottom <= top) return false;
      return (
        document
          .elementFromPoint((left + right) / 2, (top + bottom) / 2)
          ?.closest("button") === key
      );
    };
    for (const line of lines) {
      for (const key of line.querySelectorAll<HTMLElement>("button")) {
        if (getComputedStyle(key).pointerEvents === "none") continue;
        for (const link of links) {
          if (
            Array.from(link.getClientRects()).some((rect) =>
              keyHitsLink(key, rect),
            )
          )
            overlaps.push({
              link: link.textContent.trim(),
              key: key.getAttribute("aria-label") ?? "",
            });
        }
      }
    }
    return overlaps;
  });
}

async function openLinkedRoom(
  page: Page,
  lateScope: boolean,
): Promise<{
  readonly group: Locator;
  readonly bubble: Locator;
  readonly line: Locator;
  readonly link: Locator;
}> {
  await page.setViewportSize({ width: 1280, height: 540 });
  const suffix = lateScope ? "&scope=late" : "";
  await openRoom(page, `?scene=side&extra=1&react=1&width=390${suffix}`);
  const group = groupOf(page, "Linked: read the notes first");
  const bubble = group.locator(BUBBLE).first();
  const scroller = page.locator(SCROLLER);
  const list = await scroller.boundingBox();
  if (list === null) throw new Error("no transcript bounds");
  await alignTop(page, bubble, list.y + 14);
  const link = group
    .locator("[data-courier-bubble] a[href]")
    .filter({ hasText: "the notes" })
    .first();
  await expect(link).toBeVisible();
  const box = await bubble.boundingBox();
  if (box === null) throw new Error("the linked bubble has no box");
  await page.mouse.move(box.x + 30, box.y + box.height - 10);
  const line = capsuleOf(group);
  if (lateScope) {
    await expect(line).toHaveCount(0);
    await page.evaluate(() => window.__courierBubbleLineRoom?.bindScope());
  }
  await expect(line).toHaveCount(1);
  await expect
    .poll(() =>
      line.evaluate(
        (element) =>
          element.hasAttribute("data-yield") ||
          getComputedStyle(element).opacity === "1",
      ),
    )
    .toBe(true);
  return { group, bubble, line, link };
}

async function wheelAndCheckLinkedKeys(page: Page): Promise<void> {
  const scroller = page.locator(SCROLLER);
  // From the bubble's top 14px under the list's top, 20 steps carry the first
  // line's link across the held keys' whole height.
  for (let step = 0; step < 20; step += 1) {
    const before = await scroller.evaluate((element) => element.scrollTop);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: 1 }], 0);
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(before + 1);
    expect(
      await linkKeyIntersections(page),
      `a hittable capsule key overlaps a link after wheel step ${step + 1}`,
    ).toEqual([]);
  }
}

type RunningLinkInspection = {
  readonly height: number;
  readonly point: { readonly x: number; readonly y: number } | null;
  readonly fragments: ReadonlyArray<{
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
  }>;
  readonly overlap: {
    readonly key: string;
    readonly fragment: number;
    readonly keyLeft: number;
    readonly keyRight: number;
    readonly keyTop: number;
    readonly keyBottom: number;
    readonly width: number;
  } | null;
  readonly keyOverlaps: ReadonlyArray<{
    readonly key: string;
    readonly fragment: number;
    readonly point: { readonly x: number; readonly y: number };
    readonly keyLeft: number;
    readonly keyRight: number;
    readonly keyTop: number;
    readonly keyBottom: number;
    readonly width: number;
  }>;
};

async function inspectRunningLink(
  group: Locator,
): Promise<RunningLinkInspection> {
  return group.evaluate(async (element) => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    const bubble = element.querySelector<HTMLElement>("[data-courier-bubble]");
    const link = bubble?.querySelector<HTMLAnchorElement>("a[href]");
    const line = element.querySelector<HTMLElement>(
      '[data-testid="courier-bubble-line"]',
    );
    if (bubble === null || line === null)
      throw new Error("expected the running bubble and actions");
    if (link === null || link === undefined)
      return {
        height: bubble.getBoundingClientRect().height,
        point: null,
        fragments: [],
        overlap: null,
        keyOverlaps: [],
      };
    const fragments = Array.from(link.getClientRects()).map((rect) => ({
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
    }));
    const keyOverlaps: {
      key: string;
      fragment: number;
      point: { x: number; y: number };
      keyLeft: number;
      keyRight: number;
      keyTop: number;
      keyBottom: number;
      width: number;
    }[] = [];
    for (const key of line.querySelectorAll<HTMLElement>("button")) {
      const keyBox = key.getBoundingClientRect();
      for (const [fragment, linkBox] of Array.from(
        link.getClientRects(),
      ).entries()) {
        const left = Math.max(keyBox.left, linkBox.left);
        const right = Math.min(keyBox.right, linkBox.right);
        const top = Math.max(keyBox.top, linkBox.top);
        const bottom = Math.min(keyBox.bottom, linkBox.bottom);
        if (right - left <= 2 || bottom - top <= 2) continue;
        keyOverlaps.push({
          key: key.getAttribute("aria-label") ?? "",
          fragment,
          point: { x: (left + right) / 2, y: (top + bottom) / 2 },
          keyLeft: keyBox.left,
          keyRight: keyBox.right,
          keyTop: keyBox.top,
          keyBottom: keyBox.bottom,
          width: right - left,
        });
      }
    }
    const overlap = keyOverlaps.length === 0 ? null : keyOverlaps[0];
    return {
      height: bubble.getBoundingClientRect().height,
      point: overlap === null ? null : overlap.point,
      fragments,
      overlap,
      keyOverlaps,
    };
  });
}

function keySampleHitsLink(
  key: RunningLinkInspection["keyOverlaps"][number],
  link: RunningLinkInspection["fragments"][number],
): boolean {
  const middle = (key.keyLeft + key.keyRight) / 2;
  const points: ReadonlyArray<readonly [number, number]> = [
    [middle, (key.keyTop + key.keyBottom) / 2],
    [key.keyLeft + 1, key.keyTop + 1],
    [middle, key.keyTop + 1],
    [key.keyRight - 1, key.keyTop + 1],
    [key.keyLeft + 1, key.keyBottom - 1],
    [middle, key.keyBottom - 1],
    [key.keyRight - 1, key.keyBottom - 1],
  ];
  return points.some(
    ([x, y]) =>
      x >= link.left && x <= link.right && y >= link.top && y <= link.bottom,
  );
}

type RunningLinkSubject = {
  readonly group: Locator;
  readonly bubble: Locator;
  readonly line: Locator;
  readonly words: string[];
  readonly height: number;
};

async function prepareRunningMessage(
  page: Page,
  words: string[],
): Promise<RunningLinkSubject> {
  await page.setViewportSize({ width: 1280, height: 420 });
  await openRoom(page, "?scene=side&extra=1&react=1&width=390");
  const plainText = `Running: ${words.join(" ")}`;
  await page.evaluate((text) => {
    window.__courierBubbleLineRoom?.setRunningText(text);
  }, plainText);
  const group = groupOf(page, "Running: word0");
  const bubble = group.locator("[data-courier-bubble]").first();
  await expect(bubble).toBeVisible();
  await bubble.scrollIntoViewIfNeeded();
  const scroller = page.locator(SCROLLER);
  await bubble.evaluate((element) => {
    const list = element.closest<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (list === null) throw new Error("expected the transcript scroller");
    list.scrollTop +=
      element.getBoundingClientRect().top -
      list.getBoundingClientRect().top +
      80;
  });
  await expect
    .poll(() =>
      bubble.evaluate((element) => {
        const list = element.closest<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        if (list === null) throw new Error("expected transcript scroller");
        return Math.abs(
          element.getBoundingClientRect().top -
            list.getBoundingClientRect().top +
            80,
        );
      }),
    )
    .toBeLessThanOrEqual(1);
  const listBox = await scroller.boundingBox();
  const bubbleBox = await bubble.boundingBox();
  if (listBox === null || bubbleBox === null)
    throw new Error("expected running bubble and transcript bounds");
  await page.mouse.move(bubbleBox.x + 30, listBox.y + listBox.height - 30);
  const line = capsuleOf(group);
  await expectCapsuleShown(line);
  await expect
    .poll(() =>
      line.evaluate((element) => {
        const list = element.closest<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        if (list === null) throw new Error("expected transcript scroller");
        return Math.abs(
          element.getBoundingClientRect().top -
            list.getBoundingClientRect().top,
        );
      }),
    )
    .toBeLessThanOrEqual(1);
  const initial = await inspectRunningLink(group);
  expect(initial.height).toBeGreaterThan(600);
  await page.evaluate(() => {
    window.__linkClicks = 0;
  });
  await bubble.evaluate((element) => {
    element.addEventListener(
      "click",
      (event) => {
        if (!(event.target instanceof Element)) return;
        if (event.target.closest("a[href]") === null) return;
        event.preventDefault();
        window.__linkClicks = (window.__linkClicks ?? 0) + 1;
      },
      true,
    );
  });
  return { group, bubble, line, words, height: initial.height };
}

async function rewriteRunningMessage(
  page: Page,
  subject: RunningLinkSubject,
  text: string,
): Promise<RunningLinkInspection> {
  await page.evaluate((message) => {
    window.__courierBubbleLineRoom?.setRunningText(message);
  }, text);
  const inspection = await inspectRunningLink(subject.group);
  expect(Math.abs(inspection.height - subject.height)).toBeLessThanOrEqual(0.5);
  expect(
    await linkKeyIntersections(page),
    "a hittable capsule key owns part of the link",
  ).toEqual([]);
  return inspection;
}

async function clickRunningLink(
  page: Page,
  point: { readonly x: number; readonly y: number },
  expectedText: string,
): Promise<void> {
  const hitLink = await page.evaluate(
    ({ x, y, text }) =>
      document.elementFromPoint(x, y)?.closest("a[href]")?.textContent === text,
    { ...point, text: expectedText },
  );
  expect(hitLink).toBe(true);
  await page.mouse.click(point.x, point.y);
  expect(await page.evaluate(() => window.__linkClicks ?? 0)).toBe(1);
  expect(
    await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
  ).toBe(null);
}

async function findPartialLinkCandidate(
  bubble: Locator,
  edge: "left" | "right",
): Promise<{
  readonly index: number;
  readonly before: string;
  readonly linked: string;
  readonly after: string;
  readonly key: string;
}> {
  return bubble.evaluate((element, side) => {
    const group = element.closest<HTMLElement>("[data-courier-bubble-group]");
    const line = group?.querySelector<HTMLElement>(
      '[data-testid="courier-bubble-line"]',
    );
    if (!(group instanceof HTMLElement) || !(line instanceof HTMLElement))
      throw new Error("expected running capsule");
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const textNode = walker.nextNode();
    if (!(textNode instanceof Text)) throw new Error("expected running text");
    const words = Array.from(textNode.textContent.matchAll(/word\d+/g));
    const keys = Array.from(line.querySelectorAll<HTMLElement>("button"));
    const sampleHits = (key: DOMRect, link: DOMRect): boolean => {
      const middle = (key.left + key.right) / 2;
      const points: ReadonlyArray<readonly [number, number]> = [
        [middle, (key.top + key.bottom) / 2],
        [key.left + 1, key.top + 1],
        [middle, key.top + 1],
        [key.right - 1, key.top + 1],
        [key.left + 1, key.bottom - 1],
        [middle, key.bottom - 1],
        [key.right - 1, key.bottom - 1],
      ];
      return points.some(
        ([x, y]) =>
          x >= link.left &&
          x <= link.right &&
          y >= link.top &&
          y <= link.bottom,
      );
    };
    const rectFor = (start: number, end: number): DOMRect => {
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      return range.getBoundingClientRect();
    };
    const otherKeyOverlap = (keyElement: HTMLElement, rect: DOMRect): boolean =>
      keys.some((other) => {
        if (other === keyElement) return false;
        const otherRect = other.getBoundingClientRect();
        return (
          rect.left < otherRect.right &&
          otherRect.left < rect.right &&
          rect.top < otherRect.bottom &&
          otherRect.top < rect.bottom
        );
      });
    const rectFits = (key: DOMRect, rect: DOMRect): boolean => {
      const verticalOverlap = rect.top < key.bottom && key.top < rect.bottom;
      const edgeOverlap =
        side === "left"
          ? rect.left < key.left &&
            rect.right > key.left + 2 &&
            rect.right < key.left + 8
          : rect.left < key.right - 2 &&
            rect.left > key.right - 8 &&
            rect.right > key.right;
      return verticalOverlap && edgeOverlap && !sampleHits(key, rect);
    };
    const findInWord = (
      keyElement: HTMLElement,
      key: DOMRect,
      word: RegExpMatchArray,
      index: number,
    ): {
      readonly index: number;
      readonly before: string;
      readonly linked: string;
      readonly after: string;
      readonly key: string;
    } | null => {
      const wordIndex = word.index;
      if (wordIndex === undefined) return null;
      for (let start = 0; start < word[0].length; start += 1) {
        for (let end = start + 1; end <= word[0].length; end += 1) {
          const rect = rectFor(wordIndex + start, wordIndex + end);
          if (rectFits(key, rect) && !otherKeyOverlap(keyElement, rect))
            return {
              index,
              before: word[0].slice(0, start),
              linked: word[0].slice(start, end),
              after: word[0].slice(end),
              key: keyElement.getAttribute("aria-label") ?? "",
            };
        }
      }
      return null;
    };
    const findForKey = (
      keyElement: HTMLElement,
    ): {
      readonly index: number;
      readonly before: string;
      readonly linked: string;
      readonly after: string;
      readonly key: string;
    } | null => {
      if (getComputedStyle(keyElement).pointerEvents === "none") return null;
      const key = keyElement.getBoundingClientRect();
      for (let index = 0; index < words.length; index += 1) {
        const word = words[index];
        const candidate = findInWord(keyElement, key, word, index);
        if (candidate !== null) return candidate;
      }
      return null;
    };
    const candidate = keys.map(findForKey).find((entry) => entry !== null);
    if (candidate !== undefined) return candidate;
    throw new Error(`no measured link fits the ${side} edge of a key`);
  }, edge);
}

async function findWrappedLinkCandidate(bubble: Locator): Promise<{
  readonly before: string;
  readonly linked: string;
  readonly after: string;
  readonly key: string;
  readonly lineRight: number;
}> {
  return bubble.evaluate((element) => {
    const group = element.closest<HTMLElement>("[data-courier-bubble-group]");
    const line = group?.querySelector<HTMLElement>(
      '[data-testid="courier-bubble-line"]',
    );
    if (!(group instanceof HTMLElement) || !(line instanceof HTMLElement))
      throw new Error("expected running capsule");
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const textNode = walker.nextNode();
    if (!(textNode instanceof Text)) throw new Error("expected running text");
    const source = textNode.textContent;
    const words = Array.from(source.matchAll(/word\d+/g));
    const tokens = words.map((word) => {
      const range = document.createRange();
      range.setStart(textNode, word.index);
      range.setEnd(textNode, word.index + word[0].length);
      return {
        word: word[0],
        start: word.index,
        box: range.getBoundingClientRect(),
      };
    });
    const keys = Array.from(line.querySelectorAll<HTMLElement>("button"));
    const sampleHits = (key: DOMRect, link: DOMRect): boolean => {
      const middle = (key.left + key.right) / 2;
      const points: ReadonlyArray<readonly [number, number]> = [
        [middle, (key.top + key.bottom) / 2],
        [key.left + 1, key.top + 1],
        [middle, key.top + 1],
        [key.right - 1, key.top + 1],
        [key.left + 1, key.bottom - 1],
        [middle, key.bottom - 1],
        [key.right - 1, key.bottom - 1],
      ];
      return points.some(
        ([x, y]) =>
          x >= link.left &&
          x <= link.right &&
          y >= link.top &&
          y <= link.bottom,
      );
    };
    const intersectsAnotherKey = (
      keyElement: HTMLElement,
      rect: DOMRect,
    ): boolean =>
      keys.some((other) => {
        if (other === keyElement) return false;
        const otherRect = other.getBoundingClientRect();
        return (
          rect.left < otherRect.right &&
          otherRect.left < rect.right &&
          rect.top < otherRect.bottom &&
          otherRect.top < rect.bottom
        );
      });
    const candidateForSpan = (
      keyElement: HTMLElement,
      key: DOMRect,
      startToken: (typeof tokens)[number],
      endToken: (typeof tokens)[number],
    ) => {
      for (let length = 1; length <= endToken.word.length; length += 1) {
        const end = endToken.start + length;
        const range = document.createRange();
        range.setStart(textNode, startToken.start);
        range.setEnd(textNode, end);
        const fragments = Array.from(range.getClientRects());
        if (fragments.length !== 2) continue;
        const first = fragments[0];
        const second = fragments[1];
        const endsAtKey =
          second.top < key.bottom &&
          second.bottom > key.top &&
          second.right > key.left + 2 &&
          second.left < key.right - 2;
        if (
          first.bottom > key.top ||
          !endsAtKey ||
          sampleHits(key, second) ||
          intersectsAnotherKey(keyElement, second)
        )
          continue;
        const lineRight = Math.max(
          ...tokens
            .filter((token) => Math.abs(token.box.top - first.top) < 1)
            .map((token) => token.box.right),
        );
        if (Math.abs(first.right - lineRight) > 1) continue;
        return {
          before: source.slice(0, startToken.start),
          linked: source.slice(startToken.start, end),
          after: source.slice(end),
          key: keyElement.getAttribute("aria-label") ?? "",
          lineRight,
        };
      }
      return null;
    };
    const candidateForStart = (
      keyElement: HTMLElement,
      key: DOMRect,
      startToken: (typeof tokens)[number],
      startIndex: number,
    ) => {
      for (
        let endIndex = startIndex + 1;
        endIndex < tokens.length;
        endIndex += 1
      ) {
        const endToken = tokens[endIndex];
        if (endToken.box.top >= key.bottom) continue;
        const candidate = candidateForSpan(
          keyElement,
          key,
          startToken,
          endToken,
        );
        if (candidate !== null) return candidate;
      }
      return null;
    };
    const candidateForKey = (keyElement: HTMLElement) => {
      if (getComputedStyle(keyElement).pointerEvents === "none") return null;
      const key = keyElement.getBoundingClientRect();
      for (let startIndex = 0; startIndex < tokens.length; startIndex += 1) {
        const startToken = tokens[startIndex];
        if (startToken.box.top >= key.top) continue;
        const candidate = candidateForStart(
          keyElement,
          key,
          startToken,
          startIndex,
        );
        if (candidate !== null) return candidate;
      }
      return null;
    };
    const candidate = keys.map(candidateForKey).find((entry) => entry !== null);
    if (candidate !== undefined) return candidate;
    throw new Error("no measured two-line link ends under a key");
  });
}

/** Whether a press at the centre of `at` lands on `target`. */
async function isHitAtCentre(at: Locator, target: Locator): Promise<boolean> {
  const box = await boxOf(at);
  return target.evaluate(
    (element, point) =>
      element.contains(document.elementFromPoint(point.x, point.y)),
    { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 },
  );
}

/**
 * The reply under an exchange line, editable, with the pointer on its own text:
 * the line's button ends just above the bubble and reaches over its left side.
 */
async function hoverReplyUnderLine(
  page: Page,
  width: number,
): Promise<{
  readonly bubble: Locator;
  readonly line: Locator;
  readonly opener: Locator;
  readonly quote: Locator;
}> {
  await openRoom(page, `?scene=reply&width=${String(width)}`);
  await page.evaluate(() => window.__courierBubbleLineRoom?.setEditable(true));
  const group = groupOf(page, "Own reply: ship it.");
  const bubble = group.locator("[data-courier-bubble-box]");
  const opener = page.getByRole("button", { name: "Read these messages" });
  const quote = group.locator('button[data-testid="courier-bubble-quote"]');
  await expect(opener).toBeVisible();
  await expect(quote).toBeVisible();
  const openerBox = await boxOf(opener);
  const bubbleBox = await boxOf(bubble);
  expect(bubbleBox.top - openerBox.bottom).toBeGreaterThanOrEqual(0);
  expect(bubbleBox.top - openerBox.bottom).toBeLessThanOrEqual(12);
  expect(openerBox.left).toBeLessThan(bubbleBox.left + 150);
  expect(openerBox.right).toBeGreaterThan(bubbleBox.left);

  const text = await boxOf(
    bubble.getByText("Own reply: ship it.", { exact: true }),
  );
  await page.mouse.move(
    (text.left + text.right) / 2,
    (text.top + text.bottom) / 2,
  );
  return { bubble, line: capsuleOf(group), opener, quote };
}

async function expectKeysOverNeither(
  line: Locator,
  controls: ReadonlyArray<Locator>,
): Promise<void> {
  const keys = await line.getByRole("button").all();
  expect(keys.length).toBeGreaterThan(0);
  for (const control of controls) {
    const controlBox = await boxOf(control);
    for (const key of keys) {
      const keyBox = await boxOf(key);
      expect(
        keyBox.left < controlBox.right &&
          controlBox.left < keyBox.right &&
          keyBox.top < controlBox.bottom &&
          controlBox.top < keyBox.bottom,
      ).toBe(false);
    }
  }
}

test.describe("capsule yields to controls under its keys", () => {
  test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });

  for (const lateScope of [false, true]) {
    test(`a held capsule never steals a link click${lateScope ? " when actions mount under the pointer" : ""}`, async ({
      page,
    }) => {
      const subject = await openLinkedRoom(page, lateScope);
      const initialTop = await page
        .locator(SCROLLER)
        .evaluate((element) => element.scrollTop);
      await page.evaluate(() => {
        window.__linkClicks = 0;
      });
      await subject.link.evaluate((anchor) => {
        anchor.addEventListener(
          "click",
          (event) => {
            event.preventDefault();
            window.__linkClicks = (window.__linkClicks ?? 0) + 1;
          },
          { capture: true },
        );
      });
      await wheelAndCheckLinkedKeys(page);
      await page.locator(SCROLLER).evaluate((element, top) => {
        element.scrollTop = top;
      }, initialTop);
      await expect
        .poll(() =>
          page
            .locator(SCROLLER)
            .evaluate((element, top) => element.scrollTop === top, initialTop),
        )
        .toBe(true);
      const linkBox = await subject.link.boundingBox();
      if (linkBox === null) throw new Error("the notes link has no box");
      const clickPoint = { x: linkBox.x + linkBox.width / 2, y: linkBox.y + 1 };
      const hitLink = await page.evaluate(({ x, y }) => {
        const hit = document.elementFromPoint(x, y);
        return (
          hit?.closest("a[href]")?.textContent.includes("the notes") === true
        );
      }, clickPoint);
      expect(hitLink).toBe(true);
      await page.mouse.click(clickPoint.x, clickPoint.y);
      expect(await page.evaluate(() => window.__linkClicks ?? 0)).toBe(1);
      expect(
        await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      ).toBe(null);
      expect(
        await page.evaluate(() =>
          window.__courierBubbleLineRoom?.hasThreadDraftTab(),
        ),
      ).toBe(false);
    });
  }

  for (const engine of ["native", "without checkVisibility"] as const) {
    test(`a short link at the capsule edge keeps its click${engine === "native" ? "" : " without checkVisibility"}`, async ({
      page,
    }) => {
      if (engine === "without checkVisibility")
        await page.addInitScript(() => {
          Reflect.deleteProperty(Element.prototype, "checkVisibility");
        });
      const words = Array.from(
        { length: 120 },
        (_, index) => `word${index % 10}`,
      );
      words[15] = "go on";
      const subject = await prepareRunningMessage(page, words);
      if (engine === "without checkVisibility")
        expect(
          await page.evaluate(() => typeof document.body.checkVisibility),
        ).toBe("undefined");
      const linkedWords = [...words];
      linkedWords[15] = "[go](https://example.com/15) on";
      const inspection = await rewriteRunningMessage(
        page,
        subject,
        `Running: ${linkedWords.join(" ")}`,
      );
      expect(inspection.point).not.toBeNull();
      await clickRunningLink(page, { x: 148, y: 56 }, "go");
    });
  }

  for (const edge of ["left", "right"] as const) {
    test(`a short link at the ${edge} side of a key keeps its click`, async ({
      page,
    }) => {
      const words = Array.from(
        { length: 120 },
        (_, index) => `word${index % 10}`,
      );
      const subject = await prepareRunningMessage(page, words);
      const candidate = await findPartialLinkCandidate(subject.bubble, edge);
      const linkedWords = [...words];
      linkedWords[candidate.index] =
        `${candidate.before}[${candidate.linked}](https://example.com/${String(candidate.index)})${candidate.after}`;
      expect(candidate.before + candidate.linked + candidate.after).toBe(
        words[candidate.index],
      );
      const inspection = await rewriteRunningMessage(
        page,
        subject,
        `Running: ${linkedWords.join(" ")}`,
      );
      expect(inspection.keyOverlaps).toHaveLength(1);
      const overlap = inspection.keyOverlaps.find(
        (entry) => entry.key === candidate.key,
      );
      expect(overlap?.width).toBeGreaterThan(2);
      expect(overlap?.width).toBeLessThan(8);
      if (overlap === undefined)
        throw new Error("expected the measured link to overlap a pill key");
      expect(
        keySampleHitsLink(overlap, inspection.fragments[overlap.fragment]),
      ).toBe(false);
      await clickRunningLink(page, overlap.point, candidate.linked);
    });
  }

  test("a wrapped link's second fragment keeps its click", async ({ page }) => {
    const words = Array.from(
      { length: 120 },
      (_, index) => `word${index % 10}`,
    );
    const subject = await prepareRunningMessage(page, words);
    const candidate = await findWrappedLinkCandidate(subject.bubble);
    const plainText = `Running: ${words.join(" ")}`;
    expect(candidate.before + candidate.linked + candidate.after).toBe(
      plainText,
    );
    const runningText = `${candidate.before}[${candidate.linked}](https://example.com/wrapped)${candidate.after}`;
    const inspection = await rewriteRunningMessage(page, subject, runningText);
    expect(inspection.fragments).toHaveLength(2);
    expect(inspection.keyOverlaps).toHaveLength(1);
    const overlap = inspection.keyOverlaps.find(
      (entry) => entry.key === candidate.key,
    );
    expect(overlap?.fragment).toBe(1);
    if (overlap === undefined)
      throw new Error("expected the second link fragment to overlap a key");
    expect(inspection.fragments[0]?.bottom).toBeLessThanOrEqual(overlap.keyTop);
    const firstRight = inspection.fragments[0].right;
    expect(Math.abs(firstRight - candidate.lineRight)).toBeLessThanOrEqual(3);
    expect(keySampleHitsLink(overlap, inspection.fragments[1])).toBe(false);
    await clickRunningLink(page, overlap.point, candidate.linked);
  });

  test("a reaction remains the hit target above All green, then Reply works from the dropped pill", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      document.addEventListener(
        "DOMContentLoaded",
        () => {
          document.documentElement.style.fontSize = "20px";
        },
        { once: true },
      );
    });
    await openRoom(page, "?scene=capsule&width=260&react=1");
    const subject = await alignBubble(page, "All green.", 380);

    await page.mouse.move(48, 405);
    await page.mouse.move(48, 366);
    await page.mouse.click(48, 366);
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__courierBubbleLineRoom?.reactions().length ?? 0,
        ),
      )
      .toBeGreaterThan(0);
    expect(
      await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
    ).toBe(null);

    await page.mouse.move(48, 405);
    await expectCapsuleShown(subject.line);
    const dropped = await subject.line.evaluate((line) => {
      const bubble = line
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble], [data-courier-bubble-box]");
      if (!(bubble instanceof HTMLElement)) throw new Error("no bubble");
      return {
        capsuleTop: line.getBoundingClientRect().top,
        bubbleTop: bubble.getBoundingClientRect().top,
      };
    });
    expect(dropped.capsuleTop).toBeGreaterThanOrEqual(dropped.bubbleTop);
    await subject.line.getByRole("button", { name: "Reply" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      )
      .toContain("All green.");
  });

  test("thread and Reply clicks above Wide pass through while its dropped actions remain usable", async ({
    page,
  }) => {
    await openRoom(page, "?scene=side&extra=1&react=1&width=390");
    const subject = await alignBubble(page, "Wide", 230);
    await page.mouse.move(203, 253);
    await page.mouse.move(203, 217);
    await page.mouse.click(203, 217);
    await expect
      .poll(() =>
        page.evaluate(() => window.__courierBubbleLineRoom?.hasThreadTab()),
      )
      .toBe(true);
    expect(
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.hasThreadDraftTab(),
      ),
    ).toBe(false);

    await page.mouse.move(154, 260);
    await page.mouse.move(154, 219);
    await page.mouse.click(154, 219);
    expect(
      await page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
    ).toBe(null);

    await page.mouse.move(154, 253);
    await expectCapsuleShown(subject.line);
    const dropped = await subject.line.evaluate((line) => {
      const bubble = line
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble]");
      if (!(bubble instanceof HTMLElement)) throw new Error("no bubble");
      return (
        line.getBoundingClientRect().top >= bubble.getBoundingClientRect().top
      );
    });
    expect(dropped).toBe(true);
    await subject.line.getByRole("button", { name: "Reply" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => window.__courierBubbleLineRoom?.replyText()),
      )
      .toContain("Wide");
  });

  test("a reply under an exchange line still shows its actions by pointer, over no control", async ({
    page,
  }) => {
    const { bubble, line, opener, quote } = await hoverReplyUnderLine(
      page,
      390,
    );
    // A capsule at the sender's corner would start 20px in from the bubble's
    // right: the line reaches well past there, so that place is not clear.
    const capsule = await boxOf(line);
    const farCornerLeft =
      (await boxOf(bubble)).right - 20 - (capsule.right - capsule.left);
    expect((await boxOf(opener)).right - farCornerLeft).toBeGreaterThanOrEqual(
      40,
    );
    await expect(line).not.toHaveAttribute("data-yield");
    await expectCapsuleShown(line);
    const edit = line.getByRole("button", { name: "Edit" });
    await expect(edit).toBeVisible();

    // No place on the top edge is clear here: it stands under the quote strip.
    const capsuleBox = await boxOf(line);
    expect(capsuleBox.top).toBeGreaterThanOrEqual((await boxOf(quote)).bottom);
    expect(capsuleBox.bottom).toBeLessThanOrEqual((await boxOf(bubble)).bottom);

    await expectKeysOverNeither(line, [opener, quote]);
    for (const key of await line.getByRole("button").all()) {
      expect(await isHitAtCentre(key, key)).toBe(true);
    }
    // The line's centre is a bot's name, a button of its own: its words are
    // where a press reaches the line.
    expect(
      await isHitAtCentre(
        page.getByText("Heard from", { exact: true }),
        opener,
      ),
    ).toBe(true);
    expect(await isHitAtCentre(quote, quote)).toBe(true);
  });

  test("a wider reply under an exchange line shows its actions on the top edge at its sender's corner", async ({
    page,
  }) => {
    const { bubble, line, opener, quote } = await hoverReplyUnderLine(
      page,
      640,
    );
    await expect(line).not.toHaveAttribute("data-yield");
    await expectCapsuleShown(line);

    const capsuleBox = await boxOf(line);
    const bubbleBox = await boxOf(bubble);
    expect(capsuleBox.top).toBeLessThan(bubbleBox.top);
    expect(capsuleBox.bottom).toBeGreaterThan(bubbleBox.top);
    expect(Math.abs(bubbleBox.right - capsuleBox.right)).toBeLessThanOrEqual(
      24,
    );
    expect(
      capsuleBox.left - (await boxOf(opener)).right,
    ).toBeGreaterThanOrEqual(40);

    await expectKeysOverNeither(line, [opener, quote]);
    const edit = line.getByRole("button", { name: "Edit" });
    await expect(edit).toBeVisible();
    expect(await isHitAtCentre(edit, edit)).toBe(true);
  });

  test("links keep their click targets", async ({ page }) => {
    await openRoom(page, "?scene=side&extra=1&react=1&width=390");
    const link = page.getByRole("link", { name: "the page" });
    await alignTop(page, link, 48);
    await page.evaluate(() => {
      window.__linkClicks = 0;
      document.addEventListener(
        "click",
        (event) => {
          if (
            event.target instanceof Element &&
            event.target.closest("a[href]") !== null
          ) {
            window.__linkClicks = (window.__linkClicks ?? 0) + 1;
          }
        },
        true,
      );
    });
    await page.mouse.move(176, 27);
    await page.mouse.move(176, 56);
    await page.mouse.click(176, 56);
    expect(await page.evaluate(() => window.__linkClicks ?? 0)).toBe(1);
    expect(
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.hasThreadDraftTab(),
      ),
    ).toBe(false);
    expect(await page.getByTestId("courier-reaction-row").count()).toBe(0);
    const linkBox = await link.boundingBox();
    if (linkBox === null) throw new Error("the page link has no box");
    await clickAt(
      page,
      linkBox.x + linkBox.width / 2,
      linkBox.y + linkBox.height / 2,
    );
    expect(await page.evaluate(() => window.__linkClicks ?? 0)).toBe(2);
    expect(
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.hasThreadDraftTab(),
      ),
    ).toBe(false);
    expect(await page.getByTestId("courier-reaction-row").count()).toBe(0);
  });

  test("the answered-card disclosure keeps its click target", async ({
    page,
  }) => {
    await openRoom(page, "");
    const question = page
      .locator("[data-request-card][data-settled]")
      .filter({ hasText: "Should I restart the host now?" });
    await alignTop(page, question, -4);
    await page.evaluate(() => {
      window.__clipboardWrites = 0;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: () => {
            window.__clipboardWrites = (window.__clipboardWrites ?? 0) + 1;
            return Promise.resolve();
          },
        },
      });
    });
    await page.mouse.move(56, 563);
    await page.mouse.move(944, 17);
    await page.mouse.click(944, 17);
    await expect(question.locator("[data-settled-toggle]")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(await page.evaluate(() => window.__clipboardWrites ?? 0)).toBe(0);
  });

  test("a short time leaves the text of a short message under the pointer at 20px", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(Date.UTC(2026, 5, 10, 12, 1, 20)));
    await openRoom(page, "?scene=side&extra=1&react=1&width=240&font=20");
    await page.addStyleTag({ content: "html{font-size:20px!important}" });
    await expect(page.locator("html")).toHaveCSS("font-size", "20px");
    const { bubble, group } = await alignBubble(page, "block:bot-hi", 160);
    await expect(bubble.locator("time")).toHaveText("Just now");
    const words = bubble.locator("[data-courier-stamp-body]");
    const point = await words.evaluate((body) => {
      const text = document
        .createTreeWalker(body, NodeFilter.SHOW_TEXT)
        .nextNode();
      if (!text) throw new Error("expected message text");
      const range = document.createRange();
      range.selectNodeContents(text);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(point.x, point.y);
    await expectCapsuleShown(capsuleOf(group));
    expect(
      await words.evaluate(
        (body, at) => body.contains(document.elementFromPoint(at.x, at.y)),
        point,
      ),
    ).toBe(true);
  });

  test("a narrow group author's name stays the hit target", async ({
    page,
  }) => {
    await openRoom(page, "?scene=side&group=1&width=260&react=1");
    const subject = groupOf(page, "Teammate one:");
    const bubble = subject.locator(BUBBLE).first();
    await bubble.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await bubble.hover({ position: { x: 24, y: 32 } });
    const line = capsuleOf(subject);
    await expect(line).toHaveAttribute("data-courier-pointed", "");
    const result = await line.evaluate((element) => {
      const author = element
        .closest("[data-row-key]")
        ?.querySelector("[data-courier-author-name]");
      if (!author) throw new Error("expected the message author's name");
      // A wrapping time changes the row's height and its position at the end
      // of the transcript. Probe the name where the browser drew the letters.
      const range = document.createRange();
      range.selectNodeContents(author);
      const rect = range.getBoundingClientRect();
      const y = (rect.top + rect.bottom) / 2;
      const hits = [
        rect.left + 2,
        rect.left + rect.width / 2,
        rect.right - 2,
      ].map((x) => author.contains(document.elementFromPoint(x, y)));
      const overlaps = Array.from(element.querySelectorAll("button")).some(
        (button) => {
          const key = button.getBoundingClientRect();
          return (
            key.left < rect.right &&
            key.right > rect.left &&
            key.top < rect.bottom &&
            key.bottom > rect.top
          );
        },
      );
      return { hits, covered: overlaps && !element.hasAttribute("data-yield") };
    });
    expect(result).toEqual({ hits: [true, true, true], covered: false });
  });

  test("the minimap stays the hit target beside a narrow group pill", async ({
    page,
  }) => {
    await openRoom(page, "?scene=side&group=1&width=239&react=1");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "20px";
    });
    const reply = page.getByText("Reply to teammate:", { exact: false });
    await alignTop(page, reply, 434);
    await page.mouse.move(86, 457);
    await page.mouse.move(210, 431);
    const target = await page.evaluate(() => {
      const hit = document.elementFromPoint(210, 431);
      return {
        minimap:
          (hit?.closest('[data-testid="chat-turn-minimap"]') ?? null) !== null,
        copy: (hit?.closest('button[aria-label="Copy text"]') ?? null) !== null,
      };
    });
    expect(target.minimap).toBe(true);
    expect(target.copy).toBe(false);
  });

  for (const query of [
    "?scene=side&extra=1&react=1&width=390",
    "?scene=capsule&width=260&react=1",
  ]) {
    test(`visible pills never cover controls during pointer sweeps: ${query}`, async ({
      page,
    }) => {
      await page.addInitScript(() => {
        document.addEventListener(
          "DOMContentLoaded",
          () => {
            document.documentElement.style.fontSize = "20px";
          },
          { once: true },
        );
      });
      await page.setViewportSize({ width: 1280, height: 220 });
      await openRoom(page, query);
      const bounds = await page.locator(SCROLLER).boundingBox();
      if (bounds === null) throw new Error("no transcript bounds");
      for (const x of [query.includes("capsule") ? 48 : 203]) {
        for (
          let y = Math.ceil(bounds.y);
          y <= bounds.y + bounds.height;
          // Every row is taller than this step, so each row's pill is shown
          // and checked at least twice on the way down.
          y += 8
        ) {
          await page.mouse.move(x, y);
          const conflicts = await page.evaluate(
            ({ selector }) => {
              const found: string[] = [];
              for (const line of document.querySelectorAll<HTMLElement>(
                '[data-testid="courier-bubble-line"]',
              )) {
                if (!line.isConnected) continue;
                for (const key of line.querySelectorAll<HTMLElement>(
                  "button",
                )) {
                  if (getComputedStyle(key).pointerEvents === "none") continue;
                  const box = key.getBoundingClientRect();
                  if (box.width === 0) continue;
                  const probes: ReadonlyArray<readonly [number, number]> = [
                    [box.left + box.width / 2, box.top + box.height / 2],
                    [box.left + 2, box.top + 2],
                    [box.right - 2, box.top + 2],
                    [box.left + 2, box.bottom - 2],
                    [box.right - 2, box.bottom - 2],
                  ];
                  for (const [px, py] of probes) {
                    const underneath = document
                      .elementsFromPoint(px, py)
                      .find((element) => !line.contains(element));
                    if ((underneath?.closest(selector) ?? null) !== null) {
                      found.push(`${String(px)},${String(py)}`);
                    }
                  }
                }
              }
              return found;
            },
            { selector: CONTROLS },
          );
          expect(
            conflicts,
            `control under a visible capsule at ${x},${y}`,
          ).toEqual([]);
        }
      }
    });
  }

  test("leaving keyboard focus rechecks a held pill over a link", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 540 });
    await openRoom(page, "?scene=side&extra=1&react=1&width=390");
    const group = groupOf(page, "Linked: read the notes first");
    const bubble = group.locator(BUBBLE).first();
    const link = group
      .locator("[data-courier-bubble] a[href]")
      .filter({ hasText: "the notes" })
      .first();
    const list = await page.locator(SCROLLER).boundingBox();
    if (list === null) throw new Error("no transcript bounds");
    await alignTop(page, bubble, list.y + 18);
    const bubbleBox = await bubble.boundingBox();
    if (bubbleBox === null) throw new Error("the linked bubble has no box");
    const line = capsuleOf(group);
    await expect(line).toHaveCount(1);
    await page.mouse.move(2, 2);
    await link.focus();
    await page.keyboard.press("Tab");
    const reply = line.getByRole("button", { name: "Reply" });
    await expect(reply).toBeFocused();
    await expectCapsuleShown(line);
    await page.mouse.move(
      bubbleBox.x + 30,
      bubbleBox.y + bubbleBox.height - 10,
    );
    for (let step = 0; step < 8; step += 1) {
      const before = await page
        .locator(SCROLLER)
        .evaluate((element) => element.scrollTop);
      await wheelsDelivered(page, [{ deltaX: 0, deltaY: 1 }], 0);
      await expect
        .poll(() =>
          page.locator(SCROLLER).evaluate((element) => element.scrollTop),
        )
        .toBe(before + 1);
      const intersections = await linkKeyIntersections(page);
      if (intersections.some((entry) => entry.link === "the notes")) break;
    }
    const edge = await line.evaluate((element) => {
      const bubble = element
        .closest(".group\\/courier-bubble")
        ?.querySelector<HTMLElement>("[data-courier-bubble-box]");
      const scroller = element.closest<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );
      if (bubble === null || bubble === undefined || scroller === null)
        throw new Error("no bubble or transcript");
      const lineRect = element.getBoundingClientRect();
      const bubbleRect = bubble.getBoundingClientRect();
      const edgeOffset =
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize) *
          0.75 +
        1 -
        lineRect.height;
      return {
        top: lineRect.top,
        expectedTop: Math.max(
          bubbleRect.top + edgeOffset,
          scroller.getBoundingClientRect().top,
        ),
      };
    });
    expect(Math.abs(edge.top - edge.expectedTop)).toBeLessThanOrEqual(1);
    expect(
      await linkKeyIntersections(page),
      "keyboard focus keeps the edge pill over the link until focus leaves",
    ).toContainEqual({ link: "the notes", key: "Reply" });

    for (let press = 0; press < 12; press += 1) {
      const inside = await line.evaluate((element) => {
        const bubble = element
          .closest(".group\\/courier-bubble")
          ?.querySelector("[data-courier-bubble-box]");
        const active = document.activeElement;
        return (
          active !== null &&
          (element.contains(active) ||
            (bubble instanceof HTMLElement && bubble.contains(active)))
        );
      });
      if (!inside) break;
      await page.keyboard.press("Tab");
    }
    const focusOutside = await line.evaluate((element) => {
      const bubble = element
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble-box]");
      const active = document.activeElement;
      return (
        active === null ||
        (!element.contains(active) &&
          (!(bubble instanceof HTMLElement) || !bubble.contains(active)))
      );
    });
    expect(focusOutside).toBe(true);
    await expect
      .poll(() =>
        line.evaluate((element) => {
          const bubble = element
            .closest(".group\\/courier-bubble")
            ?.querySelector("[data-courier-bubble-box]");
          if (!(bubble instanceof HTMLElement)) throw new Error("no bubble");
          return (
            element.hasAttribute("data-yield") ||
            element.getBoundingClientRect().top >=
              bubble.getBoundingClientRect().top
          );
        }),
      )
      .toBe(true);
  });

  test("resizing under a hovered pill rechecks its control clearance", async ({
    page,
  }) => {
    await openRoom(page, "?scene=side&extra=1&react=1&width=670");
    const subject = await alignBubble(page, "Wide", 230);
    await page.mouse.move(203, 253);
    await expectCapsuleShown(subject.line);
    const before = await subject.line.evaluate((line) => ({
      yielded: line.hasAttribute("data-yield"),
      top: line.getBoundingClientRect().top,
      bubbleTop:
        line
          .closest(".group\\/courier-bubble")
          ?.querySelector("[data-courier-bubble]")
          ?.getBoundingClientRect().top ?? NaN,
    }));
    expect(before.yielded || before.top >= before.bubbleTop).toBe(false);
    await page.getByTestId("chat-tile").evaluate((pane) => {
      if (!(pane instanceof HTMLElement)) throw new Error("no fixture pane");
      pane.style.width = "390px";
    });
    await expect
      .poll(() =>
        subject.line.evaluate((line) => {
          const bubble = line
            .closest(".group\\/courier-bubble")
            ?.querySelector("[data-courier-bubble]");
          if (!(bubble instanceof HTMLElement)) throw new Error("no bubble");
          return (
            line.hasAttribute("data-yield") ||
            line.getBoundingClientRect().top >=
              bubble.getBoundingClientRect().top
          );
        }),
      )
      .toBe(true);
  });

  test("scrolling under a shown capsule preserves native wheel distance and row heights", async ({
    page,
  }) => {
    await openRoom(page, "?scene=side&extra=1&react=1&width=390");
    const subject = await alignBubble(page, "Bot twelve", 220);
    await page.mouse.move(154, 260);
    await expectCapsuleShown(subject.line);
    const beforeRows = await rowHeights(page);
    const before = await page
      .locator(SCROLLER)
      .evaluate((element) => element.scrollTop);
    for (const delta of [35, 50, 65]) {
      const current = await page
        .locator(SCROLLER)
        .evaluate((element) => element.scrollTop);
      await wheelsDelivered(page, [{ deltaX: 0, deltaY: delta }], 0);
      await expect
        .poll(() =>
          page.locator(SCROLLER).evaluate((element) => element.scrollTop),
        )
        .toBe(current + delta);
    }
    expect(
      await page.locator(SCROLLER).evaluate((element) => element.scrollTop),
    ).toBe(before + 150);
    expect(await rowHeights(page)).toEqual(beforeRows);
  });
});

declare global {
  interface Window {
    __clipboardWrites?: number;
    __linkClicks?: number;
  }
}
