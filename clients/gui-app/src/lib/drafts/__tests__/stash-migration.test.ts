/**
 * Local IndexedDB stash -> closed start-page drafts. The stash schema
 * is driven through a real `fake-indexeddb` database, so the reader's
 * version pin and its refusal to CREATE the database are exercised for real;
 * the landing image partition is the usual `idb-keyval` fake.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ImageBlob } from "@/lib/attachments/image-bytes";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { resetLandingImageBudgetReservationsForTesting } from "@/lib/composer/landing-image-budget";
import {
  getImageBytes,
  startImageWrite,
} from "@/lib/composer/landing-image-store";
import {
  STASH_DB_NAME,
  convertStashEntry,
  migrateLocalStash,
  resetStashMigrationForTests,
} from "@/lib/drafts/stash-migration";
import { setActiveDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type { DesktopPerWindowStatePatch } from "@/lib/windows/types";
import {
  installRealDraftImages,
  realDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  launchDesktopDraftWindow,
  openSavedLandingWindows,
} from "@/lib/persist/__tests__/desktop-draft-window";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";

const idbData = vi.hoisted(() => new Map<string, unknown>());

function idbStringKey(key: IDBValidKey): string {
  if (typeof key !== "string") {
    throw new Error("idb keys in these tests are strings");
  }
  return key;
}

vi.mock("idb-keyval", () => {
  const dummyStore = () => Promise.reject(new Error("unused"));
  return {
    createStore: vi.fn(() => dummyStore),
    get: vi.fn((key: IDBValidKey) =>
      Promise.resolve(idbData.get(idbStringKey(key))),
    ),
    set: vi.fn((key: IDBValidKey, value: unknown) => {
      idbData.set(idbStringKey(key), value);
      return Promise.resolve();
    }),
    setMany: vi.fn((entries: ReadonlyArray<[IDBValidKey, unknown]>) => {
      for (const [key, value] of entries) {
        idbData.set(idbStringKey(key), value);
      }
      return Promise.resolve();
    }),
    del: vi.fn((key: IDBValidKey) => {
      idbData.delete(idbStringKey(key));
      return Promise.resolve();
    }),
    delMany: vi.fn((keys: ReadonlyArray<IDBValidKey>) => {
      for (const key of keys) idbData.delete(idbStringKey(key));
      return Promise.resolve();
    }),
    keys: vi.fn(() => Promise.resolve(Array.from(idbData.keys()))),
  };
});

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), {
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
  }),
}));

interface SeedEntry {
  readonly id: string;
  readonly createdAt: number;
  readonly content: JsonContent;
  readonly blobHashes: readonly string[];
}

interface SeedBlob {
  readonly hash: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly byteLength: number;
  readonly mimeType: string;
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function imageDoc(text: string, hash: string, size: number): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          {
            type: "imageAttachment",
            attrs: {
              id: `node-${hash.slice(0, 6)}`,
              fileName: "shot.png",
              hash,
              b64content: null,
              mimeType: "image/png",
              size,
            },
          },
        ],
      },
    ],
  };
}

/** Writes the v2 schema `prompt-stash-repository.ts` owns, then closes. */
function seedStashDb(
  entries: readonly SeedEntry[],
  blobs: readonly SeedBlob[],
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(STASH_DB_NAME, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("entries", { keyPath: "id" });
      db.createObjectStore("blobs", { keyPath: "hash" });
      db.createObjectStore("meta", { keyPath: "key" });
    };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(["entries", "blobs"], "readwrite");
      for (const entry of entries) tx.objectStore("entries").put(entry);
      for (const blob of blobs) tx.objectStore("blobs").put(blob);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error ?? new Error("seed failed"));
    };
    request.onerror = () => reject(request.error ?? new Error("open failed"));
  });
}

async function databaseNames(): Promise<string[]> {
  const databases = await indexedDB.databases();
  return databases
    .map((database) => database.name)
    .filter((name): name is string => name !== undefined);
}

async function seedTwoEntries(): Promise<{
  readonly newerHash: string;
  readonly olderHash: string;
}> {
  const newerBytes = new Uint8Array([1, 2, 3, 4]);
  const olderBytes = new Uint8Array([9, 9, 9]);
  const newerHash = await sha256Hex(newerBytes);
  const olderHash = await sha256Hex(olderBytes);
  await seedStashDb(
    [
      {
        id: "stash-older",
        createdAt: 100,
        content: imageDoc("older", olderHash, olderBytes.byteLength),
        blobHashes: [olderHash],
      },
      {
        id: "stash-newer",
        createdAt: 200,
        content: imageDoc("newer", newerHash, newerBytes.byteLength),
        blobHashes: [newerHash],
      },
    ],
    [
      {
        hash: newerHash,
        bytes: newerBytes,
        byteLength: newerBytes.byteLength,
        mimeType: "image/png",
      },
      {
        hash: olderHash,
        bytes: olderBytes,
        byteLength: olderBytes.byteLength,
        mimeType: "image/png",
      },
    ],
  );
  return { newerHash, olderHash };
}

function draftTexts(): string[] {
  return useLandingDraftStore.getState().drafts.map((draft) => {
    const paragraph = draft.content.content?.[0];
    const text = paragraph?.content?.[0]?.text;
    return text ?? "";
  });
}

function signedInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
  });
}

beforeEach(() => {
  installFreshIndexedDb();
  idbData.clear();
  window.localStorage.clear();
  resetStashMigrationForTests();
  resetLandingImageBudgetReservationsForTesting();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
});

afterEach(() => {
  setActiveDesktopPerWindowProjectionBridge(null);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("local stash migration", () => {
  it("converts every entry into a closed landing draft, newest first, without touching the active draft", async () => {
    const { newerHash, olderHash } = await seedTwoEntries();
    useLandingDraftStore.setState({ activeDraftId: "live-draft" });

    await migrateLocalStash();

    const drafts = useLandingDraftStore.getState().drafts;
    expect(drafts).toHaveLength(2);
    expect(drafts.every((draft) => draft.closed)).toBe(true);
    expect(drafts.every((draft) => draft.adoption.state === "unadopted")).toBe(
      true,
    );
    // Newest stash entry keeps the highest `lastTouchedAt`, so the list orders
    // migrated rows the way the stash did.
    const byTime = [...drafts].toSorted(
      (left, right) => right.lastTouchedAt - left.lastTouchedAt,
    );
    expect(byTime[0]?.content.content?.[0]?.content?.[0]?.text).toBe("newer");
    expect(byTime[1]?.content.content?.[0]?.content?.[0]?.text).toBe("older");
    expect(byTime[0]?.lastTouchedAt).toBeGreaterThan(
      byTime[1]?.lastTouchedAt ?? 0,
    );
    // The active draft is the user's, never the migration's.
    expect(useLandingDraftStore.getState().activeDraftId).toBe("live-draft");
    // Bytes moved into this window's landing partition under the same
    // content hash, so the rewritten nodes resolve.
    expect(await getImageBytes(newerHash)).toBeDefined();
    expect(await getImageBytes(olderHash)).toBeDefined();
    // Every id is converted, so the database is gone.
    expect(await databaseNames()).not.toContain(STASH_DB_NAME);
  });

  it("converts nothing on a second run over the same entries", async () => {
    await seedTwoEntries();
    await migrateLocalStash();
    expect(useLandingDraftStore.getState().drafts).toHaveLength(2);

    // A peer window (or a host that re-listed them) leaves the same entries
    // behind: the app-global converted map is what makes this a no-op.
    await seedTwoEntries();
    await migrateLocalStash();

    expect(useLandingDraftStore.getState().drafts).toHaveLength(2);
    expect(draftTexts().toSorted()).toEqual(["newer", "older"]);
  });

  it("leaves the database in place when an entry could not be converted", async () => {
    await seedTwoEntries();
    vi.spyOn(
      useLandingDraftStore.getState(),
      "installLandingDraft",
    ).mockImplementationOnce(() => {
      throw new Error("install refused");
    });

    await migrateLocalStash();

    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
    expect(await databaseNames()).toContain(STASH_DB_NAME);
  });

  it("stops the pass and keeps the database when the account changes mid-run (DRIVE RED)", async () => {
    // The migration runs once per launch across every entry, and each install
    // lands in a per-WINDOW store with no account of its own. A switch partway
    // through would file the rest of the outgoing account's prompts in the
    // incoming account's Drafts list - so the fence is captured once, at the
    // start, and a refusal ends the pass rather than skipping one entry.
    await seedTwoEntries();
    signedInAs("user-migration");
    const installed: string[] = [];
    const realInstall = useLandingDraftStore.getState().installLandingDraft;
    vi.spyOn(
      useLandingDraftStore.getState(),
      "installLandingDraft",
    ).mockImplementation((input) => {
      installed.push(input.id);
      // The switch lands after the FIRST row is in, so the second entry meets
      // a moved account.
      signedInAs("somebody-else");
      return realInstall(input);
    });

    await migrateLocalStash();

    expect(installed).toHaveLength(1);
    expect(draftTexts()).toEqual(["newer"]);
    // The abandoned entry wrote no receipt, so the `remaining` gate keeps the
    // database for the next launch to convert it under the right account.
    expect(await databaseNames()).toContain(STASH_DB_NAME);
    const converted: unknown = JSON.parse(
      window.localStorage.getItem("traycer-gui-app:stash-migration") ?? "{}",
    );
    expect(Object.keys(converted as Record<string, string>)).toEqual([
      "stash-newer",
    ]);
  });

  it("does not create the stash database when there is none", async () => {
    await migrateLocalStash();

    expect(await databaseNames()).toEqual([]);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
  });

  it("records nothing and keeps the source when the desktop projection flush fails", async () => {
    await seedTwoEntries();
    // The desktop writer for landing drafts. A rejected flush means the row
    // reached the store and not the disk, so the receipt must not be written.
    setActiveDesktopPerWindowProjectionBridge({
      update: () => Promise.resolve(),
      flush: () => Promise.reject(new Error("no ipc")),
      dispose: () => undefined,
    });

    await migrateLocalStash();

    expect(window.localStorage.getItem("traycer-gui-app:stash-migration")).toBe(
      null,
    );
    expect(await databaseNames()).toContain(STASH_DB_NAME);
  });

  it("converts a stash id once when two callers race on it", async () => {
    const bytes = new Uint8Array([7, 7, 7, 7]);
    const hash = await sha256Hex(bytes);
    let resolveBlob: (blob: ImageBlob | null) => void = () => undefined;
    const deferred = new Promise<ImageBlob | null>((resolve) => {
      resolveBlob = resolve;
    });
    const args = {
      stashId: "stash-raced",
      content: imageDoc("raced", hash, bytes.byteLength),
      blobHashes: [hash],
      lastTouchedAt: 500,
      readBlob: () => deferred,
      stillCurrent: () => true,
      admitted: () => Promise.resolve(true),
      write: startImageWrite(),
    };

    // The local IndexedDB pass and a host apply of the same id, overlapping:
    // the map is only written at the end, so the second caller has to join
    // the first rather than pass the same check.
    const first = convertStashEntry(args);
    const second = convertStashEntry(args);
    resolveBlob({ bytes, mimeType: "image/png" });
    const [firstOutcome, secondOutcome] = await Promise.all([first, second]);

    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(firstOutcome.status).toBe("converted");
    // The JOINER, not a second conversion: both calls share one promise, so
    // the loser sees the winner's own outcome rather than `already-converted`.
    expect(secondOutcome).toEqual(firstOutcome);
  });
});

describe("local stash migration on desktop", () => {
  const mains: DesktopStateTestMain[] = [];

  /** This runtime as a desktop window, its main process's ledger fresh. */
  async function desktopWindow(): Promise<DesktopStateTestMain> {
    const main = await DesktopStateTestMain.create();
    mains.push(main);
    installRealDraftImages(
      await realDraftImagesMain(main.directory, main.service),
      "w1",
    );
    return main;
  }

  function textEntry(id: string, createdAt: number): SeedEntry {
    return {
      id,
      createdAt,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: id }] }],
      },
      blobHashes: [],
    };
  }

  beforeEach(() => {
    // An earlier test's spy on the store's install outlives its restore in
    // the state object it was made on.
    useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  });

  afterEach(async () => {
    Reflect.deleteProperty(globalThis, "runnerHost");
    for (const main of mains.splice(0)) await main.close();
  });

  it("converts nothing from a stash a Clear main accepted retired, and deletes it", async () => {
    await seedStashDb([textEntry("stash-before-clear", 100)], []);
    const main = await desktopWindow();
    await main.service.clear({ requestId: "clear" });

    await migrateLocalStash();

    expect(useLandingDraftStore.getState().drafts).toHaveLength(0);
    expect(await databaseNames()).not.toContain(STASH_DB_NAME);
  });

  it("installs nothing more once a Clear lands partway through the pass", async () => {
    await seedStashDb(
      [textEntry("stash-newer", 200), textEntry("stash-older", 100)],
      [],
    );
    const main = await desktopWindow();
    // The Clear is accepted while the first converted row is being saved.
    setActiveDesktopPerWindowProjectionBridge({
      update: () => Promise.resolve(),
      flush: async () => {
        await main.service.clear({ requestId: "clear" });
      },
      dispose: () => undefined,
    });

    await migrateLocalStash();

    expect(draftTexts()).toEqual(["stash-newer"]);
  });
});

describe("the stash pass in a desktop window whose clear lands mid-pass", () => {
  const mains: DesktopStateTestMain[] = [];
  const folders: string[] = [];

  /**
   * A desktop window through the desktop entry, its preferences open, its
   * draft images in main's real store and its landing drafts projected to
   * main's window file. `flush` stands for the per-window projection's flush.
   */
  async function openStashWindow(flush: () => Promise<void>) {
    const main = await DesktopStateTestMain.create();
    mains.push(main);
    const images = await realDraftImagesMain(main.directory, main.service);
    await launchDesktopDraftWindow(main, "w1", images);
    const folder = await mkdtemp(join(tmpdir(), "traycer-windows-"));
    folders.push(folder);
    const { windows } = await openSavedLandingWindows(main, folder);
    const bridge = {
      update: async (patch: DesktopPerWindowStatePatch) => {
        await windows.update("w1", patch);
      },
      flush,
      dispose: () => undefined,
    };
    const landing = await import("@/stores/home/landing-draft-store");
    landing.setLandingDraftDesktopProjectionBridge(bridge);
    (
      await import("@/lib/windows/per-window-projection-debounce")
    ).setActiveDesktopPerWindowProjectionBridge(bridge);
    (await import("@/lib/composer/landing-image-gc")).markLandingDraftsReady();
    const preferences = await import("@/lib/persist/preference-storage");
    const stash = await import("@/lib/drafts/stash-migration");
    /** Clear, and wait until this window has applied it. */
    const clear = async (): Promise<void> => {
      const { revision } = await main.service.clear({ requestId: "clear" });
      await vi.waitFor(() => {
        expect(preferences.appliedClearRevision()).toBe(revision);
      });
    };
    return { main, images, windows, landing, stash, clear };
  }

  function textEntry(id: string, createdAt: number): SeedEntry {
    return {
      id,
      createdAt,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: id }] }],
      },
      blobHashes: [],
    };
  }

  afterEach(async () => {
    Reflect.deleteProperty(globalThis, "runnerHost");
    for (const main of mains.splice(0)) await main.close();
    for (const folder of folders.splice(0))
      await rm(folder, { recursive: true, force: true });
  });

  it("installs nothing when the Clear lands while main answers the entry's last admission", async () => {
    await seedStashDb([textEntry("stash-before-clear", 100)], []);
    const flushed = (): Promise<void> => Promise.resolve();
    const window = await openStashWindow(flushed);
    let asks = 0;
    vi.spyOn(window.images.bridge, "legacyImport").mockImplementation(
      async () => {
        asks += 1;
        const plan = await window.images.store.legacyImport();
        // Decided before the Clear, answered after this window applied it.
        if (asks === 2) await window.clear();
        return plan;
      },
    );

    await window.stash.migrateLocalStash();

    expect(window.landing.useLandingDraftStore.getState().drafts).toEqual([]);
    expect(window.windows.get("w1").landingDrafts).toEqual([]);
  });

  it("stores no image of an entry the pass starts after the Clear", async () => {
    const bytes = new Uint8Array([5, 6, 7, 8]);
    const hash = await sha256Hex(bytes);
    await seedStashDb(
      [
        textEntry("stash-newer", 200),
        {
          id: "stash-older",
          createdAt: 100,
          content: imageDoc("older", hash, bytes.byteLength),
          blobHashes: [hash],
        },
      ],
      [{ hash, bytes, byteLength: bytes.byteLength, mimeType: "image/png" }],
    );
    let clearing: (() => Promise<void>) | null = null;
    const window = await openStashWindow(async () => {
      // The Clear lands while the first entry's draft is being saved.
      const clear = clearing;
      clearing = null;
      await clear?.();
    });
    clearing = window.clear;

    await window.stash.migrateLocalStash();

    expect((await window.images.store.get(hash)).bytes).toBeNull();
  });
});
