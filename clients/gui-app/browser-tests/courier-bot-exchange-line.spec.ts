import { expect, test, type Locator, type Page } from "@playwright/test";

import { boxOf, fixture, showsLongNameWhole } from "./support/fixtures.ts";

interface LayoutBounds {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

declare global {
  interface Window {
    __exchangeProbe?: {
      readonly tiles: () => ReadonlyArray<{
        readonly id: string;
        readonly type: string;
      }>;
      readonly targets: () => Readonly<
        Record<
          string,
          { readonly messageId: string; readonly requestId: number }
        >
      >;
      readonly conversationId: (peerId: string) => string;
    };
    __exchangeRun?: {
      readonly loadOlder: () => void;
      readonly append: () => void;
      readonly index: () => void;
      readonly indexes: (rowId: string) => boolean;
    };
  }
}

async function open(page: Page, caseName: string): Promise<Locator> {
  await page.goto(`${fixture("courier-bot-exchange-line")}?case=${caseName}`);
  const line = page.locator("[data-courier-exchange-line]").first();
  await expect(line).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      line.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0;
      }),
    )
    .toBe(true);
  return line;
}

async function expectDestructiveFailureWords(line: Locator): Promise<void> {
  const failure = line
    .locator("span.text-destructive")
    .filter({ hasText: "not delivered" });
  await expect(failure).toBeVisible();
  await expect(failure).toHaveAttribute("aria-hidden", "true");
  const actualColor = await failure.evaluate(
    (node) => getComputedStyle(node).color,
  );
  const destructiveColor = await line.evaluate((element) => {
    const reference = document.createElement("span");
    reference.className = "text-destructive";
    element.append(reference);
    const color = getComputedStyle(reference).color;
    reference.remove();
    return color;
  });
  expect(actualColor).toBe(destructiveColor);
}

async function textTopFrames(
  page: Page,
  text: string,
  frames: number,
): Promise<ReadonlyArray<number>> {
  return page.evaluate(
    ({ target, count }) =>
      new Promise<ReadonlyArray<number>>((resolve) => {
        const tops: number[] = [];
        let frame = 0;
        const read = (): void => {
          const node = Array.from(
            document.querySelectorAll("p, span, div"),
          ).find(
            (element) =>
              element.childElementCount === 0 && element.textContent === target,
          );
          tops.push(node?.getBoundingClientRect().top ?? Number.NaN);
          frame += 1;
          if (frame >= count) resolve(tops);
          else requestAnimationFrame(read);
        };
        requestAnimationFrame(read);
      }),
    { target: text, count: frames },
  );
}

async function alignExchangeLineAtScrollTop(page: Page): Promise<void> {
  const geometry = () =>
    page.evaluate(() => {
      const bubble = Array.from(document.querySelectorAll("p, span, div")).find(
        (element) =>
          element.childElementCount === 0 &&
          element.textContent ===
            "Changelog bot sent the changelog. Drafting the notes now.",
      );
      if (bubble === undefined) throw new Error("target bubble is missing");
      const line = Array.from(
        document.querySelectorAll("[data-courier-exchange-line]"),
      )
        .filter(
          (element) =>
            element.getBoundingClientRect().top <
            bubble.getBoundingClientRect().top,
        )
        .at(-1);
      if (line === undefined) throw new Error("exchange line is missing");
      let scroller: HTMLElement | null = line.parentElement;
      while (
        scroller !== null &&
        !(
          scroller.scrollHeight > scroller.clientHeight + 2 &&
          /(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
        )
      ) {
        scroller = scroller.parentElement;
      }
      if (scroller === null) throw new Error("transcript scroller is missing");
      return {
        lineTop: line.getBoundingClientRect().top,
        scrollTop: scroller.getBoundingClientRect().top,
        x: scroller.getBoundingClientRect().left + scroller.clientWidth / 2,
        y: scroller.getBoundingClientRect().top + scroller.clientHeight / 2,
      };
    });

  for (let step = 0; step < 10; step += 1) {
    const current = await geometry();
    const delta = current.lineTop - (current.scrollTop - 4);
    if (Math.abs(delta) <= 1) return;
    await page.mouse.move(current.x, current.y);
    await page.mouse.wheel(0, delta);
    await expect
      .poll(async () => {
        const next = await geometry();
        return Math.abs(next.lineTop - (next.scrollTop - 4));
      })
      .toBeLessThanOrEqual(1);
  }
  throw new Error("exchange line did not align with the scroll container");
}

async function assertPagingKeepsBubblePosition(
  page: Page,
  caseName: string,
  missing: string | null,
  expected: RegExp,
): Promise<void> {
  await page.setViewportSize({ width: 390, height: 660 });
  await page.goto(
    `${fixture("courier-bot-exchange-line")}?case=${caseName}${missing === null ? "" : `&missing=${missing}`}`,
  );
  const bubble = page.getByText(
    "Changelog bot sent the changelog. Drafting the notes now.",
    { exact: true },
  );
  for (let step = 0; step < 60; step += 1) {
    if ((await bubble.count()) > 0) break;
    await page.mouse.move(195, 330);
    await page.mouse.wheel(0, -300);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    );
  }
  await expect(bubble).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const line = page.locator("[data-courier-exchange-line]").first();
  await expect(line).toBeVisible();
  await alignExchangeLineAtScrollTop(page);
  const beforeY = (await boxOf(bubble)).y;

  // Recorded from before the load, so a jump while the rows hydrate is
  // caught even when the bubble is back by the time the line rewords.
  const duringLoad = textTopFrames(
    page,
    "Changelog bot sent the changelog. Drafting the notes now.",
    60,
  );
  await page.evaluate(() => window.__exchangeRun?.loadOlder());
  await expect
    .poll(() => page.locator("[data-courier-exchange-line] p").textContent())
    .toMatch(expected);
  const tops = [
    ...(await duringLoad),
    ...(await textTopFrames(
      page,
      "Changelog bot sent the changelog. Drafting the notes now.",
      30,
    )),
  ];
  expect(tops).toHaveLength(90);
  for (const top of tops) {
    expect(Math.abs(top - beforeY)).toBeLessThanOrEqual(1);
  }
}

test.describe("Focused bot exchange line layout", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("clicking a peer name opens that peer chat", async ({ page }) => {
    const line = await open(page, "one");
    const name = line.getByRole("button", { name: "Changelog bot" });
    const mascot = name.getByTestId("bot-mascot-exchange-hook-lab");
    await expect(mascot).toBeVisible();
    const mascotBounds = await boxOf(mascot);
    const nameTextBounds = await boxOf(name.locator("span.truncate"));
    expect(mascotBounds.x + mascotBounds.width).toBeLessThanOrEqual(
      nameTextBounds.x,
    );
    const bounds = await boxOf(name);
    await page.mouse.click(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__exchangeProbe
              ?.tiles()
              .some(
                (tile) =>
                  tile.type === "chat" && tile.id === "exchange-hook-lab",
              ) ?? false,
        ),
      )
      .toBe(true);
  });

  test("the conversation caret appears on hover", async ({ page }) => {
    const line = await open(page, "one");
    const caret = line.locator("p > svg").last();
    await expect
      .poll(() => caret.evaluate((node) => getComputedStyle(node).opacity))
      .toBe("0");
    await line.locator("p").hover();
    await expect
      .poll(() => caret.evaluate((node) => getComputedStyle(node).opacity))
      .toBe("1");
  });

  test("clicking the empty line opens its conversation at the message", async ({
    page,
  }) => {
    const line = await open(page, "one");
    const trigger = line.getByRole("button", { name: "Read these messages" });
    const bounds = await boxOf(trigger);
    await page.mouse.click(bounds.x + 1, bounds.y + bounds.height / 2);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const probe = window.__exchangeProbe;
          if (probe === undefined) return false;
          const id = probe.conversationId("exchange-hook-lab");
          return (
            probe
              .tiles()
              .some(
                (tile) => tile.type === "agent-conversation" && tile.id === id,
              ) && probe.targets()[id]?.messageId === "to-hook-receipt"
          );
        }),
      )
      .toBe(true);
  });

  test("aligns the line with the bot bubble between Today and the next bubble", async ({
    page,
  }) => {
    const line = await open(page, "one");
    const lineText = line.locator("p");
    const today = page.getByText("Today", { exact: true });
    const lineBox = await boxOf(lineText);
    const todayBox = await boxOf(today);
    const bubbleBox = await boxOf(
      page
        .locator("[data-courier-bubble]")
        .filter({ has: page.getByText(/asked Changelog bot/) }),
    );
    const bubble = page
      .locator("[data-courier-bubble]")
      .filter({ has: page.getByText(/asked Changelog bot/) });
    const lineRowKey = await line
      .locator("xpath=ancestor::*[@data-row-key][1]")
      .getAttribute("data-row-key");
    const bubbleRowKey = await bubble
      .locator("xpath=ancestor::*[@data-row-key][1]")
      .getAttribute("data-row-key");

    expect(Math.abs(lineBox.x - bubbleBox.x)).toBeLessThanOrEqual(2);
    expect(todayBox.y + todayBox.height).toBeLessThanOrEqual(lineBox.y);
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(bubbleBox.y);
    expect(lineRowKey).toBe(bubbleRowKey);
  });

  test("keeps both peer lines when a hidden queue notice separates them", async ({
    page,
  }) => {
    await open(page, "hidden-notice");
    const lines = page.locator("[data-courier-exchange-line]");
    await expect(lines).toHaveCount(2);
    await expect(lines.nth(0)).toContainText("Changelog bot");
    await expect(lines.nth(1)).toContainText("Feed watcher");
    const rowKey = await lines
      .nth(0)
      .locator("xpath=ancestor::*[@data-row-key][1]")
      .getAttribute("data-row-key");
    const secondRowKey = await lines
      .nth(1)
      .locator("xpath=ancestor::*[@data-row-key][1]")
      .getAttribute("data-row-key");
    const bubble = page.getByText("I asked both bots for their updates.");
    const firstBox = await boxOf(lines.nth(0));
    const secondBox = await boxOf(lines.nth(1));
    const bubbleBox = await boxOf(bubble);

    expect(secondRowKey).toBe(rowKey);
    expect(firstBox.y).toBeLessThan(secondBox.y);
    expect(secondBox.y + secondBox.height).toBeLessThanOrEqual(bubbleBox.y);
  });

  test("joins received bots into one line before the next bubble", async ({
    page,
  }) => {
    await open(page, "received");
    const lines = page.locator('[data-courier-exchange-line="received"]');
    await expect(lines).toHaveCount(1);
    const line = lines.first();
    const text = line.locator("p");
    await expect(text).toContainText(/Heard from.*Changelog bot.*Feed watcher/);
    await expect(line).not.toContainText("Build checker");
    await expect(page.locator("body")).not.toContainText("Build checker");
    const today = page.getByText("Today", { exact: true });
    const bubble = page.locator("[data-courier-bubble]").filter({
      has: page.getByText("Both answers are in. Drafting the notes now."),
    });
    const lineBox = await boxOf(text);
    const todayBox = await boxOf(today);
    const bubbleBox = await boxOf(bubble);

    expect(Math.abs(lineBox.x - bubbleBox.x)).toBeLessThanOrEqual(2);
    expect(todayBox.y + todayBox.height).toBeLessThanOrEqual(lineBox.y);
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(bubbleBox.y);
  });

  test("joins received lines across an answer the courier list hides", async ({
    page,
  }) => {
    await open(page, "hidden-answer");
    const lines = page.locator('[data-courier-exchange-line="received"]');
    await expect(lines).toHaveCount(1);
    await expect(lines.first().locator("p")).toContainText(
      /Heard from.*Changelog bot.*Feed watcher/,
    );
    await expect(page.getByText("Both answers arrived.")).toBeVisible();
    await expect(page.locator("body")).not.toContainText("zebra-17");
  });

  test("joins a sent and a received line for the same thread into one", async ({
    page,
  }) => {
    await open(page, "received-thread");
    const line = page.locator('[data-courier-exchange-line="both"]');
    await expect(page.locator("[data-courier-exchange-line]")).toHaveCount(1);
    await expect(line.locator("p")).toContainText(
      /Exchanged 2 messages with.*Changelog wording/,
    );
    await expect(
      line.getByRole("button", { name: "Changelog wording" }),
    ).toBeVisible();
    await expect(line.getByTestId("thread-mark")).toBeVisible();
  });

  test("joins a back and forth at its first received message", async ({
    page,
  }) => {
    await open(page, "back-and-forth");
    const lines = page.locator("[data-courier-exchange-line]");
    await expect(lines).toHaveCount(1);
    const line = lines.first();
    await expect(line).toHaveAttribute("data-courier-exchange-line", "both");
    await expect(line.locator("p")).toContainText(
      /Exchanged 4 messages with.*Changelog bot/,
    );
    await line.getByRole("button", { name: "Read these messages" }).click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const probe = window.__exchangeProbe;
          if (probe === undefined) return false;
          const id = probe.conversationId("exchange-hook-lab");
          return probe.targets()[id]?.messageId === "message-2";
        }),
      )
      .toBe(true);
  });

  test("counts three messages sent to one peer", async ({ page }) => {
    const line = await open(page, "sent-three");
    await expect(page.locator("[data-courier-exchange-line]")).toHaveCount(1);
    await expect(line.locator("p")).toContainText(
      /Messaged.*Changelog bot.*3 times/,
    );
  });

  test("shows one message that was not delivered", async ({ page }) => {
    const line = await open(page, "failed");
    await expect(line.locator("p")).toContainText(
      /Messaged.*Docs keeper.*not delivered/,
    );
    await expectDestructiveFailureWords(line);
  });

  test("counts a failed message in a three message run", async ({ page }) => {
    const line = await open(page, "failed-in-three");
    await expect(line.locator("p")).toContainText(
      /Messaged.*Changelog bot.*3 times.*1 not delivered/,
    );
    await expectDestructiveFailureWords(line);
  });

  test("keeps the bubble anchored when paging joins one older message", async ({
    page,
  }) => {
    await assertPagingKeepsBubblePosition(
      page,
      "window-page",
      "one",
      /Exchanged 2 messages with/,
    );
  });

  test("keeps the bubble anchored when paging joins the whole exchange run", async ({
    page,
  }) => {
    await assertPagingKeepsBubblePosition(
      page,
      "window-page-whole",
      null,
      /Exchanged 4 messages with/,
    );
  });

  test("keeps the earlier bubble anchored through a live append and index", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 660 });
    await page.goto(`${fixture("courier-bot-exchange-line")}?case=window-live`);
    const earlier = page.getByText("Earlier answer 19.", { exact: true });
    await expect(earlier).toBeVisible();
    await earlier.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    const beforeY = (await boxOf(earlier)).y;
    const lines = page.locator("[data-courier-exchange-line]");
    await expect(lines).toHaveCount(1);

    let tops = textTopFrames(page, "Earlier answer 19.", 30);
    await page.evaluate(() => window.__exchangeRun?.append());
    await expect(lines).toHaveCount(1);
    await expect(lines.first()).toHaveAttribute(
      "data-courier-exchange-line",
      "both",
    );
    await expect(lines.locator("p")).toContainText(/Exchanged 4 messages with/);
    const afterAppend = await tops;
    expect(afterAppend).toHaveLength(30);
    for (const top of afterAppend) {
      expect(Math.abs(top - beforeY)).toBeLessThanOrEqual(1);
    }

    expect(
      await page.evaluate(() => window.__exchangeRun?.indexes("message-23")),
    ).toBe(false);
    tops = textTopFrames(page, "Earlier answer 19.", 30);
    await page.evaluate(() => window.__exchangeRun?.index());
    await expect
      .poll(() =>
        page.evaluate(() => window.__exchangeRun?.indexes("message-23")),
      )
      .toBe(true);
    const afterIndex = await tops;
    expect(afterIndex).toHaveLength(30);
    for (const top of afterIndex) {
      expect(Math.abs(top - beforeY)).toBeLessThanOrEqual(1);
    }
  });
});

test.describe("Focused bot exchange line on a narrow phone", () => {
  test.use({
    viewport: { width: 390, height: 800 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  // One test per case and width: each loads its own page, so the nine
  // stay well inside the per-test budget instead of adding up in one.
  for (const [caseName, expectedSuffix] of [
    ["three-two-failed", "· 2 not delivered"],
    ["three-one-failed", "· 1 not delivered"],
    ["many-failed", "· 4 not delivered"],
  ] as const) {
    for (const width of [320, 360, 390]) {
      test(`keeps failure words, marks, and caret inside one ${String(width)}px phone line: ${caseName}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 800 });
        const line = await open(page, caseName);
        const session = await page.context().newCDPSession(page);
        await session.send("Emulation.setEmulatedMedia", {
          features: [
            { name: "pointer", value: "coarse" },
            { name: "hover", value: "none" },
          ],
        });
        await expectDestructiveFailureWords(line);

        const layout = await line.evaluate((node) => {
          const paragraph = node.querySelector("p");
          if (paragraph === null) throw new Error("exchange line has no text");
          const suffix = Array.from(
            paragraph.querySelectorAll("span.text-destructive"),
          ).find((span) => span.textContent.includes("not delivered"));
          const caret = Array.from(
            paragraph.querySelectorAll(":scope > svg"),
          ).at(-1);
          if (suffix === undefined || caret === undefined) {
            throw new Error("failure suffix or caret is missing");
          }
          const rect = (element: Element): LayoutBounds => {
            const bounds = element.getBoundingClientRect();
            return {
              left: bounds.left,
              right: bounds.right,
              top: bounds.top,
              bottom: bounds.bottom,
            };
          };
          const intersects = (first: LayoutBounds, second: LayoutBounds) =>
            first.left < second.right &&
            first.right > second.left &&
            first.top < second.bottom &&
            first.bottom > second.top;
          const marks = Array.from(
            paragraph.querySelectorAll('[data-testid^="bot-mascot-"]'),
            rect,
          );
          const suffixRect = rect(suffix);
          const caretRect = rect(caret);
          const centres = Array.from(paragraph.children, (child) => {
            const bounds = child.getBoundingClientRect();
            return bounds.top + bounds.height / 2;
          });
          return {
            line: rect(node),
            suffix: suffixRect,
            suffixText: suffix.textContent,
            suffixFits: suffix.scrollWidth <= suffix.clientWidth,
            caret: caretRect,
            marks,
            markPairOverlaps: marks.flatMap((mark, index) =>
              marks
                .slice(index + 1)
                .map(
                  (other) => mark.left < other.right && other.left < mark.right,
                ),
            ),
            markSuffixOverlaps: marks.map((mark) =>
              intersects(mark, suffixRect),
            ),
            markCaretOverlaps: marks.map((mark) => intersects(mark, caretRect)),
            centres,
            scrollWidthFits: paragraph.scrollWidth <= paragraph.clientWidth,
          };
        });

        expect(layout.line.left).toBeGreaterThanOrEqual(0);
        expect(layout.line.right).toBeLessThanOrEqual(width);
        expect(layout.scrollWidthFits).toBe(true);
        expect(layout.suffixText).toBe(expectedSuffix);
        expect(layout.suffixFits).toBe(true);
        expect(layout.suffix.right).toBeLessThanOrEqual(layout.caret.left);
        expect(layout.markPairOverlaps).not.toContain(true);
        expect(layout.markSuffixOverlaps).not.toContain(true);
        expect(layout.markCaretOverlaps).not.toContain(true);
        expect(layout.centres.length).toBeGreaterThan(0);
        expect(
          Math.max(...layout.centres) - Math.min(...layout.centres),
        ).toBeLessThanOrEqual(2);
        await session.detach();
      });
    }
  }

  test("four answered peers keep separate marks and open their own chats on touch", async ({
    page,
  }) => {
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const line = await open(page, "both-many");
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setEmulatedMedia", {
        features: [
          { name: "pointer", value: "coarse" },
          { name: "hover", value: "none" },
        ],
      });

      const marks = line.locator('[data-testid^="bot-mascot-"]');
      await expect(marks).toHaveCount(2);
      const [first, second] = await Promise.all((await marks.all()).map(boxOf));
      expect(first.x + first.width).toBeLessThanOrEqual(second.x);

      const row = await boxOf(line);
      expect(row.x).toBeGreaterThanOrEqual(0);
      expect(row.x + row.width).toBeLessThanOrEqual(width);
      const content = await line.locator("p").textContent();
      expect(content).toContain("Exchanged messages with");
      expect(content).toContain("and 2 others");

      for (const [mark, chatId] of [
        [marks.nth(0), "exchange-hook-lab"],
        [marks.nth(1), "exchange-feed-monitor"],
      ] as const) {
        const bounds = await boxOf(mark);
        await page.touchscreen.tap(
          bounds.x + bounds.width * 0.75,
          bounds.y + bounds.height / 2,
        );
        await expect
          .poll(() =>
            page.evaluate(
              (targetId) =>
                window.__exchangeProbe
                  ?.tiles()
                  .some(
                    (tile) => tile.type === "chat" && tile.id === targetId,
                  ) ?? false,
              chatId,
            ),
          )
          .toBe(true);
      }
      await session.detach();
    }
  });

  test("four peers stay on one line with their buttons and caret", async ({
    page,
  }) => {
    const line = await open(page, "many");
    const text = line.locator("p");
    const centerOffsets = await text.evaluate((node) => {
      const verb = node.querySelector(":scope > span");
      const buttons = Array.from(node.querySelectorAll("button"));
      const caret = node.querySelector(":scope > svg");
      if (verb === null || caret === null || buttons.length === 0) {
        throw new Error("exchange line is missing its verb, peers, or caret");
      }
      const centerY = (element: Element): number => {
        const bounds = element.getBoundingClientRect();
        return bounds.top + bounds.height / 2;
      };
      const verbCenter = centerY(verb);
      return [verbCenter, ...buttons.map(centerY), centerY(caret)].map(
        (center) => Math.abs(center - verbCenter),
      );
    });
    const bounds = await boxOf(line);
    expect(centerOffsets).toHaveLength(4);
    for (const offset of centerOffsets) expect(offset).toBeLessThanOrEqual(2);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    expect(
      await line.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
  });

  test("each coarse pointer name hits its own button and touch targets do not change line height", async ({
    page,
  }) => {
    const line = await open(page, "many");
    const names = line
      .getByRole("button")
      .filter({ hasText: /Changelog bot|Feed watcher|Release bot/ });
    const name = names.first();
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "fine" },
        { name: "hover", value: "hover" },
      ],
    });
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() => line.evaluate((node) => node.getBoundingClientRect().height))
      .toBeGreaterThan(0);
    const fineHeight = (await boxOf(line)).height;
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "coarse" },
        { name: "hover", value: "none" },
      ],
    });
    await expect
      .poll(() =>
        name.evaluate((node) =>
          Number.parseFloat(getComputedStyle(node, "::after").height),
        ),
      )
      .toBeGreaterThanOrEqual(44);
    // One line: the verb, every name and the caret share a centre.
    const centreOffsets = await line.locator("p").evaluate((node) => {
      const centreY = (element: Element): number => {
        const bounds = element.getBoundingClientRect();
        return bounds.top + bounds.height / 2;
      };
      const parts = [
        ...node.querySelectorAll(":scope > span"),
        ...node.querySelectorAll("button"),
        ...node.querySelectorAll(":scope > svg"),
      ];
      const first = centreY(parts[0]);
      return parts.map((part) => Math.abs(centreY(part) - first));
    });
    expect(centreOffsets.length).toBeGreaterThan(2);
    for (const offset of centreOffsets) expect(offset).toBeLessThanOrEqual(2);
    expect((await boxOf(line)).height).toBe(fineHeight);
    for (const button of await names.all()) {
      const bounds = await boxOf(button);
      const hitAreaCenterY = bounds.y + bounds.height / 2;
      const hitAreaBottom = hitAreaCenterY + 22;
      const hit = await button.evaluate(
        (node, point) =>
          document.elementFromPoint(point.x, point.y)?.closest("button") ===
          node,
        { x: bounds.x + bounds.width / 2, y: hitAreaBottom - 2 },
      );
      expect(hit).toBe(true);
    }
    await session.detach();
  });

  test("received long names stay on one line, within the viewport, and hittable", async ({
    page,
  }) => {
    await page.goto(
      `${fixture("courier-bot-exchange-line")}?case=received&long=1`,
    );
    const line = page.locator('[data-courier-exchange-line="received"]');
    await expect(line).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() => line.evaluate((node) => node.getBoundingClientRect().width))
      .toBeGreaterThan(0);

    const lineBox = await boxOf(line);
    expect(lineBox.x).toBeGreaterThanOrEqual(0);
    expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(390);
    expect(
      await line.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    const paragraph = line.locator("p");
    const visualLines = await paragraph.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight);
      const tops = Array.from(range.getClientRects(), (rect) => rect.top).sort(
        (left, right) => left - right,
      );
      const distinct: number[] = [];
      for (const top of tops) {
        if (distinct.every((known) => Math.abs(known - top) > lineHeight / 2)) {
          distinct.push(top);
        }
      }
      return distinct.length;
    });
    expect(visualLines).toBe(1);

    const nameButtons = line
      .getByRole("button")
      .filter({ hasText: /Changelog bot|Feed watcher/ });
    for (const button of await nameButtons.all()) {
      const bounds = await boxOf(button);
      const hit = await button.evaluate(
        (node, point) =>
          document.elementFromPoint(point.x, point.y)?.closest("button") ===
          node,
        { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
      );
      expect(hit).toBe(true);
    }
  });

  test("a line naming two chats opens its two-entry menu without overflow", async ({
    page,
  }) => {
    const line = await open(page, "two");
    const trigger = page.getByRole("button", {
      name: "Read these messages",
    });
    const fineHeight = (await boxOf(line)).height;
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "fine" },
        { name: "hover", value: "hover" },
      ],
    });
    await page.evaluate(() => document.fonts.ready);
    const finePointerHeight = (await boxOf(line)).height;
    await session.send("Emulation.setEmulatedMedia", {
      features: [
        { name: "pointer", value: "coarse" },
        { name: "hover", value: "none" },
      ],
    });
    expect(finePointerHeight).toBe(fineHeight);
    expect((await boxOf(line)).height).toBe(finePointerHeight);
    const nameButtons = line
      .getByRole("button")
      .filter({ hasText: /Changelog bot|Feed watcher/ });
    for (const button of await nameButtons.all()) {
      const bounds = await boxOf(button);
      const hit = await button.evaluate(
        (node, point) =>
          document.elementFromPoint(point.x, point.y)?.closest("button") ===
          node,
        { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
      );
      expect(hit).toBe(true);
    }
    const label = line.getByText("Messaged", { exact: true });
    const labelBox = await boxOf(label);
    const triggerBox = await boxOf(trigger);
    const triggerCenterY = triggerBox.y + triggerBox.height / 2;
    const triggerHit = await trigger.evaluate(
      (node, point) =>
        document.elementFromPoint(point.x, point.y)?.closest("button") === node,
      {
        x: labelBox.x + labelBox.width / 2,
        y: triggerCenterY + 22 - 2,
      },
    );
    expect(triggerHit).toBe(true);
    await page.mouse.click(
      triggerBox.x + 1,
      triggerBox.y + triggerBox.height / 2,
    );
    const entries = page.getByRole("menuitem");
    await expect(entries).toHaveCount(2);
    await expect(entries.nth(0)).toContainText("Changelog bot");
    await expect(entries.nth(1)).toContainText("Feed watcher");
    for (const name of ["Changelog bot", "Feed watcher"]) {
      expect(
        await showsLongNameWhole(entries.getByText(name, { exact: true })),
      ).toBe(true);
    }
    for (const entry of await entries.all()) {
      await expect(
        entry.locator(
          '[data-testid^="bot-mascot-"], [data-testid="thread-mark"]',
        ),
      ).toHaveCount(2);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await session.detach();
  });
});
