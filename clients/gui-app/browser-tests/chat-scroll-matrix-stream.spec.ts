import { expect, test, type Page } from "@playwright/test";
import {
  expectAtRest,
  intentOf,
  readView,
  settle,
} from "./support/chat-scroll-oracle";
import {
  CARD,
  SCROLL,
  TAIL,
  detach,
  open,
  openWithWindowedOptions,
  scrollBox,
  setCurrentLine,
  stopStream,
  wheel,
  withTimeline,
} from "./support/chat-scroll-matrix-stream";
import { nextFrames, wheelsDelivered } from "./support/fixtures";

/** Longest stretch, in ms, the view stayed more than 1px above the end. */
async function monitorFromEnd(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    let running = true;
    let since: number | null = null;
    let longest = 0;
    let measured = 0;
    const tick = (): void => {
      if (!running) return;
      const g = window.__chatScrollProbe.geometry();
      const now = performance.now();
      if (g !== null) {
        measured += 1;
        const away = g.scrollHeight - g.clientHeight - g.scrollTop > 1;
        if (away) {
          since ??= now;
          longest = Math.max(longest, now - since);
        } else {
          since = null;
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    window.__fromEndMonitorStop = () => {
      running = false;
      // NaN fails the caller's bound: no frame was measured.
      return measured === 0 ? Number.NaN : longest;
    };
  });
  return () =>
    page.evaluate(() => {
      if (window.__fromEndMonitorStop === undefined)
        throw new Error("from-end monitor not installed");
      return window.__fromEndMonitorStop();
    });
}

/** The deepest block crossing the scroller's top edge (display:contents
 *  wrappers looked through), as its tag, leading text and top. */
async function markEdgeElement(
  page: Page,
): Promise<{ tag: string; text: string; top: number }> {
  return page.evaluate(() => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (node === null) throw new Error("no scroll node");
    const nodeRect = node.getBoundingClientRect();
    const y = nodeRect.top + 2;
    let hit = document.elementFromPoint(
      nodeRect.left + nodeRect.width / 2,
      y,
    ) as HTMLElement | null;
    while (
      hit &&
      hit !== node &&
      getComputedStyle(hit).display.startsWith("inline")
    ) {
      hit = hit.parentElement;
    }
    if (!hit || hit === node) throw new Error("no element at the top edge");
    /** The visible (non-`display:contents`, non-zero-height) element
     *  children of `el`, with a `display:contents` child's own children
     *  substituted in its place. */
    function visibleChildren(el: Element): HTMLElement[] {
      const result: HTMLElement[] = [];
      for (const child of Array.from(el.children)) {
        if (!(child instanceof HTMLElement)) continue;
        if (getComputedStyle(child).display === "contents") {
          result.push(...visibleChildren(child));
          continue;
        }
        if (child.getBoundingClientRect().height > 0) result.push(child);
      }
      return result;
    }
    for (;;) {
      const kids = visibleChildren(hit);
      const next =
        kids.find(
          (c) =>
            c.getBoundingClientRect().top <= y &&
            c.getBoundingClientRect().bottom > y,
        ) ?? kids.find((c) => c.getBoundingClientRect().top > y);
      if (!next || getComputedStyle(next).display.startsWith("inline")) break;
      hit = next;
    }
    return {
      tag: hit.tagName,
      text: hit.textContent.slice(0, 60),
      top: hit.getBoundingClientRect().top - nodeRect.top,
    };
  });
}

/** The marked element's top now, found again by tag and leading text. */
async function edgeElementTop(
  page: Page,
  edge: { tag: string; text: string },
): Promise<number | null> {
  return page.evaluate(({ tag, text }) => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (node === null) throw new Error("no scroll node");
    const found = Array.from(node.querySelectorAll(tag)).find((candidate) =>
      candidate.textContent.startsWith(text),
    );
    return found
      ? found.getBoundingClientRect().top - node.getBoundingClientRect().top
      : null;
  }, edge);
}

for (const line of ["legacy", "windowed"] as const) {
  test.describe(line, () => {
    test.beforeEach(() => {
      setCurrentLine(line);
    });

    for (const flavour of ["plain", "paragraphs"] as const) {
      test(`A1 following, idle, then a ${flavour} stream: stays at the tail`, async ({
        page,
      }) => {
        await open(page);
        await withTimeline(page, async () => {
          await expectAtRest(page, TAIL, "idle, following");
          const longest = await monitorFromEnd(page);
          await page.evaluate((f) => {
            if (f === "plain") window.__chatScrollProbe.startStream(40);
            else window.__chatScrollProbe.startParagraphStream(200);
          }, flavour);
          await nextFrames(page, 60);
          const stretch = await longest();
          await stopStream(page);
          expect(
            stretch,
            "longest stretch more than 1px above the end (ms)",
          ).toBeLessThanOrEqual(300);
          await expectAtRest(page, TAIL, "after the stream");
        });
      });
    }

    test("A2 following with a stream running, three new turns: follows", async ({
      page,
    }) => {
      await open(page);
      await withTimeline(page, async () => {
        await page.evaluate(() => window.__chatScrollProbe.startStream(40));
        await nextFrames(page, 15);
        for (let i = 0; i < 3; i += 1) {
          await page.evaluate(() => window.__chatScrollProbe.appendTurn());
          await nextFrames(page, 20);
        }
        await stopStream(page);
        await expectAtRest(page, TAIL, "after three turns");
      });
    });

    for (const afterAppendMs of [null, 0, 50, 150]) {
      test(`B1 wheel up during the stream${afterAppendMs === null ? "" : `, ${String(afterAppendMs)}ms after a new turn`}: held`, async ({
        page,
      }) => {
        await open(page);
        await withTimeline(page, async () => {
          await page.evaluate(() => window.__chatScrollProbe.startStream(40));
          await nextFrames(page, 20);
          if (afterAppendMs !== null) {
            await page.evaluate(() => window.__chatScrollProbe.appendTurn());
            if (afterAppendMs > 0) await page.waitForTimeout(afterAppendMs);
          }
          const box = await scrollBox(page);
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await wheelsDelivered(
            page,
            Array.from({ length: 4 }, () => ({ deltaX: 0, deltaY: -120 })),
            2,
          );
          await nextFrames(page, 2);
          const intent = intentOf(await readView(page));
          expect(intent.kind, "the wheel left the tail").toBe("at");
          await nextFrames(page, 30);
          await stopStream(page);
          await expectAtRest(page, intent, "after the stream");
        });
      });
    }

    test("B2 detached, wheel back to the bottom: following again, then the stream follows", async ({
      page,
    }) => {
      await open(page);
      await withTimeline(page, async () => {
        const intent = await detach(page, -1500);
        await expectAtRest(page, intent, "detached");
        await wheel(page, [20000]);
        await expectAtRest(page, TAIL, "wheeled back to the bottom");
        await page.evaluate(() => window.__chatScrollProbe.startStream(40));
        await nextFrames(page, 60);
        await stopStream(page);
        await expectAtRest(page, TAIL, "after the stream");
      });
    });

    for (const timing of [
      "before input",
      "before wheel dispatch",
      "on both sides of the native scroll",
      "before the scroll report",
    ] as const) {
      test(`B2 reaching the old end when the reply grows ${timing}`, async ({
        page,
      }) => {
        // Load the nearby rows in the first snapshot. Filling placeholders
        // above the reader later shifts scrollTop and the old end together.
        // Writing the original offset would then scroll backwards.
        await openWithWindowedOptions(page, "&tailBytes=65536");
        await page.evaluate(() => window.__chatScrollProbe.grow());
        await expectAtRest(page, TAIL, "streaming");
        await detach(page, -640);
        // Chrome can clamp a passive wheel to a painted range and deliver
        // its events after more chunks have rendered. Only the input
        // issued after growth stops short of the end it was sent to.
        const pending = await page
          .locator(SCROLL)
          .evaluateHandle((node, when) => {
            const origin = node.scrollTop;
            let end = node.scrollHeight - node.clientHeight;
            const between = when === "on both sides of the native scroll";
            const deltaY = between ? 20000 : end - origin;
            const wheel = () =>
              new WheelEvent("wheel", { bubbles: true, deltaY });
            const queued = wheel();
            if (when === "before the scroll report") node.dispatchEvent(queued);
            let height = node.scrollHeight;
            return {
              grow: () => {
                height = node.scrollHeight;
                // The wheel can reach a frame painted after its timestamp.
                if (between) end = height - node.clientHeight;
                for (let i = 0; i < 12; i++) window.__chatScrollProbe.grow();
              },
              grew: () => node.scrollHeight > height,
              deliver: () => {
                if (node.scrollTop !== origin)
                  throw new Error("The list moved before the wheel landed");
                if (when === "before input") node.dispatchEvent(wheel());
                node.scrollTop = end;
                if (between || when === "before wheel dispatch")
                  node.dispatchEvent(queued);
              },
            };
          }, timing);
        for (let frame = 0; frame < 2; frame++) {
          await pending.evaluate((input) => input.grow());
          await page.waitForFunction((input) => input.grew(), pending);
          // Only this wheel lands on the intermediate end. A taller DOM
          // alone doesn't mean Chrome has painted that scroll range yet.
          if (frame === 0 && timing === "on both sides of the native scroll") {
            await nextFrames(page, 2);
          }
        }
        await pending.evaluate((input) => input.deliver());
        if (timing === "before input") {
          const view = await settle(page, 12);
          expect(view.mode).toBe("free-scrolling");
          expect(view.pill).toBe(true);
        } else {
          await expectAtRest(page, TAIL, "reached the pre-growth end");
        }
      });
    }

    test("B4 a card that changes height: following stays following", async ({
      page,
    }) => {
      await open(page);
      await withTimeline(page, async () => {
        await page.evaluate(() => {
          window.__chatScrollProbe.appendCardTurn();
          window.__chatScrollProbe.appendTurn();
        });
        await expectAtRest(page, TAIL, "after the card turn");
        const card = page.locator(CARD);
        await card.click();
        await expectAtRest(page, TAIL, "after opening the card");
        // At the tail, the open card's toggle is above the viewport. A pointer
        // click would first scroll the transcript up to it, which is the
        // reader leaving the tail, not a card changing height. The toggle is
        // pressed where it is, as a card that collapses on its own would.
        await card.evaluate((button: HTMLElement) => {
          button.click();
        });
        await expectAtRest(page, TAIL, "after closing the card");
      });
    });

    test("B4 a card that changes height: detached stays held", async ({
      page,
    }) => {
      await open(page);
      await withTimeline(page, async () => {
        await page.evaluate(() => {
          window.__chatScrollProbe.appendCardTurn();
          window.__chatScrollProbe.appendTurn();
        });
        await expectAtRest(page, TAIL, "after the card turn");
        const intent = await detach(page, -200);
        await expectAtRest(page, intent, "detached with the card in view");
        const card = page.locator(CARD);
        await card.click();
        await expectAtRest(page, intent, "after opening the card");
        await card.click();
        await expectAtRest(page, intent, "after closing the card");
      });
    });

    test("B5 one wheel notch up from the tail during the stream: held", async ({
      page,
    }) => {
      await open(page);
      await withTimeline(page, async () => {
        await page.evaluate(() => window.__chatScrollProbe.startStream(40));
        await nextFrames(page, 20);
        await wheel(page, [-100]);
        await nextFrames(page, 2);
        const intent = intentOf(await readView(page));
        expect(intent.kind, "the notch left the tail").toBe("at");
        await nextFrames(page, 30);
        await stopStream(page);
        await expectAtRest(page, intent, "after the stream");
      });
    });

    for (const [name, size] of [
      ["shorter", { width: 900, height: 500 }],
      ["narrower", { width: 600, height: 700 }],
    ] as const) {
      test(`B6 width change, resize (${name}) while following: following`, async ({
        page,
      }) => {
        await open(page);
        await withTimeline(page, async () => {
          await page.setViewportSize(size);
          await expectAtRest(page, TAIL, "after the resize");
          await page.setViewportSize({ width: 900, height: 700 });
          await expectAtRest(page, TAIL, "after resizing back");
        });
      });

      test(`B6 width change, resize (${name}) while detached: the element at the top edge is held`, async ({
        page,
      }) => {
        await open(page);
        await withTimeline(page, async () => {
          const intent = await detach(page, -1500);
          await expectAtRest(page, intent, "detached");
          const edge = await markEdgeElement(page);
          await page.setViewportSize(size);
          const view = await settle(page, 12);
          const after = await edgeElementTop(page, edge);
          expect(view.mode, "still detached").toBe("free-scrolling");
          expect(view.pill, "pill shown while detached").toBe(true);
          expect(
            after,
            `the ${edge.tag} "${edge.text.slice(0, 24)}" at the edge was re-found`,
          ).not.toBeNull();
          expect(
            Math.abs((after ?? 0) - edge.top),
            `the ${edge.tag} at the edge moved ${edge.top.toFixed(1)} -> ${String(after)}`,
          ).toBeLessThanOrEqual(1);
        });
      });
    }
  });
}
