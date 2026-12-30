import { test } from "@playwright/test";
import {
  expectAtRest,
  expectPositionKept,
  intentOf,
  settle,
} from "./support/chat-scroll-oracle";
import {
  LINES,
  REOPENS,
  type Reopen,
  detach,
  open,
  reopen,
  startStream,
  stopStream,
  wheel,
  withTimeline,
} from "./support/chat-scroll-matrix-position";
import { nextFrames } from "./support/fixtures";

for (const line of LINES) {
  const tag = (id: string, how: Reopen): string => `${line} ${id}[${how}]`;

  // E6: a stream starts while the restore converges; the reader stays put.
  for (const how of REOPENS) {
    for (const streamDelayMs of [0, 100]) {
      test(`${tag("E6", how)}: detached, reopen, stream starts after ${String(streamDelayMs)}ms -> kept`, async ({
        page,
      }) => {
        await open(page, line);
        await withTimeline(page, async () => {
          const before = await detach(page);
          await reopen(page, how);
          if (streamDelayMs > 0) await page.waitForTimeout(streamDelayMs);
          await startStream(page, 50);
          await nextFrames(page, 40);
          await stopStream(page);
          await expectPositionKept(page, before, "after stream");
        });
      });
    }
  }

  // E7: the reader wheels right after the mount; their new position wins.
  for (const how of REOPENS) {
    for (const wheelDelayMs of [0, 100]) {
      test(`${tag("E7", how)}: detached, reopen, wheel after ${String(wheelDelayMs)}ms -> the new position wins`, async ({
        page,
      }) => {
        await open(page, line);
        await withTimeline(page, async () => {
          const before = await detach(page);
          await reopen(page, how);
          if (wheelDelayMs > 0) await page.waitForTimeout(wheelDelayMs);
          await wheel(page, [-400]);
          const after = await settle(page, 12);
          await expectAtRest(page, intentOf(after), "after wheel");
          // The wheel moved the reader 400px up from where the restore put
          // them; a restore that lands afterwards puts them back at `before`
          // (or at the tail). Distance from the end, not scrollTop: the restore
          // replaces estimated row heights with measured ones.
          const moved = after.fromEnd - before.fromEnd;
          if (Math.abs(moved - 400) > 150) {
            throw new Error(
              `the reader's wheel was overridden: fromEnd ${before.fromEnd.toFixed(0)} -> ${after.fromEnd.toFixed(0)} ` +
                `(moved ${moved.toFixed(0)}, wanted ~400 up); reading ${JSON.stringify(before.reading)} -> ${JSON.stringify(after.reading)}`,
            );
          }
        });
      });
    }
  }

  // E8: one wheel notch above the tail must not snap to it.
  for (const how of REOPENS) {
    test(`${tag("E8", how)}: one notch above the tail, reopen -> kept, not snapped to the tail`, async ({
      page,
    }) => {
      await open(page, line);
      await withTimeline(page, async () => {
        await wheel(page, [-100]);
        const before = await settle(page, 12);
        if (before.mode !== "free-scrolling" || before.fromEnd <= 1) {
          throw new Error(
            `could not detach one notch: mode=${String(before.mode)} fromEnd=${String(before.fromEnd)}`,
          );
        }
        await expectAtRest(page, intentOf(before), "one notch up");
        await reopen(page, how);
        await expectPositionKept(page, before, "after reopen");
      });
    });
  }
}
