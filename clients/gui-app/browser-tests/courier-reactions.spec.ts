import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import {
  capsuleOf,
  expectActionsShown,
  groupOf,
} from "./support/courier-bubble-line.ts";

// Reactions between a person and a bot, drawn in a bot's conversation (fixture
// `src/__tests__/browser/courier-reactions.tsx`: the real list, bubbles and
// marks). The bot's reaction is a mark right-aligned directly under the
// person's bubble; the people's are marks left-aligned under the bot's bubble,
// the viewer's own first. In the Detailed view each is one plain line.
// Geometry and hover, so a real browser.

declare global {
  interface Window {
    __reactionsProbe?: {
      readonly ready: true;
      readonly botReacts: (messageId: string, emoji: string | null) => void;
      readonly personReacts: (reaction: {
        readonly person: "viewer" | "ada";
        readonly emoji: string | null;
        readonly sending: boolean;
      }) => void;
      readonly setDetailed: (detailed: boolean) => void;
      readonly setHostMinor: (minor: number | null) => void;
      readonly landSent: () => void;
      readonly sent: () => ReadonlyArray<{
        readonly onMessageId: string;
        readonly onBlockId: string;
        readonly emoji: string | null;
      }>;
    };
  }
}

const SCROLLER = '[data-testid="chat-messages-scroll"]';

const LAST_QUESTION = /^Question 4:/u;
const LAST_ANSWER = /^Answer 4:/u;
const LAST_PERSON_ROW = "message-8";
const BOT_MARK = { name: "Release helper reacted with thumbs up" } as const;
const OWN_MARK = { name: "You reacted with heart" } as const;
const TEAMMATE_QUESTION = /^Ada asks:/u;
const TEAMMATE_MARK = { name: "Release helper reacted with smile" } as const;
const ADA_MARK = { name: "Ada reacted with party popper" } as const;

/** The page on a host that handles reactions (chat.subscribe 1.56): React is offered. */
async function openReactingFixture(page: Page): Promise<void> {
  await page.goto(fixture("courier-reactions"));
  await page.waitForFunction(() => window.__reactionsProbe?.ready === true);
  await expect(page.locator(SCROLLER)).toBeVisible();
  await expect(page.getByRole("img", BOT_MARK)).toBeVisible();
  await nextFrames(page, 4);
}

/** The marks as a chat on a host below 1.56 draws them: pictures, no React. */
async function openFixture(page: Page): Promise<void> {
  await openReactingFixture(page);
  await page.evaluate(() => window.__reactionsProbe?.setHostMinor(55));
  // The viewer's own mark is a picture again once the host line moved.
  await expect(page.getByRole("img", OWN_MARK)).toBeVisible();
  await nextFrames(page, 2);
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(target: Locator): Promise<Box> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("the element has no layout box");
  return {
    left: box.x,
    right: box.x + box.width,
    top: box.y,
    bottom: box.y + box.height,
    width: box.width,
    height: box.height,
  };
}

/** The bubble a line of text sits in: its nearest ancestor with rounded corners. */
async function bubbleBox(text: Locator): Promise<Box> {
  const handle = await text.elementHandle();
  const box = await handle.evaluate((node) => {
    for (
      let current: Element | null = node;
      current !== null;
      current = current.parentElement
    ) {
      const radius = parseFloat(getComputedStyle(current).borderTopLeftRadius);
      if (radius >= 12) {
        const rect = current.getBoundingClientRect();
        return {
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        };
      }
    }
    throw new Error("the text is in no bubble");
  });
  return box;
}

const LAYOUTS = [
  { name: "desktop", width: 1280, height: 800, touch: false },
  { name: "phone 360", width: 360, height: 780, touch: true },
  { name: "phone 390", width: 390, height: 844, touch: true },
] as const;

for (const layout of LAYOUTS) {
  test.describe(layout.name, () => {
    test.use({
      viewport: { width: layout.width, height: layout.height },
      isMobile: layout.touch,
      hasTouch: layout.touch,
      deviceScaleFactor: 1,
    });

    test("the bot's mark sits right-aligned directly under the person's bubble, and is named", async ({
      page,
    }) => {
      await openFixture(page);

      const bubble = await bubbleBox(page.getByText(LAST_QUESTION));
      const mark = await boxOf(page.getByRole("img", BOT_MARK));
      expect(Math.abs(mark.right - bubble.right)).toBeLessThanOrEqual(2);
      expect(mark.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
      expect(mark.top - bubble.bottom).toBeLessThanOrEqual(12);
    });

    test("the bot's mark sits on the left under a teammate's bubble", async ({
      page,
    }) => {
      await openFixture(page);

      const bubble = await bubbleBox(page.getByText(TEAMMATE_QUESTION));
      const mark = await boxOf(page.getByRole("img", TEAMMATE_MARK));
      expect(Math.abs(mark.left - bubble.left)).toBeLessThanOrEqual(2);
      expect(mark.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
      expect(mark.top - bubble.bottom).toBeLessThanOrEqual(12);
    });

    test("the people's marks sit left-aligned under the bot's bubble, the viewer's first", async ({
      page,
    }) => {
      await openFixture(page);

      const bubble = await bubbleBox(page.getByText(LAST_ANSWER));
      const own = await boxOf(page.getByRole("img", OWN_MARK));
      const ada = await boxOf(page.getByRole("img", ADA_MARK));
      expect(Math.abs(own.left - bubble.left)).toBeLessThanOrEqual(2);
      expect(own.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
      expect(own.top - bubble.bottom).toBeLessThanOrEqual(16);
      expect(ada.left).toBeGreaterThanOrEqual(own.right);
      expect(Math.abs(ada.top - own.top)).toBeLessThanOrEqual(2);
    });

    test("the marks are pictures, not controls", async ({ page }) => {
      await openFixture(page);

      await expect(page.getByRole("button", { name: /reacted/u })).toHaveCount(
        0,
      );
    });

    test("another person's mark names who reacted when it is focused", async ({
      page,
    }) => {
      await openFixture(page);

      await page.getByRole("img", ADA_MARK).focus();

      await expect(page.getByRole("tooltip")).toHaveText(
        "Ada reacted with party popper",
      );
    });

    test("the viewer's reaction on its way is faded, and stored once it lands", async ({
      page,
    }) => {
      await openFixture(page);
      const stored = page.getByRole("img", OWN_MARK);
      await expect(stored).toHaveCSS("opacity", "1");

      await page.evaluate(() =>
        window.__reactionsProbe?.personReacts({
          person: "viewer",
          emoji: "✅",
          sending: true,
        }),
      );

      const sending = page.getByRole("img", {
        name: "You reacted with check mark, sending",
      });
      await expect(sending).toBeVisible();
      expect(
        Number(await sending.evaluate((n) => getComputedStyle(n).opacity)),
      ).toBeLessThan(1);
      await expect(page.getByRole("img", OWN_MARK)).toHaveCount(0);

      await page.evaluate(() =>
        window.__reactionsProbe?.personReacts({
          person: "viewer",
          emoji: "✅",
          sending: false,
        }),
      );

      const landed = page.getByRole("img", {
        name: "You reacted with check mark",
        exact: true,
      });
      await expect(landed).toBeVisible();
      await expect(landed).toHaveCSS("opacity", "1");
    });

    test("a reaction taken back leaves no mark and no gap", async ({
      page,
    }) => {
      await openFixture(page);

      await page.evaluate((messageId) => {
        window.__reactionsProbe?.botReacts(messageId, null);
        window.__reactionsProbe?.personReacts({
          person: "viewer",
          emoji: null,
          sending: false,
        });
      }, LAST_PERSON_ROW);

      await expect(page.getByRole("img", BOT_MARK)).toHaveCount(0);
      await expect(page.getByRole("img", OWN_MARK)).toHaveCount(0);
      // Only the mark under Ada's message is left.
      await expect(page.getByTestId("courier-bot-reactions")).toHaveCount(1);
      // Ada's stays, now first.
      const bubble = await bubbleBox(page.getByText(LAST_ANSWER));
      const ada = await boxOf(page.getByRole("img", ADA_MARK));
      expect(Math.abs(ada.left - bubble.left)).toBeLessThanOrEqual(2);
    });

    test("the Detailed view folds bot reactions into the activity group and lists people's reactions on plain lines", async ({
      page,
    }) => {
      await openFixture(page);

      await page.evaluate(() => window.__reactionsProbe?.setDetailed(true));

      const lines = page.getByTestId("courier-reaction-line");
      await expect(lines).toHaveText([
        "You reacted with❤️",
        "Ada reacted with🎉",
      ]);
      await expect(page.getByTestId("courier-bot-reactions")).toHaveCount(0);
      await expect(page.getByTestId("courier-person-reactions")).toHaveCount(0);

      await page.getByRole("button", { name: "Used 2 tools" }).click();
      await expect(lines).toHaveText([
        "Reacted to your message with👍",
        "Reacted to Ada's message with😄",
        "You reacted with❤️",
        "Ada reacted with🎉",
      ]);
    });
  });
}

// React, in a bot's bubble's actions after Reply. Offered only where the host
// handles reactions (chat.subscribe 1.56): the fixture applies the product's
// own gate to a host line the probe moves. Hover and focus reveal the
// actions, so a real browser.
test.describe("React on a bot's bubble", () => {
  test.use({
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
  });

  // An earlier reply with no reaction of the viewer's.
  const PLAIN_ANSWER = /^Answer 3:/u;
  const PLAIN_ROW = '[data-message-id="message-7"]';

  async function revealActions(page: Page): Promise<Locator> {
    await page.getByText(PLAIN_ANSWER).hover();
    const row = page.locator(PLAIN_ROW);
    const react = row.getByRole("button", { name: "React", exact: true });
    await expect(react).toBeVisible();
    return react;
  }

  test("sits in the bubble's actions after Reply", async ({ page }) => {
    await openReactingFixture(page);

    const react = await revealActions(page);

    const row = page.locator(PLAIN_ROW);
    const reply = await boxOf(row.getByRole("button", { name: "Reply" }));
    const mark = await boxOf(react);
    expect(mark.left).toBeGreaterThanOrEqual(reply.right - 0.5);
    expect(Math.abs(mark.top - reply.top)).toBeLessThanOrEqual(2);
  });

  test("opens the six, each named", async ({ page }) => {
    await openReactingFixture(page);
    await (await revealActions(page)).click();

    await expect(page.getByTestId("courier-reaction-choice")).toHaveText([
      "👍",
      "👀",
      "✅",
      "🎉",
      "❤️",
      "😄",
    ]);
    await expect(page.getByTestId("courier-reaction-choice")).toHaveCount(6);
  });

  test("picking one shows the viewer's mark under the bot's message, sending and then stored", async ({
    page,
  }) => {
    await openReactingFixture(page);
    await (await revealActions(page)).click();

    await page.getByRole("button", { name: "Party popper" }).click();

    const sending = page.locator(PLAIN_ROW).getByRole("button", {
      name: "You reacted with party popper, sending. Remove",
    });
    await expect(sending).toBeVisible();
    expect(
      Number(await sending.evaluate((n) => getComputedStyle(n).opacity)),
    ).toBeLessThan(1);
    const bubble = await bubbleBox(page.getByText(PLAIN_ANSWER));
    const mark = await boxOf(sending);
    expect(Math.abs(mark.left - bubble.left)).toBeLessThanOrEqual(2);
    expect(mark.top).toBeGreaterThanOrEqual(bubble.bottom - 0.5);
    expect(await page.evaluate(() => window.__reactionsProbe?.sent())).toEqual([
      { onMessageId: "record-3", onBlockId: "send-3", emoji: "🎉" },
    ]);

    await page.evaluate(() => window.__reactionsProbe?.landSent());

    const stored = page
      .locator(PLAIN_ROW)
      .getByRole("button", { name: "You reacted with party popper. Remove" });
    await expect(stored).toBeVisible();
    await expect(stored).toHaveCSS("opacity", "1");
  });

  test("a mouse pick leaves the focus on React with no label shown", async ({
    page,
  }) => {
    await openReactingFixture(page);
    const react = await revealActions(page);
    await react.click();

    await page.getByRole("button", { name: "Party popper" }).click();

    await expect(react).toBeFocused();
    await nextFrames(page, 6);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });

  test("a double click on an emoji records one pick, and a deliberate reopen records the next", async ({
    page,
  }) => {
    await openReactingFixture(page);
    await (await revealActions(page)).click();

    await page.getByRole("button", { name: "Smile" }).dblclick();
    await expect(page.getByTestId("courier-reaction-row")).toHaveCount(0);

    expect(await page.evaluate(() => window.__reactionsProbe?.sent())).toEqual([
      { onMessageId: "record-3", onBlockId: "send-3", emoji: "😄" },
    ]);

    await (await revealActions(page)).click();
    await page
      .getByTestId("courier-reaction-row")
      .getByRole("button", { name: "Heart" })
      .click();

    expect(
      await page.evaluate(() =>
        window.__reactionsProbe?.sent().map((sent) => sent.emoji),
      ),
    ).toEqual(["😄", "❤️"]);
  });

  test("two quick Enters on a row record one pick", async ({ page }) => {
    await openReactingFixture(page);
    await (await revealActions(page)).click();
    await page.keyboard.press("ArrowRight");

    await Promise.all([
      page.keyboard.press("Enter"),
      page.keyboard.press("Enter"),
    ]);
    await expect(page.getByTestId("courier-reaction-row")).toHaveCount(0);

    expect(
      await page.evaluate(() =>
        window.__reactionsProbe?.sent().map((sent) => sent.emoji),
      ),
    ).toEqual(["👀"]);
  });

  test("pressing the viewer's mark takes the reaction back and moves focus to React", async ({
    page,
  }) => {
    await openReactingFixture(page);
    const own = page.getByRole("button", { name: OWN_MARK.name + ". Remove" });
    await expect(own).toBeVisible();

    await own.click();

    await expect(page.getByRole("img", OWN_MARK)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /^You reacted with heart/u }),
    ).toHaveCount(0);
    expect(await page.evaluate(() => window.__reactionsProbe?.sent())).toEqual([
      { onMessageId: "record-4", onBlockId: "send-4", emoji: null },
    ]);
    await expect(
      page
        .locator('[data-message-id="message-9"]')
        .getByRole("button", { name: "React", exact: true }),
    ).toBeFocused();
  });

  test("the pressed key takes the reaction back", async ({ page }) => {
    await openReactingFixture(page);
    await page.getByText(LAST_ANSWER).hover();
    await page
      .locator('[data-message-id="message-9"]')
      .getByRole("button", { name: "React", exact: true })
      .click();
    const pressed = page
      .getByTestId("courier-reaction-row")
      .getByRole("button", { name: "You reacted with heart. Remove" });
    await expect(pressed).toHaveAttribute("aria-pressed", "true");

    await pressed.click();

    await expect(
      page.getByRole("button", { name: /^You reacted with heart/u }),
    ).toHaveCount(0);
    expect(await page.evaluate(() => window.__reactionsProbe?.sent())).toEqual([
      { onMessageId: "record-4", onBlockId: "send-4", emoji: null },
    ]);
  });

  test("is not offered on a host below chat.subscribe 1.56, and the viewer's mark is a picture", async ({
    page,
  }) => {
    await openReactingFixture(page);
    await revealActions(page);

    await page.evaluate(() => window.__reactionsProbe?.setHostMinor(55));

    await expect(
      page.getByRole("button", { name: "React", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Reply" }).first(),
    ).toBeAttached();
    await expect(page.getByRole("img", OWN_MARK)).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^You reacted with/u }),
    ).toHaveCount(0);
  });
});

// On a phone a tap on a bot's message opens the focus overlay with the six
// reactions in a pill above the bubble; a person's message shows no pill.
test.describe("React in a phone's focus overlay", () => {
  const LAST_ROW = '[data-message-id="message-9"]';

  for (const phone of [
    { name: "phone 360", width: 360, height: 780 },
    { name: "phone 390", width: 390, height: 844 },
  ] as const) {
    test.describe(phone.name, () => {
      test.use({
        viewport: { width: phone.width, height: phone.height },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 1,
      });

      test("a tap on the bot's message shows the pill with the viewer's current reaction pressed", async ({
        page,
      }) => {
        await openReactingFixture(page);

        await page.getByText(LAST_ANSWER).tap();

        const pill = page.getByRole("toolbar", { name: "Reactions" });
        await expect(pill.getByRole("button")).toHaveCount(6);
        await expect(
          pill.getByRole("button", { name: "Heart" }),
        ).toHaveAttribute("aria-pressed", "true");
        await expect(
          pill.getByRole("button", { name: "Thumbs up" }),
        ).toHaveAttribute("aria-pressed", "false");
      });

      test("a tap on another emoji sends it, updates the chip under the message, and closes the overlay", async ({
        page,
      }) => {
        await openReactingFixture(page);
        await page.getByText(LAST_ANSWER).tap();
        const pill = page.getByRole("toolbar", { name: "Reactions" });

        await pill.getByRole("button", { name: "Eyes" }).tap();

        await expect(
          page.getByRole("dialog", { name: "Message actions" }),
        ).toHaveCount(0);
        await expect(
          page
            .locator(LAST_ROW)
            .getByRole("button", { name: /^You reacted with eyes/u }),
        ).toBeVisible();
        expect(
          await page.evaluate(() => window.__reactionsProbe?.sent()),
        ).toEqual([
          { onMessageId: "record-4", onBlockId: "send-4", emoji: "👀" },
        ]);
      });

      test("a tap on the pressed emoji takes the reaction back", async ({
        page,
      }) => {
        await openReactingFixture(page);
        await page.getByText(LAST_ANSWER).tap();
        const pill = page.getByRole("toolbar", { name: "Reactions" });

        await pill.getByRole("button", { name: "Heart" }).tap();

        await expect(
          page.getByRole("dialog", { name: "Message actions" }),
        ).toHaveCount(0);
        await expect(
          page
            .locator(LAST_ROW)
            .getByRole("button", { name: /^You reacted with heart/u }),
        ).toHaveCount(0);
        expect(
          await page.evaluate(() => window.__reactionsProbe?.sent()),
        ).toEqual([
          { onMessageId: "record-4", onBlockId: "send-4", emoji: null },
        ]);
      });

      test("a person's message shows no pill", async ({ page }) => {
        await openReactingFixture(page);

        await page.getByText(LAST_QUESTION).tap();

        await expect(
          page.getByRole("dialog", { name: "Message actions" }),
        ).toHaveCount(1);
        await expect(
          page.getByTestId("courier-focus-reactions").getByRole("button"),
        ).toHaveCount(0);
      });
    });
  }
});

test.describe("a React row whose capability goes away", () => {
  test.setTimeout(10_000);
  test.use({
    viewport: { width: 1280, height: 800 },
    isMobile: false,
    hasTouch: false,
    deviceScaleFactor: 1,
  });

  test("clears the pane marker when React is removed and restored", async ({
    page,
  }) => {
    await openReactingFixture(page);
    const target = page.locator('[data-message-id="message-9"]');
    await target.getByText(LAST_ANSWER).hover();
    const react = target.getByRole("button", { name: "React", exact: true });
    await react.click();
    await expect(page.getByTestId("courier-reaction-row")).toBeVisible();
    await page.evaluate(() => window.__reactionsProbe?.setHostMinor(55));
    await expect(react).toHaveCount(0);
    await expect(page.getByTestId("courier-reaction-row")).toHaveCount(0);
    await page.evaluate(() => window.__reactionsProbe?.setHostMinor(56));
    const tile = page.getByTestId("chat-tile");
    await expect(tile).not.toHaveAttribute("data-courier-menu-open", "", {
      timeout: 1_500,
    });

    const other = groupOf(page, "Answer 3:");
    await other.getByText(/^Answer 3:/u).hover();
    const capsule = capsuleOf(other);
    await expectActionsShown(capsule);
    await expect(capsule.getByRole("button", { name: "Reply" })).toBeVisible();
  });
});

// On touch the viewer's own mark takes taps a little beyond its edge, but never
// those meant for the next person's mark beside it.
test.describe("the viewer's mark on touch", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("takes no tap that lands on another person's mark", async ({ page }) => {
    await openReactingFixture(page);
    const own = await boxOf(page.getByTestId("courier-person-reaction"));
    const other = await boxOf(page.getByTestId("courier-other-reaction"));
    expect(other.left).toBeGreaterThanOrEqual(own.right);
    const y = other.top + other.height / 2;

    const hits = await page.evaluate(
      ([x1, x2, x3, y0]) =>
        [x1, x2, x3].map((x) => {
          const hit = document.elementFromPoint(x, y0);
          return hit?.closest("[data-testid]")?.getAttribute("data-testid");
        }),
      [
        other.left + 1,
        other.left + other.width / 2,
        own.left + own.width / 2,
        y,
      ],
    );

    expect(hits).toEqual([
      "courier-other-reaction",
      "courier-other-reaction",
      "courier-person-reaction",
    ]);
  });
});
