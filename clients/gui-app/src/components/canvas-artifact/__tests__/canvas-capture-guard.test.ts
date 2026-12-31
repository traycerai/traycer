// The window's photograph of a region of a canvas under a guard: the photograph
// is taken as it is with none, and the guard only says whether it is kept.
import { describe, expect, it, vi } from "vitest";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import {
  captureCanvasRegionWithoutChrome,
  type PhotographGuard,
  type WindowCaptureBridge,
} from "../canvas-annotation-attach";

const RECT = { x: 1, y: 2, width: 30, height: 40 };
const BYTES = new Uint8Array([1]).buffer;

const captureUnder = (
  captureRegion: WindowCaptureBridge["captureRegion"],
  guard: PhotographGuard | null,
): Promise<ArrayBuffer | null> =>
  captureCanvasRegionWithoutChrome({ captureRegion }, () => RECT, guard);

describe("the photograph of a canvas region under a guard", () => {
  it("is asked for before the guard is, with nothing between them, and waits for no answer", async () => {
    const order: string[] = [];
    const captureRegion = vi.fn(() => {
      order.push("photograph");
      queueMicrotask(() => order.push("a turn later"));
      return Promise.resolve(BYTES);
    });

    const answer = createDeferred<boolean>();
    const taken = captureUnder(captureRegion, {
      allows: () => {
        order.push("guard");
        return answer.promise;
      },
      stillAllows: () => true,
    });

    try {
      await vi.waitFor(() => expect(order).toHaveLength(3));
      expect(order).toEqual(["photograph", "guard", "a turn later"]);
    } finally {
      // Until it ends, a capture hides the selection for all that runs after.
      answer.resolve(true);
      await taken;
    }
  });

  it.each<readonly [string, boolean, boolean, ArrayBuffer | null]>([
    ["is kept where the guard allows it", true, true, BYTES],
    ["is dropped where the guard says no", false, true, null],
    ["is dropped where what it was allowed of has gone", true, false, null],
  ])(
    "%s, with the answer in after the photograph",
    async (_, isAllowed, isStillAllowed, kept) => {
      const answer = createDeferred<boolean>();
      const captureRegion = vi.fn(() => Promise.resolve(BYTES));
      let stillShows = true;
      const taken = captureUnder(captureRegion, {
        allows: () => answer.promise,
        stillAllows: () => stillShows,
      });
      await vi.waitFor(() => expect(captureRegion).toHaveBeenCalledOnce());
      await captureRegion.mock.results[0]?.value;

      stillShows = isStillAllowed;
      answer.resolve(isAllowed);

      await expect(taken).resolves.toBe(kept);
    },
  );

  it.each<readonly [string, WindowCaptureBridge["captureRegion"], string]>([
    [
      "comes back with nothing",
      () => Promise.resolve(null),
      "The selected region could not be captured. Try again.",
    ],
    ["fails", () => Promise.reject(new Error("no window")), "no window"],
  ])(
    "fails the same with a guard as with none when it %s",
    async (_, captureRegion, message) => {
      const refusing: PhotographGuard = {
        allows: () => Promise.resolve(false),
        stillAllows: () => false,
      };

      await expect(captureUnder(captureRegion, null)).rejects.toThrow(message);
      await expect(captureUnder(captureRegion, refusing)).rejects.toThrow(
        message,
      );
    },
  );
});
