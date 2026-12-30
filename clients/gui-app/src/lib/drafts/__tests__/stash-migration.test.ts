/**
 * Local IndexedDB stash -> closed start-page drafts. The stash schema
 * is driven through a real `fake-indexeddb` database, so the reader's
 * version pin and its refusal to CREATE the database are exercised for real;
 * the landing image partition is the usual `idb-keyval` fake.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LegacyImportRequest } from "@traycer-clients/shared/legacy-import";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { writeLegacyStage } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/desktop-state-test-support";
import { realDraftImagesMain } from "@/lib/composer/__tests__/real-draft-images-main";
import { stashDraftId } from "@/lib/drafts/draft-ids";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
  readLegacyMark,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import {
  launchDesktopDraftWindow,
  openSavedLandingWindows,
} from "@/lib/persist/__tests__/desktop-draft-window";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ImageBlob } from "@/lib/attachments/image-bytes";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { resetLandingImageBudgetReservationsForTesting } from "@/lib/composer/landing-image-budget";
import { getImageBytes } from "@/lib/composer/landing-image-store";
import {
  STASH_DB_NAME,
  convertStashEntry,
  migrateLocalStash,
  resetStashMigrationForTests,
} from "@/lib/drafts/stash-migration";
import { setActiveDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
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
  readonly createdAt: number | string;
  readonly content: JsonContent | null;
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

describe("the local stash on desktop, taken in through main", () => {
  const mains: DesktopStateTestMain[] = [];
  const folders: string[] = [];

  /**
   * A desktop window through the desktop entry, its draft images in main's
   * real store and its landing drafts in main's window file, which takes the
   * stash's rows.
   */
  async function openStashWindow(folder: string | null) {
    const main =
      folder === null
        ? await DesktopStateTestMain.create()
        : await DesktopStateTestMain.createIn(
            mains[0]?.directory ?? "",
            new DesktopStateTestAuthSession(),
            nodeDesktopStateFs,
          );
    mains.push(main);
    const images = await realDraftImagesMain(main.directory, main.service);
    // Loading the store starts its clear-cutoff write in `draft-images`;
    // teardown removing the directory under that write fails with ENOTEMPTY.
    await images.store.clearCompleted();
    await launchDesktopDraftWindow(main, "w1", images);
    const windowsFolder =
      folder ?? (await mkdtemp(join(tmpdir(), "traycer-windows-")));
    if (folder === null) folders.push(windowsFolder);
    const { windows } = await openSavedLandingWindows(main, windowsFolder);
    await main.service.recoverLegacy();
    const requests: LegacyImportRequest[] = [];
    const bridge = main.openWindow("w1");
    Reflect.set(Reflect.get(globalThis, "runnerHost"), "desktopState", {
      importLegacy: (request: LegacyImportRequest) => {
        requests.push(request);
        return bridge.importLegacy(request);
      },
    });
    (await import("@/lib/composer/landing-image-gc")).markLandingDraftsReady();
    const stash = await import("@/lib/drafts/stash-migration");
    return { main, images, windows, windowsFolder, stash, requests };
  }

  function textEntry(id: string, createdAt: number | string): SeedEntry {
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

  it("recovers a prompt with a bad date after the dated prompts on desktop", async () => {
    const valid = textEntry("valid", 100);
    const undated = textEntry("damaged", "bad date");
    await seedStashDb([valid, undated], []);
    const desktop = await openStashWindow(null);

    await desktop.stash.migrateLocalStash();

    expect(desktop.windows.get("w1").landingDrafts).toMatchObject([
      { id: stashDraftId(valid.id), content: valid.content },
      { id: stashDraftId(undated.id), content: undated.content },
    ]);
    expect(await databaseNames()).not.toContain(STASH_DB_NAME);
  });

  it("imports readable prompts without deleting an unreadable entry on this or a later desktop pass", async () => {
    await seedStashDb([textEntry("valid", 100), textEntry("", 200)], []);
    const desktop = await openStashWindow(null);
    await desktop.stash.migrateLocalStash();
    expect(desktop.windows.get("w1").landingDrafts).toMatchObject([
      { id: stashDraftId("valid") },
    ]);
    expect(await databaseNames()).toContain(STASH_DB_NAME);
    await desktop.stash.migrateLocalStash();
    expect(await databaseNames()).toContain(STASH_DB_NAME);
  });

  it("keeps unreadable content after browser import and reports the desktop scan unavailable", async () => {
    await seedStashDb(
      [
        textEntry("valid", 100),
        { ...textEntry("damaged", 200), content: null },
      ],
      [],
    );
    await migrateLocalStash();
    expect(draftTexts()).toEqual(["valid"]);
    expect(await databaseNames()).toContain(STASH_DB_NAME);
    const desktop = await openStashWindow(null);
    await desktop.stash.migrateLocalStash();
    expect(
      desktop.requests
        .filter(({ family }) => family === "stash")
        .map(({ scan }) => scan.kind),
    ).toEqual(["status", "unavailable"]);
    expect(await databaseNames()).toContain(STASH_DB_NAME);
  });

  it("takes the stash into this window's saved drafts once, and deletes it", async () => {
    await seedStashDb(
      [textEntry("stash-newer", 200), textEntry("stash-older", 100)],
      [],
    );
    const window = await openStashWindow(null);

    await window.stash.migrateLocalStash();

    expect(window.windows.get("w1").landingDrafts).toEqual([
      expect.objectContaining({
        id: stashDraftId("stash-newer"),
        localContentEdit: true,
      }),
      expect.objectContaining({
        id: stashDraftId("stash-older"),
        localContentEdit: true,
      }),
    ]);
    expect(await databaseNames()).not.toContain(STASH_DB_NAME);
    // Seen again in Chromium: once is once.
    await seedStashDb([textEntry("stash-again", 300)], []);
    await window.stash.migrateLocalStash();
    expect(window.windows.get("w1").landingDrafts).toHaveLength(2);
    expect(await databaseNames()).not.toContain(STASH_DB_NAME);
  });

  it("keeps a previously converted stash while main has no import receipt", async () => {
    await seedStashDb([textEntry("stash-converted", 100)], []);
    window.localStorage.setItem(
      "traycer-gui-app:stash-migration",
      JSON.stringify({ "stash-converted": "draft-from-before" }),
    );
    const desktop = await openStashWindow(null);

    await desktop.stash.migrateLocalStash();

    expect(desktop.windows.get("w1").landingDrafts).toEqual([]);
    expect(await databaseNames()).toContain(STASH_DB_NAME);
    expect(
      await desktop.main.service.importLegacy({
        family: "stash",
        scan: { kind: "status" },
      }),
    ).toMatchObject({ kind: "kept" });
  });

  it("offers nothing, stores no image, and keeps the stash when its record of earlier conversions cannot be read", async () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const hash = await sha256Hex(bytes);
    await seedStashDb(
      [
        {
          id: "stash-converted",
          createdAt: 100,
          content: imageDoc("image", hash, bytes.byteLength),
          blobHashes: [hash],
        },
      ],
      [{ hash, bytes, byteLength: bytes.byteLength, mimeType: "image/png" }],
    );
    window.localStorage.setItem(
      "traycer-gui-app:stash-migration",
      JSON.stringify({ "stash-converted": "draft-from-before" }),
    );
    const desktop = await openStashWindow(null);
    const read = window.localStorage.getItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation((key) => {
      if (key === "traycer-gui-app:stash-migration")
        throw new Error("SecurityError");
      return read(key);
    });

    await desktop.stash.migrateLocalStash();

    expect(
      desktop.requests
        .filter(({ family }) => family === "stash")
        .map(({ scan }) => scan.kind),
    ).toEqual(["status", "unavailable"]);
    expect(desktop.windows.get("w1").landingDrafts).toEqual([]);
    expect((await desktop.images.store.get(hash)).bytes).toBeNull();
    expect(await databaseNames()).toContain(STASH_DB_NAME);
  });

  it("reports the stash unreadable, never empty, while another connection blocks its open", async () => {
    // A window still holds the database open at an earlier version.
    const older = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(STASH_DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("entries", { keyPath: "id" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("open"));
    });
    const desktop = await openStashWindow(null);
    await desktop.stash.migrateLocalStash();
    expect(
      desktop.requests
        .filter(({ family }) => family === "stash")
        .map(({ scan }) => scan.kind),
    ).toEqual(["status", "unavailable"]);

    // Once the older connection goes, the open this pass gave up on holds
    // nothing open: the database can be deleted.
    older.close();
    const deleted = await new Promise<"deleted" | "blocked">((resolve) => {
      const request = indexedDB.deleteDatabase(STASH_DB_NAME);
      request.onsuccess = () => resolve("deleted");
      request.onblocked = () => resolve("blocked");
    });
    expect(deleted).toBe("deleted");
  });

  it("takes nothing in, and stores no image, when a Clear lands during the pass", async () => {
    const bytes = new Uint8Array([5, 6, 7, 8]);
    const hash = await sha256Hex(bytes);
    await seedStashDb(
      [
        {
          id: "stash-image",
          createdAt: 100,
          content: imageDoc("image", hash, bytes.byteLength),
          blobHashes: [hash],
        },
      ],
      [{ hash, bytes, byteLength: bytes.byteLength, mimeType: "image/png" }],
    );
    const desktop = await openStashWindow(null);
    const put = desktop.images.bridge.put.bind(desktop.images.bridge);
    vi.spyOn(desktop.images.bridge, "put").mockImplementation(
      async (...args) => {
        await desktop.main.service.clear({ requestId: "clear" });
        return put(...args);
      },
    );

    await desktop.stash.migrateLocalStash();

    expect(desktop.windows.get("w1").landingDrafts).toEqual([]);
    expect((await desktop.images.store.get(hash)).bytes).toBeNull();
    expect(await databaseNames()).not.toContain(STASH_DB_NAME);
  });

  it("keeps a row removed after the import gone when main stopped before the stage's removal was proven", async () => {
    await seedStashDb([textEntry("stash-removed", 100)], []);
    const desktop = await openStashWindow(null);
    await desktop.stash.migrateLocalStash();
    await desktop.windows.update("w1", {
      landingDraftEdits: [
        {
          kind: "remove",
          draftId: stashDraftId("stash-removed"),
          ownershipEpoch: null,
        },
      ],
    });
    await desktop.main.quit();
    // The stage the import published, still there after the crash.
    const staged = desktop.requests.find(
      (request) =>
        request.family === "stash" && request.scan.kind === "complete",
    );
    const mark = await readLegacyMark(desktop.main.directory, "stash");
    if (mark === undefined || staged?.scan.kind !== "complete") {
      throw new Error("the stash was not published");
    }
    await writeLegacyStage(
      desktop.main.directory,
      "stash",
      mark.generation,
      staged.scan.batch,
    );

    const next = await openStashWindow(desktop.windowsFolder);

    expect(next.windows.get("w1").landingDrafts).toEqual([]);
    expect(await readdir(next.main.directory)).not.toContain(
      "legacy-stash.staged.json",
    );
  });
});
