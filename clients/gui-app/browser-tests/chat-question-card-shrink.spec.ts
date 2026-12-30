import { expect, test, type Page } from "@playwright/test";
import { centreOf, fixture } from "./support/fixtures";
import {
  readView,
  settle,
  STRICT_BOTTOM_PX,
  transcriptMounted,
  type ChatScrollView,
} from "./support/chat-scroll-oracle";

// A bot's focused chat: the person scrolls a little up from an open question,
// then answers it or turns its page. The card gets shorter by more than the
// distance scrolled, so the browser has to pull the view to the new end. The
// person did not ask to follow: what arrives next must not move their line.

const SCROLL = '[data-testid="chat-messages-scroll"]';
const CARD = `${SCROLL} [data-request-card]`;
const PILL = "[data-chat-scroll-pill]";
/** Frames without change that count as rest. A follow granted on the clamped
 *  view arrives a few frames after the clamp, inside this. */
const STILL_FRAMES = 12;

const REPLIES = [
  { name: "a short reply", text: "short update" },
  {
    name: "a large reply",
    text: Array.from(
      { length: 10 },
      (_, part) =>
        `Part ${String(part)} message. ${"A longer answer. ".repeat(12)}`,
    ).join("\n\n"),
  },
  { name: "another short reply", text: "another short update" },
] as const;

async function cardHeight(page: Page): Promise<number> {
  const box = await page.locator(CARD).boundingBox();
  if (box === null) throw new Error("question card has no layout box");
  return box.height;
}

/** The bot sends a message, and the transcript comes to rest with it. */
async function reply(page: Page, text: string): Promise<ChatScrollView> {
  const before = (await readView(page)).scrollHeight;
  await page.evaluate((message) => {
    window.__chatScrollProbe.sendToPerson(message);
  }, text);
  await expect
    .poll(() => page.locator(SCROLL).evaluate((node) => node.scrollHeight))
    .toBeGreaterThan(before);
  return settle(page, STILL_FRAMES);
}

/** The bot's focused chat at its end, with an open question card there. */
async function openQuestion(
  page: Page,
  question: "choice" | "two",
): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 768 });
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=bots&question=${question}&questionSession=1&focusedIndex=1&turns=40&botSends=18&botSendLines=3`,
  );
  await transcriptMounted(page);
  await page.evaluate(() => {
    window.__chatScrollProbe.askQuestion("q1");
  });
  await expect(page.locator(CARD)).toBeVisible();
}

for (const question of ["choice", "two"] as const) {
  const action =
    question === "choice"
      ? "answering a question"
      : "turning to a shorter question page";
  test(`Focused view keeps the reader's place across replies after ${action}`, async ({
    page,
  }) => {
    await openQuestion(page, question);
    if (question === "two") {
      // A long answer makes the first page taller than the empty second.
      await page.locator(`${CARD} [role="textbox"]`).click();
      await page.keyboard.insertText("Here is my answer. ".repeat(65));
    }
    const tail = await settle(page, STILL_FRAMES);
    expect(tail.mode).toBe("following-end");

    await page.mouse.move(310, 220);
    await page.mouse.wheel(0, question === "choice" ? -70 : -12);
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "free-scrolling",
    );
    const scrolled = await settle(page, STILL_FRAMES);
    const gap = scrolled.fromEnd;
    expect(gap).toBeGreaterThan(STRICT_BOTTOM_PX);
    const openHeight = await cardHeight(page);

    if (question === "choice") {
      const choice = await centreOf(page.locator(`${CARD} li button`).first());
      await page.mouse.click(choice.x, choice.y);
      await expect(page.locator(`${CARD}[data-settled]`)).toBeVisible();
    } else {
      await page.getByRole("button", { name: "Next question" }).click();
      await expect(page.locator(CARD)).toContainText("2 of 2");
    }
    const shrunk = await settle(page, STILL_FRAMES);

    // The premise: the card lost more than the gap, so the view was clamped
    // onto the new end without the person moving it there.
    expect(openHeight - (await cardHeight(page))).toBeGreaterThan(gap);
    expect(shrunk.scrollTop).toBeLessThan(scrolled.scrollTop);
    expect(shrunk.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
    expect(shrunk.mode).toBe("free-scrolling");

    // Taken after the shrink: the clamp itself may move lines, replies may not.
    const held = shrunk.reading;
    if (!held?.messageId) throw new Error("missing reading row after shrink");
    for (const { name, text } of REPLIES) {
      const view = await reply(page, text);
      expect(view.mode, name).toBe("free-scrolling");
      expect(view.fromEnd, name).toBeGreaterThan(STRICT_BOTTOM_PX);
      if (!view.reading) throw new Error("missing reading row after reply");
      expect(view.reading.messageId, name).toBe(held.messageId);
      expect(
        Math.abs(view.reading.offset - held.offset),
        name,
      ).toBeLessThanOrEqual(1);
    }

    await page.locator(PILL).click();
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "following-end",
    );
    const returned = await settle(page, STILL_FRAMES);
    expect(returned.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);

    const followed = await reply(page, "a reply after returning");
    expect(followed.mode).toBe("following-end");
    expect(followed.scrollTop).toBeGreaterThan(returned.scrollTop);
    expect(followed.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
  });
}

async function shrinkReplies(
  page: Page,
  timing: "on answer" | "later",
): Promise<void> {
  await page.locator(SCROLL).evaluate((node, when) => {
    const collapse = (): void => {
      for (const row of node.querySelectorAll<HTMLElement>("[data-row-key]")) {
        if (!row.textContent.includes("intermediate ")) continue;
        row.style.height = "0px";
        row.style.overflow = "hidden";
      }
    };
    if (when === "later") return collapse();
    // Collapse the other rows before the list measures the settled card.
    const observer = new MutationObserver(() => {
      if (!node.querySelector("[data-request-card][data-settled]")) return;
      observer.disconnect();
      collapse();
    });
    observer.observe(node, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-settled"],
    });
  }, timing);
}

for (const timing of ["on answer", "later"] as const) {
  test(`Focused view follows when ordinary rows shrink ${timing} and the question alone leaves a gap`, async ({
    page,
  }) => {
    await openQuestion(page, "choice");
    // Replies under the card keep it in view from further up.
    for (let index = 0; index < 4; index += 1) {
      await reply(page, `intermediate ${String(index)}`);
    }
    await page.mouse.move(310, 220);
    await page.mouse.wheel(0, -260);
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "free-scrolling",
    );
    const scrolled = await settle(page, STILL_FRAMES);
    const openHeight = await cardHeight(page);
    if (timing === "on answer") await shrinkReplies(page, timing);
    const choice = await centreOf(page.locator(`${CARD} li button`).first());
    await page.mouse.click(choice.x, choice.y);
    await expect(page.locator(`${CARD}[data-settled]`)).toBeVisible();
    const shrink = openHeight - (await cardHeight(page));
    expect(shrink).toBeGreaterThan(0);
    expect(scrolled.fromEnd - shrink).toBeGreaterThan(STRICT_BOTTOM_PX);
    let beforeCollapse = scrolled;
    if (timing === "later") {
      beforeCollapse = await settle(page, STILL_FRAMES);
      expect(beforeCollapse.fromEnd).toBeGreaterThan(STRICT_BOTTOM_PX);
      expect(beforeCollapse.mode).toBe("free-scrolling");
      await shrinkReplies(page, timing);
    }
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "following-end",
    );
    const returned = await settle(page, STILL_FRAMES);
    expect(returned.scrollTop).toBeLessThan(beforeCollapse.scrollTop);
    expect(returned.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
  });
}

test("Quoting the prompt into the answer focuses the field, and typing lands after the quote", async ({
  page,
}) => {
  await openQuestion(page, "choice");
  await settle(page, STILL_FRAMES);
  const prompt = page
    .locator(CARD)
    .getByText("What should the release note say?");
  // The text's own box: the element can be wider than its words.
  const text = await prompt.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const { left, right, top, height } = range.getBoundingClientRect();
    return { left, right, y: top + height / 2 };
  });
  await page.mouse.move(text.left + 1, text.y);
  await page.mouse.down();
  await page.mouse.move(text.right - 1, text.y, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "Quote in answer" }).click();

  const field = page.locator(`${CARD} [data-composer-editor]`);
  await expect(field).toBeFocused();
  await expect(field.locator("blockquote")).toContainText("release note");
  await page.keyboard.type("Ship it.");
  await expect(field.locator("blockquote + p")).toHaveText("Ship it.");
});
