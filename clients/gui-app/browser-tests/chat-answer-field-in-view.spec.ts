import { installFrameReader } from "./support/painted-frames";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  boxOf,
  centreOf,
  fixture,
  isHitAtCentre,
  nextFrames,
  type Point,
} from "./support/fixtures";
import { settle, STRICT_BOTTOM_PX } from "./support/chat-scroll-oracle";

const SCROLL = '[data-testid="chat-messages-scroll"]';
const FIELD = `${SCROLL} [contenteditable="true"]`;

interface FieldSample {
  readonly top: number | null;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly text: string;
  readonly scrollTop: number;
}

declare global {
  interface Window {
    __answerFieldSamples: {
      baseline: () => number;
      stop: () => FieldSample[];
    };
    __secretInputRef: WeakRef<HTMLInputElement> | null;
  }
}

async function open(page: Page, options: string): Promise<void> {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&${options}&turns=30`,
  );
  await expect(page.locator(SCROLL)).toBeVisible();
  await nextFrames(page, 12);
}

async function ask(page: Page, requestId: string): Promise<void> {
  await page.evaluate<void, string>((id) => {
    window.__chatScrollProbe.askQuestion(id);
  }, requestId);
  await expect(page.locator("[data-request-card]")).toHaveCount(
    requestId === "q1" ? 1 : 2,
  );
}

async function focusAnswer(page: Page, choice: boolean): Promise<void> {
  if (choice) {
    const typedAnswer = page
      .getByRole("button", {
        name: "Something else",
        exact: true,
      })
      .last();
    const point = await centreOf(typedAnswer);
    await page.mouse.click(point.x, point.y);
  } else {
    const textbox = page.locator(`${SCROLL} [role="textbox"]`).last();
    const box = await boxOf(textbox);
    // The floating jump control can cover the middle of the field.
    const point = { x: box.x + 10, y: box.y + box.height / 2 };
    await page.mouse.click(point.x, point.y);
  }
  await expect(page.locator(FIELD).last()).toBeFocused();
}

// Arm before the click. An immediate read after typing can land between a
// list resize and its scroll correction. Keep the first focused paint and
// every paint after it, including the one just before a reply arrives.
async function watchField(page: Page): Promise<void> {
  await installFrameReader(page);
  await page.locator(SCROLL).evaluate((node) => {
    const samples: FieldSample[] = [];
    let target: WeakRef<HTMLElement> | undefined;
    const stop = window.__inEveryFrame((_frame, finalLayout) => {
      if (!finalLayout) return;
      const active = document.activeElement;
      if (!target) {
        if (!(active instanceof HTMLElement) || !node.contains(active)) return;
        if (
          !active.isContentEditable &&
          !active.matches('input[type="password"]')
        )
          return;
        target = new WeakRef(active);
      }
      const field = target.deref();
      const box = field?.isConnected ? field.getBoundingClientRect() : null;
      const view = node.getBoundingClientRect();
      samples.push({
        top: box?.top ?? null,
        visible: box !== null && box.bottom > view.top && box.top < view.bottom,
        focused: active === field,
        text: field?.isContentEditable ? field.textContent : "",
        scrollTop: node.scrollTop,
      });
    });
    window.__answerFieldSamples = {
      baseline: () => {
        if (target?.deref() !== document.activeElement) {
          throw new Error(
            "No painted baseline for the focused field before the reply",
          );
        }
        return samples.length;
      },
      stop: () => {
        stop();
        return samples;
      },
    };
  });
}

async function checkBaseline(
  page: Page,
): Promise<() => Promise<FieldSample[]>> {
  const before = await page.evaluate(() =>
    window.__answerFieldSamples.baseline(),
  );
  return async () => {
    const samples = await page.evaluate(() =>
      window.__answerFieldSamples.stop(),
    );
    // Earlier typing frames must not satisfy the reply's frame count.
    expect(
      samples.length - before,
      "painted frames after baseline",
    ).toBeGreaterThanOrEqual(3);
    return samples;
  };
}

async function streamUntilGrowth(page: Page): Promise<void> {
  // Older rows can finish loading above a newly focused card while the
  // first paragraph is still in flight. Only growth below it tests the hold.
  const measure = await page.locator(SCROLL).evaluateHandle((node) => {
    const card = document.activeElement?.closest("[data-request-card]");
    if (!card || !node.contains(card)) return () => node.scrollHeight;
    return () => {
      if (!card.isConnected || !node.contains(card))
        throw new Error("The active question was removed during the stream");
      const bottom =
        card.getBoundingClientRect().bottom - node.getBoundingClientRect().top;
      return node.scrollHeight - node.scrollTop - bottom;
    };
  });
  const heightBelow = (): Promise<number> => measure.evaluate((read) => read());
  try {
    const before = await heightBelow();
    await page.evaluate(() =>
      window.__chatScrollProbe.startParagraphStream(18),
    );
    await expect
      .poll(heightBelow, { intervals: [16, 32, 64] })
      .toBeGreaterThan(before + 80);
  } finally {
    await measure.dispose();
  }
}

async function stopStream(page: Page): Promise<void> {
  await page.evaluate(() => window.__chatScrollProbe.stopStream());
  await nextFrames(page, 3);
}

async function visibleParagraphAboveEditor(page: Page): Promise<Point> {
  return page.locator(SCROLL).evaluate((node) => {
    const editor = document.activeElement;
    if (!(editor instanceof HTMLElement)) {
      throw new Error("held editor is no longer focused");
    }
    const view = node.getBoundingClientRect();
    const editorTop = editor.getBoundingClientRect().top;
    const paragraph = [...node.querySelectorAll("p")].find((candidate) => {
      // A question's own paragraph keeps focus on the card.
      if (candidate.closest("[data-request-card]")) return false;
      const box = candidate.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return (
        y < editorTop &&
        x >= view.left &&
        x <= view.right &&
        y >= view.top &&
        y <= view.bottom
      );
    });
    if (paragraph === undefined) {
      throw new Error("no visible transcript paragraph above the editor");
    }
    const box = paragraph.getBoundingClientRect();
    const point = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    const hit = document.elementFromPoint(point.x, point.y);
    if (
      hit === null ||
      !node.contains(hit) ||
      hit.closest('input, textarea, select, [contenteditable="true"]') !== null
    ) {
      throw new Error(
        "transcript text point does not hit plain transcript text",
      );
    }
    return point;
  });
}

async function withFingerDown(
  page: Page,
  point: Point,
  body: (move: (dy: number) => Promise<void>) => Promise<void>,
): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  let y = point.y;
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: point.x, y: point.y }],
  });
  try {
    await nextFrames(page, 2);
    const move = async (dy: number): Promise<void> => {
      const steps = Math.max(1, Math.round(Math.abs(dy) / 5));
      for (let step = 0; step < steps; step += 1) {
        y += dy / steps;
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: point.x, y }],
        });
        await nextFrames(page, 1);
      }
    };
    await body(move);
  } finally {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await cdp.detach();
  }
}

async function focusSecret(page: Page): Promise<void> {
  const point = await page
    .locator(`${SCROLL} input[type="password"]`)
    .evaluate((input) => {
      const box = input.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator(`${SCROLL} input[type="password"]`)).toBeFocused();
  await page.evaluate(() => {
    const field = document.activeElement;
    if (!(field instanceof HTMLInputElement) || field.type !== "password") {
      throw new Error("secret field is not focused");
    }
    window.__secretInputRef = new WeakRef(field);
  });
}

async function answerInnerScrollTop(page: Page): Promise<number> {
  return page.locator(SCROLL).evaluate((node) => {
    const field = document.activeElement;
    if (!(field instanceof HTMLElement) || !node.contains(field)) {
      throw new Error("answer field is not focused in the transcript");
    }
    for (
      let candidate: HTMLElement | null = field;
      candidate !== null && candidate !== node;
      candidate = candidate.parentElement
    ) {
      const overflowY = getComputedStyle(candidate).overflowY;
      if (
        (overflowY === "auto" || overflowY === "scroll") &&
        candidate.scrollHeight > candidate.clientHeight
      ) {
        return candidate.scrollTop;
      }
    }
    throw new Error("answer has no inner scrolling element");
  });
}

async function expectSecretCollected(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      await page.requestGC();
      return page.evaluate(
        () => window.__secretInputRef?.deref() === undefined,
      );
    })
    .toBe(true);
}

function expectSecretStayed(samples: FieldSample[]): void {
  const positions = samples.flatMap((sample) =>
    sample.top === null ? [] : [sample.top],
  );
  const drift =
    positions.length === 0
      ? Number.POSITIVE_INFINITY
      : Math.max(...positions) - Math.min(...positions);
  expect(samples.length, "secret field frame samples").toBeGreaterThan(3);
  expect(
    samples.every((sample) => sample.focused),
    "secret field lost focus in a sampled frame",
  ).toBe(true);
  expect(
    drift,
    `secret field top drift ${drift.toFixed(2)}px`,
  ).toBeLessThanOrEqual(1);
}

/** Every frame that painted the field somewhere else, to show what moved it. */
function fieldMoves(samples: FieldSample[]): string {
  return samples
    .map((sample, frame) => ({ ...sample, frame }))
    .filter(({ top, frame }) => frame === 0 || top !== samples[frame - 1].top)
    .map(
      ({ top, scrollTop, text, frame }) =>
        `frame ${frame} at ${top}px, view at ${scrollTop}px, ${text.length} letters`,
    )
    .join("; ");
}

function expectStayed(samples: FieldSample[], label: string): void {
  const positions = samples.flatMap((sample) =>
    sample.top === null ? [] : [sample.top],
  );
  const drift =
    positions.length === 0
      ? Number.POSITIVE_INFINITY
      : Math.max(...positions) - Math.min(...positions);
  expect(samples.length, `${label}: sampled frames`).toBeGreaterThan(3);
  expect(
    drift,
    `${label}: top drift ${drift.toFixed(2)}px across ${samples.length} frames (${fieldMoves(samples)})`,
  ).toBeLessThanOrEqual(1);
  expect(
    samples.every((sample) => sample.visible),
    `${label}: field left the scroll viewport`,
  ).toBe(true);
  expect(
    samples.every((sample) => sample.focused),
    `${label}: field lost focus`,
  ).toBe(true);
  expect(samples.at(-1)?.text, `${label}: final field text`).toContain(
    "Friday",
  );
}

async function expectHeld(page: Page, label: string): Promise<void> {
  const state = await page.locator(SCROLL).evaluate((node) => {
    const field = document.activeElement;
    if (!(field instanceof HTMLElement)) {
      return {
        focused: false,
        visible: false,
        mode: node.getAttribute("data-scroll-mode"),
      };
    }
    const fieldBox = field.getBoundingClientRect();
    const viewBox = node.getBoundingClientRect();
    return {
      focused: node.contains(field),
      visible:
        fieldBox.bottom > viewBox.top + node.clientTop &&
        fieldBox.top < viewBox.top + node.clientTop + node.clientHeight,
      mode: node.getAttribute("data-scroll-mode"),
    };
  });
  expect(state.visible, `${label}: field was not held in view`).toBe(true);
  expect(
    state.focused,
    `${label}: caret left the field before the action`,
  ).toBe(true);
  expect(state.mode, `${label}: follow was not held`).toBe("free-scrolling");
}

async function expectFieldInView(page: Page, field: string): Promise<void> {
  const inView = await page.locator(SCROLL).evaluate((node, selector) => {
    const fieldNode = node.querySelector<HTMLElement>(selector);
    if (fieldNode === null) return false;
    const fieldBox = fieldNode.getBoundingClientRect();
    const viewBox = node.getBoundingClientRect();
    return (
      fieldBox.bottom > viewBox.top + node.clientTop &&
      fieldBox.top < viewBox.top + node.clientTop + node.clientHeight
    );
  }, field);
  expect(inView, "answer field is in the transcript viewport").toBe(true);
}

function loadedRows(page: Page): Promise<number> {
  return page.evaluate(() =>
    (window.__chatScrollProbe.hydratedRange()?.spans ?? []).reduce(
      (rows, span) => rows + span.toOrdinal - span.fromOrdinal,
      0,
    ),
  );
}

function scrollHeight(page: Page): Promise<number> {
  return page.locator(SCROLL).evaluate((node) => node.scrollHeight);
}

async function prepareAnswer(
  page: Page,
  options: string,
  choice: boolean,
  record: "from focus" | "off",
): Promise<void> {
  await open(page, options);
  if (record === "from focus") await watchField(page);
  await ask(page, "q1");
  await focusAnswer(page, choice);
  await page.keyboard.type("Ship it Friday");
}

test.describe("answer field stays in view while the chat grows", () => {
  for (const width of [1280, 390]) {
    for (const kind of ["text", "choice"] as const) {
      test(`${kind} answer stays in place at ${width}px`, async ({ page }) => {
        await page.setViewportSize({
          width,
          height: width === 390 ? 844 : 800,
        });
        await prepareAnswer(
          page,
          `view=detailed&question=${kind}`,
          kind === "choice",
          "from focus",
        );
        const stop = await checkBaseline(page);
        await streamUntilGrowth(page);
        await page.keyboard.type(", shipped soon");
        await nextFrames(page, 8);
        await stopStream(page);
        const samples = await stop();
        expectStayed(samples, `${kind} answer at ${width}px`);
        expect(samples.at(-1)?.text).toContain("shipped soon");
      });
    }
  }

  test("choice answer stays in place at 390px when older rows load after it takes the caret", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&view=detailed&question=choice&turns=30&mountLater=1`,
    );
    await page.waitForFunction(
      () =>
        "__chatScrollProbe" in window &&
        window.__chatScrollProbe.windowState()?.skeletonComplete,
    );
    await page.evaluate(() => {
      window.__chatScrollProbe.holdRanges();
      window.__chatScrollProbe.mountNow();
    });
    await expect(page.locator(SCROLL)).toBeVisible();
    await nextFrames(page, 12);
    await watchField(page);
    await ask(page, "q1");
    await focusAnswer(page, true);
    await page.keyboard.type("Ship it Friday");
    // The rows come in at another height than the list expected, and the card
    // settles by a pixel. The reply must not add its own rounding to that.
    await nextFrames(page, 2);
    const stop = await checkBaseline(page);
    const rowsBefore = await loadedRows(page);
    const heightBefore = await scrollHeight(page);
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    await expect.poll(() => loadedRows(page)).toBeGreaterThan(rowsBefore);
    await expect.poll(() => scrollHeight(page)).not.toBe(heightBefore);
    await streamUntilGrowth(page);
    await page.keyboard.type(", shipped soon");
    await nextFrames(page, 8);
    await stopStream(page);
    const samples = await stop();
    expectStayed(samples, "choice answer after older rows loaded");
    expect(samples.at(-1)?.text).toContain("shipped soon");
  });

  for (const contact of ["without touch", "under a resting finger"] as const) {
    test(`a bot question stays put from its first paint as older rows load ${contact}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await open(page, "view=bots&botSends=12&botSendLines=2&question=text");
      await installFrameReader(page);
      const capture = await page.locator(SCROLL).evaluateHandle((node) => {
        window.__chatScrollProbe.holdRanges();
        const tops: (number | null)[] = [];
        const stop = window.__inEveryFrame((frame) => {
          const field = node.querySelector('[role="textbox"]');
          tops[frame - 1] = field?.getBoundingClientRect().top ?? null;
        });
        return () => {
          stop();
          return tops.slice(tops.findIndex((top) => top !== null));
        };
      });
      await ask(page, "q1");
      await expect(page.locator(`${SCROLL} [role="textbox"]`)).toBeInViewport();
      await nextFrames(page, 2);
      const height = await page
        .locator(SCROLL)
        .evaluate((node) => node.scrollHeight);
      const release = async (): Promise<void> => {
        // A second page can grow the range again before the first shrink
        // can be observed. Deliver just the first batch under the finger.
        await page.waitForFunction(() =>
          window.__chatScrollProbe
            .frameLog()
            .some((entry) => entry.includes("loadRange ")),
        );
        await page.evaluate(() => window.__chatScrollProbe.releaseRangeBatch());
        await page.waitForFunction(
          () =>
            (window.__chatScrollProbe.hydratedRange()?.spans.length ?? 0) > 0,
        );
        const view = await settle(page, 4);
        if (contact === "under a resting finger")
          expect(view.scrollHeight).toBe(height);
      };
      if (contact === "under a resting finger") {
        await withFingerDown(page, { x: 400, y: 180 }, release);
      } else {
        await release();
      }
      // Under a finger the shorter range takes effect only after lift.
      await page.waitForFunction((before) => {
        const view = window.__chatScrollProbe.geometry();
        return view !== null && view.scrollHeight < before;
      }, height);
      await settle(page, 4);
      const frames = await capture.evaluate((finish) => finish());
      expect(frames.length).toBeGreaterThan(2);
      const tops = frames.map((top) => {
        if (top === null) throw new Error("question disappeared");
        return top;
      });
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1);
    });
  }

  for (const [arriving, mode] of [
    ["older messages load", "following-end"],
    ["older messages load with a short reply", "free-scrolling"],
  ] as const) {
    test(`bots view answer stays in place while ${arriving}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await open(page, "view=bots&botSends=12&botSendLines=2&question=text");
      await page.evaluate(() => window.__chatScrollProbe.holdRanges());
      await watchField(page);
      await ask(page, "q1");
      await focusAnswer(page, false);
      await page.keyboard.type("Ship it Friday");
      await nextFrames(page, 2);
      const stop = await checkBaseline(page);
      // The older messages come in shorter than the list expected, by more
      // than the reply adds. Released within a frame, what the list puts off
      // to the next one is painted before it runs.
      await page.evaluate(
        (withReply) =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              window.__chatScrollProbe.releaseRangeBatch();
              if (withReply) {
                window.__chatScrollProbe.sendToPerson("The answer is here.");
              }
              resolve();
            });
          }),
        mode === "free-scrolling",
      );
      await expect(page.locator(SCROLL)).toHaveAttribute(
        "data-scroll-mode",
        mode,
      );
      await settle(page, 12);
      expectStayed(await stop(), `bots view answer while ${arriving}`);
      // Only the reply, which comes in below the field, stops the chat
      // following its end.
      await expect(page.locator(SCROLL)).toHaveAttribute(
        "data-scroll-mode",
        mode,
      );
    });
  }

  for (const [change, run] of [
    [
      "the window gets taller than the chat and back",
      async (page: Page) => {
        await page.setViewportSize({ width: 1280, height: 867 });
        await settle(page, 12);
        await page.setViewportSize({ width: 1280, height: 540 });
      },
    ],
    [
      "a long answer is replaced with a short one",
      async (page: Page) => {
        await page.keyboard.insertText(
          "a paragraph about shipping. ".repeat(10),
        );
        await settle(page, 12);
        await page.keyboard.press("ControlOrMeta+a");
        await page.keyboard.type("Ship it Friday");
      },
    ],
  ] as const) {
    test(`bots view keeps following its end while ${change}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 540 });
      await open(
        page,
        "turns=3&view=bots&botSends=2&botSendLines=2&question=text",
      );
      await ask(page, "q1");
      await focusAnswer(page, false);
      await page.keyboard.type("Ship it Friday");
      await settle(page, 12);
      const scroller = page.locator(SCROLL);
      const before = await scroller.evaluate((node) => node.scrollTop);
      expect(before).toBeGreaterThan(0);
      await run(page);
      await settle(page, 12);
      await expect(scroller).toHaveAttribute(
        "data-scroll-mode",
        "following-end",
      );
      expect(await scroller.evaluate((node) => node.scrollTop)).toBe(before);
    });
  }

  test("bots view answer stays in place while bot messages arrive", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepareAnswer(
      page,
      "view=bots&botSends=12&botSendLines=2&question=text",
      false,
      "from focus",
    );
    const stop = await checkBaseline(page);
    await page.evaluate<void>(() => {
      window.__chatScrollProbe.sendToPerson(
        Array.from(
          { length: 9 },
          (_unused, index) =>
            `Part ${String(index + 1)}. ${"Here is a long answer to the question. ".repeat(6)}`,
        ).join("\n\n"),
      );
    });
    await nextFrames(page, 8);
    const samples = await stop();
    expectStayed(samples, "bots view answer");
  });

  test("a second question arriving below keeps the first field in place on phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await prepareAnswer(
      page,
      "view=detailed&question=text",
      false,
      "from focus",
    );
    const stop = await checkBaseline(page);
    await ask(page, "q2");
    await nextFrames(page, 10);
    const samples = await stop();
    expectStayed(samples, "second question");
  });

  test("editing a sent message stays in place while a reply streams", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, "view=detailed&edit=1&splitTurn=28&shortAfterSplit=1");
    await watchField(page);
    const editor = page.locator(FIELD).last();
    const point = await centreOf(editor);
    await page.mouse.click(point.x, point.y);
    await expect(editor).toBeFocused();
    await page.keyboard.type(" Friday");
    const stop = await checkBaseline(page);
    await streamUntilGrowth(page);
    await page.keyboard.type(" shipped soon");
    await nextFrames(page, 8);
    await stopStream(page);
    const samples = await stop();
    expectStayed(samples, "sent-message editor");
    expect(samples.at(-1)?.text).toContain("shipped soon");
  });

  test("closing a held sent-message edit with Escape resumes following", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, "view=detailed&edit=1&splitTurn=28&shortAfterSplit=1");
    const editor = page.locator(FIELD).last();
    const point = await centreOf(editor);
    await page.mouse.click(point.x, point.y);
    await expect(editor).toBeFocused();
    await page.keyboard.type(" Friday");
    await streamUntilGrowth(page);
    await expectHeld(page, "Escape closes held editor");
    await page.evaluate(() => window.__chatScrollProbe.stopStream());
    await page.keyboard.press("Escape");
    await expect(page.locator(FIELD)).toHaveCount(0);
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "following-end",
    );
    const afterCancel = await settle(page, 12);
    expect(
      afterCancel.scrollHeight -
        afterCancel.clientHeight -
        afterCancel.scrollTop,
    ).toBeLessThanOrEqual(1);
    const beforeSecondStream = afterCancel.scrollTop;
    await streamUntilGrowth(page);
    await page.evaluate(() => window.__chatScrollProbe.stopStream());
    const afterSecondStream = await settle(page, 12);
    expect(afterSecondStream.mode).toBe("following-end");
    expect(afterSecondStream.scrollTop).toBeGreaterThan(beforeSecondStream);
    expect(
      afterSecondStream.scrollHeight -
        afterSecondStream.clientHeight -
        afterSecondStream.scrollTop,
    ).toBeLessThanOrEqual(1);
  });

  test("clicking transcript text does not release a held editor", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, "view=detailed&edit=1&splitTurn=28&shortAfterSplit=1");
    const editor = page.locator(FIELD).last();
    const point = await centreOf(editor);
    await page.mouse.click(point.x, point.y);
    await expect(editor).toBeFocused();
    await page.keyboard.type(" Friday");
    await streamUntilGrowth(page);
    await expectHeld(page, "transcript text click");
    await page.evaluate(() => window.__chatScrollProbe.stopStream());
    const before = await page
      .locator(SCROLL)
      .evaluate((node) => node.scrollTop);
    const paragraphPoint = await visibleParagraphAboveEditor(page);
    await page.mouse.click(paragraphPoint.x, paragraphPoint.y);
    await expect
      .poll(() => page.evaluate(() => document.activeElement === document.body))
      .toBe(true);
    const afterClick = await settle(page, 12);
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "free-scrolling",
    );
    expect(Math.abs(afterClick.scrollTop - before)).toBeLessThanOrEqual(1);
  });

  test("a finger resting above an answer keeps it in place through the first reply", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await prepareAnswer(
      page,
      "view=detailed&question=text",
      false,
      "from focus",
    );
    const paragraph = await visibleParagraphAboveEditor(page);
    await withFingerDown(page, paragraph, async (move) => {
      const stop = await checkBaseline(page);
      await streamUntilGrowth(page);
      await nextFrames(page, 22);
      await stopStream(page);
      expectStayed(await stop(), "first reply during touch");
      await expectHeld(page, "first reply during touch");

      const scroll = page.locator(SCROLL);
      const before = await scroll.evaluate((node) => node.scrollTop);
      await move(110);
      expect(await scroll.evaluate((node) => node.scrollTop)).toBeLessThan(
        before - 30,
      );
    });
  });

  test("clicking the question keeps a typed answer in place on phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await prepareAnswer(page, "view=detailed&question=text", false, "off");
    await streamUntilGrowth(page);
    await stopStream(page);
    await expectHeld(page, "initial held answer");

    const before = await settle(page, 12);
    const card = page.locator("[data-request-card]");
    await card.getByText("What should the release note say?").click();
    const after = await settle(page, 12);
    await expect(card.locator("..")).toBeFocused();
    expect(after.mode).toBe("free-scrolling");
    expect(after.scrollTop).toBe(before.scrollTop);
    await expect(card.getByRole("textbox")).toHaveText("Ship it Friday");
  });

  test("a held answer stays put when its caret returns during touch on phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "view=detailed&question=text");
    await ask(page, "q1");
    await focusAnswer(page, false);
    await page.keyboard.type("Ship it Friday");
    await streamUntilGrowth(page);
    await stopStream(page);
    await expectHeld(page, "initial held answer");

    const firstParagraph = await visibleParagraphAboveEditor(page);
    await page.mouse.click(firstParagraph.x, firstParagraph.y);
    await expect
      .poll(() => page.evaluate(() => document.activeElement === document.body))
      .toBe(true);
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "free-scrolling",
    );

    await watchField(page);
    await focusAnswer(page, false);
    await expectHeld(page, "answer caret returned");
    const touchParagraph = await visibleParagraphAboveEditor(page);
    await withFingerDown(page, touchParagraph, async () => {
      const stop = await checkBaseline(page);
      await streamUntilGrowth(page);
      await stopStream(page);
      expectStayed(await stop(), "caret returned during touch");
    });
  });

  test("scrolling inside a long answer keeps following on phone", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "view=detailed&question=text");
    await ask(page, "q1");
    await focusAnswer(page, false);
    for (let line = 1; line <= 8; line += 1) {
      if (line > 1) await page.keyboard.press("Shift+Enter");
      await page.keyboard.type(`Answer line ${String(line)} Friday`);
    }
    const innerScrollBefore = await answerInnerScrollTop(page);
    expect(
      innerScrollBefore,
      "answer starts scrolled inside its field",
    ).toBeGreaterThan(0);

    await streamUntilGrowth(page);
    await stopStream(page);
    await expectHeld(page, "long answer before inner scroll");
    const transcriptScrollBefore = await page
      .locator(SCROLL)
      .evaluate((node) => node.scrollTop);
    const fieldPoint = await centreOf(page.locator(FIELD).last());
    await withFingerDown(page, fieldPoint, async (move) => {
      await move(200);
      expect(await answerInnerScrollTop(page)).toBe(0);
      const transcriptScrollAfter = await page
        .locator(SCROLL)
        .evaluate((node) => node.scrollTop);
      expect(transcriptScrollAfter).toBe(transcriptScrollBefore);
      // The intentional inner scroll is over. Record from here through the next reply.
      await watchField(page);
    });

    await expectHeld(page, "long answer after inner scroll");
    const stop = await checkBaseline(page);
    await streamUntilGrowth(page);
    await stopStream(page);
    expectStayed(await stop(), "answer while its inner scroll reached top");

    const send = page.getByRole("button", { name: "Send answer" });
    const sendPoint = await centreOf(send);
    await page.mouse.click(sendPoint.x, sendPoint.y);
    await expect(page.locator("[data-request-card][data-settled]")).toHaveCount(
      1,
    );
    const settled = await settle(page, 12);
    expect(settled.mode).toBe("following-end");
    expect(
      settled.scrollHeight - settled.clientHeight - settled.scrollTop,
    ).toBeLessThanOrEqual(1);
  });

  for (const streaming of [false, true]) {
    test(`closing a secret card ${streaming ? "after a reply stream" : "without a reply"} releases its field`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await open(page, "view=detailed&question=secret");
      await ask(page, "q1");
      if (streaming) await watchField(page);
      await focusSecret(page);
      await page.keyboard.type("abcdefgh");
      if (streaming) {
        const stop = await checkBaseline(page);
        await streamUntilGrowth(page);
        await stopStream(page);
        const samples = await stop();
        expectSecretStayed(samples);
      }
      expect(
        await page.evaluate(
          () => window.__secretInputRef?.deref() !== undefined,
        ),
      ).toBe(true);
      // Enter leaves a removed field focused, and React keeps it; Save exposes only what the latch retains.
      const save = page.locator('[data-request-card] button[type="submit"]');
      const savePoint = await centreOf(save);
      await page.mouse.click(savePoint.x, savePoint.y);
      await expect(
        page.locator("[data-request-card][data-settled]"),
      ).toHaveCount(1);
      await expectSecretCollected(page);
      if (streaming) {
        await expect(page.locator(SCROLL)).toHaveAttribute(
          "data-scroll-mode",
          "following-end",
        );
        const end = await settle(page, 12);
        expect(end.mode).toBe("following-end");
        expect(
          end.scrollHeight - end.clientHeight - end.scrollTop,
        ).toBeLessThanOrEqual(1);
      }
    });
  }

  test("sending after the held field resumes following at the end", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepareAnswer(page, "view=detailed&question=text", false, "off");
    await streamUntilGrowth(page);
    await expectHeld(page, "send answer");
    await page.evaluate(() => window.__chatScrollProbe.stopStream());
    const send = page.getByRole("button", { name: "Send answer" });
    const sendPoint = await centreOf(send);
    await page.mouse.click(sendPoint.x, sendPoint.y);
    await expect(page.locator("[data-request-card][data-settled]")).toHaveCount(
      1,
    );
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "following-end",
    );
    const settled = await settle(page, 12);
    expect(
      settled.scrollHeight - settled.clientHeight - settled.scrollTop,
    ).toBeLessThanOrEqual(1);
  });

  test("sending after the person scrolls keeps their chosen position", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepareAnswer(page, "view=detailed&question=text", false, "off");
    await streamUntilGrowth(page);
    await expectHeld(page, "reader scroll then send");
    await page.evaluate(() => window.__chatScrollProbe.stopStream());
    // Measuring older rows can change scrollTop without moving the answer.
    // Take both sides of the wheel gesture from a settled view.
    const { scrollTop: beforeScroll } = await settle(page, 12);
    await page.mouse.move(400, 500);
    await page.mouse.wheel(0, -180);
    const moved = await settle(page, 12);
    expect(moved.scrollTop).toBeLessThan(beforeScroll);
    const chosen = moved.scrollTop;
    const send = page.getByRole("button", { name: "Send answer" });
    const sendPoint = await centreOf(send);
    await page.mouse.click(sendPoint.x, sendPoint.y);
    await expect(page.locator("[data-request-card][data-settled]")).toHaveCount(
      1,
    );
    const settled = await settle(page, 12);
    expect({ scrollTop: settled.scrollTop, mode: settled.mode }).toEqual({
      scrollTop: chosen,
      mode: "free-scrolling",
    });
  });

  test("moving to the next question keeps the hold until focus leaves the transcript", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, "view=detailed&question=two");
    await ask(page, "q1");
    await focusAnswer(page, false);
    await page.keyboard.type("Ship it Friday");
    await streamUntilGrowth(page);
    await nextFrames(page, 3);
    await expectHeld(page, "next question");
    await page.evaluate(() => window.__chatScrollProbe.stopStream());
    const next = page.getByRole("button", { name: "Next question" });
    const point = await centreOf(next);
    await page.mouse.click(point.x, point.y);
    await nextFrames(page, 4);
    await focusAnswer(page, false);
    await page.keyboard.type("Priya");
    await nextFrames(page, 3);
    await expectHeld(page, "second page");
    const beforeLeaving = await settle(page, 12);
    expect(
      beforeLeaving.scrollHeight -
        beforeLeaving.clientHeight -
        beforeLeaving.scrollTop,
    ).toBeGreaterThan(100);
    await expectFieldInView(page, "[data-request-card]");
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.style.position = "fixed";
      input.style.top = "8px";
      input.style.right = "8px";
      input.setAttribute("aria-label", "Outside transcript focus target");
      document.body.append(input);
      input.focus({ preventScroll: true });
    });
    await expect(
      page.getByRole("textbox", { name: "Outside transcript focus target" }),
    ).toBeFocused();
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "following-end",
    );
    const resumed = await settle(page, 12);
    expect(
      resumed.scrollHeight - resumed.clientHeight - resumed.scrollTop,
    ).toBeLessThanOrEqual(1);
  });

  // Already true on main: follow without focus, tolerate answer growth, and preserve scrolled-up reading.
  test("chat at the end still follows a long reply with no field focused", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, "view=detailed");
    const before = await page
      .locator(SCROLL)
      .evaluate((node) => node.scrollTop);
    await streamUntilGrowth(page);
    await page.evaluate(() => window.__chatScrollProbe.stopStream());
    const settled = await settle(page, 12);
    expect(settled.mode).toBe("following-end");
    expect(
      settled.scrollHeight - settled.clientHeight - settled.scrollTop,
    ).toBeLessThanOrEqual(1);
    expect(settled.scrollTop).toBeGreaterThan(before);
  });

  test("typing more lines into the field does not stop following by itself", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepareAnswer(page, "view=detailed&question=text", false, "off");
    const field = page.locator(FIELD).last();
    const before = await field.boundingBox();
    if (before === null) throw new Error("answer field has no layout box");
    await page.keyboard.type(
      "A long answer that wraps onto more than one line. ".repeat(4),
    );
    await settle(page, 12);
    await expect(field).toBeFocused();
    const after = await field.boundingBox();
    if (after === null) throw new Error("grown answer field has no layout box");
    expect(after.height).toBeGreaterThan(before.height);
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "following-end",
    );
    const view = await settle(page, 12);
    expect(
      view.scrollHeight - view.clientHeight - view.scrollTop,
    ).toBeLessThanOrEqual(1);
  });

  test("typing while already scrolled up keeps the person's position", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await open(page, "view=detailed&question=text");
    await ask(page, "q1");
    const node = page.locator(SCROLL);
    const initialTop = (await settle(page, 12)).scrollTop;
    await page.mouse.move(400, 500);
    await page.mouse.wheel(0, -40);
    const view = await settle(page, 12);
    expect(view.scrollTop).toBeLessThan(initialTop);
    await expectFieldInView(page, `${SCROLL} [role="textbox"]`);
    await expect(node).toHaveAttribute("data-scroll-mode", "free-scrolling");
    await watchField(page);
    await focusAnswer(page, false);
    await page.keyboard.type("Ship it Friday");
    const stop = await checkBaseline(page);
    await streamUntilGrowth(page);
    await nextFrames(page, 6);
    await stopStream(page);
    const samples = await stop();
    expectStayed(samples, "field while scrolled up");
  });
});

// A bare scrollTop write can be corrected while the transcript follows
// its tail. Wheel over the transcript so it observes the reader leaving.
async function wheelTranscript(page: Page, delta: number) {
  await page.mouse.move(400, 300);
  await page.mouse.wheel(0, delta);
}

async function showTopEdge(page: Page, target: Locator, pixels: number) {
  await settle(page, 4);
  const delta = await target.evaluate((node, visible) => {
    const scroll = node.closest('[data-testid="chat-messages-scroll"]');
    if (!scroll) throw new Error("missing chat scroll area");
    return (
      node.getBoundingClientRect().top -
      scroll.getBoundingClientRect().bottom +
      visible
    );
  }, pixels);
  await wheelTranscript(page, delta);
  await settle(page, 4);
}

test.describe("question shortcuts in the bots view", () => {
  const botText = "Update 0, line 1.";
  const options = "view=bots&botSends=1&question=choice";

  for (const [sender, text] of [
    ["bot", botText],
    ["person", "Question 29:"],
  ] as const) {
    test(`a digit answers once after clicking a ${sender} message`, async ({
      page,
    }) => {
      await open(page, options);
      await ask(page, "q1");
      const bubble = page
        .locator("[data-courier-bubble-box]")
        .filter({ hasText: text });
      // The timestamp can cover the middle of a short paragraph. Click the first word.
      await bubble.getByText(text).click({ position: { x: 8, y: 10 } });
      await expect(bubble).toBeFocused();
      const card = page.locator("[data-request-card]");
      await expect(card).not.toHaveAttribute("data-settled");
      await expect(
        card.getByRole("button", { name: "Option B" }),
      ).toBeInViewport();
      await page.keyboard.press("2");
      await expect(card).toHaveAttribute("data-settled", "");
      const answers = await page.evaluate(() =>
        window.__chatScrollProbe
          .frameLog()
          .filter((line) => line.endsWith("requestAnswer q1")),
      );
      expect(answers).toHaveLength(1);
    });
  }

  test.describe("two open questions", () => {
    const wording = "What should the release note say?";
    // The virtual list can mount these bubbles in either DOM order.
    function bubble(page: Page, text: string) {
      return page
        .locator("[data-courier-bubble-box]")
        .filter({ hasText: text });
    }

    function choice(page: Page, id: string) {
      return bubble(page, id).getByRole("button", { name: "Option B" });
    }

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await open(page, options);
      await ask(page, "q1");
      await ask(page, "q2");
      await expect(choice(page, "Question q1")).toBeInViewport();
      await expect(choice(page, "Question q2")).toBeInViewport();
    });

    for (const text of [wording, "Needs you", botText]) {
      test(`a digit after clicking "${text}" answers only the intended question`, async ({
        page,
      }) => {
        const newest = text === botText;
        const clicked = bubble(page, newest ? botText : "Question q1");
        await clicked.getByText(text).click({ position: { x: 8, y: 10 } });
        await expect(clicked).toBeFocused();
        await page.keyboard.press("2");
        await expect(
          page.locator("[data-request-card][data-settled]"),
        ).toHaveCount(1);
        const answers = await page.evaluate(() =>
          window.__chatScrollProbe
            .frameLog()
            .filter((line) => line.includes("requestAnswer ")),
        );
        expect(answers).toHaveLength(1);
        expect(answers[0]).toContain(
          newest ? "requestAnswer q2" : "requestAnswer q1",
        );
        await expect(
          choice(page, newest ? "Question q1" : "Question q2"),
        ).toHaveAttribute("aria-pressed", "false");
      });
    }

    test("a focused question scrolled away does not pass its digit to the next one", async ({
      page,
    }) => {
      const first = bubble(page, "Question q1");
      await first.getByText(wording).click();
      await expect(first).toBeFocused();
      await page.setViewportSize({ width: 1280, height: 320 });
      await page.mouse.move(400, 180);
      await page.mouse.wheel(0, 900);
      await expect(first).not.toBeInViewport();
      await expect(choice(page, "Question q2")).toBeInViewport();
      await expect(first).toBeFocused();
      await page.keyboard.press("2");
      await expect(choice(page, "Question q1")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await expect(choice(page, "Question q2")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    });
  });

  test("a digit on a message action leaves the question alone", async ({
    page,
  }) => {
    await open(page, options);
    await ask(page, "q1");
    const group = page
      .locator("[data-courier-bubble-group]")
      .filter({ hasText: botText });
    const copy = group.getByRole("button", { name: "Copy text" });
    await copy.focus();
    await expect(copy).toBeFocused();
    await page.keyboard.press("2");
    await expect(
      page.getByRole("button", { name: "Option B" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  test("an unused digit on the interview card cannot answer a different question", async ({
    page,
  }) => {
    await open(page, options + "&interview=1");
    await ask(page, "q1");
    const interview = page.getByTestId("interview-card");
    await interview.focus();
    await expect(interview).toBeFocused();
    const choice = page.getByRole("button", { name: "Option B" });
    await expect(choice).toBeInViewport();
    await page.keyboard.press("2");
    await expect(choice).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("numbered question rows", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, "view=detailed&question=choice");
  });

  test("a new question leaves an empty composer alone, and Something else takes its own digits", async ({
    page,
  }) => {
    await page.evaluate(() => {
      const composer = document.createElement("div");
      composer.contentEditable = "true";
      composer.setAttribute("aria-label", "Message");
      document.body.append(composer);
      composer.focus();
    });
    await ask(page, "q1");
    const composer = page.getByLabel("Message", { exact: true });
    await expect(composer).toBeFocused();
    await page.keyboard.press("1");
    await expect(composer).toHaveText("1");
    await page.getByRole("button", { name: "Option A" }).focus();
    await page.keyboard.press("3");
    const typedAnswer = page.getByRole("textbox", {
      name: "Type your answer",
    });
    await expect(typedAnswer).toBeFocused();
    await page.keyboard.press("2");
    await expect(typedAnswer).toHaveText("2");
    await expect(page.locator("[data-settled]")).toHaveCount(0);
  });

  for (const focused of [false, true]) {
    test(
      focused
        ? "the focused question wins over a newer one"
        : "only the newest visible question takes a digit",
      async ({ page }) => {
        await ask(page, "q1");
        await ask(page, "q2");
        const cards = page.locator("[data-request-card]");
        const first = cards.first().getByRole("button", { name: "Option A" });
        await expect(first).toBeInViewport();
        if (focused) await first.focus();
        await page.keyboard.press("2");
        await expect(cards.nth(focused ? 0 : 1)).toHaveAttribute(
          "data-settled",
          "",
        );
        await expect(
          cards.nth(focused ? 1 : 0).getByRole("button", { name: "Option B" }),
        ).toHaveAttribute("aria-pressed", "false");
      },
    );
  }

  test("modified, repeated and composing digits, background chats and controls never answer", async ({
    page,
  }) => {
    await ask(page, "q1");
    const pick = page.getByRole("button", { name: "Option A" });
    await expect(pick).toBeInViewport();
    for (const key of ["Control+1", "Shift+1", "Meta+1", "Alt+1"])
      await page.keyboard.press(key);
    for (const init of [{ repeat: true }, { isComposing: true }])
      await page
        .locator("body")
        .dispatchEvent("keydown", { key: "1", ...init });
    const chat = page.locator("[data-chat-keyboard-scroll-scope]");
    await chat.evaluate((node) => node.setAttribute("data-active", "false"));
    await page.keyboard.press("1");
    await chat.evaluate((node) => node.setAttribute("data-active", "true"));
    for (const tag of ["input", "textarea", "button", "select"]) {
      await page.evaluate((name) => {
        const field = document.createElement(name);
        document.body.append(field);
        field.focus();
      }, tag);
      await page.keyboard.press("1");
    }
    await expect(pick).toHaveAttribute("aria-pressed", "false");
  });

  test("a question scrolled away cannot answer even with focus", async ({
    page,
  }) => {
    await ask(page, "q1");
    const pick = page.getByRole("button", { name: "Option A" });
    await pick.focus();
    await wheelTranscript(page, -900);
    await expect(pick).not.toBeInViewport();
    await page.keyboard.press("1");
    await wheelTranscript(page, 1800);
    await expect(pick).toBeInViewport();
    await expect(pick).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("two open questions in Detailed", () => {
  const wording = "What should the release note say?";

  function card(page: Page, id: string) {
    return page
      .locator("[data-request-card]")
      .filter({ hasText: `Question ${id}` });
  }

  function choice(page: Page, id: string) {
    return card(page, id).getByRole("button", { name: "Option B" });
  }

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1200 });
    await open(page, "view=detailed&question=choice");
    await ask(page, "q1");
    await ask(page, "q2");
    await expect(choice(page, "q1")).toBeInViewport();
    await expect(choice(page, "q2")).toBeInViewport();
  });

  for (const [clicked, other, text] of [
    ["q1", "q2", wording],
    ["q1", "q2", "Needs you"],
    ["q2", "q1", wording],
  ] as const) {
    test(`a digit after clicking "${text}" of ${clicked} answers only ${clicked}`, async ({
      page,
    }) => {
      await card(page, clicked).getByText(text).click();
      await page.keyboard.press("2");
      await expect(
        page.locator("[data-request-card][data-settled]"),
      ).toHaveCount(1);
      const answers = await page.evaluate(() =>
        window.__chatScrollProbe
          .frameLog()
          .filter((line) => line.includes("requestAnswer ")),
      );
      expect(answers).toHaveLength(1);
      expect(answers[0]).toContain(`requestAnswer ${clicked}`);
      await expect(choice(page, other)).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    });
  }

  test("a clicked question scrolled away does not pass its digit to the next one", async ({
    page,
  }) => {
    await card(page, "q1").getByText(wording).click();
    await page.setViewportSize({ width: 1280, height: 400 });
    await wheelTranscript(page, 900);
    await expect(card(page, "q1")).not.toBeInViewport();
    // The shortcut only fires when its entire number is visible.
    await expect(choice(page, "q2")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("2");
    await nextFrames(page, 15);
    const answers = await page.evaluate(() =>
      window.__chatScrollProbe
        .frameLog()
        .filter((line) => line.includes("requestAnswer ")),
    );
    expect(answers).toHaveLength(0);
  });
});

test.describe("when a card leaves the transcript viewport", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page, "view=detailed&question=choice");
    await ask(page, "q1");
  });
  test("a sliver of the newer question cannot take a digit from the visible one", async ({
    page,
  }) => {
    await ask(page, "q2");
    const cards = page.locator("[data-request-card]");
    await showTopEdge(page, cards.last(), 8);
    await expect(cards.last()).toBeInViewport();
    await expect(
      cards.last().getByRole("button", { name: "Option B" }),
    ).not.toBeInViewport();
    await expect(
      cards.first().getByRole("button", { name: "Option B" }),
    ).toBeInViewport();
    await page.keyboard.press("2");
    await expect(cards.first()).toHaveAttribute("data-settled", "");
    await expect(
      cards.last().getByRole("button", { name: "Option B" }),
    ).toHaveAttribute("aria-pressed", "false");
  });
  test("focus inside a background chat cannot submit, then a digit on Skip in the active chat answers", async ({
    page,
  }) => {
    const chat = page.locator("[data-chat-keyboard-scroll-scope]");
    const first = page.getByRole("button", { name: "Option A" });
    await first.focus();
    await chat.evaluate((node) => node.setAttribute("data-active", "false"));
    await page.keyboard.press("1");
    await expect(first).toHaveAttribute("aria-pressed", "false");
    await chat.evaluate((node) => node.setAttribute("data-active", "true"));
    await page.getByRole("button", { name: "Skip", exact: true }).focus();
    await page.keyboard.press("2");
    await expect(page.locator("[data-request-card]")).toHaveAttribute(
      "data-settled",
      "",
    );
  });
  test("a click still sends if the question scrolls out during its highlight", async ({
    page,
  }) => {
    await page.getByRole("button", { name: "Option B" }).click();
    await wheelTranscript(page, -900);
    await nextFrames(page, 20);
    await expect(page.locator("[data-request-card]")).not.toBeInViewport();
    await wheelTranscript(page, 1800);
    await expect(page.locator("[data-request-card]")).toHaveAttribute(
      "data-settled",
      "",
    );
  });

  test("two pixels of padding do not make the numbered choice visible", async ({
    page,
  }) => {
    await ask(page, "q2");
    const cards = page.locator("[data-request-card]");
    const second = cards.last().getByRole("button", { name: "Option B" });
    await showTopEdge(page, second, 2);
    await expect(second).toBeInViewport();
    await expect(
      cards.last().getByText("Option B", { exact: true }),
    ).not.toBeInViewport();
    await expect(
      cards.first().getByRole("button", { name: "Option B" }),
    ).toBeInViewport();
    await page.keyboard.press("2");
    await nextFrames(page, 15);
    await expect(page.locator("[data-request-card][data-settled]")).toHaveCount(
      0,
    );
    await expect(second).toHaveAttribute("aria-pressed", "false");
    await expect(
      cards.first().getByRole("button", { name: "Option B" }),
    ).toHaveAttribute("aria-pressed", "false");
  });
});

// Pane widths for the inline and stacked permission actions. An outside
// request puts the open approval in the transcript in both views.
for (const view of ["bots", "detailed"]) {
  for (const width of [790, 460]) {
    test(`Deny shows the whole form in ${view} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width === 790 ? 820 : 680 });
      await open(
        page,
        `view=${view}&botSends=2&unseenSends=1&foldFirstUnread=1&question=permission&questionSession`,
      );
      await ask(page, "q1");
      const card = page.locator("[data-request-card]");
      const start = await settle(page, 8);
      expect(start.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
      const closed = await boxOf(card);
      await card.getByRole("button", { name: "Deny…", exact: true }).click();
      const reason = card.getByLabel("Tell the agent why (optional)");
      await expect(reason).toBeFocused();
      const end = await settle(page, 8);
      // The card, not the list: older rows that load above it meanwhile can be
      // shorter than the list expected and take more off than the form adds.
      expect((await boxOf(card)).height).toBeGreaterThan(closed.height);
      expect(end.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
      expect(end.pill).toBe(false);
      const dockTop = await page
        .locator(SCROLL)
        .evaluate(
          (node) =>
            node.getBoundingClientRect().bottom -
            Number.parseFloat(getComputedStyle(node).scrollPaddingBottom),
        );
      const deny = card.getByRole("button", { name: "Deny", exact: true });
      const cancel = card.getByRole("button", { name: "Cancel", exact: true });
      for (const control of [reason, deny, cancel]) {
        const box = await boxOf(control);
        expect(box.y + box.height).toBeLessThanOrEqual(dockTop);
        expect(await isHitAtCentre(control)).toBe(true);
      }
      // A locator click could scroll the hidden button into view for us.
      const point = await centreOf(deny);
      await page.mouse.click(point.x, point.y);
      await expect
        .poll(() => page.evaluate(() => window.__chatScrollProbe.frameLog()))
        .toContain("requestDecide q1 deny");
    });
  }
  for (const width of [790, 390]) {
    test(`Deny keeps the first of three fields visible near the top in ${view} at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 820 });
      await open(
        page,
        `view=${view}&botSends=2&unseenSends=1&foldFirstUnread=1&question=permission&questionSession`,
      );
      const cards = page.locator("[data-request-card]");
      for (const id of ["q1", "q2", "q3"]) {
        await page.evaluate(
          (key) => window.__chatScrollProbe.askQuestion(key),
          id,
        );
      }
      await expect(cards).toHaveCount(3);
      await settle(page, 8);
      // In the bots view each request has a row of its own, and the virtual
      // list can mount those rows in any DOM order.
      const first =
        view === "bots"
          ? page.locator('[data-row-key*="block-q1"] [data-request-card]')
          : cards.first();
      const openDeny = first.getByRole("button", {
        name: "Deny…",
        exact: true,
      });
      const initial = await boxOf(openDeny);
      // Leave just enough room above the first action for a direct click.
      await page.setViewportSize({
        width,
        height: Math.round(820 - initial.y + 4),
      });
      const start = await settle(page, 8);
      expect(start.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
      await expect(openDeny).toBeInViewport({ ratio: 1 });
      const point = await centreOf(openDeny);
      await page.mouse.click(point.x, point.y);
      const reason = cards.getByLabel("Tell the agent why (optional)");
      await expect(reason).toBeFocused();
      for (const text of ["", "Please wait"]) {
        if (text) await page.keyboard.type(text);
        await settle(page, 8);
        await expect(reason).toHaveValue(text);
        await expect(reason).toBeInViewport({ ratio: 1 });
        expect(await isHitAtCentre(reason)).toBe(true);
      }
    });
  }
}
