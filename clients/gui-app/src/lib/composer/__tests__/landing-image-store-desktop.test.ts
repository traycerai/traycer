/**
 * Draft image bytes on desktop live in the main process's store. The bridge
 * here stands in for main as a map that outlives each module graph, the way
 * main outlives a renderer and Chromium's storage; IndexedDB is a real
 * fake-indexeddb factory, replaced to stand for Chromium losing it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DraftImagePrepare,
  DraftImagePrepareReply,
  DraftImageSettled,
  DraftImagesBridge,
} from "@traycer-clients/shared/platform/draft-images";
import {
  installFreshIndexedDb,
  rawPut,
} from "@/lib/composer/__tests__/fake-idb";
import { persistKey, STORE_KEYS } from "@/lib/persist/keys";

interface FakeMain {
  readonly bridge: DraftImagesBridge;
  readonly blobs: Map<string, Uint8Array>;
  readonly imported: Set<string>;
  readonly answers: DraftImagePrepareReply[];
  prepare(prepare: DraftImagePrepare): void;
  settle(settled: DraftImageSettled): void;
}

function fakeMain(): FakeMain {
  const blobs = new Map<string, Uint8Array>();
  const imported = new Set<string>();
  const answers: DraftImagePrepareReply[] = [];
  const prepareHandlers: Array<(prepare: DraftImagePrepare) => void> = [];
  const settledHandlers: Array<(settled: DraftImageSettled) => void> = [];
  const none = { dispose: () => undefined };
  return {
    blobs,
    imported,
    answers,
    prepare: (prepare) => {
      for (const handler of prepareHandlers) handler(prepare);
    },
    settle: (settled) => {
      for (const handler of settledHandlers) handler(settled);
    },
    bridge: {
      put: (hash, bytes) => {
        blobs.set(hash, new Uint8Array(bytes));
        return Promise.resolve();
      },
      get: (hash) => Promise.resolve(blobs.get(hash) ?? null),
      list: () =>
        Promise.resolve(
          [...blobs].map(([hash, bytes]) => ({ hash, size: bytes.byteLength })),
        ),
      importedPartitions: () => Promise.resolve([...imported]),
      markImported: (partition) => {
        imported.add(partition);
        return Promise.resolve();
      },
      clear: () => {
        blobs.clear();
        imported.clear();
        return Promise.resolve();
      },
      collect: () => Promise.resolve(),
      onPrepare: (handler) => {
        prepareHandlers.push(handler);
        return none;
      },
      answer: (reply) => {
        answers.push(reply);
      },
      onSettled: (handler) => {
        settledHandlers.push(handler);
        return none;
      },
      onCleared: () => none,
    },
  };
}

let main: FakeMain;

function installDesktop(): void {
  Reflect.set(globalThis, "runnerHost", {
    windows: { windowId: "window-1" },
    draftImages: main.bridge,
  });
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function imageBytes(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(text));
}

async function freshStore(): Promise<
  typeof import("@/lib/composer/landing-image-store")
> {
  vi.resetModules();
  const store = await import("@/lib/composer/landing-image-store");
  await store.awaitLandingImageSizes();
  return store;
}

beforeEach(() => {
  installFreshIndexedDb();
  main = fakeMain();
  installDesktop();
});

describe("desktop draft images", () => {
  it("a pasted image survives Chromium losing its storage", async () => {
    const bytes = imageBytes("pasted");
    const hash = await (await freshStore()).putImage(bytes);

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
    vi.resetModules();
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

  it("imports an earlier build's partitions once, leaving move handoffs alone", async () => {
    const kept = imageBytes("kept");
    const keptHash = await sha256Hex(kept);
    const misnamed = await sha256Hex(imageBytes("misnamed"));
    await rawPut(
      "traycer-gui-app:window-0:landing-images",
      "bytes",
      keptHash,
      kept,
    );
    await rawPut(
      "traycer-gui-app:window-0:landing-images",
      "bytes",
      misnamed,
      imageBytes("other bytes"),
    );
    await rawPut(
      "traycer-gui-app:window-0:landing-image-sizes",
      "sizes",
      keptHash,
      4,
    );
    await rawPut(
      "traycer-gui-app:draft-move:draft-1:landing-images",
      "bytes",
      keptHash,
      kept,
    );

    vi.resetModules();
    const store = await import("@/lib/composer/landing-image-store");

    // A read that misses while the import runs waits for it.
    expect(await store.getImageBytes(keptHash)).toEqual(kept);
    expect([...main.blobs.keys()]).toEqual([keptHash]);
    expect([...main.imported]).toEqual(["window-0"]);
    const names = (await indexedDB.databases()).map(({ name }) => name);
    expect(names).toEqual([
      "traycer-gui-app:draft-move:draft-1:landing-images",
    ]);
  });

  it("roots a hash a holder registered before it writes the node naming it", async () => {
    const held = await sha256Hex(imageBytes("held"));
    main.blobs.set(held, imageBytes("held"));
    vi.resetModules();
    await import("@/lib/composer/landing-image-gc");
    const ingest = await import("@/lib/composer/pending-ingest-image-roots");
    ingest.holdPendingIngestImageHash(
      ingest.mintPendingIngestHolderId("paste"),
      held,
    );

    main.prepare({ id: 1, candidates: [held] });

    expect(main.answers).toEqual([{ id: 1, rooted: [held] }]);
  });

  it("never deletes bytes from the renderer", async () => {
    const store = await freshStore();
    const hash = await store.putImage(imageBytes("pasted"));
    store.releaseSession(hash);

    expect(await store.reclaimImageBytes(hash, () => false)).toBe("kept");
    expect(main.blobs.has(hash)).toBe(true);
  });
});
