import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import { cloudDraftChanges } from "@/lib/drafts/cloud-draft-changes";
import { onCloudDraftListingMoments } from "@/lib/drafts/cloud-draft-listing-moments";

describe("cloud draft listing moments with the changes stream", () => {
  let visibility: DocumentVisibilityState;
  let client: FakeStreamClient;
  let list: Mock<() => void>;
  let stop: () => void;

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibility,
    );
    client = new FakeStreamClient(true);
    list = vi.fn<() => void>();
    cloudDraftChanges.setStreamClient(client, "viewer-1");
    stop = onCloudDraftListingMoments(list);
  });

  afterEach(() => {
    stop();
    cloudDraftChanges.setStreamClient(null, null);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function frame(seq: number): void {
    client.sessions[0]?.emit(
      {
        kind: "changed",
        hasBinaryPayload: false,
        scopeId: "scope-a",
        seq,
      },
      null,
    );
  }

  it("lets the 30 s pass without a listing while the stream tells, and lists again once it is lost", async () => {
    frame(1);
    list.mockClear();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(list).not.toHaveBeenCalled();

    client.sessions[0]?.emitStatus("reconnecting");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("lists a change at once in a visible window, and once when shown in a hidden one", async () => {
    frame(1);
    list.mockClear();
    frame(2);
    expect(list).toHaveBeenCalledTimes(1);

    list.mockClear();
    visibility = "hidden";
    frame(3);
    frame(4);
    expect(list).not.toHaveBeenCalled();

    visibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("opens a closed stream again on focus, and lets it go on stop", () => {
    client.sessions[0]?.emitStatus("closed");
    window.dispatchEvent(new Event("focus"));
    expect(client.sessions).toHaveLength(2);

    stop();
    expect(client.sessions[1]?.closed).toBe(true);
  });

  it("does not list if stopped synchronously after visibilitychange before the microtask flushes", async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(list).not.toHaveBeenCalled();
  });
});

describe("when the cloud's drafts are listed again", () => {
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
