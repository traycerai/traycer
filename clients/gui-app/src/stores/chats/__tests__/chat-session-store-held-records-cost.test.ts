import { describe, expect, it, vi } from "vitest";
import type * as RangeRecordCache from "@/stores/chats/range-record-cache";
import type { RecordLedger } from "@/stores/chats/transcript-window";
import {
  CHAT_ID,
  EPIC_ID,
  HELD_LINE,
  OVER_ONE_FRAME,
  SAVED_ROW,
  createViewportHarnessOn,
  deliverHeld,
  hostTranscriptWithEvents,
  oldTurnOf,
  openAtSavedRow,
  seatedOldTurn,
} from "./held-records-host-fixture";

/**
 * `visits`: every record the cache looks up in the window, what a walk of it
 * costs. `passes`: every settle or re-charge, each of which reads the live
 * declarations once.
 */
const work = vi.hoisted(() => ({ visits: 0, passes: 0 }));

vi.mock("@/stores/chats/range-record-cache", async (importOriginal) => {
  const actual = await importOriginal<typeof RangeRecordCache>();
  const { countingLedger } = await import("./counting-ledger");
  const counted = (window: RecordLedger): RecordLedger =>
    countingLedger(window, () => {
      work.visits += 1;
    });
  return {
    ...actual,
    createRangeRecordCache: (
      ...[maxBytes, declarations]: Parameters<
        typeof actual.createRangeRecordCache
      >
    ) => {
      const cache = actual.createRangeRecordCache(maxBytes, () => {
        work.passes += 1;
        return declarations();
      });
      return {
        ...cache,
        settle: (window: RecordLedger) => cache.settle(counted(window)),
        recharge: (
          ids: ReadonlySet<string>,
          before: RecordLedger,
          after: RecordLedger,
        ) => cache.recharge(ids, counted(before), counted(after)),
        remember: (
          ...[range, line, window]: Parameters<typeof cache.remember>
        ) => cache.remember(range, line, counted(window)),
        rememberAccepted: (
          ...[range, line, window]: Parameters<typeof cache.rememberAccepted>
        ) => cache.rememberAccepted(range, line, counted(window)),
      };
    },
  };
});

const HELD_EVENTS = 3000;
const TOKENS = 50;

describe("chat session store: what a streamed token costs the record cache", () => {
  it("settles once for an answer, then looks up only the streaming record for each token while the cache holds thousands", () => {
    const host = hostTranscriptWithEvents("none", OVER_ONE_FRAME, HELD_EVENTS);
    const harness = createViewportHarnessOn(HELD_LINE);
    try {
      const read = openAtSavedRow(harness, host);
      Object.assign(work, { visits: 0, passes: 0 });
      deliverHeld(harness, host, read);
      expect(seatedOldTurn(harness, SAVED_ROW)).toEqual(oldTurnOf(host));
      expect(work.visits).toBeGreaterThan(HELD_EVENTS);
      expect(work.passes).toBe(1);

      Object.assign(work, { visits: 0, passes: 0 });
      for (let token = 0; token < TOKENS; token += 1)
        harness.callbacks().onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "text.delta",
            blockId: "live",
            timestamp: 60 + token,
            delta: "x",
          },
        });

      const streamed = harness.handle.store
        .getState()
        .transcriptWindow.records.messages.get("new-turn")?.record;
      expect(
        streamed?.role === "assistant" ? streamed.blocks : [],
      ).toContainEqual(
        expect.objectContaining({
          blockId: "live",
          text: `streaming${"x".repeat(TOKENS)}`,
        }),
      );
      expect(work.visits).toBeLessThanOrEqual(2 * TOKENS);
      expect(work.passes).toBeLessThanOrEqual(TOKENS);
    } finally {
      harness.handle.dispose();
    }
  });
});
