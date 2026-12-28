import {
  expect,
  test,
  type BrowserContext,
  type ElementHandle,
  type Locator,
  type Page,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

test.setTimeout(90_000);

declare global {
  interface Window {
    __needYou: {
      ask: () => string;
      askFromWorker: (chatId: string, requestId: string) => void;
      reply: (text: string) => void;
      settleElsewhere: (requestId: string) => void;
      settleSent: () => void;
    };
    __needYouHistory: {
      values: string[];
      observer: MutationObserver;
    };
  }
}

const CHIP = '[data-testid="chat-dock-requests-chip"]';
const PANE = "[data-chat-pane]";
const LIST = '[data-testid="open-requests-list"]';
const CURRENT = "[data-current-request]";
const LINE_CHIP = '[data-testid="open-requests-chip"]:visible';
const SHEET = '[data-testid="open-requests-sheet"]';
const SHEET_ROW = `${SHEET} [data-request-row]`;

async function openWindow(
  page: Page,
  count: 1 | 5 | 23,
  answers: "held" | "timed",
): Promise<void> {
  await page.goto(
    `${fixture("need-you-window")}?open=${String(count)}&answers=${answers}`,
  );
  await expect(page.locator(CHIP)).toBeVisible();
  await expect(page.locator(PANE)).toBeVisible();
  await nextFrames(page, 3);
}

async function openWindowWithPhoneKeyboard(page: Page): Promise<void> {
  await page.setViewportSize({ width: 700, height: 360 });
  await page.addInitScript(() => {
    const viewport = Object.assign(new EventTarget(), {
      height: 200,
      width: 700,
      scale: 1,
      offsetTop: 0,
      offsetLeft: 0,
      pageTop: 0,
      pageLeft: 0,
    });
    Object.defineProperty(window, "visualViewport", {
      value: viewport,
      configurable: true,
    });
  });
  await page.goto(`${fixture("need-you-window")}?open=5&answers=held`);
  await expect(page.locator(PANE)).toBeVisible();
  await nextFrames(page, 3);
}

async function next(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Next request" }).click();
  await expect(page.locator(LIST)).toHaveCount(0);
  await waitForCurrentInPane(page);
}

async function walkNextRequests(page: Page, steps: number): Promise<string[]> {
  return page.evaluate(async (stepCount) => {
    const visited: string[] = [];
    for (let step = 0; step < stepCount; step += 1) {
      const before = document.querySelectorAll("[data-current-request]");
      const beforeId =
        before.length === 1 ? before[0].getAttribute("data-block-id") : null;
      const button = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Next request"]',
      );
      if (button === null)
        throw new Error(`step ${String(step + 1)} has no Next request button`);
      button.click();

      let landed: string | null = null;
      for (let frame = 0; frame < 120; frame += 1) {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => resolve()),
        );
        const current = document.querySelectorAll("[data-current-request]");
        if (current.length !== 1) continue;
        const card = current[0];
        const id = card.getAttribute("data-block-id");
        const pane = card.closest("[data-chat-pane]");
        if (
          id === null ||
          id === beforeId ||
          pane === null ||
          document.querySelector('[data-testid="open-requests-list"]') !== null
        )
          continue;
        const cardBounds = card.getBoundingClientRect();
        const paneBounds = pane.getBoundingClientRect();
        if (
          cardBounds.top < paneBounds.top ||
          cardBounds.bottom > paneBounds.bottom
        )
          continue;
        landed = id;
        break;
      }
      if (landed === null)
        throw new Error(
          `step ${String(step + 1)} from ${beforeId ?? "none"} did not land on a different current request in the pane`,
        );
      visited.push(landed);
    }
    return visited;
  }, steps);
}

async function waitForCurrentInPane(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const current = document.querySelectorAll("[data-current-request]");
      if (current.length !== 1) return false;
      const card = current[0];
      const pane = card.closest("[data-chat-pane]");
      if (pane === null) return false;
      const cardBounds = card.getBoundingClientRect();
      const paneBounds = pane.getBoundingClientRect();
      return (
        cardBounds.top >= paneBounds.top &&
        cardBounds.bottom <= paneBounds.bottom
      );
    },
    undefined,
    { polling: "raf" },
  );
}

type AutomaticJumpInput = "pointerdown" | "keydown" | "blur" | "none";

const automaticJumpInputs = [
  ["a press on the message box", "pointerdown"],
  ["a key", "keydown"],
  ["leaving the window", "blur"],
] as const;

async function automaticRequestJumpScroll(
  page: Page,
  input: AutomaticJumpInput,
): Promise<{ readonly first: number; readonly final: number }> {
  await openWindow(page, 5, "held");
  await next(page);
  await answerQuestion(page, 1);
  const firstScroll = page.evaluate(
    (kind) =>
      new Promise<number>((resolve) => {
        const scroller = document.querySelector<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        if (scroller === null) throw new Error("chat scroller is missing");
        const onScroll = (): void => {
          if (
            document
              .querySelector("[data-current-request]")
              ?.getAttribute("data-block-id") !== "block-question-2"
          )
            return;
          const top = scroller.scrollTop;
          scroller.removeEventListener("scroll", onScroll);
          if (kind === "pointerdown") {
            const overlay = document.querySelector(
              "[data-chat-lower-surfaces-overlay]",
            );
            if (overlay === null)
              throw new Error("chat lower surfaces are missing");
            overlay.dispatchEvent(
              new PointerEvent("pointerdown", {
                bubbles: true,
                composed: true,
              }),
            );
          } else if (kind === "keydown") {
            document.body.dispatchEvent(
              new KeyboardEvent("keydown", {
                key: "a",
                bubbles: true,
                composed: true,
              }),
            );
          } else if (kind === "blur") {
            window.dispatchEvent(new Event("blur"));
          }
          resolve(top);
        };
        scroller.addEventListener("scroll", onScroll);
      }),
    input,
  );
  await page.evaluate(() => window.__needYou.settleSent());
  const first = await firstScroll;
  const highlight = page.locator(
    `${PANE} [data-navigation-highlighted="true"]`,
  );
  await expect(highlight).toHaveCount(1);
  await expect(highlight).toHaveCount(0);
  const final = await page
    .getByTestId("chat-messages-scroll")
    .evaluate((scroller) => scroller.scrollTop);
  return { first, final };
}

async function wheelConversation(page: Page, deltaY: number): Promise<void> {
  const pane = await page.locator(PANE).boundingBox();
  if (pane === null) throw new Error("chat pane has no box");
  await page.mouse.move(pane.x + pane.width / 2, pane.y + 100);
  await page.mouse.wheel(0, deltaY);
}

async function observeCurrent(page: Page): Promise<void> {
  await page.evaluate(() => {
    const current = (): string =>
      document
        .querySelector("[data-current-request]")
        ?.getAttribute("data-block-id") ?? "none";
    const values = [current()];
    const observer = new MutationObserver(() => values.push(current()));
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-current-request"],
    });
    Reflect.set(window, "__needYouHistory", { values, observer });
  });
}

async function expectAnswerEnded(page: Page, count: string): Promise<void> {
  await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
    count,
  );
  await expect(page.locator(CURRENT)).toHaveCount(0);
}

async function expectOnlyCurrentRequest(
  page: Page,
  requestId: string,
): Promise<void> {
  const values = await page.evaluate(() => {
    window.__needYouHistory.observer.disconnect();
    return window.__needYouHistory.values;
  });
  expect(values.at(-1)).toBe("none");
  expect(values.every((id) => id === requestId || id === "none")).toBe(true);
}

async function outsideArrowHitPoint(
  arrow: Locator,
): Promise<readonly [number, number]> {
  const point = await arrow.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    for (let distance = 1; distance <= 44; distance += 1) {
      for (const y of [box.top - distance, box.bottom + distance]) {
        const hit = document.elementFromPoint(x, y);
        if (hit === node || (hit !== null && node.contains(hit))) {
          return [x, y] as const;
        }
      }
    }
    return null;
  });
  if (point === null) throw new Error("arrow has no outside touch target");
  return point;
}

async function answerQuestion(page: Page, question: number): Promise<void> {
  const choice = firstChoice(page, question);
  await choice.click();
  await expect(choice).toHaveAttribute("aria-busy", "true");
}

function firstChoice(page: Page, question: number): Locator {
  return page
    .locator(`[data-block-id="block-question-${String(question)}"]`)
    .locator("button[aria-label]")
    .first();
}

async function expectNoPickedChoice(page: Page): Promise<void> {
  await nextFrames(page, 2);
  expect(
    await page
      .locator(`${PANE} button[aria-keyshortcuts][aria-pressed="true"]`)
      .count(),
  ).toBe(0);
}

interface DenialProbe {
  readonly input: Locator;
  readonly element: ElementHandle<HTMLElement | SVGElement>;
  readonly top: number;
}

async function beginWorkerDenial(
  page: Page,
  blockId: string,
): Promise<DenialProbe> {
  const card = page.locator(`[data-block-id="${blockId}"]`);
  await card.getByRole("button", { name: /Deny/ }).click();
  const input = card.getByRole("textbox", {
    name: "Tell the agent why (optional)",
  });
  await input.fill("Wait until the first worker finishes.");
  const box = await input.boundingBox();
  const element = await input.elementHandle();
  if (box === null) throw new Error("worker denial input is missing");
  return { input, element, top: box.y };
}

async function expectDenialProbeToStay(probe: DenialProbe): Promise<void> {
  await expect(probe.input).toHaveValue(
    "Wait until the first worker finishes.",
  );
  await expect(probe.input).toBeFocused();
  expect(
    await probe.element.evaluate((node) => node === document.activeElement),
  ).toBe(true);
  const box = await probe.input.boundingBox();
  if (box === null) throw new Error("worker denial input lost its box");
  expect(Math.abs(box.y - probe.top)).toBeLessThanOrEqual(1);
}

async function selectRequestFromList(
  page: Page,
  requestId: string,
): Promise<Locator> {
  await page.locator(CHIP).locator("[data-segment-words]").click();
  const row = page.locator(`${LIST} [data-request-row="${requestId}"]`);
  await row.click();
  await expect(page.locator(LIST)).toHaveCount(0);
  await expect(page.locator(CURRENT)).toHaveAttribute(
    "data-block-id",
    `block-${requestId}`,
  );
  await waitForCurrentInPane(page);
  return page.locator(`[data-block-id="block-${requestId}"]`);
}

async function streamRepliesAndMeasure(
  page: Page,
  requestId: string,
): Promise<void> {
  const observations = await page.evaluate(async (id) => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) throw new Error("chat scroller is missing");

    const waitForGrowth = (height: number, reply: number): Promise<void> =>
      new Promise((resolve, reject) => {
        const deadline = performance.now() + 5_000;
        const check = (): void => {
          if (scroller.scrollHeight > height) {
            resolve();
          } else if (performance.now() >= deadline) {
            reject(new Error(`reply ${String(reply + 1)} did not arrive`));
          } else {
            requestAnimationFrame(check);
          }
        };
        check();
      });
    const twoFrames = (): Promise<void> =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });

    const measured: Array<{
      readonly cardTop: number;
      readonly cardBottom: number;
      readonly paneTop: number;
      readonly overlayTop: number;
      readonly words: string | null;
    }> = [];
    for (let reply = 0; reply < 9; reply += 1) {
      const height = scroller.scrollHeight;
      window.__needYou.reply(
        `A new note arrived while this question was current. ${String(reply)} ` +
          "The project remains on track and the next check is already underway.",
      );
      await waitForGrowth(height, reply);
      await twoFrames();
      const card = document.querySelector<HTMLElement>(
        `[data-block-id="block-${id}"]`,
      );
      if (card === null)
        throw new Error(
          `question card disappeared after reply ${String(reply + 1)}`,
        );
      const pane = card.closest<HTMLElement>("[data-chat-pane]");
      const overlay = document.querySelector<HTMLElement>(
        "[data-chat-lower-surfaces-overlay]",
      );
      const words = document.querySelector(
        '[data-testid="chat-dock-requests-chip"] [data-segment-words]',
      );
      if (pane === null || overlay === null || words === null)
        throw new Error(`reply ${String(reply + 1)} lost its layout targets`);
      measured.push({
        cardTop: card.getBoundingClientRect().top,
        cardBottom: card.getBoundingClientRect().bottom,
        paneTop: pane.getBoundingClientRect().top,
        overlayTop: overlay.getBoundingClientRect().top,
        words: words.textContent,
      });
    }
    return measured;
  }, requestId);

  expect(observations).toHaveLength(9);
  for (const observation of observations) {
    expect(observation.cardTop).toBeGreaterThanOrEqual(observation.paneTop);
    expect(observation.cardBottom).toBeLessThanOrEqual(observation.overlayTop);
    expect(observation.words).toBe("5 of 6");
  }
}

async function holdRequestAtTheEnd(
  page: Page,
  move: "wheel" | "page-down",
): Promise<void> {
  await openWindow(page, 5, "held");
  for (let index = 1; index <= 4; index += 1) await next(page);
  const highlight = page.locator(
    `${PANE} [data-navigation-highlighted="true"]`,
  );
  await expect(highlight).toHaveCount(1);
  await expect(highlight).toHaveCount(0);
  const card = page.locator('[data-block-id="block-question-4"]');
  const before = await page.evaluate(() => ({
    scrollTop: document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    )?.scrollTop,
    cardTop: document
      .querySelector('[data-block-id="block-question-4"]')
      ?.getBoundingClientRect().top,
  }));
  expect(before.scrollTop).not.toBeUndefined();
  expect(before.cardTop).not.toBeUndefined();

  if (move === "wheel") {
    await wheelConversation(page, 400);
    await wheelConversation(page, 400);
  } else {
    await page.keyboard.press("PageDown");
  }
  await expect(page.locator(CURRENT)).toHaveAttribute(
    "data-block-id",
    "block-question-4",
  );

  const reply = "A complete update arrived. ".repeat(60);
  await page.evaluate((text) => window.__needYou.reply(text), reply);
  await expect(page.getByText(reply, { exact: true })).toBeAttached();
  const pill = page.locator("[data-chat-scroll-pill]");
  await expect(pill).toHaveAttribute(
    "data-chat-scroll-pill-state",
    "new-reply",
  );
  const afterReply = await page.evaluate(() => ({
    scrollTop: document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    )?.scrollTop,
    cardTop: document
      .querySelector('[data-block-id="block-question-4"]')
      ?.getBoundingClientRect().top,
  }));
  expect(afterReply).toEqual(before);
  await expect(card).toBeInViewport();

  await page.getByTestId("scroll-to-end-pill-arrow").click();
  await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
    "5 need you",
  );
  await expect(page.locator(CURRENT)).toHaveCount(0);

  const nextReply = "The newest update follows the reader's jump.";
  await page.evaluate((text) => window.__needYou.reply(text), nextReply);
  await expect(page.getByText(nextReply, { exact: true })).toBeInViewport();
}

async function leaveRequestAtTheEnd(
  page: Page,
  key: "Escape" | "End",
): Promise<void> {
  await openWindow(page, 5, "held");
  for (let index = 1; index <= 4; index += 1) await next(page);
  const highlight = page.locator(
    `${PANE} [data-navigation-highlighted="true"]`,
  );
  await expect(highlight).toHaveCount(1);
  await expect(highlight).toHaveCount(0);

  await page.keyboard.press(key);

  await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
    "5 need you",
  );
  await expect(page.locator(CURRENT)).toHaveCount(0);
  const nextReply = "A long update arrives after Escape. ".repeat(60);
  await page.evaluate((text) => window.__needYou.reply(text), nextReply);
  const latest = page.getByText(nextReply, { exact: true });
  await expect(latest).toBeAttached();
  await expect
    .poll(() =>
      latest.evaluate((message) => {
        const pane = message.closest("[data-testid='chat-messages-scroll']");
        if (pane === null) return false;
        const messageBottom = message.getBoundingClientRect().bottom;
        const paneBounds = pane.getBoundingClientRect();
        return (
          messageBottom > paneBounds.top && messageBottom <= paneBounds.bottom
        );
      }),
    )
    .toBe(true);
}

test.describe("open request stepping on desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  test("steps through five requests, shows each answer before going on, and opens the current row from the words", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    const chip = page.locator(CHIP);
    for (let index = 1; index <= 5; index += 1) {
      await next(page);
      await expect(chip.locator("[data-segment-words]")).toHaveText(
        `${String(index)} of 5`,
      );
    }

    const worker = page.locator('[data-block-id="block-worker-restore"]');
    await expect(worker).toHaveAttribute("data-current-request", "");
    await worker.getByRole("button", { name: "Allow once" }).click();
    await page.evaluate(() => window.__needYou.settleSent());
    await expect(worker).toHaveAttribute("data-current-request", "");
    await expect(worker).toContainText("Allowed once");
    await expectAnswerEnded(page, "4 need you");

    await next(page);
    await answerQuestion(page, 1);
    await page.evaluate(() => window.__needYou.settleSent());
    await expect(
      page.locator('[data-block-id="block-question-1"][data-current-request]'),
    ).toHaveCount(1);
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-2",
    );

    await page.locator(CHIP).click();
    const currentRow = page.locator(
      `${LIST} [data-request-row][aria-current="true"]`,
    );
    await expect(currentRow).toHaveCount(1);
    await expect(currentRow).toHaveAttribute("data-request-row", "question-2");
    await currentRow.click();
    await expect(page.locator(LIST)).toHaveCount(0);
    await expect(
      page.locator('[data-block-id="block-question-2"]'),
    ).toHaveAttribute("data-current-request", "");
  });

  test("a number answers the current question when a later question is also in view", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    await next(page);

    const firstChoice = page
      .locator('[data-block-id="block-question-1"] button[aria-label]')
      .first();
    await firstChoice.click();
    await expect(firstChoice).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => window.__needYou.settleSent());
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-2",
      { timeout: 2_500 },
    );

    await page.waitForFunction(
      () => {
        const pane = document.querySelector("[data-chat-pane]");
        if (pane === null) return false;
        return ["2", "3"].every((question) => {
          const card = document.querySelector(
            `[data-block-id="block-question-${question}"]`,
          );
          if (card === null) return false;
          const bounds = card.getBoundingClientRect();
          const paneBounds = pane.getBoundingClientRect();
          return (
            bounds.top >= paneBounds.top && bounds.bottom <= paneBounds.bottom
          );
        });
      },
      undefined,
      { polling: "raf" },
    );
    expect(
      await page.evaluate(
        () =>
          document.activeElement === document.body ||
          document.activeElement === document.documentElement,
      ),
    ).toBe(true);

    await page.keyboard.press("1");
    const secondChoice = page
      .locator('[data-block-id="block-question-2"] button[aria-label]')
      .first();
    await expect(secondChoice).toHaveAttribute("aria-busy", "true");
    await page.evaluate(() => window.__needYou.settleSent());
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-3",
      { timeout: 2_500 },
    );
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "1 of 3",
    );
  });

  test("a number answers the request Next went to while focus stays on the arrow", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const arrow = page.getByRole("button", { name: "Next request" });
    await expect(arrow).toBeFocused();
    const choice = firstChoice(page, 1);
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number answers a list-picked request while focus stays on the chip", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await selectRequestFromList(page, "question-2");
    await expect(page.locator(CHIP)).toBeFocused();
    const choice = firstChoice(page, 2);
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number answers nothing when Next stands on a permission", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    for (let index = 0; index < 5; index += 1) await next(page);
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-worker-restore",
    );
    await expect(
      page.getByRole("button", { name: "Next request" }),
    ).toBeFocused();
    const choice = firstChoice(page, 4);
    await expect(choice).toBeInViewport();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await page.getByRole("button", { name: "Previous request" }).click();
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-4",
    );
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number waits until the request list is closed", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1400 });
    await openWindow(page, 5, "held");
    for (let index = 0; index < 4; index += 1) await next(page);
    const choice = firstChoice(page, 4);
    await expect(choice).toBeInViewport();
    const chip = page.locator(CHIP);
    await chip.click();
    await expect(page.locator(LIST)).toBeVisible();
    await expect(chip).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await chip.click();
    await expect(page.locator(LIST)).toHaveCount(0);
    await expect(chip).toBeFocused();
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number stays in the message box when it has focus", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const message = page
      .locator('[data-composer-shell] [contenteditable="true"]')
      .first();
    const choice = firstChoice(page, 1);
    await expect(choice).toBeInViewport();
    await message.click();
    await expect(message).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await expect(message).toHaveText("1");
    await page.getByRole("button", { name: "Next request" }).focus();
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number ignores another chat's request controls", async ({ page }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const choice = firstChoice(page, 1);
    await expect(choice).toBeInViewport();
    await page.evaluate(() => {
      const request = document.querySelector(
        '[data-block-id="block-question-1"]',
      );
      const currentChat =
        request?.closest("[data-chat-keyboard-scroll-scope]") ?? null;
      const host = currentChat?.parentElement;
      if (host === null || host === undefined)
        throw new Error("chat keyboard scope has no parent");
      const otherChat = document.createElement("div");
      otherChat.dataset.chatKeyboardScrollScope = "";
      otherChat.dataset.active = "false";
      otherChat.innerHTML =
        '<span data-dock-focus-key="requests"><button>Other chat requests</button></span>';
      host.append(otherChat);
      otherChat.querySelector("button")?.focus();
    });
    await expect(
      page.getByRole("button", { name: "Other chat requests" }),
    ).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await page.getByRole("button", { name: "Next request" }).focus();
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("a number waits for a dialog to close while the arrow stays focused", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const arrow = page.getByRole("button", { name: "Next request" });
    const choice = firstChoice(page, 1);
    await expect(choice).toBeInViewport();
    await page.evaluate(() => {
      const dialog = document.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.textContent = "Blocking dialog";
      Object.assign(dialog.style, {
        position: "fixed",
        top: "20px",
        left: "20px",
        width: "300px",
        height: "200px",
        zIndex: "9999",
        background: "white",
      });
      document.body.append(dialog);
    });
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible();
    await expect(arrow).toBeFocused();
    await page.keyboard.press("1");
    await expectNoPickedChoice(page);
    await page.evaluate(() =>
      document.querySelector('[role="dialog"]')?.remove(),
    );
    await page.keyboard.press("1");
    await expect(choice).toHaveAttribute("aria-busy", "true");
  });

  test("does not go on while the person types after an answer", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    const message = page
      .locator('[data-composer-shell] [contenteditable="true"]')
      .first();
    await observeCurrent(page);
    await answerQuestion(page, 1);
    await message.focus();
    await page.evaluate(() => window.__needYou.settleSent());
    await expectAnswerEnded(page, "4 need you");
    await expectOnlyCurrentRequest(page, "block-question-1");
  });

  test("does not go on while the list is open after an answer", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await next(page);
    await observeCurrent(page);
    await answerQuestion(page, 2);
    await page.locator(CHIP).click();
    await page.evaluate(() => window.__needYou.settleSent());
    await expect(page.locator(LIST)).toBeVisible();
    await expectAnswerEnded(page, "4 need you");
    await expectOnlyCurrentRequest(page, "block-question-2");
  });

  test.describe("phone sheet with keyboard", () => {
    test.use({
      viewport: { width: 700, height: 360 },
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
    });

    test("keeps the phone sheet open when an answer settles while the message box is focused", async ({
      page,
    }) => {
      await openWindowWithPhoneKeyboard(page);
      const message = page
        .locator('[data-composer-shell] [contenteditable="true"]')
        .first();
      await message.tap();
      await expect(page.locator(LINE_CHIP)).toBeVisible();
      await page.locator('[aria-label="Next request"]:visible').click();
      await expect(page.locator(CURRENT)).toHaveAttribute(
        "data-block-id",
        "block-question-1",
      );
      await message.tap();
      await expect(page.locator(LINE_CHIP)).toBeVisible();
      await observeCurrent(page);

      const firstQuestion = page.locator('[data-block-id="block-question-1"]');
      const choice = firstQuestion.locator("button[aria-label]").first();
      await choice.evaluate((button) =>
        button.dispatchEvent(
          new MouseEvent("click", { bubbles: true, composed: true }),
        ),
      );
      await expect(choice).toHaveAttribute("aria-busy", "true");
      await expect(message).toBeFocused();

      await page.locator(LINE_CHIP).tap();
      await expect(page.locator(SHEET)).toBeVisible();
      await page.locator(SHEET_ROW).nth(1).focus();
      await page.evaluate(() => window.__needYou.settleSent());
      await expect(page.locator(SHEET)).toBeVisible();
      await expectAnswerEnded(page, "4 need you");
      await expectOnlyCurrentRequest(page, "block-question-1");
    });

    test("the phone sheet picks and marks a row, then hands it to the list when the keyboard goes", async ({
      page,
    }) => {
      await openWindowWithPhoneKeyboard(page);
      const message = page
        .locator('[data-composer-shell] [contenteditable="true"]')
        .first();
      await message.tap();
      await expect(page.locator(LINE_CHIP)).toBeVisible();
      await page.locator(LINE_CHIP).tap();
      await expect(page.locator(SHEET)).toBeVisible();

      const row = page.locator(SHEET_ROW).nth(2);
      await row.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator(SHEET)).toHaveCount(0);
      await expect(page.locator(CURRENT)).toHaveAttribute(
        "data-block-id",
        "block-question-3",
      );

      await message.tap();
      await expect(page.locator(LINE_CHIP)).toBeVisible();
      await page.locator(LINE_CHIP).tap();
      await expect(page.locator(SHEET)).toBeVisible();
      await expect(
        page.locator(`${SHEET_ROW}[aria-current="true"]`),
      ).toHaveAttribute("data-request-row", "question-3");

      await page.evaluate(() => {
        const focused = document.activeElement;
        if (focused instanceof HTMLElement) focused.blur();
        const viewport = window.visualViewport;
        if (viewport === null) throw new Error("visual viewport is missing");
        Object.assign(viewport, { height: window.innerHeight });
        viewport.dispatchEvent(new Event("resize"));
      });
      await expect(page.locator(SHEET)).toHaveCount(0);
      await expect(page.locator(LIST)).toBeVisible();
      await expect(
        page.locator(`${LIST} [data-request-row][aria-current="true"]`),
      ).toHaveAttribute("data-request-row", "question-3");
    });
  });

  test("a small real scroll after an answer stops the automatic jump", async ({
    page,
  }) => {
    await openWindow(page, 5, "held");
    await next(page);
    await observeCurrent(page);
    const card = page.locator('[data-block-id="block-question-1"]');
    const beforeWheel = await card.evaluate(
      (node) => node.getBoundingClientRect().top,
    );
    await answerQuestion(page, 1);
    await wheelConversation(page, 40);
    await expect
      .poll(() => card.evaluate((node) => node.getBoundingClientRect().top))
      .not.toBe(beforeWheel);
    const afterWheel = await card.evaluate(
      (node) => node.getBoundingClientRect().top,
    );
    await page.evaluate(() => window.__needYou.settleSent());
    await expectAnswerEnded(page, "4 need you");
    const afterPause = await card.evaluate(
      (node) => node.getBoundingClientRect().top,
    );
    expect(afterPause).toBe(afterWheel);
    await expectOnlyCurrentRequest(page, "block-question-1");
  });

  test("does not go on after somebody else answers the current request", async ({
    page,
  }) => {
    await openWindow(page, 5, "timed");
    await next(page);
    await observeCurrent(page);
    await page.evaluate(() => window.__needYou.settleElsewhere("question-1"));
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "4 need you",
    );
    await expectOnlyCurrentRequest(page, "block-question-1");
  });

  test("Escape returns to the count", async ({ page }) => {
    await openWindow(page, 5, "timed");
    await next(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "5 need you",
    );
    await expect(page.locator(CURRENT)).toHaveCount(0);
  });

  test("scrolling the current card out of view returns to the count", async ({
    page,
  }) => {
    await openWindow(page, 5, "timed");
    await next(page);
    const card = page.locator('[data-block-id="block-question-1"]');
    for (let turn = 0; turn < 16; turn += 1) {
      await wheelConversation(page, 500);
      if ((await page.locator(CURRENT).count()) === 0) break;
      const cardIsInView = await card.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return box.bottom > 0 && box.top < window.innerHeight;
      });
      if (!cardIsInView) break;
    }
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "5 need you",
    );
  });

  test("sending a normal message returns to the count", async ({ page }) => {
    await openWindow(page, 5, "timed");
    await next(page);
    const message = page
      .locator('[data-composer-shell] [contenteditable="true"]')
      .first();
    await message.fill("Continue after the request");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "5 need you",
    );
  });

  for (const [title, input] of automaticJumpInputs) {
    test(`${title} stops the chat where the automatic jump has it`, async ({
      page,
    }) => {
      const { first, final } = await automaticRequestJumpScroll(page, input);
      expect(final).toBe(first);
      await expect(page.locator(CURRENT)).toHaveAttribute(
        "data-block-id",
        "block-question-2",
      );
      await expect(
        page.locator(CHIP).locator("[data-segment-words]"),
      ).toHaveText("1 of 4");
    });
  }

  test("the chat finishes the automatic jump without input", async ({
    page,
  }) => {
    const { first, final } = await automaticRequestJumpScroll(page, "none");
    expect(final).not.toBe(first);
  });

  test("holds the current request during wheel input at the strict bottom", async ({
    page,
  }) => {
    await holdRequestAtTheEnd(page, "wheel");
  });

  test("holds the current request during Page Down at the strict bottom", async ({
    page,
  }) => {
    await holdRequestAtTheEnd(page, "page-down");
  });

  test("Escape at the bottom releases the request and follows the next reply", async ({
    page,
  }) => {
    await leaveRequestAtTheEnd(page, "Escape");
  });

  test("End at the bottom releases the request and follows the next reply", async ({
    page,
  }) => {
    await leaveRequestAtTheEnd(page, "End");
  });

  test("a jump to the newest reply clears the current request and follows later replies", async ({
    page,
  }) => {
    await openWindow(page, 5, "timed");
    for (let index = 1; index <= 4; index += 1) await next(page);
    for (let reply = 0; reply < 9; reply += 1) {
      await page.evaluate(
        (text) => window.__needYou.reply(text),
        `Reply ${String(reply)} arrived after the current request was shown. ` +
          "The release notes now include the requested details, the export " +
          "screen has been checked against the final layout, and the team " +
          "has finished the accessibility review. The remaining work is to " +
          "confirm the handoff, record the result, and keep the conversation " +
          "moving while the person answers the request.",
      );
    }

    const endArrow = page.getByRole("button", {
      name: "New reply, jump to latest",
    });
    await expect(endArrow).toBeVisible();
    await endArrow.click();
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "5 need you",
    );
    await expect(page.locator(CURRENT)).toHaveCount(0);

    const latestReply =
      "A later reply follows the person's jump to the newest message.";
    await page.evaluate((text) => window.__needYou.reply(text), latestReply);
    const message = page.getByText(latestReply, { exact: true });
    await expect(message).toBeInViewport();
  });

  test("the newest reply arrow clears a worker request while its card is still in view", async ({
    page,
  }) => {
    await openWindow(page, 5, "timed");
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "5 need you",
    );
    const worker = await selectRequestFromList(page, "worker-restore");
    await expect(worker).toBeInViewport();

    await wheelConversation(page, -900);
    await expect(worker).toHaveAttribute("data-current-request", "");
    await expect(worker).toBeInViewport();
    await expect(
      page.getByRole("button", { name: "Jump to latest" }),
    ).toBeVisible();
    const latestReply = "The worker's short update arrived.";
    await page.evaluate((text) => window.__needYou.reply(text), latestReply);
    const message = page.getByText(latestReply, { exact: true });
    await expect(message).not.toBeInViewport();
    const endArrow = page.getByRole("button", {
      name: "New reply, jump to latest",
    });
    await expect(endArrow).toBeVisible();
    await endArrow.click();
    await expect(message).toBeInViewport();
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "5 need you",
    );
  });

  test("a worker card at rest stays in place when an earlier worker asks again", async ({
    page,
  }) => {
    await openWindow(page, 23, "timed");
    await page.evaluate(() =>
      window.__needYou.settleElsewhere("worker-restore"),
    );
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "22 need you",
    );
    const probe = await beginWorkerDenial(page, "block-worker-pictures");
    await page.evaluate(() =>
      window.__needYou.askFromWorker("test-runner", "worker-earlier"),
    );
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "23 need you",
    );
    await expectDenialProbeToStay(probe);
  });

  test("a worker card being answered stays in place when another worker asks", async ({
    page,
  }) => {
    await openWindow(page, 23, "timed");
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "23 need you",
    );
    await page.getByRole("button", { name: "Previous request" }).click();
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-worker-preview",
    );
    const probe = await beginWorkerDenial(page, "block-worker-preview");
    await page.evaluate(() =>
      window.__needYou.reply(
        "The bot has another update while the worker request is open.",
      ),
    );
    await page.evaluate(() =>
      window.__needYou.askFromWorker("test-runner", "worker-earlier"),
    );
    await expectDenialProbeToStay(probe);
  });
});

test.describe("reply streaming keeps a newly asked current card visible", () => {
  test.describe.configure({ mode: "default" });

  let sharedContext: BrowserContext;
  let sharedPage: Page;

  // Loading is most of the test time, so both share one load; each asks its own question.
  test.beforeAll(async ({ browser }) => {
    sharedContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    sharedPage = await sharedContext.newPage();
    await openWindow(sharedPage, 5, "timed");
  });

  test.afterAll(async () => {
    await sharedContext.close();
  });

  for (const answer of ["picked", "typed"] as const) {
    test(`keeps the current card in view while replies stream for a ${answer} answer`, async () => {
      const requestId = await sharedPage.evaluate(() => window.__needYou.ask());
      const card = await selectRequestFromList(sharedPage, requestId);
      if (answer === "typed") {
        await card.getByRole("button", { name: "Something else" }).click();
        await card
          .locator('[contenteditable="true"]')
          .fill("Use the sample file I attached.");
      } else {
        await card.locator("button[aria-label]").first().click();
      }

      await streamRepliesAndMeasure(sharedPage, requestId);

      await card.getByRole("button", { name: "Send answer" }).click();
      await expect(sharedPage.locator(CURRENT)).toHaveAttribute(
        "data-block-id",
        `block-${requestId}`,
      );
      await expect(
        sharedPage.locator('[data-block-id="block-worker-restore"]'),
      ).toHaveAttribute("data-current-request", "", { timeout: 2_500 });
    });
  }
});

test.describe("open request stepping on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });

  for (const [title, input] of automaticJumpInputs) {
    test(`${title} stops the chat where the automatic jump has it`, async ({
      page,
    }) => {
      const { first, final } = await automaticRequestJumpScroll(page, input);
      expect(final).toBe(first);
      await expect(page.locator(CURRENT)).toHaveAttribute(
        "data-block-id",
        "block-question-2",
      );
      await expect(
        page.locator(CHIP).locator("[data-segment-words]"),
      ).toHaveText("1 of 4");
    });
  }

  test("steps to the worker, keeps phone arrow hit targets clear of the message box, and a chat tap resets", async ({
    page,
  }) => {
    await openWindow(page, 5, "timed");
    for (let index = 1; index <= 5; index += 1) await next(page);
    const arrows = page.locator(
      '[aria-label="Previous request"], [aria-label="Next request"]',
    );
    await expect(arrows).toHaveCount(2);
    const geometry = await arrows.evaluateAll((nodes) => {
      const message = document
        .querySelector("[data-composer-shell]")
        ?.getBoundingClientRect();
      if (message === undefined) throw new Error("message box is missing");
      return nodes.map((node) => {
        const box = node.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const isHit = (pointX: number, pointY: number): boolean => {
          const hit = document.elementFromPoint(pointX, pointY);
          return hit === node || (hit !== null && node.contains(hit));
        };
        const vertical: Array<readonly [number, number]> = [];
        for (let offset = -40; offset <= 40; offset += 1) {
          if (isHit(x, y + offset)) vertical.push([x, y + offset]);
        }
        const horizontal: Array<readonly [number, number]> = [];
        for (let offset = -44; offset <= 44; offset += 1) {
          if (isHit(x + offset, y)) horizontal.push([x + offset, y]);
        }
        return {
          width: box.width,
          verticalHits: vertical.length,
          horizontalHits: horizontal.length,
          hitsMessage: [...vertical, ...horizontal].some(
            ([pointX, pointY]) =>
              pointX >= message.left &&
              pointX <= message.right &&
              pointY >= message.top &&
              pointY <= message.bottom,
          ),
        };
      });
    });
    for (const arrow of geometry) {
      expect(arrow.width).toBeGreaterThanOrEqual(44);
      expect(arrow.verticalHits).toBeGreaterThanOrEqual(44);
      expect(arrow.horizontalHits).toBeGreaterThanOrEqual(44);
      expect(arrow.hitsMessage).toBe(false);
    }

    await page.getByText("I read all 32.").tap();
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "5 need you",
    );
  });

  test("a worker denial field stays focused when an earlier worker asks on phone", async ({
    page,
  }) => {
    await openWindow(page, 23, "timed");
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "23 need you",
    );
    await page.getByRole("button", { name: "Previous request" }).click();
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-worker-preview",
    );
    const probe = await beginWorkerDenial(page, "block-worker-preview");
    await page.evaluate(() =>
      window.__needYou.askFromWorker("test-runner", "worker-earlier"),
    );
    await expectDenialProbeToStay(probe);
  });

  test("sideways phone arrows respond at the edge of their 44 px target", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 700, height: 360 });
    await openWindow(page, 5, "timed");
    for (let index = 1; index <= 3; index += 1) {
      await page.getByRole("button", { name: "Next request" }).click();
      await expect(page.locator(CURRENT)).toHaveCount(1);
    }
    const previous = page.getByRole("button", { name: "Previous request" });
    const button = await previous.boundingBox();
    if (button === null) throw new Error("previous arrow has no box");
    const [x, y] = await outsideArrowHitPoint(previous);
    expect(y).toBeLessThan(button.y);
    await page.touchscreen.tap(x, y);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "2 of 5",
    );
  });

  test("upright phone arrows respond above the drawn button inside the touch target", async ({
    page,
  }) => {
    await openWindow(page, 5, "timed");
    await next(page);
    const nextArrow = page.getByRole("button", { name: "Next request" });
    const [x, y] = await outsideArrowHitPoint(nextArrow);
    await page.mouse.click(x, y);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "2 of 5",
    );
  });

  test("Page Down scrolling the current card out of view returns to the count", async ({
    page,
  }) => {
    await openWindow(page, 5, "timed");
    await next(page);
    for (
      let turn = 0;
      turn < 8 && (await page.locator(CURRENT).count()) > 0;
      turn += 1
    ) {
      await page.keyboard.press("PageDown");
    }
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "5 need you",
    );
  });
});

test.describe("single and large request counts", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  test("one request steps and stops after its answer", async ({ page }) => {
    await openWindow(page, 1, "timed");
    await page.getByRole("button", { name: "Go to request" }).click();
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-1",
    );
    await answerQuestion(page, 1);
    await expect(page.locator(CURRENT)).toHaveCount(1);
    await expect(page.locator(CURRENT)).toHaveCount(0, { timeout: 2_500 });
    await expect(page.locator(CHIP)).toHaveCount(0);
  });

  test("twenty-three requests step to the end and stop without wrapping", async ({
    page,
  }) => {
    await openWindow(page, 23, "held");
    const visited = await walkNextRequests(page, 23);
    expect(visited).toHaveLength(23);
    expect(new Set(visited).size).toBe(23);
    expect(visited.at(-1)).toBe("block-worker-preview");
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-worker-preview",
    );
    await observeCurrent(page);
    await page
      .locator('[data-block-id="block-worker-preview"]')
      .getByRole("button", { name: "Allow once" })
      .click();
    await page.evaluate(() => window.__needYou.settleSent());
    await expectAnswerEnded(page, "22 need you");
    const seen = await page.evaluate(() => {
      window.__needYouHistory.observer.disconnect();
      return window.__needYouHistory.values;
    });
    expect(
      seen.every((id) => id === "block-worker-preview" || id === "none"),
    ).toBe(true);
  });
});
