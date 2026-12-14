import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FrameReuse } from "@traycer/protocol/host/frame-provenance";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";
import {
  clearAllBrowserPeekFrames,
  dropLastView,
  lastViewClock,
  retainLastView,
  useLastView,
} from "../peek-frame-cache";

let urlCounter = 0;
const createObjectURL = vi.fn(
  (_blob: Blob) => `blob:last-view/${++urlCounter}`,
);
const revokeObjectURL = vi.fn((_url: string) => undefined);
const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");

const proof = (overrides: Partial<FrameReuse>): FrameReuse => ({
  allowed: true,
  sessionId: "session-1",
  instanceKey: "instance-1",
  captureEpoch: "capture-1",
  sequence: 1,
  navigationGeneration: 2,
  permissionGeneration: "permission-3",
  ageMs: 10,
  remainingMs: 1_000,
  ...overrides,
});

function retain(key: string, reuse: FrameReuse): void {
  retainLastView(
    key,
    lastViewClock(),
    { reuse, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
    { width: 2, height: 2 },
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  urlCounter = 0;
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  __setBrowserDocumentHiddenForTests(false);
});

afterEach(() => {
  clearAllBrowserPeekFrames();
  __setBrowserDocumentHiddenForTests(false);
  vi.useRealTimers();
  if (originalCreate === undefined)
    Reflect.deleteProperty(URL, "createObjectURL");
  else Object.defineProperty(URL, "createObjectURL", originalCreate);
  if (originalRevoke === undefined)
    Reflect.deleteProperty(URL, "revokeObjectURL");
  else Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
  vi.clearAllMocks();
});

describe("bound browser last-view cache", () => {
  it("makes an exact permitted frame available, then revokes and removes it on invalidation", () => {
    const key = "host-1/session-1/tab-1/instance-1";
    const reuse = proof({});
    retain(key, reuse);
    const view = renderHook(
      ({ currentReuse, start }) => useLastView(key, currentReuse, start),
      { initialProps: { currentReuse: reuse, start: lastViewClock() } },
    );

    expect(view.result.current?.src).toBe("blob:last-view/1");
    expect(view.result.current?.bytes).toBe(20);

    const nextReuse = proof({ sequence: 2 });
    act(() => retain(key, nextReuse));
    view.rerender({ currentReuse: nextReuse, start: lastViewClock() });
    expect(view.result.current?.src).toBe("blob:last-view/2");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:last-view/1");

    act(() => dropLastView(key));
    expect(view.result.current).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:last-view/2");
  });

  it("rejects another page or generation and evicts the oldest visible still", () => {
    const firstKey = "host-1/session-1/tab-1/instance-1";
    const firstProof = proof({});
    retain(firstKey, firstProof);

    const mismatch = renderHook(() =>
      useLastView(
        firstKey,
        proof({ navigationGeneration: 3 }),
        lastViewClock(),
      ),
    );
    expect(mismatch.result.current).toBeNull();

    const keys = [firstKey];
    for (let index = 2; index <= 21; index += 1) {
      const key = `host-1/session-1/tab-${index}/instance-${index}`;
      keys.push(key);
      retain(
        key,
        proof({
          instanceKey: `instance-${index}`,
          sequence: index,
        }),
      );
    }
    const evicted = renderHook(() =>
      useLastView(firstKey, firstProof, lastViewClock()),
    );
    expect(evicted.result.current).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:last-view/1");
    for (const key of keys) dropLastView(key);
  });

  it("expires the image at the smaller of the grant lifetime and last-view lifetime", async () => {
    const key = "host-1/session-1/tab-1/instance-1";
    const reuse = proof({ remainingMs: 30 });
    const start = lastViewClock();
    retainLastView(
      key,
      start,
      { reuse, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
      { width: 2, height: 2 },
    );
    const view = renderHook(() => useLastView(key, reuse, start));
    expect(view.result.current?.src).toBe("blob:last-view/1");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30);
    });
    expect(view.result.current).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:last-view/1");
  });
});
