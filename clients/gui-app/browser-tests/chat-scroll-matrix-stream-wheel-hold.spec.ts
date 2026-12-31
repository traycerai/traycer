import { expect, test, type Page } from "@playwright/test";
import { expectAtRest } from "./support/chat-scroll-oracle";
import {
  type ReaderView,
  SCROLL,
  detach,
  open,
  setCurrentLine,
  stopStream,
  withTimeline,
} from "./support/chat-scroll-matrix-stream";
import { nextFrames, wheelsDelivered } from "./support/fixtures";

for (const line of ["legacy", "windowed"] as const) {
  test.describe(line, () => {
    test.beforeEach(() => {
      setCurrentLine(line);
    });

    test("B8 detached in the middle while a paragraph stream makes the last reply huge: the reading row is held", async ({
      page,
    }) => {
      await open(page);
      await withTimeline(page, async () => {
        const intent = await detach(page, -1500);
        await expectAtRest(page, intent, "detached");
        await page.evaluate(() =>
          window.__chatScrollProbe.startParagraphStream(50),
        );
        await nextFrames(page, 180);
        await stopStream(page);
        await expectAtRest(
          page,
          intent,
          "after the reply grew by thousands of pixels",
        );
      });
    });

    // ---- wheel superseding a pending end correction while streaming ----

    interface Sample extends ReaderView {
      readonly t: number;
    }

    /**
     * Installs `__readerView`. With `pin` it first pins the element under the
     * viewport's top edge - the one `readingRow` reports - and every view
     * reports where that same element is now. The element, not the row id: a
     * long turn is drawn as several list items under one id, and a lookup by
     * id answers with whichever part comes first in the DOM.
     */
    async function installReaderView(page: Page): Promise<void> {
      await page.evaluate((scroll) => {
        window.__readerView = (pin) => {
          const probe = window.__chatScrollProbe;
          const row = probe.readingRow();
          const node = document.querySelector<HTMLElement>(scroll);
          const topOf = (element: HTMLElement): number | null =>
            node === null
              ? null
              : element.getBoundingClientRect().top -
                node.getBoundingClientRect().top;
          const pinTop = (id: string, offset: number): void => {
            if (node === null) return;
            const element = Array.from(
              node.querySelectorAll<HTMLElement>(
                '[data-message-id], [data-testid="chat-transcript-placeholder-row"]',
              ),
            ).find(
              (candidate) =>
                (candidate.dataset.messageId ?? id) === id &&
                Math.abs((topOf(candidate) ?? Number.NaN) - offset) < 0.5,
            );
            if (element !== undefined)
              window.__wheelReference = { element, id };
          };
          if (pin) {
            window.__wheelReference = undefined;
            if (row !== null && row.messageId !== null)
              pinTop(row.messageId, row.offset);
          }
          const reference = window.__wheelReference;
          const drawn =
            reference?.element.isConnected === true &&
            (reference.element.dataset.messageId ?? reference.id) ===
              reference.id;
          return {
            scrollTop: probe.geometry()?.scrollTop ?? Number.NaN,
            row: row?.messageId ?? null,
            offset: row?.offset ?? null,
            mode: probe.mode(),
            refTop: drawn ? topOf(reference.element) : null,
          };
        };
      }, SCROLL);
    }

    /**
     * Takes the reader's pre-wheel view, pinning its reference, as the next
     * wheel event lands - not when the test sends it. On a loaded runner the
     * wheel lands a few frames after it is sent, and in those frames a reader
     * still following the end is legitimately moved to the new end: the view
     * the wheel scrolls away from is the one it lands on. A passive listener
     * runs before the wheel's scroll is applied and does not delay it.
     */
    async function armWheelPin(page: Page): Promise<void> {
      await page.evaluate(() => {
        window.__wheelReference = undefined;
        window.__preWheel = undefined;
        window.addEventListener(
          "wheel",
          () => {
            window.__preWheel = window.__readerView?.(true);
          },
          { capture: true, passive: true, once: true },
        );
      });
    }

    async function sample(page: Page, startedAt: number): Promise<Sample> {
      const taken = await page.evaluate(() => {
        const view = window.__readerView?.(false);
        if (view === undefined) throw new Error("no reader view installed");
        return view;
      });
      return { t: (Date.now() - startedAt) / 1000, ...taken };
    }

    function describeTimeline(
      samples: readonly Sample[],
      preWheel: ReaderView,
      reader: Sample,
    ): string {
      const lines: string[] = [
        `pre-wheel: scrollTop=${preWheel.scrollTop} row=${preWheel.row} offset=${preWheel.offset} mode=${preWheel.mode}`,
        `reader: scrollTop=${reader.scrollTop} row=${reader.row} offset=${reader.offset} mode=${reader.mode} pre-wheel top element at ${reader.refTop}`,
      ];
      let previous = reader;
      for (const s of samples) {
        const moved = Math.abs(s.scrollTop - previous.scrollTop) > 2;
        const flagged =
          moved ||
          s.mode !== previous.mode ||
          s.row !== previous.row ||
          Math.abs((s.offset ?? 0) - (previous.offset ?? 0)) > 2 ||
          s.refTop !== previous.refTop;
        if (flagged) {
          lines.push(
            `t=${s.t.toFixed(2)}s scrollTop ${previous.scrollTop} → ${s.scrollTop}, row ${s.row} offset ${s.offset}, mode ${s.mode}, pre-wheel top element at ${s.refTop}`,
          );
        }
        previous = s;
      }
      return lines.join("\n");
    }

    interface Scenario {
      readonly streamMs: number;
      readonly ticks: number;
      readonly gapFrames: number;
      readonly delta: number;
      /** Wheel burst starts this long after `appendTurn()`; null: no new turn. */
      readonly afterAppendMs: number | null;
    }

    async function readerKeepsPosition(
      page: Page,
      { streamMs, ticks, gapFrames, delta, afterAppendMs }: Scenario,
    ): Promise<void> {
      await open(page);
      await installReaderView(page);

      await page.evaluate(
        (ms) => window.__chatScrollProbe.startStream(ms),
        streamMs,
      );
      await nextFrames(page, 15);

      const box = await page
        .locator('[data-testid="chat-messages-scroll"]')
        .boundingBox();
      if (box === null) throw new Error("no scroll node");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

      if (afterAppendMs !== null) {
        await page.evaluate(() => window.__chatScrollProbe.appendTurn());
        if (afterAppendMs > 0) await page.waitForTimeout(afterAppendMs);
      }
      await armWheelPin(page);
      // The reader's view is sampled below as the one the burst left them at,
      // so every wheel must have landed first.
      await wheelsDelivered(
        page,
        Array.from({ length: ticks }, () => ({ deltaX: 0, deltaY: -delta })),
        gapFrames,
      );
      if (gapFrames > 0) await nextFrames(page, gapFrames);
      await nextFrames(page, 2);
      const startedAt = Date.now();
      const reader = await sample(page, startedAt);
      const preWheel = await page.evaluate(() => window.__preWheel ?? null);
      if (
        preWheel === null ||
        preWheel.refTop === null ||
        reader.row === null ||
        reader.offset === null ||
        Number.isNaN(reader.scrollTop)
      )
        throw new Error(
          `no reading row or geometry to hold the reader to: ${JSON.stringify({ preWheel, reader })}`,
        );

      const samples: Sample[] = [];
      while (Date.now() - startedAt < 2000) {
        samples.push(await sample(page, startedAt));
        await nextFrames(page, 3);
      }
      await page.evaluate(() => window.__chatScrollProbe.stopStream());

      const timeline = describeTimeline(samples, preWheel, reader);
      // Measured against rows, not raw scrollTop: rows above the reader are
      // placeholders whose estimates the list may revise at any moment, and a
      // revision the list anchors correctly moves scrollTop by the revision
      // while the reader sees the same rows. The wheel is honoured when what
      // the reader saw as it landed has moved down the viewport by what the
      // wheel asked for: at least half a tick (a chase undoing the wheel leaves
      // it where it was), and at most the whole burst and half a tick more (an
      // unanchored revision throws the reader far up the transcript, away from
      // it). The reader then stays on the row and offset the wheel left them
      // at.
      const preWheelTop = preWheel.refTop;
      const violations = samples.filter(
        (s) =>
          Number.isNaN(s.scrollTop) ||
          s.refTop === null ||
          s.refTop - preWheelTop < delta / 2 ||
          s.refTop - preWheelTop > ticks * delta + delta / 2 ||
          s.row !== reader.row ||
          Math.abs((s.offset ?? 0) - (reader.offset ?? 0)) > 2,
      );
      expect(
        violations,
        `the reader's position moved after the wheel:\n${timeline}`,
      ).toEqual([]);
      expect(
        samples.filter((s) => s.mode !== "free-scrolling"),
        `follow was not released:\n${timeline}`,
      ).toEqual([]);
    }

    const CADENCES = [
      { ticks: 4, gapFrames: 2, delta: 120 },
      { ticks: 3, gapFrames: 1, delta: 300 },
    ];

    for (const streamMs of [16, 100]) {
      for (const cadence of CADENCES) {
        test(`a wheel scroll up while a reply streams every ${String(streamMs)}ms keeps the reading position (${String(cadence.ticks)} x ${String(cadence.delta)}px, ${String(cadence.gapFrames)} frames apart)`, async ({
          page,
        }) => {
          await readerKeepsPosition(page, {
            streamMs,
            ...cadence,
            afterAppendMs: null,
          });
        });
      }
    }

    for (const streamMs of [16, 40]) {
      for (const afterAppendMs of [0, 300]) {
        test(`a wheel scroll up ${String(afterAppendMs)}ms after a new turn lands, streaming every ${String(streamMs)}ms, keeps the reading position`, async ({
          page,
        }) => {
          await readerKeepsPosition(page, {
            streamMs,
            ticks: 4,
            gapFrames: 2,
            delta: 120,
            afterAppendMs,
          });
        });
      }
    }
  });
}
