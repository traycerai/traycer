import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onCloudDraftListingMoments } from "@/lib/drafts/cloud-draft-listing-moments";

let visibility: DocumentVisibilityState;
let listings: number;
let stop: () => void;

/** Lets the listing queued by a shown window be made. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** The window is restored or raised: it becomes visible and takes focus. */
async function show(): Promise<void> {
  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  listings = 0;
  stop = onCloudDraftListingMoments(() => {
    listings += 1;
  });
});

afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("when the cloud's drafts are listed again", () => {
  it("lists every 30 s while the window is visible, and not while it is hidden", async () => {
    await vi.advanceTimersByTimeAsync(29_999);
    expect(listings).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(listings).toBe(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(listings).toBe(2);

    visibility = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(90_000);
    expect(listings).toBe(2);
  });

  it("lists once when the window is shown, and when it is focused", async () => {
    await show();
    expect(listings).toBe(1);

    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(listings).toBe(2);

    // A window uncovered by another takes no focus.
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(listings).toBe(3);
  });

  it("lists nothing once stopped", async () => {
    stop();
    await show();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(listings).toBe(0);
  });
});
