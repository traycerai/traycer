import { expect, test, type Locator, type Page } from "@playwright/test";

import { capsuleOf, groupOf } from "./support/courier-bubble-line.ts";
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
    const steps = await scroller.evaluate(
      (element) => Math.ceil(element.scrollHeight / element.clientHeight) + 1,
    );
    for (
      let step = 0;
      step < steps && (await target.count()) === 0;
      step += 1
    ) {
      await scroller.evaluate((element) => {
        element.scrollTop = Math.min(
          element.scrollHeight,
          element.scrollTop + element.clientHeight / 2,
        );
      });
      await nextFrames(page, 2);
    }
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
  await expect
    .poll(() =>
      target.evaluate(
        (element, desiredTop) =>
          Math.abs(element.getBoundingClientRect().top - desiredTop) <= 1,
        top,
      ),
    )
    .toBe(true);
  await nextFrames(page, 3);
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
        line.isConnected &&
        !line.hasAttribute("data-yield") &&
        getComputedStyle(line).visibility === "visible" &&
        Number.parseFloat(getComputedStyle(line).opacity) > 0,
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

  test("a narrow group author's name stays the hit target", async ({
    page,
  }) => {
    await openRoom(page, "?scene=side&group=1&width=260&react=1");
    await page.locator(SCROLLER).evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await nextFrames(page, 5);
    await page.mouse.move(75, 145);
    await nextFrames(page, 2);
    const subject = groupOf(page, "Teammate one:");
    const line = capsuleOf(subject);
    const nameHit = await page.evaluate(() => {
      const hit = document.elementFromPoint(112, 85);
      return (hit?.closest("[data-courier-author-name]") ?? null) !== null;
    });
    const groupPill = await line.evaluate((lineElement) => {
      const bubble = lineElement
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble], [data-courier-bubble-box]");
      return {
        dropped:
          bubble instanceof HTMLElement &&
          lineElement.getBoundingClientRect().top >=
            bubble.getBoundingClientRect().top,
        yielded: lineElement.hasAttribute("data-yield"),
        overlapsAuthor: (() => {
          const author = lineElement
            .closest("[data-row-key]")
            ?.querySelector("[data-courier-author-name]");
          if (author === null || author === undefined) return false;
          const range = document.createRange();
          range.selectNodeContents(author);
          const keys = Array.from(
            lineElement.querySelectorAll<HTMLElement>("button"),
          );
          return keys.some((key) => {
            const keyRect = key.getBoundingClientRect();
            return Array.from(range.getClientRects()).some(
              (rect) =>
                keyRect.left < rect.right &&
                rect.left < keyRect.right &&
                keyRect.top < rect.bottom &&
                rect.top < keyRect.bottom,
            );
          });
        })(),
      };
    });
    expect(nameHit, JSON.stringify({ nameHit, groupPill })).toBe(true);
    expect(
      !groupPill.overlapsAuthor || groupPill.dropped || groupPill.yielded,
      JSON.stringify(groupPill),
    ).toBe(true);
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
