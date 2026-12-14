import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `editor-lease.ts` caches its window token in a module-level variable, set
 * once on first use. A fresh module graph per test is what makes "this window"
 * vs "another window" a controllable, deterministic distinction instead of a
 * leak between cases.
 */
async function freshLease(): Promise<{
  lease: typeof import("@/lib/layout/editor-lease");
  store: typeof import("@/stores/layout/layout-editor-store").useLayoutEditorStore;
}> {
  vi.resetModules();
  const lease = await import("@/lib/layout/editor-lease");
  const { useLayoutEditorStore: store } =
    await import("@/stores/layout/layout-editor-store");
  return { lease, store };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("layout editor lease: acquire", () => {
  it("acquires a free lease and locks nobody out locally", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");

    const acquired = lease.acquireLayoutEditorLease();

    expect(acquired).toBe(true);
    expect(store.getState().lockedBy).toBe("none");
    expect(lease.readLayoutEditorLease()).toEqual({
      token: "me",
      expiresAt: 6000,
    });
  });

  it("fails to acquire while another window's lease is still live", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    localStorage.setItem(
      lease.LAYOUT_EDITOR_LEASE_KEY,
      JSON.stringify({ token: "other-window", expiresAt: 10_000 }),
    );

    const acquired = lease.acquireLayoutEditorLease();

    expect(acquired).toBe(false);
    expect(store.getState().lockedBy).toBe("other-window");
    // The other window's lease is untouched.
    expect(lease.readLayoutEditorLease()).toEqual({
      token: "other-window",
      expiresAt: 10_000,
    });
  });

  it("re-acquiring its own still-live lease succeeds (idempotent)", async () => {
    const { lease } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    lease.acquireLayoutEditorLease();

    expect(lease.acquireLayoutEditorLease()).toBe(true);
  });
});

describe("layout editor lease: expiry", () => {
  it("takes over a lease whose expiresAt is in the past", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    localStorage.setItem(
      lease.LAYOUT_EDITOR_LEASE_KEY,
      JSON.stringify({ token: "crashed-window", expiresAt: -1 }),
    );

    const acquired = lease.acquireLayoutEditorLease();

    expect(acquired).toBe(true);
    expect(store.getState().lockedBy).toBe("none");
    expect(lease.readLayoutEditorLease()).toEqual({
      token: "me",
      expiresAt: 6000,
    });
  });

  it("the watcher reports free on its own poll once the other window's lease has passed", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    localStorage.setItem(
      lease.LAYOUT_EDITOR_LEASE_KEY,
      JSON.stringify({ token: "other-window", expiresAt: 5_000 }),
    );

    // Expiry emits no storage event, so only the 2s poll can notice it.
    const stop = lease.watchLayoutEditorLease(vi.fn());
    expect(store.getState().lockedBy).toBe("other-window");

    vi.advanceTimersByTime(4_000);
    expect(store.getState().lockedBy).toBe("other-window");

    vi.advanceTimersByTime(2_000);
    expect(store.getState().lockedBy).toBe("none");

    // The poll is gone: a later lease with no storage event goes unseen.
    localStorage.setItem(
      lease.LAYOUT_EDITOR_LEASE_KEY,
      JSON.stringify({ token: "other-window", expiresAt: 100_000 }),
    );
    vi.advanceTimersByTime(10_000);
    expect(store.getState().lockedBy).toBe("none");
    stop();
  });
  it("the watcher poll clears again after clock rollback briefly revives another window's expired lease", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    localStorage.setItem(
      lease.LAYOUT_EDITOR_LEASE_KEY,
      JSON.stringify({ token: "other-window", expiresAt: 5_000 }),
    );

    const stop = lease.watchLayoutEditorLease(vi.fn());
    expect(store.getState().lockedBy).toBe("other-window");

    vi.advanceTimersByTime(6_000);
    expect(store.getState().lockedBy).toBe("none");

    vi.setSystemTime(4_000);
    expect(lease.acquireLayoutEditorLease()).toBe(false);
    expect(store.getState().lockedBy).toBe("other-window");
    expect(lease.readLayoutEditorLease()).toEqual({
      token: "other-window",
      expiresAt: 5_000,
    });

    vi.setSystemTime(7_000);
    vi.advanceTimersByTime(2_000);
    expect(store.getState().lockedBy).toBe("none");
    expect(lease.acquireLayoutEditorLease()).toBe(true);
    stop();
  });

  it("ignores a malformed lease record instead of locking forever", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    localStorage.setItem(lease.LAYOUT_EDITOR_LEASE_KEY, "{not json");

    expect(lease.acquireLayoutEditorLease()).toBe(true);
    expect(store.getState().lockedBy).toBe("none");
  });
});

describe("layout editor lease: release", () => {
  it("release clears its own lease and unlocks locally", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    lease.acquireLayoutEditorLease();

    lease.releaseLayoutEditorLease();

    expect(lease.readLayoutEditorLease()).toBeNull();
    expect(store.getState().lockedBy).toBe("none");
  });

  it("release is a no-op on a lease another window currently holds", async () => {
    const { lease } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    localStorage.setItem(
      lease.LAYOUT_EDITOR_LEASE_KEY,
      JSON.stringify({ token: "other-window", expiresAt: 10_000 }),
    );

    lease.releaseLayoutEditorLease();

    expect(lease.readLayoutEditorLease()).toEqual({
      token: "other-window",
      expiresAt: 10_000,
    });
  });
});

// The watcher is mounted for the window's whole life. Its poll exists to see
// another window's lease lapse by expiry, which emits no storage event, so it
// runs only while such a lease is held. A lease written into localStorage
// without a `storage` event stands for what only a poll could notice.
describe("layout editor lease: the watcher's poll", () => {
  function writeOtherWindowLease(
    lease: typeof import("@/lib/layout/editor-lease"),
    expiresAt: number,
  ): void {
    localStorage.setItem(
      lease.LAYOUT_EDITOR_LEASE_KEY,
      JSON.stringify({ token: "other-window", expiresAt }),
    );
  }

  function deliverStorageEvent(
    lease: typeof import("@/lib/layout/editor-lease"),
  ): void {
    window.dispatchEvent(
      new StorageEvent("storage", { key: lease.LAYOUT_EDITOR_LEASE_KEY }),
    );
  }

  it("polls for nothing while no lease exists anywhere", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    const onLost = vi.fn();
    const stop = lease.watchLayoutEditorLease(onLost);

    vi.advanceTimersByTime(10_000);
    // Another window's lease with no storage event: only a poll would see it.
    writeOtherWindowLease(lease, 100_000);
    vi.advanceTimersByTime(10_000);

    expect(store.getState().lockedBy).toBe("none");
    expect(onLost).not.toHaveBeenCalled();
    stop();
  });

  it("starts polling for a lease another window writes, and notices its expiry without another event", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    const stop = lease.watchLayoutEditorLease(vi.fn());
    expect(store.getState().lockedBy).toBe("none");

    writeOtherWindowLease(lease, 5_000);
    deliverStorageEvent(lease);
    expect(store.getState().lockedBy).toBe("other-window");

    vi.advanceTimersByTime(7_000);
    expect(store.getState().lockedBy).toBe("none");
    stop();
  });

  it("arms no watcher poll for a lease this window holds, and its heartbeat keeps renewing it", async () => {
    const { lease } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    const stop = lease.watchLayoutEditorLease(vi.fn());
    expect(lease.acquireLayoutEditorLease()).toBe(true);
    lease.startLayoutEditorHeartbeat(vi.fn());

    vi.advanceTimersByTime(20_000);

    // Only the heartbeat is running, and it has kept the lease alive.
    expect(vi.getTimerCount()).toBe(1);
    expect(lease.readLayoutEditorLease()).toEqual({
      token: "me",
      expiresAt: 26_000,
    });
    stop();
    lease.releaseLayoutEditorLease();
  });

  it("reports the lease lost when another window's arrives by storage event with a session open", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    store.getState().beginSession({
      entry: "pointer",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });
    const onLost = vi.fn();
    const stop = lease.watchLayoutEditorLease(onLost);
    expect(onLost).not.toHaveBeenCalled();

    writeOtherWindowLease(lease, 100_000);
    deliverStorageEvent(lease);

    expect(onLost).toHaveBeenCalledOnce();
    stop();
    store.getState().endSession();
  });

  it("clears an armed poll on dispose", async () => {
    const { lease, store } = await freshLease();
    lease.initializeLayoutEditorWindow("me");
    writeOtherWindowLease(lease, 5_000);
    const stop = lease.watchLayoutEditorLease(vi.fn());
    expect(store.getState().lockedBy).toBe("other-window");

    stop();
    vi.advanceTimersByTime(10_000);

    // A poll left running would have freed the expired lease.
    expect(store.getState().lockedBy).toBe("other-window");
    expect(vi.getTimerCount()).toBe(0);
  });
});
