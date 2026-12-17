import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { JsonContent } from "@traycer/protocol/common/registry";

const { idb, idbStringKey, idbKeyvalMock } = await vi.hoisted(
  async () => import("./fake-idb-keyval"),
);
vi.mock("idb-keyval", () => idbKeyvalMock);

const toastInfo = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { info: toastInfo, error: toastError }),
}));

let urlCounter = 0;
let originalCreateObjectURLDescriptor: PropertyDescriptor | undefined;
let originalRevokeObjectURLDescriptor: PropertyDescriptor | undefined;

function bytesOf(values: readonly number[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(values);
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function imageNode(hash: string, size: number | null): JsonContent {
  return {
    type: "imageAttachment",
    attrs: {
      id: `node-${hash}`,
      fileName: "image.png",
      hash,
      mimeType: "image/png",
      size,
    },
  };
}

function docWithImages(...nodes: ReadonlyArray<JsonContent>): JsonContent {
  return { type: "doc", content: [{ type: "paragraph", content: [...nodes] }] };
}

// Flush a handful of microtask turns so `void deleteImageBytesUnchecked(...)` chains settle.
// No real timers are involved in the delete path, so this is enough.
/** The measured length the sizes database holds for `hash`. */
function storedSizeRow(hash: string): unknown {
  for (const [name, rows] of idb.byDb) {
    if (name.endsWith("landing-image-sizes")) return rows.get(hash);
  }
  return undefined;
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

type Modules = {
  readonly gc: typeof import("@/lib/composer/landing-image-gc");
  readonly store: typeof import("@/lib/composer/landing-image-store");
  readonly draft: typeof import("@/stores/home/landing-draft-store");
  readonly runtime: typeof import("@/stores/home/draft-runtime-registry");
  readonly idb: typeof import("idb-keyval");
};

async function loadModules(opts: {
  readonly desktop: boolean;
}): Promise<Modules> {
  vi.resetModules();
  idb.clear();
  if (opts.desktop) {
    Reflect.set(globalThis, "runnerHost", {
      windows: { windowId: "win-test" },
    });
  } else {
    Reflect.deleteProperty(globalThis, "runnerHost");
  }
  const idbModule = await import("idb-keyval");
  // Always reinstall a working set after reset - prior tests may have left a
  // rejecting mockImplementation on the shared idb-keyval mock module.
  vi.mocked(idbModule.set).mockImplementation((key, value, store) => {
    idb.dataFor(store).set(idbStringKey(key), value);
    return Promise.resolve();
  });
  vi.mocked(idbModule.get).mockImplementation((key, store) =>
    Promise.resolve(idb.dataFor(store).get(idbStringKey(key))),
  );
  vi.mocked(idbModule.del).mockImplementation((key, store) => {
    idb.dataFor(store).delete(idbStringKey(key));
    return Promise.resolve();
  });
  vi.mocked(idbModule.keys).mockImplementation((store) =>
    Promise.resolve(Array.from(idb.dataFor(store).keys())),
  );
  const store = await import("@/lib/composer/landing-image-store");
  const gc = await import("@/lib/composer/landing-image-gc");
  const draft = await import("@/stores/home/landing-draft-store");
  const runtime = await import("@/stores/home/draft-runtime-registry");
  draft.useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  runtime.draftRuntimeRegistry.resetForTesting();
  return { gc, store, draft, runtime, idb: idbModule };
}

function makeDraft(
  m: Modules,
  input: {
    readonly id: string;
    readonly content: JsonContent;
    readonly lastTouchedAt: number;
  },
): import("@/stores/home/landing-draft-store").LandingDraftTab {
  return {
    id: input.id,
    content: input.content,
    selection: null,
    lastTouchedAt: input.lastTouchedAt,
    settings: null,
    workspace: m.draft.emptyLandingDraftWorkspaceSnapshot(),
    ...m.draft.freshLandingMirrorState(),
  };
}

describe("landing-image-gc", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    originalCreateObjectURLDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      "createObjectURL",
    );
    if (typeof URL.createObjectURL !== "function") {
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        writable: true,
        value: () => `blob:mock/${++urlCounter}`,
      });
    }
    vi.spyOn(URL, "createObjectURL").mockImplementation(
      () => `blob:mock/${++urlCounter}`,
    );
    originalRevokeObjectURLDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      "revokeObjectURL",
    );
    if (typeof URL.revokeObjectURL !== "function") {
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        writable: true,
        value: () => undefined,
      });
    }
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    toastInfo.mockClear();
    toastError.mockClear();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalCreateObjectURLDescriptor === undefined)
      Reflect.deleteProperty(URL, "createObjectURL");
    else
      Object.defineProperty(
        URL,
        "createObjectURL",
        originalCreateObjectURLDescriptor,
      );
    if (originalRevokeObjectURLDescriptor === undefined)
      Reflect.deleteProperty(URL, "revokeObjectURL");
    else
      Object.defineProperty(
        URL,
        "revokeObjectURL",
        originalRevokeObjectURLDescriptor,
      );
    originalCreateObjectURLDescriptor = undefined;
    originalRevokeObjectURLDescriptor = undefined;
    Reflect.deleteProperty(globalThis, "runnerHost");
  });

  it("[C1] does not delete stored bytes before the desktop draft set is known", async () => {
    const m = await loadModules({ desktop: true });
    // Restored bytes (IDB-only, no session entry) — the desktop-restart shape.
    await m.idb.set("restored-1", bytesOf([1, 2, 3]), m.store.imageStore());

    // Drafts have NOT been projected yet (empty set). An UNGATED sweep would
    // compute orphans = [restored-1] and delete it — the C1 data-loss bug.
    expect(m.gc.landingDraftsReady()).toBe(false);
    await m.gc.reconcile();
    await flush();

    expect(await m.store.imageHashKeys()).toContain("restored-1");
  });

  it("[C1] the first desktop projection flips the ready gate and runs the sweep", async () => {
    const m = await loadModules({ desktop: true });
    // [B2] Open the deletion gate WITHOUT flipping readiness: a non-empty
    // authoritative snapshot marks the roots trustworthy but, unlike
    // `markLandingEditorMounted`, does not itself fire `markLandingDraftsReady`
    // (which mount now does). That keeps `landingDraftsReady()` false below so
    // this test still exercises the FIRST projection flipping the ready gate.
    m.gc.markLandingDraftsAuthoritativeNonEmpty();
    await m.idb.set(
      "restored-orphan",
      bytesOf([7, 8, 9]),
      m.store.imageStore(),
    );
    expect(m.gc.landingDraftsReady()).toBe(false);

    // The first inbound projection means the draft set is now known: ready flips
    // and the startup sweep collects the unreferenced restored bytes.
    m.draft.applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    await flush();

    expect(m.gc.landingDraftsReady()).toBe(true);
    expect(await m.store.imageHashKeys()).not.toContain("restored-orphan");
  });

  it("[B2] defers orphan deletion on desktop while the roots are untrustworthy", async () => {
    const m = await loadModules({ desktop: true });
    // Restored bytes, ready gate open (draft set known), but NO trustworthy
    // signal yet: neither markLandingDraftsAuthoritativeNonEmpty nor
    // markLandingEditorMounted. A cold-start empty projection would otherwise
    // reap every restored image as an "orphan".
    await m.idb.set("cold-orphan", bytesOf([1, 2, 3, 4]), m.store.imageStore());
    m.gc.markLandingDraftsReady();
    await flush();

    await m.gc.reconcile();
    await flush();

    // Gate closed → no delete.
    expect(await m.store.imageHashKeys()).toContain("cold-orphan");

    // Opening the gate (editor mounted) re-runs a scheduled reconcile so the
    // genuine orphan is reaped once roots are trustworthy.
    m.gc.markLandingEditorMounted();
    await vi.advanceTimersByTimeAsync(250);
    await flush();

    expect(await m.store.imageHashKeys()).not.toContain("cold-orphan");
  });

  it("once ready, a referenced restored image survives while an unreferenced one is collected", async () => {
    const m = await loadModules({ desktop: true });
    // [B2] Roots are trustworthy (landing editor mounted) so the sweep may delete.
    m.gc.markLandingEditorMounted();
    await m.idb.set("restored-keep", bytesOf([4, 5, 6]), m.store.imageStore());
    await m.idb.set(
      "restored-orphan",
      bytesOf([7, 8, 9]),
      m.store.imageStore(),
    );

    // A draft references `restored-keep`; `restored-orphan` is unreferenced.
    m.draft.useLandingDraftStore.setState({
      drafts: [
        makeDraft(m, {
          id: "d1",
          content: docWithImages(imageNode("restored-keep", 10)),
          lastTouchedAt: 1,
        }),
      ],
      activeDraftId: "d1",
    });
    m.gc.markLandingDraftsReady();
    await m.gc.reconcile();
    await flush();

    const keys = await m.store.imageHashKeys();
    expect(keys).toContain("restored-keep");
    expect(keys).not.toContain("restored-orphan");
  });

  it("[C2] a just-pasted hash in the live editor survives a reconcile from an unrelated close", async () => {
    const m = await loadModules({ desktop: true });
    m.gc.markLandingDraftsReady();
    await flush();

    // Pasted image: bytes in IDB + session, node synchronously in this draft's
    // keyed live runtime.
    const imageWrite = m.store.startImageWrite();
    const pasted = await imageWrite.put(bytesOf([10, 11, 12]));
    imageWrite.end();
    m.draft.useLandingDraftStore.setState({
      drafts: [
        makeDraft(m, { id: "live", content: EMPTY_DOC, lastTouchedAt: 1 }),
      ],
      activeDraftId: "live",
    });
    const runtime = m.runtime.draftRuntimeRegistry.getOrHydrate("live");
    if (runtime === null) throw new Error("expected live draft runtime");
    runtime.setSnapshot(docWithImages(imageNode(pasted, 3)), null);

    // An unrelated, image-free draft is closed → triggers a reconcile.
    m.draft.useLandingDraftStore.setState({
      drafts: [
        makeDraft(m, { id: "live", content: EMPTY_DOC, lastTouchedAt: 1 }),
        makeDraft(m, { id: "other", content: EMPTY_DOC, lastTouchedAt: 2 }),
      ],
      activeDraftId: "other",
    });
    m.draft.useLandingDraftStore.getState().closeDraft("other");
    await m.gc.reconcile();
    await flush();

    // Live-editor membership keeps it a root: bytes AND session entry survive.
    expect(await m.store.imageHashKeys()).toContain(pasted);
    expect(m.store.sessionObjectUrl(pasted)).not.toBeNull();
  });

  it("[C2] the paste→insert window: a session-only hash keeps its IDB bytes through a reconcile", async () => {
    const m = await loadModules({ desktop: true });
    m.gc.markLandingDraftsReady();
    await flush();

    // Bytes stored (IDB + session) by a write its caller ended without inserting
    // the node: the hash is in neither the persisted drafts nor the live editor,
    // and no write holds it, so the session alone stands between it and a sweep.
    const imageWrite = m.store.startImageWrite();
    const pasted = await imageWrite.put(bytesOf([20, 21, 22]));
    imageWrite.end();

    await m.gc.reconcile();
    await flush();

    // The session is a delete-root: the bytes must NOT be collected (no data
    // loss). The session entry itself may be released, which is harmless.
    expect(await m.store.imageHashKeys()).toContain(pasted);
  });

  it("[C2] a paste landing DURING reconcile's IDB read is protected from deletion", async () => {
    const m = await loadModules({ desktop: true });
    m.gc.markLandingDraftsReady();
    await flush();

    // Gate the keys() read so it resolves only after we release it — modelling a
    // paste whose image write lands DURING reconcile's `await imageHashKeys()`. The
    // one-shot override delegates back to the default mock impl (which reads the
    // current data) once released.
    let releaseKeys: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseKeys = resolve;
    });
    const realKeys = m.idb.keys;
    vi.mocked(m.idb.keys).mockImplementationOnce(() =>
      gate.then(() => realKeys(m.store.imageStore())),
    );

    const reconcilePromise = m.gc.reconcile();
    // Reconcile is now parked on the gated keys(). A paste completes: bytes land in
    // IDB + session, but the node is NOT inserted, so the hash is in neither the
    // persisted drafts nor the live editor.
    const imageWrite = m.store.startImageWrite();
    const pasted = await imageWrite.put(bytesOf([40, 41, 42]));
    imageWrite.end();
    releaseKeys();
    await reconcilePromise;
    await flush();

    // The fix snapshots the session/live roots AFTER the await, so the just-pasted
    // bytes are protected even though they were not referenced when reconcile
    // started. (Pre-fix, the pre-await snapshot missed them and they were reaped.)
    expect(await m.store.imageHashKeys()).toContain(pasted);
  });

  it("deletes orphan bytes once the sweep is unblocked (session empty)", async () => {
    const m = await loadModules({ desktop: true });
    // [B2] The deleting sweep only runs once the roots are trustworthy; mounting
    // the landing editor unblocks it. (The cold-start deferral itself — no delete
    // while untrustworthy — is covered separately.)
    m.gc.markLandingEditorMounted();
    await m.idb.set("orphan", bytesOf([1]), m.store.imageStore());
    m.gc.markLandingDraftsReady();
    await flush();
    await m.gc.reconcile();
    await flush();

    expect(await m.store.imageHashKeys()).not.toContain("orphan");
  });

  it("restores bytes whose hash gains a root INSIDE the delete's own transaction hop (DRIVE RED)", async () => {
    const m = await loadModules({ desktop: true });
    // Restored-from-disk bytes: no session entry, so the sweep's own snapshot
    // correctly calls them an orphan. This is the shape with no second copy
    // anywhere - a local paste that was never uploaded or published has no host
    // mirror and no cloud blob to re-fetch from, so a wrong delete is final.
    //
    // Seeded and armed BEFORE the gates that start a sweep: which sweep does
    // the deleting is not the subject, and tying the test to how many awaits
    // `reconcile` happens to have makes it a timing fixture.
    const hash = "restored-raced";
    await m.idb.set(hash, bytesOf([5, 6, 7, 8]), m.store.imageStore());

    // The acquisition lands where no caller-side check can see it: after the
    // sweep read the roots, inside the delete's own hop.
    const realDel = m.idb.del;
    vi.mocked(m.idb.del).mockImplementationOnce(async (key) => {
      m.draft.useLandingDraftStore.setState({
        drafts: [
          makeDraft(m, {
            id: "draft-late",
            content: docWithImages(imageNode(hash, 4)),
            lastTouchedAt: 1,
          }),
        ],
        activeDraftId: "draft-late",
      });
      await realDel(key, m.store.imageStore());
    });

    m.gc.markLandingEditorMounted();
    m.gc.markLandingDraftsReady();
    await flush();
    await m.gc.reconcile();
    await flush();

    // Deleted, then put back: the draft that now names this hash renders.
    expect(await m.store.imageHashKeys()).toContain(hash);
    expect(m.store.hasLandingImageBytes(hash)).toBe(true);
    expect(await m.store.getImageBytes(hash)).toEqual(bytesOf([5, 6, 7, 8]));
  });

  it("serializes two reclaims of one hash so neither takes the other's copy (DRIVE RED)", async () => {
    // Sweeps are debounced, not serialized, so two of them can reach the same
    // orphan. Custody is keyed by hash, so the first to finish deleted the
    // entry the second was still relying on - its reader answered `undefined`
    // mid-restore, and a restore that then failed left no copy anywhere while
    // the presence set still said present.
    const m = await loadModules({ desktop: true });
    const hash = "restored-two-sweeps";
    const bytes = bytesOf([1, 1, 2, 3, 5, 8]);
    await m.idb.set(hash, bytes, m.store.imageStore());

    // Hold the delete open so the second reclaim starts while the first is
    // still inside its own.
    let releaseDelete: () => void = () => undefined;
    const deleteGate = new Promise<void>((resolve) => {
      releaseDelete = resolve;
    });
    let deletes = 0;
    // Writes the deletion itself rather than delegating back to `m.idb.del` -
    // that IS this mock, so a persistent implementation calling it recurses
    // until the worker dies. (`mockImplementationOnce` elsewhere falls through
    // to the base implementation, which is why those delegate safely.)
    vi.mocked(m.idb.del).mockImplementation(async (key, store) => {
      // BYTE deletes only: reclaiming also retires the hash's measured size,
      // which is a delete against a different database through this same spy.
      if (idb.dbNameOf(store).endsWith(":landing-images")) {
        deletes += 1;
      }
      await deleteGate;
      idb.dataFor(store).delete(idbStringKey(key));
    });

    m.gc.markLandingEditorMounted();
    m.gc.markLandingDraftsReady();
    await flush();

    const first = m.store.reclaimImageBytes(hash, () => false);
    const second = m.store.reclaimImageBytes(hash, () => false);
    // The second JOINS rather than opening its own delete.
    expect(second).toBe(first);
    releaseDelete();

    expect(await first).toBe("reclaimed");
    expect(await second).toBe("reclaimed");
    expect(deletes).toBe(1);
    expect(m.store.reclaimCustodyHashesForTests()).toEqual([]);
  });

  it("a retry hydration cannot resurrect a measurement a reclaim retired (DRIVE RED)", async () => {
    // Retiring the measured size with the bytes is only worth anything if
    // nothing can put it back. The size rows are read as a SNAPSHOT, so a
    // hydration retry - armed by a transient enumeration failure - can be
    // holding rows from before a reclaim and import them after it commits.
    // The hash then measures its old length with no bytes behind it, and the
    // budget charges an absent root for space nothing occupies: enough of
    // them and an ordinary paste is refused.
    const m = await loadModules({ desktop: true });
    m.gc.markLandingEditorMounted();
    m.gc.markLandingDraftsReady();
    await flush();

    const imageWrite = m.store.startImageWrite();
    const hash = await imageWrite.put(bytesOf([1, 2, 3, 4]));
    imageWrite.end();
    m.store.releaseSession(hash);
    expect(m.store.measuredLandingImageSize(hash)).toBe(4);

    // The cold-start hydration failed once, so readiness is off and the
    // sweep's retry is armed - the state this race needs.
    m.store.setLandingImageSizesHydratedForTests(false);

    let openRows: () => void = () => undefined;
    const rowsGate = new Promise<void>((resolve) => {
      openRows = resolve;
    });
    vi.mocked(m.idb.entries).mockImplementationOnce(async (store: unknown) => {
      // Rows as of NOW - before the reclaim below - then held.
      const rows = Array.from(idb.dataFor(store).entries());
      await rowsGate;
      return rows;
    });

    const hydrating = m.store.ensureMeasuredImageSizes();
    // The reclaim commits while that read is in flight.
    expect(await m.store.reclaimImageBytes(hash, () => false)).toBe(
      "reclaimed",
    );
    expect(m.store.measuredLandingImageSize(hash)).toBeNull();

    openRows();
    await hydrating;

    expect(m.store.measuredLandingImageSize(hash)).toBeNull();
    expect(m.store.hasLandingImageBytes(hash)).toBe(false);

    // A size imported for bytes that are gone would also make a put of the same
    // bytes skip writing its row, leaving a stored image with none.
    expect(storedSizeRow(hash)).toBeUndefined();
    const rewrite = m.store.startImageWrite();
    await rewrite.put(bytesOf([1, 2, 3, 4]));
    rewrite.end();
    await flush();
    expect(storedSizeRow(hash)).toBe(4);
  });

  it("still reclaims a genuine orphan when no root appears (positive control)", async () => {
    const m = await loadModules({ desktop: true });
    m.gc.markLandingEditorMounted();
    const hash = "restored-unraced";
    await m.idb.set(hash, bytesOf([9, 10]), m.store.imageStore());
    m.gc.markLandingDraftsReady();
    await flush();

    await m.gc.reconcile();
    await flush();

    expect(await m.store.imageHashKeys()).not.toContain(hash);
    expect(m.store.hasLandingImageBytes(hash)).toBe(false);
  });

  it("empty close deletes the draft and reclaims unreferenced session bytes", async () => {
    const m = await loadModules({ desktop: true });
    m.gc.markLandingEditorMounted();
    m.gc.markLandingDraftsReady();
    await flush();

    const imageWrite = m.store.startImageWrite();
    const hash = await imageWrite.put(bytesOf([30, 31, 32]));
    imageWrite.end();
    m.draft.useLandingDraftStore.setState({
      drafts: [
        makeDraft(m, {
          id: "d1",
          content: EMPTY_DOC,
          lastTouchedAt: 1,
        }),
      ],
      activeDraftId: "d1",
    });
    expect(m.store.sessionObjectUrl(hash)).not.toBeNull();

    m.draft.useLandingDraftStore.getState().closeDraft("d1");
    expect(m.draft.useLandingDraftStore.getState().drafts).toEqual([]);

    await m.gc.reconcile();
    await flush();
    expect(m.store.sessionObjectUrl(hash)).toBeNull();
    expect(await m.store.imageHashKeys()).toContain(hash);

    await m.gc.reconcile();
    await flush();
    expect(await m.store.imageHashKeys()).not.toContain(hash);
  });

  it("retained close keeps image bytes by hash through reconcile", async () => {
    const m = await loadModules({ desktop: true });
    m.gc.markLandingEditorMounted();
    m.gc.markLandingDraftsReady();
    await flush();

    const bytes = bytesOf([30, 31, 32]);
    const imageWrite = m.store.startImageWrite();
    const hash = await imageWrite.put(bytes);
    imageWrite.end();
    m.draft.useLandingDraftStore.setState({
      drafts: [
        makeDraft(m, {
          id: "d1",
          content: docWithImages(imageNode(hash, 5)),
          lastTouchedAt: 1,
        }),
      ],
      activeDraftId: "d1",
    });

    m.draft.useLandingDraftStore.getState().closeDraft("d1");
    expect(m.draft.useLandingDraftStore.getState().drafts[0]?.closed).toBe(
      true,
    );

    await m.gc.reconcile();
    await flush();
    await m.gc.reconcile();
    await flush();

    expect(await m.store.imageHashKeys()).toContain(hash);
    const stored = await m.store.getImageBytes(hash);
    expect(stored).toBeDefined();
    if (stored === undefined) return;
    expect(Array.from(stored)).toEqual(Array.from(bytes));
    const recomputed = await sha256Hex(stored);
    expect(recomputed).toBe(hash);
  });

  describe("browser drafts of accounts that are not loaded", () => {
    const ORPHAN_HASH = "e".repeat(64);
    const OWNER_A = "gc-owner-a";
    const OWNER_B = "gc-owner-b";

    async function bindOwner(userId: string | null): Promise<void> {
      const { useAuthStore } = await import("@/stores/auth/auth-store");
      useAuthStore.setState(
        userId === null
          ? { status: "signed-out", profile: null, contextMetadata: null }
          : {
              status: "signed-in",
              profile: { userId, userName: userId, email: "" },
              contextMetadata: { userId, username: userId },
            },
      );
    }

    /** Bytes in the durable store only: no write holds them and no session entry roots them. */
    async function storeDurableImage(
      m: Modules,
      bytes: Uint8Array<ArrayBuffer>,
    ): Promise<string> {
      const write = m.store.startImageWrite();
      const hash = await write.put(bytes);
      write.end();
      m.store.releaseSession(hash);
      return hash;
    }

    async function expectImageReads(
      m: Modules,
      hash: string,
      bytes: Uint8Array<ArrayBuffer>,
    ): Promise<void> {
      const read = await m.store.getImageBytes(hash);
      expect(read === undefined ? [] : Array.from(read)).toEqual(
        Array.from(bytes),
      );
    }

    function saveDraftWithImage(m: Modules, id: string, hash: string): void {
      const store = m.draft.useLandingDraftStore.getState();
      store.createDraftWithId(id, null);
      store.setDraftContent(id, docWithImages(imageNode(hash, 3)), null);
    }

    it("keeps an unloaded account's image through another account's sweep, while a hash no entry names is collected", async () => {
      const m = await loadModules({ desktop: false });
      const bytes = bytesOf([61, 62, 63]);
      await bindOwner(OWNER_A);
      const hash = await storeDurableImage(m, bytes);
      saveDraftWithImage(m, "a-image", hash);
      await m.idb.set(ORPHAN_HASH, bytesOf([9]), m.store.imageStore());

      await bindOwner(OWNER_B);
      expect(m.draft.useLandingDraftStore.getState().drafts).toEqual([]);
      m.gc.markLandingDraftsReady();
      await m.gc.reconcile();

      const keys = await m.store.imageHashKeys();
      expect(keys).not.toContain(ORPHAN_HASH);
      expect(keys).toContain(hash);

      await bindOwner(OWNER_A);
      expect(
        m.draft.useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual(["a-image"]);
      await expectImageReads(m, hash, bytes);
    });

    it("keeps a shared-entry row's image until its account adopts the row, and reads it after", async () => {
      const m = await loadModules({ desktop: false });
      const { moveOwnerEntryToSharedEntry } =
        await import("@/stores/home/__tests__/shared-landing-entry.fixture");
      const bytes = bytesOf([71, 72, 73]);
      await bindOwner("gc-seeding-owner");
      const hash = await storeDurableImage(m, bytes);
      saveDraftWithImage(m, "old-image", hash);
      moveOwnerEntryToSharedEntry(
        "gc-seeding-owner",
        m.draft.LANDING_DRAFT_PERSIST_KEY,
      );
      await bindOwner(null);
      await m.idb.set(ORPHAN_HASH, bytesOf([9]), m.store.imageStore());
      expect(m.draft.useLandingDraftStore.getState().drafts).toEqual([]);

      m.gc.markLandingDraftsReady();
      await m.gc.reconcile();

      const before = await m.store.imageHashKeys();
      expect(before).not.toContain(ORPHAN_HASH);
      expect(before).toContain(hash);

      await bindOwner(OWNER_A);
      expect(
        m.draft.useLandingDraftStore.getState().drafts.map(({ id }) => id),
      ).toEqual(["old-image"]);
      await m.gc.reconcile();
      await expectImageReads(m, hash, bytes);
    });
  });

  // Budget admission tests live in landing-image-budget.test.ts (canonical
  // service). GC no longer owns reserveLandingImageBudget.

  it("browser readies the sweep automatically after synchronous hydration", async () => {
    const m = await loadModules({ desktop: false });
    // The draft store's module-bottom hook queued the ready microtask on import.
    await flush();

    expect(m.gc.landingDraftsReady()).toBe(true);
  });

  it("a partial image write failure rolls back failed presence and reclaims the successful sibling orphan", async () => {
    // Real scheduleLandingImageReconcile + reconcile (not a no-op mock): after a
    // multi-image ingest where one image write rejects, the failed hash must not
    // report present without durable bytes, and the successful sibling's now-
    // unreferenced IDB bytes must be reclaimed by the two-phase reconcile chain.
    const m = await loadModules({ desktop: false });
    await flush();
    expect(m.gc.landingDraftsReady()).toBe(true);

    // Empty live roots (no drafts, no live runtime mirror - loadModules already
    // reset draftRuntimeRegistry and this test never attaches one) so a
    // successful put with no editor node is unreferenced and eligible for
    // reclaim — the same shape as Promise.all multi-file attach after
    // onRejected (no nodes inserted).
    m.draft.useLandingDraftStore.setState({
      drafts: [],
      activeDraftId: null,
    });

    const successBytes = bytesOf([11, 11, 11]);
    const failBytes = bytesOf([22, 22, 22]);
    const successHashExpected = await sha256Hex(successBytes);
    const failedHash = await sha256Hex(failBytes);

    // Reject by content hash so the failure is deterministic even if callers
    // ever switch to concurrent image writes (call-count races which write fails).
    vi.mocked(m.idb.set).mockImplementation((key, value, store) => {
      const hash = idbStringKey(key);
      if (hash === failedHash && value instanceof Uint8Array) {
        return Promise.reject(new Error("idb write failed"));
      }
      idb.dataFor(store).set(hash, value);
      return Promise.resolve();
    });

    // One write for the batch, which the ingest's rejected path ends.
    const imageWrite = m.store.startImageWrite();
    const successHash = await imageWrite.put(successBytes);
    expect(successHash).toBe(successHashExpected);
    await expect(imageWrite.put(failBytes)).rejects.toThrow("idb write failed");
    imageWrite.end();

    // (a) Failed hash is NOT left present with no durable bytes (image write rollback).
    expect(m.store.hasLandingImageBytes(failedHash)).toBe(false);
    expect(await m.store.imageHashKeys()).not.toContain(failedHash);
    expect(m.store.sessionObjectUrl(failedHash)).toBeNull();
    // Successful sibling is still durable + session-cached (no node inserted).
    expect(m.store.hasLandingImageBytes(successHash)).toBe(true);
    expect(await m.store.imageHashKeys()).toContain(successHash);
    expect(m.store.sessionObjectUrl(successHash)).not.toBeNull();

    // (b) Real scheduler: onRejected would schedule reconcile. First sweep
    // releases the unreferenced session entry and schedules a follow-up; the
    // follow-up reclaims the now-unprotected IDB bytes.
    m.gc.scheduleLandingImageReconcile();
    await vi.advanceTimersByTimeAsync(250);
    await flush();
    expect(m.store.sessionObjectUrl(successHash)).toBeNull();
    expect(await m.store.imageHashKeys()).toContain(successHash);

    await vi.advanceTimersByTimeAsync(250);
    await flush();
    expect(await m.store.imageHashKeys()).not.toContain(successHash);
    expect(m.store.hasLandingImageBytes(successHash)).toBe(false);

    // Restore a working set so later cases (same idb mock module) are not poisoned.
    vi.mocked(m.idb.set).mockImplementation((key, value, store) => {
      idb.dataFor(store).set(idbStringKey(key), value);
      return Promise.resolve();
    });
  });

  it("a hash an open write holds survives the release-then-reclaim chain until the write ends", async () => {
    const m = await loadModules({ desktop: true });
    m.draft.useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    m.gc.markLandingDraftsReady();
    m.gc.markLandingEditorMounted();
    await flush();

    const imageWrite = m.store.startImageWrite();
    const hash = await imageWrite.put(bytesOf([61, 62, 63]));

    m.gc.scheduleLandingImageReconcile();
    await vi.advanceTimersByTimeAsync(250);
    await flush();
    m.gc.scheduleLandingImageReconcile();
    await vi.advanceTimersByTimeAsync(250);
    await flush();
    expect(m.store.sessionObjectUrl(hash)).not.toBeNull();
    expect(await m.store.imageHashKeys()).toContain(hash);

    imageWrite.end();
    m.gc.scheduleLandingImageReconcile();
    await vi.advanceTimersByTimeAsync(250);
    await flush();
    await vi.advanceTimersByTimeAsync(250);
    await flush();
    expect(m.store.sessionObjectUrl(hash)).toBeNull();
    expect(await m.store.imageHashKeys()).not.toContain(hash);
  });

  it("[B1+B2] later empty-inbound guard preserves roots; mount then reaps unreferenced restored bytes", async () => {
    // Real projection → GC seam (no stubbed gates): the first empty desktop
    // hydrate is authoritative and opens readiness, but NOT the deletion gate.
    // After a live draft exists, a later spurious empty inbound preserves its
    // roots. markLandingEditorMounted then opens the deletion gate and reaps
    // genuine orphans while keeping the live draft's bytes.
    const m = await loadModules({ desktop: true });
    m.draft.applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    await flush();
    expect(m.gc.landingDraftsReady()).toBe(true);

    await m.idb.set("keep", bytesOf([1, 1, 1]), m.store.imageStore());
    await m.idb.set("orphan", bytesOf([2, 2, 2]), m.store.imageStore());

    m.draft.useLandingDraftStore.setState({
      drafts: [
        makeDraft(m, {
          id: "alive",
          content: docWithImages(imageNode("keep", 3)),
          lastTouchedAt: 1,
        }),
      ],
      activeDraftId: "alive",
    });

    // Later spurious empty inbound: B1 preserves the live draft.
    m.draft.applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    await flush();

    expect(m.gc.landingDraftsReady()).toBe(true);
    expect(m.draft.useLandingDraftStore.getState().drafts).toHaveLength(1);
    expect(await m.store.imageHashKeys()).toContain("keep");
    expect(await m.store.imageHashKeys()).toContain("orphan");

    // Mount: B2 deletion gate opens → orphan reaped, keep survives.
    m.gc.markLandingEditorMounted();
    await vi.advanceTimersByTimeAsync(250);
    await flush();

    expect(m.gc.landingDraftsReady()).toBe(true);
    const keys = await m.store.imageHashKeys();
    expect(keys).toContain("keep");
    expect(keys).not.toContain("orphan");
  });
});
