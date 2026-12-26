import { expect, test, type Page } from "@playwright/test";
import { centreOf, fixture, nextFrames } from "./support/fixtures";
import { settle } from "./support/chat-scroll-oracle";

const SCROLL = '[data-testid="chat-messages-scroll"]';
const FIELD = `${SCROLL} [contenteditable="true"]`;

interface FieldSample {
  readonly top: number | null;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly text: string;
}

declare global {
  interface Window {
    __answerFieldSamples: { stop: () => FieldSample[] };
  }
}

async function open(page: Page, options: string): Promise<void> {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&turns=30&${options}`,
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
    const other = page.getByRole("button", { name: /^Other/ }).last();
    const point = await centreOf(other);
    await page.mouse.click(point.x, point.y);
  } else {
    const textbox = page.locator(`${SCROLL} [role="textbox"]`).last();
    const point = await centreOf(textbox);
    await page.mouse.click(point.x, point.y);
  }
  await expect(page.locator(FIELD).last()).toBeFocused();
}

async function startSampling(
  page: Page,
): Promise<() => Promise<FieldSample[]>> {
  await page.evaluate(() => {
    const field = document.activeElement;
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (!(field instanceof HTMLElement) || node === null) {
      throw new Error("focused answer field is not in the chat");
    }
    const samples: FieldSample[] = [];
    let active = true;
    const sample = (): void => {
      if (!active) return;
      const box = field.getBoundingClientRect();
      const view = node.getBoundingClientRect();
      samples.push({
        top: field.isConnected ? box.top : null,
        visible:
          field.isConnected && box.bottom > view.top && box.top < view.bottom,
        focused: document.activeElement === field,
        text: field.textContent,
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    window.__answerFieldSamples = {
      stop: () => {
        active = false;
        return samples;
      },
    };
  });
  return () => page.evaluate(() => window.__answerFieldSamples.stop());
}

async function streamUntilGrowth(page: Page): Promise<void> {
  const before = await page
    .locator(SCROLL)
    .evaluate((node) => node.scrollHeight);
  await page.evaluate(() => window.__chatScrollProbe.startParagraphStream(18));
  await page.waitForFunction(
    ({ selector, beforeHeight }) => {
      const node = document.querySelector<HTMLElement>(selector);
      return node !== null && node.scrollHeight > beforeHeight + 80;
    },
    { selector: SCROLL, beforeHeight: before },
  );
}

async function stopStream(page: Page): Promise<void> {
  await page.evaluate(() => window.__chatScrollProbe.stopStream());
  await nextFrames(page, 3);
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
    `${label}: top drift ${drift.toFixed(2)}px across ${samples.length} frames`,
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

async function prepareAnswer(
  page: Page,
  options: string,
  choice: boolean,
): Promise<void> {
  await open(page, options);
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
        );
        const stop = await startSampling(page);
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

  test("bots view answer stays in place while bot messages arrive", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepareAnswer(
      page,
      "view=bots&botSends=12&botSendLines=2&question=text",
      false,
    );
    const stop = await startSampling(page);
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
    await prepareAnswer(page, "view=detailed&question=text", false);
    const stop = await startSampling(page);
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
    const editor = page.locator(FIELD).last();
    const point = await centreOf(editor);
    await page.mouse.click(point.x, point.y);
    await expect(editor).toBeFocused();
    await page.keyboard.type(" Friday");
    const stop = await startSampling(page);
    await streamUntilGrowth(page);
    await page.keyboard.type(" shipped soon");
    await nextFrames(page, 8);
    await stopStream(page);
    const samples = await stop();
    expectStayed(samples, "sent-message editor");
    expect(samples.at(-1)?.text).toContain("shipped soon");
  });

  test("sending after the held field resumes following at the end", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prepareAnswer(page, "view=detailed&question=text", false);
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
    await prepareAnswer(page, "view=detailed&question=text", false);
    await streamUntilGrowth(page);
    await expectHeld(page, "reader scroll then send");
    await page.evaluate(() => window.__chatScrollProbe.stopStream());
    const node = page.locator(SCROLL);
    const beforeScroll = await node.evaluate((element) => element.scrollTop);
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
    await prepareAnswer(page, "view=detailed&question=text", false);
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
    const initialTop = await node.evaluate((element) => element.scrollTop);
    await page.mouse.move(400, 500);
    await page.mouse.wheel(0, -40);
    const view = await settle(page, 12);
    expect(view.scrollTop).toBeLessThan(initialTop);
    await expectFieldInView(page, `${SCROLL} [role="textbox"]`);
    await expect(node).toHaveAttribute("data-scroll-mode", "free-scrolling");
    await focusAnswer(page, false);
    await page.keyboard.type("Ship it Friday");
    const stop = await startSampling(page);
    await streamUntilGrowth(page);
    await nextFrames(page, 6);
    await stopStream(page);
    const samples = await stop();
    expectStayed(samples, "field while scrolled up");
  });
});
