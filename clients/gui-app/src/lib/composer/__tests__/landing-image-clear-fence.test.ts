/**
 * A desktop window's draft image writes and reads across "Clear local app
 * state": the real preferences under the real `DesktopStateService`, and the
 * real main image store fenced by its ledger. A write carries the clear
 * revision its operation began under, and a reply answered under another
 * returns and publishes nothing.
 */
import { readdir } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installFreshIndexedDb,
  rawPut,
} from "@/lib/composer/__tests__/fake-idb";
import {
  installRealDraftImages,
  realDraftImagesMain,
  type RealDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";
import {
  DesktopStateTestMain,
  type DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";

type ImageStore = typeof import("@/lib/composer/landing-image-store");

let main: DesktopStateTestMain;
let images: RealDraftImagesMain;

function imageBytes(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(text));
}

/** A window: its preferences opened over `bridge`, then its image store. */
async function openWindow(bridge: DesktopStateTestBridge): Promise<ImageStore> {
  vi.resetModules();
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(bridge);
  const store = await import("@/lib/composer/landing-image-store");
  await store.awaitLandingImageSizes();
  return store;
}

async function sha256Of(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** A connection that never lets go, so a deletion of `name` stays blocked. */
function holdConnection(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () =>
      reject(open.error ?? new Error("the IndexedDB open failed"));
  });
}

/** Lets every queued promise turn and file operation run. */
async function quiet(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

beforeEach(async () => {
  installFreshIndexedDb();
  main = await DesktopStateTestMain.create();
  images = await realDraftImagesMain(main.directory, main.service);
  installRealDraftImages(images, "window-0");
});

afterEach(async () => {
  // Main's folder is removed only once the deletion a clear owes, and every
  // write queued before it, has finished.
  await images.store.clearCompleted();
  await images.store.list();
  images.store.dispose();
  await main.close();
});

describe("draft image writes across a Clear", () => {
  it("publishes nothing from a put main stored before the clear and answered after it", async () => {
    const store = await openWindow(main.bridge);
    const bytes = imageBytes("answered after the clear");
    let answer = (): void => undefined;
    images.heldPut = new Promise((resolve) => {
      answer = resolve;
    });

    const writing = store.startImageWrite().put(bytes);
    await vi.waitUntil(() => images.answered.puts === 1);
    await main.service.clear({ requestId: "clear-1" });
    answer();

    await expect(writing).rejects.toBeInstanceOf(
      store.LandingImageWriteSuperseded,
    );
    const hash = await store.sha256Hex(bytes);
    expect(store.hasLandingImageBytes(hash)).toBe(false);
    expect(store.sessionImageBytes(hash)).toBeNull();
    await images.store.clearCompleted();
    expect(await readdir(images.directory)).toEqual(["cleared.json"]);
  });

  it("refuses a job paused before its put, and stores one begun after the clear", async () => {
    const store = await openWindow(main.bridge);
    const paused = store.startImageWrite();

    await main.service.clear({ requestId: "clear-1" });

    await expect(
      paused.put(imageBytes("prepared across the clear")),
    ).rejects.toBeInstanceOf(store.LandingImageWriteSuperseded);
    const after = imageBytes("pasted after the clear");
    const hash = await store.startImageWrite().put(after);
    expect(store.hasLandingImageBytes(hash)).toBe(true);
    expect((await readdir(images.directory)).sort()).toEqual(
      ["cleared.json", hash].sort(),
    );
  });

  it("returns and publishes nothing from a read main answered before the clear", async () => {
    const store = await openWindow(main.bridge);
    const bytes = imageBytes("read across the clear");
    const hash = await store.startImageWrite().put(bytes);
    // Only main has it now, as for a draft restored at start.
    store.releaseSession(hash);
    let answer = (): void => undefined;
    images.heldGet = new Promise((resolve) => {
      answer = resolve;
    });
    const gets = images.answered.gets;

    const reading = store.getImageBytes(hash);
    await vi.waitUntil(() => images.answered.gets === gets + 1);
    await main.service.clear({ requestId: "clear-1" });
    answer();

    expect(await reading).toBeUndefined();
    expect(store.hasLandingImageBytes(hash)).toBe(false);
  });

  it("drops the old read when the renewed admission applies the Clear ahead of its broadcast", async () => {
    const store = await openWindow(main.bridge);
    const preferences = await import("@/lib/persist/preference-storage");
    const before = imageBytes("read under the old admission");
    const beforeHash = await store.startImageWrite().put(before);
    store.releaseSession(beforeHash);

    const reply = Promise.withResolvers<void>();
    images.heldGet = reply.promise;
    main.bridge.holdCleared = true;
    try {
      const gets = images.answered.gets;
      const staleRead = store.getImageBytes(beforeHash);
      await vi.waitUntil(() => images.answered.gets === gets + 1);

      const { revision } = await main.service.clear({
        requestId: "sibling-clear",
      });
      expect(preferences.desktopWriteAdmission()?.clearRevision).toBe(revision);
      expect(preferences.appliedClearRevision()).toBe(revision);

      reply.resolve();
      expect(await staleRead).toBeUndefined();
      expect(store.hasLandingImageBytes(beforeHash)).toBe(false);

      const after = imageBytes("pasted in a sibling after the clear");
      const afterHash = await store.sha256Hex(after);
      await images.store.put(afterHash, after, revision);
      expect(await store.getImageBytes(afterHash)).toEqual(after);
    } finally {
      reply.resolve();
      main.bridge.releaseCleared();
    }
  });

  it("drops a read from the newer Clear while both notifications are held", async () => {
    const onAdmission = main.bridge.onAdmission.bind(main.bridge);
    const parkedAdmissions: Array<() => void> = [];
    const subscription = vi
      .spyOn(main.bridge, "onAdmission")
      .mockImplementation((handler) =>
        onAdmission((admission) =>
          parkedAdmissions.push(() => handler(admission)),
        ),
      );
    const store = await openWindow(main.bridge);
    subscription.mockRestore();
    main.bridge.holdCleared = true;
    const { revision } = await main.service.clear({
      requestId: "sibling-clear",
    });
    const after = imageBytes("pasted in a sibling after the clear");
    const afterHash = await store.sha256Hex(after);
    await images.store.put(afterHash, after, revision);

    expect(await store.getImageBytes(afterHash)).toBeUndefined();
    expect(store.hasLandingImageBytes(afterHash)).toBe(false);

    main.bridge.releaseCleared();
    for (const deliver of parkedAdmissions) deliver();
    expect(await store.getImageBytes(afterHash)).toEqual(after);
  });

  it("lets reads go at a clear and after it, though the import they wait on is held by another window's open partition", async () => {
    const before = imageBytes("kept by an earlier build");
    const beforeHash = await sha256Of(before);
    const partition = "traycer-gui-app:window-0:landing-images";
    await rawPut(partition, "bytes", beforeHash, before);
    const holder = await holdConnection(partition);
    // Window B's plan is decided now, before window A records the import.
    let answerB = (): void => undefined;
    images.holdNextLegacyImport = new Promise((resolve) => {
      answerB = resolve;
    });
    vi.resetModules();
    const bPreferences = await import("@/lib/persist/preference-storage");
    await bPreferences.openDesktopPreferences(main.openWindow("window-b"));
    const bStore = await import("@/lib/composer/landing-image-store");
    // Window A imports and records it; its deletion waits behind the holder.
    const aStore = await openWindow(main.bridge);
    expect(await aStore.getImageBytes(beforeHash)).toEqual(before);

    // B opens the partition behind A's deletion, and its import never ends.
    answerB();
    const missing = await sha256Of(imageBytes("never stored"));
    const reading = bStore.getImageBytes(missing);
    let settled = false;
    void reading.then(() => {
      settled = true;
    });
    await quiet();
    expect(settled).toBe(false);

    await main.service.clear({ requestId: "clear-1" });

    try {
      expect(await reading).toBeUndefined();
      // The import the clear retired holds no read that misses after it.
      expect(await bStore.getImageBytes(missing)).toBeUndefined();
    } finally {
      holder.close();
    }
  });

  it("sends main nothing from a job begun before the window's first open answered, and lives under the clear its retried open applied", async () => {
    const bridge = main.openWindow("window-0");
    const open = bridge.open.bind(bridge);
    let refusedOnce = false;
    bridge.open = (request) => {
      if (refusedOnce) return open(request);
      refusedOnce = true;
      return Promise.reject(new Error("main is not answering yet"));
    };
    // The sibling's clear reaches this window only after its retried open.
    bridge.holdCleared = true;
    vi.resetModules();
    const preferences = await import("@/lib/persist/preference-storage");
    await preferences.openDesktopPreferences(bridge);
    const store = await import("@/lib/composer/landing-image-store");
    const early = store.startImageWrite();

    await main.service.clear({ requestId: "sibling-clear" });
    await vi.waitUntil(() => preferences.appliedClearRevision() !== null, {
      timeout: 2_000,
    });
    // The retried open applied the clear the window lived through.
    expect(preferences.appliedClearCount()).toBe(1);
    const old = imageBytes("an image from the draft before the clear");
    await expect(early.put(old)).rejects.toBeInstanceOf(
      store.LandingImageWriteSuperseded,
    );
    expect(images.answered.puts).toBe(0);
    const after = await store
      .startImageWrite()
      .put(imageBytes("pasted once the window applied the clear"));
    bridge.releaseCleared();

    expect(preferences.appliedClearCount()).toBe(1);
    expect(store.hasLandingImageBytes(after)).toBe(true);
    await images.store.clearCompleted();
    expect((await readdir(images.directory)).sort()).toEqual(
      ["cleared.json", after].sort(),
    );
  });
});
