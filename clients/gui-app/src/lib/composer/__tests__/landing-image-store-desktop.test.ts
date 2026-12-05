/**
 * Draft image bytes on desktop live in the main process's store. The bridge
 * here stands in for main as a map that outlives each module graph, the way
 * main outlives a renderer and Chromium's storage; IndexedDB is a real
 * fake-indexeddb factory, replaced to stand for Chromium losing it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installFreshIndexedDb,
  rawPut,
} from "@/lib/composer/__tests__/fake-idb";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";
import {
  fakeDraftImagesMain,
  installDesktopDraftImages,
  type FakeDraftImagesMain,
} from "@/lib/composer/__tests__/fake-draft-images-main";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";

let main: FakeDraftImagesMain;
let preferencesMain: DesktopStateTestMain;

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function imageBytes(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(text));
}

/** A fresh window: its preferences open, so it knows the clear revision its drafts live under. */
async function freshWindow(): Promise<void> {
  vi.resetModules();
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(
    preferencesMain.openWindow("window-1"),
  );
}

async function freshStore(): Promise<
  typeof import("@/lib/composer/landing-image-store")
> {
  await freshWindow();
  const store = await import("@/lib/composer/landing-image-store");
  await store.awaitLandingImageSizes();
  return store;
}

beforeEach(async () => {
  installFreshIndexedDb();
  main = fakeDraftImagesMain();
  installDesktopDraftImages(main);
  preferencesMain = await DesktopStateTestMain.create();
});

afterEach(async () => {
  await preferencesMain.close();
});

describe("desktop draft images", () => {
  it("shows a new paste acknowledged in memory before the preferences index reads", async () => {
    vi.resetModules();
    const put = vi
      .spyOn(main.bridge, "put")
      .mockResolvedValue({ kind: "buffered" });
    const store = await import("@/lib/composer/landing-image-store");
    const bytes = imageBytes("buffered paste");
    const hash = await store.startImageWrite().put(bytes);
    expect(put).toHaveBeenCalledWith(hash, bytes, 0);
    expect(await store.getImageBytes(hash)).toEqual(bytes);
    expect(store.hasLandingImageBytes(hash)).toBe(true);
    vi.spyOn(main.bridge, "get").mockResolvedValue({
      revision: 0,
      bytes,
      buffered: true,
    });
    vi.resetModules();
    const destination = await import("@/lib/composer/landing-image-store");
    expect(await destination.getImageBytes(hash)).toEqual(bytes);
  });

  it("a pasted image survives Chromium losing its storage", async () => {
    const bytes = imageBytes("pasted");
    const hash = await (await freshStore()).startImageWrite().put(bytes);

    installFreshIndexedDb();
    localStorage.clear();
    const reopened = await freshStore();

    expect(await reopened.getImageBytes(hash)).toEqual(bytes);
    expect(reopened.hasLandingImageBytes(hash)).toBe(true);
  });

  it("a composer draft another window saved roots its image", async () => {
    const saved = await sha256Hex(imageBytes("saved by window 2"));
    const orphan = await sha256Hex(imageBytes("orphan"));
    main.blobs.set(saved, imageBytes("saved by window 2"));
    main.blobs.set(orphan, imageBytes("orphan"));
    await freshWindow();
    await import("@/lib/composer/landing-image-gc");
    // Written after this window's draft store read its storage: the store
    // never reads it again, as for a sibling window's paste.
    localStorage.setItem(
      persistKey(STORE_KEYS.composerDraftByTask),
      JSON.stringify({
        state: {
          drafts: {
            "chat-1": {
              content: {
                type: "doc",
                content: [{ type: "imageAttachment", attrs: { hash: saved } }],
              },
            },
          },
        },
        version: 1,
      }),
    );

    main.prepare({ id: 1, candidates: [saved, orphan] });

    expect(main.answers).toEqual([{ id: 1, rooted: [saved] }]);
  });

  it("refuses a paste of a candidate while a pass decides, and admits it again after", async () => {
    const hash = await sha256Hex(imageBytes("restored"));
    main.blobs.set(hash, imageBytes("restored"));
    const store = await freshStore();
    await import("@/lib/composer/landing-image-gc");
    expect(store.hasLandingImageBytes(hash)).toBe(true);

    main.prepare({ id: 1, candidates: [hash] });
    expect(main.answers).toEqual([{ id: 1, rooted: [] }]);
    expect(store.hasLandingImageBytes(hash)).toBe(false);
    expect(store.landingImageWithheld(hash)).toBe(true);

    main.settle({ id: 1, collected: [] });
    expect(store.hasLandingImageBytes(hash)).toBe(true);
    expect(store.landingImageWithheld(hash)).toBe(false);

    main.prepare({ id: 2, candidates: [hash] });
    main.settle({ id: 2, collected: [hash] });
    expect(store.hasLandingImageBytes(hash)).toBe(false);
  });

  it("imports an earlier build's partitions and move handoffs once, skipping images that do not match their hash", async () => {
    const kept = imageBytes("kept");
    const keptHash = await sha256Hex(kept);
    // A window move the app stopped inside: the handoff holds the only copy.
    const moved = imageBytes("moved");
    const movedHash = await sha256Hex(moved);
    const handoff = "traycer-gui-app:draft-move:draft-1:landing-images";
    await rawPut(
      "traycer-gui-app:window-0:landing-images",
      "bytes",
      keptHash,
      kept,
    );
    await rawPut(
      "traycer-gui-app:window-0:landing-images",
      "bytes",
      await sha256Hex(imageBytes("misnamed")),
      imageBytes("other bytes"),
    );
    await rawPut(
      "traycer-gui-app:window-0:landing-image-sizes",
      "sizes",
      keptHash,
      4,
    );
    await rawPut(handoff, "bytes", movedHash, moved);
    await rawPut(
      handoff,
      "bytes",
      await sha256Hex(imageBytes("misnamed in the handoff")),
      imageBytes("other handoff bytes"),
    );

    await freshWindow();
    const store = await import("@/lib/composer/landing-image-store");

    // A read that misses while the import runs waits for it.
    expect(await store.getImageBytes(movedHash)).toEqual(moved);
    const imported = [keptHash, movedHash].sort();
    expect([...main.blobs.keys()].sort()).toEqual(imported);
    expect([...main.pinned].sort()).toEqual(imported);
    await vi.waitUntil(async () => (await indexedDB.databases()).length === 0);
  });

  it("keeps a candidate absent when a read sent before the pass answers during it", async () => {
    const hash = await sha256Hex(imageBytes("rendered"));
    main.blobs.set(hash, imageBytes("rendered"));
    const store = await freshStore();
    await import("@/lib/composer/landing-image-gc");
    let answerRead = (): void => undefined;
    main.readGate = new Promise((resolve) => {
      answerRead = resolve;
    });
    const read = store.getImageBytes(hash);

    main.prepare({ id: 1, candidates: [hash] });
    answerRead();
    expect(await read).toEqual(imageBytes("rendered"));

    expect(store.hasLandingImageBytes(hash)).toBe(false);
    main.settle({ id: 1, collected: [] });
    expect(store.hasLandingImageBytes(hash)).toBe(true);
  });

  it("roots a hash a holder registered before it writes the node naming it", async () => {
    const held = await sha256Hex(imageBytes("held"));
    main.blobs.set(held, imageBytes("held"));
    await freshWindow();
    await import("@/lib/composer/landing-image-gc");
    const ingest = await import("@/lib/composer/pending-ingest-image-roots");
    ingest.holdPendingIngestImageHash(
      ingest.mintPendingIngestHolderId("paste"),
      held,
    );

    main.prepare({ id: 1, candidates: [held] });

    expect(main.answers).toEqual([{ id: 1, rooted: [held] }]);
  });

  it("imports nothing once a clear has been accepted, though the partition is still there", async () => {
    const before = imageBytes("pasted before the clear");
    const beforeHash = await sha256Hex(before);
    await rawPut(
      "traycer-gui-app:window-0:landing-images",
      "bytes",
      beforeHash,
      before,
    );
    main.acceptClear();

    const store = await freshStore();

    expect(await store.getImageBytes(beforeHash)).toBeUndefined();
    expect(main.blobs.size).toBe(0);
    expect(main.pinned.size).toBe(0);
  });

  it("never deletes bytes from the renderer", async () => {
    const store = await freshStore();
    const hash = await store.startImageWrite().put(imageBytes("pasted"));
    store.releaseSession(hash);

    expect(await store.reclaimImageBytes(hash, () => false)).toBe("kept");
    expect(main.blobs.has(hash)).toBe(true);
  });
});
