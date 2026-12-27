import {
  expect,
  test,
  type ElementHandle,
  type Locator,
  type Page,
} from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

test.setTimeout(90_000);

declare global {
  interface Window {
    __needYou: {
      askFromWorker: (chatId: string, requestId: string) => void;
      reply: (text: string) => void;
      settleElsewhere: (requestId: string) => void;
    };
  }
}

const CHIP = '[data-testid="chat-dock-requests-chip"]';
const PANE = "[data-chat-pane]";
const LIST = '[data-testid="open-requests-list"]';
const CURRENT = "[data-current-request]";

async function openWindow(page: Page, count: 1 | 5 | 23): Promise<void> {
  await page.goto(`${fixture("need-you-window")}?open=${String(count)}`);
  await expect(page.locator(CHIP)).toBeVisible();
  await expect(page.locator(PANE)).toBeVisible();
  await nextFrames(page, 3);
}

async function next(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Next request" }).click();
  await expect(page.locator(CURRENT)).toHaveCount(1);
  await expect(page.locator(LIST)).toHaveCount(0);
  const inChat = await page.locator(CURRENT).evaluate((current) => {
    const pane = current.closest("[data-chat-pane]");
    if (pane === null) return false;
    const card = current.getBoundingClientRect();
    const chat = pane.getBoundingClientRect();
    return card.top >= chat.top && card.bottom <= chat.bottom;
  });
  expect(inChat).toBe(true);
}

async function waitForElapsed(page: Page, milliseconds: number): Promise<void> {
  const started = await page.evaluate(() => performance.now());
  await page.waitForFunction(
    ({ at, elapsed }) => performance.now() - at >= elapsed,
    { at: started, elapsed: milliseconds },
  );
}

async function waitPastAnswerDelay(page: Page): Promise<void> {
  await waitForElapsed(page, 1_250);
}

async function wheelConversation(page: Page, deltaY: number): Promise<void> {
  const pane = await page.locator(PANE).boundingBox();
  if (pane === null) throw new Error("chat pane has no box");
  await page.mouse.move(pane.x + pane.width / 2, pane.y + 100);
  await page.mouse.wheel(0, deltaY);
}

async function answerQuestion(page: Page, question: number): Promise<void> {
  const block = page.locator(
    `[data-block-id="block-question-${String(question)}"]`,
  );
  await block.locator("button[aria-label]").first().click();
  await block.getByRole("button", { name: "Send answer" }).click();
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

async function checkReplyStreaming(page: Page, other: boolean): Promise<void> {
  await openWindow(page, 5);
  for (let index = 1; index <= 4; index += 1) await next(page);
  const chip = page.locator(CHIP);
  const card = page.locator('[data-block-id="block-question-4"]');
  await expect(chip.locator("[data-segment-words]")).toHaveText("4 of 5");
  if (other) {
    await card.getByRole("button", { name: /Other/ }).click();
    await card
      .locator('[contenteditable="true"]')
      .fill("Use the sample file I attached.");
  } else {
    await card.locator("button[aria-label]").first().click();
  }

  for (let reply = 0; reply < 9; reply += 1) {
    await page.evaluate(
      (text) => window.__needYou.reply(text),
      `A new note arrived while question four was current. ${String(reply)} ` +
        "The project remains on track and the next check is already underway.",
    );
    await expect(card).toBeInViewport();
    await expect(chip.locator("[data-segment-words]")).toHaveText("4 of 5");
  }

  await card.getByRole("button", { name: "Send answer" }).click();
  await expect(page.locator(CURRENT)).toHaveAttribute(
    "data-block-id",
    "block-question-4",
  );
  await expect(
    page.locator('[data-block-id="block-worker-restore"]'),
  ).toHaveAttribute("data-current-request", "", { timeout: 2_500 });
}

test.describe("open request stepping on desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  test("steps through five requests, shows each answer before going on, and opens the current row from the words", async ({
    page,
  }) => {
    await openWindow(page, 5);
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
    await expect(worker).toHaveAttribute("data-current-request", "");
    await expect(worker).toContainText("Allowed once");
    await waitForElapsed(page, 3_000);
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await expect(chip.locator("[data-segment-words]")).toHaveText("4 need you");

    await next(page);
    await answerQuestion(page, 1);
    await expect(
      page.locator('[data-block-id="block-question-1"][data-current-request]'),
    ).toHaveCount(1);
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-2",
      {
        timeout: 2_500,
      },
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

  test("does not go on while the person types after an answer", async ({
    page,
  }) => {
    await openWindow(page, 5);
    await next(page);
    const message = page
      .locator('[data-composer-shell] [contenteditable="true"]')
      .first();
    await answerQuestion(page, 1);
    await message.focus();
    await waitPastAnswerDelay(page);
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "4 need you",
    );
  });

  test("does not go on while the list is open after an answer", async ({
    page,
  }) => {
    await openWindow(page, 5);
    await next(page);
    await next(page);
    await answerQuestion(page, 2);
    await page.locator(CHIP).click();
    await waitPastAnswerDelay(page);
    await expect(page.locator(LIST)).toBeVisible();
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "4 need you",
    );
  });

  test("a small real scroll after an answer stops the automatic jump", async ({
    page,
  }) => {
    await openWindow(page, 5);
    await next(page);
    await answerQuestion(page, 1);
    await wheelConversation(page, 40);
    await waitPastAnswerDelay(page);
    await expect(page.locator(CURRENT)).toHaveCount(0);
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "4 need you",
    );
  });

  test("does not go on after somebody else answers the current request", async ({
    page,
  }) => {
    await openWindow(page, 5);
    await next(page);
    await page.evaluate(() => window.__needYou.settleElsewhere("question-1"));
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "4 need you",
    );
    await waitPastAnswerDelay(page);
    await expect(page.locator(CURRENT)).toHaveCount(0);
  });

  test("Escape returns to the count", async ({ page }) => {
    await openWindow(page, 5);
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
    await openWindow(page, 5);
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
    await openWindow(page, 5);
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

  test("keeps the current card in view while replies stream for a picked or typed answer", async ({
    page,
  }) => {
    await checkReplyStreaming(page, false);
    await checkReplyStreaming(page, true);
  });

  test("a jump to the newest reply clears the current request and follows later replies", async ({
    page,
  }) => {
    await openWindow(page, 5);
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

    const endArrow = page.getByTestId("scroll-to-end-pill-arrow");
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

  test("a worker card at rest stays in place when an earlier worker asks again", async ({
    page,
  }) => {
    await openWindow(page, 23);
    await page.evaluate(() =>
      window.__needYou.settleElsewhere("worker-restore"),
    );
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "22 need you",
    );
    const probe = await beginWorkerDenial(page, "block-worker-pictures");
    await page.evaluate(() =>
      window.__needYou.askFromWorker("test-runner", "worker-late"),
    );
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "23 need you",
    );
    await expectDenialProbeToStay(probe);
  });

  test("a worker card being answered stays in place when another worker asks", async ({
    page,
  }) => {
    await openWindow(page, 5);
    for (let index = 1; index <= 5; index += 1) await next(page);
    const probe = await beginWorkerDenial(page, "block-worker-restore");
    await page.evaluate(() =>
      window.__needYou.reply(
        "The bot has another update while the worker request is open.",
      ),
    );
    await page.evaluate(() =>
      window.__needYou.askFromWorker("test-runner", "worker-late"),
    );
    await expectDenialProbeToStay(probe);
  });
});

test.describe("open request stepping on a phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });

  test("steps to the worker, keeps phone arrow hit targets clear of the message box, and a chat tap resets", async ({
    page,
  }) => {
    await openWindow(page, 5);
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
    await openWindow(page, 5);
    for (let index = 1; index <= 5; index += 1) await next(page);
    const probe = await beginWorkerDenial(page, "block-worker-restore");
    await page.evaluate(() =>
      window.__needYou.askFromWorker("test-runner", "worker-late"),
    );
    await expectDenialProbeToStay(probe);
  });
});

test.describe("single and large request counts", () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  test("one request steps and stops after its answer", async ({ page }) => {
    await openWindow(page, 1);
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
    await openWindow(page, 23);
    for (let index = 1; index <= 23; index += 1) await next(page);
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-worker-preview",
    );
    await page.getByRole("button", { name: "Next request" }).click();
    await expect(page.locator(CURRENT)).toHaveAttribute(
      "data-block-id",
      "block-question-1",
    );
    await expect(page.locator(CHIP).locator("[data-segment-words]")).toHaveText(
      "1 of 23",
    );
  });
});
