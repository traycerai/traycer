import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { setImmediate as waitImmediate } from "node:timers/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import { hexHashesIn } from "../../draft-images/draft-image-store";
import type {
  JsonValue,
  PerWindowLandingDraft,
  PerWindowSnapshot,
} from "../../../ipc-contracts/window-types";
import { DesktopAuthSession } from "../../auth/desktop-auth-session";
import { DesktopStateAdmissions } from "../../desktop-state/desktop-state-admissions";
import { newPendingIndexWriteId } from "../../desktop-state/pending-index-write";
import { PerWindowState, type PerWindowStateChange } from "../per-window-state";
import { DesktopStateStore } from "../desktop-state-store";
import { isRecord } from "../../browser-view/guards";

// Faults at the fs boundary. Everything not overridden passes through to the
// real filesystem; the store's durable temp write opens its file with `open`.
const faults = vi.hoisted(() => ({
  tempOpenFailures: 0,
  readFailures: 0,
  setAsideFailures: 0,
  tempOpens: 0,
  reads: 0,
  holdRead: null as Promise<void> | null,
  syncDirectory: null as (() => Promise<void>) | null,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof actual.open = (path, ...rest) => {
    if (String(path).endsWith(".tmp")) {
      faults.tempOpens += 1;
      if (faults.tempOpenFailures > 0) {
        faults.tempOpenFailures -= 1;
        // Named like Node's own error, which names the file.
        return Promise.reject(
          new Error(`injected write failure, open '${String(path)}'`),
        );
      }
    }
    // The state file's directory is opened only to sync a finished rename.
    if (faults.syncDirectory !== null && !String(path).endsWith(".tmp"))
      return faults.syncDirectory().then(() => actual.open(path, ...rest));
    return actual.open(path, ...rest);
  };
  const readFileWithFaults = ((path: string, options: "utf8") => {
    if (String(path).endsWith("desktop-windows.json")) faults.reads += 1;
    if (
      String(path).endsWith("desktop-windows.json") &&
      faults.readFailures > 0
    ) {
      faults.readFailures -= 1;
      const error: NodeJS.ErrnoException = new Error(
        `injected EIO, open '${String(path)}'`,
      );
      error.code = "EIO";
      if (faults.holdRead !== null)
        return faults.holdRead.then(() => {
          throw error;
        });
      return Promise.reject(error);
    }
    return actual.readFile(path, options);
  }) as typeof actual.readFile;
  // Mirror the stubs onto `default` too - vite/esbuild CJS interop can read
  // `default.open`, and a spread of the real namespace would otherwise leave
  // the un-mocked implementation reachable there.
  const rename: typeof actual.rename = (from, to) => {
    if (
      String(to).includes("desktop-windows.unreadable-") &&
      faults.setAsideFailures > 0
    ) {
      faults.setAsideFailures -= 1;
      const error: NodeJS.ErrnoException = new Error(
        `injected EACCES, rename '${String(from)}' -> '${String(to)}'`,
      );
      error.code = "EACCES";
      return Promise.reject(error);
    }
    return actual.rename(from, to);
  };
  const mocked = { ...actual, open, readFile: readFileWithFaults, rename };
  return { ...mocked, default: mocked };
});

const logger = {
  warn: vi.fn(),
  error: vi.fn(),
};

function snapshotWithTab(tabId: string, name: string): PerWindowSnapshot {
  return {
    epicTabs: [{ id: tabId, epicId: "epic-a", name }],
    activeTabId: tabId,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
  };
}

function draft(id: string): PerWindowLandingDraft {
  return {
    id,
    content: { type: "doc" },
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    workspace: null,
    closed: null,
  };
}

/** The store's write batch, as main runs it. */
const WRITE_BATCH_MS = 100;

/** Lets the store's write batch end, then answers with the write. */
async function afterBatch<T>(pending: Promise<T>): Promise<T> {
  pending.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS);
  return pending;
}

async function reopenedNames(path: string): Promise<Record<string, string>> {
  const reopened = new DesktopStateStore({ filePath: path, logger });
  await reopened.load();
  return Object.fromEntries(
    Object.entries(reopened.getWindowSnapshots()).map(
      ([windowId, snapshot]) => [windowId, snapshot.epicTabs[0]?.name ?? ""],
    ),
  );
}

let tempDir: string;
let filePath: string;

beforeEach(async () => {
  faults.tempOpenFailures = 0;
  faults.readFailures = 0;
  faults.setAsideFailures = 0;
  faults.tempOpens = 0;
  faults.reads = 0;
  faults.holdRead = null;
  faults.syncDirectory = null;
  tempDir = await mkdtemp(join(tmpdir(), "traycer-desktop-state-store-"));
  filePath = join(tempDir, "desktop-windows.json");
  logger.warn.mockClear();
  logger.error.mockClear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(tempDir, { recursive: true, force: true });
});

describe("DesktopStateStore writes", () => {
  it("holds a pending return through a failed write and duplicate window copies", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const stop = store.bindClearFence(ledger);
    const row = { ...draft("returned"), closed: true };
    const lookup = () => store.lookupPendingLandingReturn("alice", row.id);
    const snapshot = {
      ...snapshotWithTab("tab-a", "Alpha"),
      landingDrafts: [row],
    };
    try {
      await store.mountLandingAccount(
        credentialAccountHash("alice"),
        () => true,
        () => true,
      );
      expect(lookup().kind).toBe("absent");
      faults.tempOpenFailures = 1;
      await expect(
        afterBatch(store.setWindowSnapshots({ a: snapshot }, [], null)),
      ).rejects.toThrow();
      expect(lookup().kind).toBe("held");
      await store.flush();
      expect(lookup()).toEqual({
        kind: "saved",
        windowId: "a",
        saved: row,
        live: row,
      });
      expect(store.lookupPendingLandingReturn("bob", row.id).kind).toBe("held");

      const duplicate = store.setWindowSnapshots(
        { b: { ...snapshotWithTab("tab-b", "Beta"), landingDrafts: [row] } },
        [],
        null,
      );
      expect(lookup().kind).toBe("held");
      await afterBatch(duplicate);
      await store.flush();
      expect(store.durableWindowSnapshots()?.b?.landingDrafts).toEqual([row]);
      expect(lookup().kind).toBe("held");
    } finally {
      stop();
      await store.flush();
    }
  });

  // The account mounts with the row already in its saved section.
  const storeWithSentDraft = async () => {
    const alice = credentialAccountHash("alice");
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const row = { ...draft("sent"), closed: true };
    const holding = {
      ...snapshotWithTab("tab-a", "Alpha"),
      landingDrafts: [row],
    };
    const without = { ...holding, landingDrafts: [] };
    const elsewhere = (name: string) => ({ b: snapshotWithTab("tab-b", name) });
    const mounted = async () => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      store.bindClearFence(ledger);
      await store.mountLandingAccount(
        alice,
        () => true,
        () => true,
      );
      return store;
    };
    const seed = await mounted();
    await afterBatch(seed.setWindowSnapshots({ a: holding }, [], null));
    await seed.flush();

    const store = await mounted();
    const lookup = () => store.lookupPendingLandingReturn("alice", row.id);
    const saved = { kind: "saved", windowId: "a", saved: row, live: row };
    const saves: Promise<void>[] = [];
    const save = (entries: Readonly<Record<string, PerWindowSnapshot>>) => {
      saves.push(store.setWindowSnapshots(entries, [], null));
    };
    return { store, lookup, saved, saves, save, holding, without, elsewhere };
  };

  it("answers for a landing draft during a save only when no save can change the answer", async () => {
    const { store, lookup, saved, saves, save, holding, without, elsewhere } =
      await storeWithSentDraft();
    save(elsewhere("Beta"));
    expect(lookup()).toEqual(saved);
    let writing = store.flush();
    expect(store.durableWindowSnapshots()).toBeNull();
    expect(lookup()).toEqual(saved);

    // The batch being written still holds the row its window just lost.
    save({ a: without });
    expect(lookup().kind).toBe("held");
    await writing;
    await store.flush();
    expect(lookup()).toEqual({ kind: "absent" });

    save(elsewhere("Gamma"));
    expect(lookup()).toEqual({ kind: "absent" });
    writing = store.flush();
    expect(store.durableWindowSnapshots()).toBeNull();
    expect(lookup()).toEqual({ kind: "absent" });

    save({ a: holding });
    expect(lookup().kind).toBe("held");
    await writing;
    await store.flush();
    await Promise.all(saves);
    expect(lookup()).toEqual(saved);
  });

  // Windows has no directory sync to hold or fail.
  it.skipIf(process.platform === "win32")(
    "answers for a landing draft between a save's rename and its sync, not after a failed sync",
    async () => {
      const { store, lookup, saved, saves, save, elsewhere } =
        await storeWithSentDraft();
      // Renamed but not yet synced: the file holds this batch or the last one.
      const syncing = Promise.withResolvers<void>();
      const synced = Promise.withResolvers<void>();
      faults.syncDirectory = () => {
        syncing.resolve();
        return synced.promise;
      };
      save(elsewhere("Delta"));
      const writing = store.flush();
      await syncing.promise;
      expect(store.durableWindowSnapshots()).toBeNull();
      expect(lookup()).toEqual(saved);
      expect(store.lookupPendingLandingReturn("alice", "removed")).toEqual({
        kind: "absent",
      });
      synced.resolve();
      await writing;

      // A failed sync leaves the file open until a later write succeeds.
      faults.syncDirectory = () => Promise.reject(new Error("injected EIO"));
      save(elsewhere("Epsilon"));
      await expect(
        Promise.all([store.flush(), saves.at(-1)]),
      ).rejects.toThrow();
      expect(lookup().kind).toBe("held");
      faults.syncDirectory = null;
      await store.flush();
      expect(lookup()).toEqual(saved);
    },
  );

  it("keeps a legacy recovery offer undecided until its owner is durably known", async () => {
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    const row = draft("returning-draft");
    const offer = {
      windowId: "window-a",
      draftId: row.id,
      fingerprint: landingDraftContentFingerprint(row.content),
    };
    await afterBatch(
      seed.setWindowSnapshot(offer.windowId, {
        ...snapshotWithTab("tab-a", "Alpha"),
        landingDrafts: [row],
      }),
    );
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    expect(store.hasDurableLandingRecoveryOffer("alice", offer)).toBe(true);
    store.isolateLanding();
    expect(store.hasDurableLandingRecoveryOffer("alice", offer)).toBeNull();

    const claim = store.claimUnclaimedLanding(credentialAccountHash("alice"));
    expect(store.hasDurableLandingRecoveryOffer("alice", offer)).toBeNull();
    await afterBatch(claim);
    await store.flush();

    const cold = new DesktopStateStore({ filePath, logger });
    faults.readFailures = 1;
    await cold.load();
    cold.isolateLanding();
    expect(cold.hasDurableLandingRecoveryOffer("alice", offer)).toBeNull();
    await afterBatch(cold.setWindowSnapshots({}, [], null));
    await cold.flush();
    expect(cold.hasDurableLandingRecoveryOffer("alice", offer)).toBe(true);
    expect(cold.hasDurableLandingRecoveryOffer("bob", offer)).toBe(false);
    expect(
      cold.hasDurableLandingRecoveryOffer("alice", {
        ...offer,
        fingerprint: landingDraftContentFingerprint(null),
      }),
    ).toBe(false);
    expect(
      cold.hasDurableLandingRecoveryOffer("alice", {
        ...offer,
        windowId: "window-b",
      }),
    ).toBe(false);
  });

  it("keeps a route selected before the claiming account mounts", async () => {
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    const row = draft("claimed-draft");
    await afterBatch(
      seed.setWindowSnapshot("window-a", {
        ...snapshotWithTab("tab-a", "Alpha"),
        landingDrafts: [row],
        activeLandingDraftId: row.id,
        activeRoute: "/",
      }),
    );
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const stop = store.bindClearFence(ledger);
    try {
      store.isolateLanding();
      const claim = store.claimUnclaimedLanding(credentialAccountHash("alice"));
      const selected = store.setWindowSnapshot("window-a", {
        ...snapshotWithTab("tab-a", "Alpha"),
        activeRoute: "/epics/epic-e",
      });
      await afterBatch(claim);
      await afterBatch(selected);
      await store.flush();
      await store.mountLandingAccount(
        credentialAccountHash("alice"),
        () => true,
        () => true,
      );
      expect(store.getWindowSnapshots()["window-a"]).toMatchObject({
        activeRoute: "/epics/epic-e",
        landingDrafts: [{ id: row.id }],
      });
    } finally {
      stop();
      await store.flush();
    }
  });

  it("keeps a retired account's pending legacy claim, for its return alone", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const row = draft("legacy-draft");
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    await afterBatch(
      seed.setWindowSnapshot("window-a", {
        ...snapshotWithTab("tab-a", "Alpha"),
        epicTabs: [],
        activeTabId: null,
        landingDrafts: [row],
        activeLandingDraftId: row.id,
      }),
    );
    const mounted = async (hash: string) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      store.isolateLanding();
      const ledger = unreadLedger();
      ledger.read({ generation: 0, cutoff: 0 });
      const stop = store.bindClearFence(ledger);
      await store.mountLandingAccount(
        hash,
        () => true,
        () => true,
      );
      return { store, stop };
    };
    const holdsLegacy = (store: DesktopStateStore) =>
      JSON.stringify(store.getWindowSnapshots()).includes(row.id);

    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.isolateLanding();
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const stop = store.bindClearFence(ledger);
    try {
      // Alice's claim is queued behind the write batch when she retires.
      const claim = store.claimUnclaimedLanding(alice);
      const retired = store.retireAccount(alice);
      await afterBatch(Promise.all([claim, retired]));
      await store.flush();
    } finally {
      stop();
    }

    expect(
      JSON.parse(await readFile(filePath, "utf8")).landingByAccount[alice],
    ).toMatchObject({
      windows: {
        "window-a": {
          landingDrafts: [{ id: row.id }],
          activeLandingDraftId: row.id,
        },
      },
    });

    await store.mountLandingAccount(
      bob,
      () => true,
      () => true,
    );
    expect(holdsLegacy(store)).toBe(false);
    const coldBob = await mounted(bob);
    expect(holdsLegacy(coldBob.store)).toBe(false);
    coldBob.stop();
    await coldBob.store.flush();

    store.resumeAccount(alice);
    await store.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(store.getWindowSnapshots()["window-a"]).toMatchObject({
      landingDrafts: [{ id: row.id }],
      activeLandingDraftId: row.id,
    });
    const coldAlice = await mounted(alice);
    expect(coldAlice.store.getWindowSnapshots()["window-a"]).toMatchObject({
      landingDrafts: [{ id: row.id }],
      activeLandingDraftId: row.id,
    });
    coldAlice.stop();
    await coldAlice.store.flush();
  });

  it("acknowledges a repeated window update with the saved revision and bytes", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const state = new PerWindowState(store);
    faults.tempOpenFailures = 1;
    await expect(
      afterBatch(state.update("window-a", { activeRoute: "/epics" })),
    ).rejects.toThrow();
    const first = await afterBatch(
      state.update("window-a", { activeRoute: "/epics" }),
    );
    expect(first.revision).toBe(1);
    const saved = await readFile(filePath);
    const writes = faults.tempOpens;

    await expect(
      afterBatch(state.update("window-a", { activeRoute: "/epics" })),
    ).resolves.toEqual(first);

    expect(faults.tempOpens).toBe(writes);
    expect(await readFile(filePath)).toEqual(saved);
  });

  it("keeps equivalent window JSON in its original formatting after relaunch", async () => {
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    await afterBatch(
      new PerWindowState(seed).update("window-a", { activeRoute: "/epics" }),
    );
    const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
    const compact = JSON.stringify(parsed);
    await writeFile(filePath, compact);
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const writes = faults.tempOpens;

    const restored = store.getWindowSnapshots()["window-a"];
    if (restored === undefined) throw new Error("window missing");
    await afterBatch(store.setWindowSnapshot("window-a", restored));

    expect(faults.tempOpens).toBe(writes);
    expect(await readFile(filePath, "utf8")).toBe(compact);
  });

  it("logs no profile path when the state file cannot be read, set aside or saved", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await afterBatch(
      seeded.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    );
    faults.readFailures = 1;
    await new DesktopStateStore({ filePath, logger }).load();
    await writeFile(filePath, "not json");
    faults.setAsideFailures = 1;
    await new DesktopStateStore({ filePath, logger }).load();
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    faults.tempOpenFailures = 1;
    await expect(
      afterBatch(
        store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
      ),
    ).rejects.toThrow(tempDir);

    // A read failure, a failed and a successful set-aside, and a failed save.
    expect(logger.error.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(logger.warn).toHaveBeenCalled();
    const logged = inspect([logger.error.mock.calls, logger.warn.mock.calls], {
      depth: 10,
    });
    expect(logged).not.toContain(tempDir);
  });

  it("rejects a write that fails, keeps the change owed, and lands it on the next retry", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    await afterBatch(
      store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    );

    faults.tempOpenFailures = 1;
    await expect(
      afterBatch(
        store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Beta")),
      ),
    ).rejects.toThrow("injected write failure");
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(await reopenedNames(filePath)).toEqual({ "window-a": "Alpha" });

    await vi.advanceTimersByTimeAsync(1_000);
    await store.flush();
    expect(await reopenedNames(filePath)).toEqual({ "window-a": "Beta" });
  });

  it("flush rejects while the owed change still cannot be written", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    faults.tempOpenFailures = 2;
    await expect(
      afterBatch(
        store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
      ),
    ).rejects.toThrow("injected write failure");
    await expect(store.flush()).rejects.toThrow("injected write failure");

    await store.flush();
    expect(await reopenedNames(filePath)).toEqual({ "window-a": "Alpha" });
  });

  it("writes the changes of one batch together and at most once a batch, and flush writes at once", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    await afterBatch(
      Promise.all([
        store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
        store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
        store.setWindowSnapshot(
          "window-c",
          snapshotWithTab("tab-c", "Charlie"),
        ),
      ]),
    );
    expect(faults.tempOpens).toBe(1);

    const fourth = store.setWindowSnapshot(
      "window-d",
      snapshotWithTab("tab-d", "Delta"),
    );
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS - 1);
    expect(faults.tempOpens).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await fourth;
    expect(faults.tempOpens).toBe(2);

    const fifth = store.setWindowSnapshot(
      "window-e",
      snapshotWithTab("tab-e", "Echo"),
    );
    await store.flush();
    await fifth;
    expect(faults.tempOpens).toBe(3);
    expect(await reopenedNames(filePath)).toEqual({
      "window-a": "Alpha",
      "window-b": "Bravo",
      "window-c": "Charlie",
      "window-d": "Delta",
      "window-e": "Echo",
    });
  });
});

describe("a window's projection through main to disk", () => {
  it("leaves a sibling batch timed when the requesting window finishes first", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    let stillWaiting = true;
    const first = windows.update("window-a", { activeRoute: "/epics/first" });
    vi.advanceTimersByTime(WRITE_BATCH_MS);
    const sibling = windows.update("window-b", {
      activeRoute: "/epics/sibling",
    });
    windows.requestWrite(() => stillWaiting);

    await first;
    stillWaiting = false;
    await waitImmediate();
    expect(faults.tempOpens).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS);
    await sibling;
    expect(faults.tempOpens).toBe(2);
    expect(store.durableWindowSnapshots()?.["window-b"]?.activeRoute).toBe(
      "/epics/sibling",
    );
  });

  it.each(["local", "already sent", "queued during write", "unawaited"])(
    "bypasses the batch timer only for a drain (%s)",
    async (lane) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      const windows = new PerWindowState(store);
      const projection = createDesktopPerWindowProjectionBridge({
        update: () => {
          throw new Error("Expected a projection");
        },
        project: (patch) => windows.update("window-a", patch),
        requestWrite: () => {
          windows.requestWrite(() => true);
          return Promise.resolve();
        },
      });
      try {
        const first =
          lane === "queued during write"
            ? windows.update("window-b", { activeRoute: "/settings" })
            : null;
        if (first !== null) vi.advanceTimersByTime(WRITE_BATCH_MS);
        const update = projection.update({ activeRoute: "/epics/second" });
        if (lane === "already sent") await vi.advanceTimersByTimeAsync(20);
        if (lane === "unawaited") {
          await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS - 1);
          expect(faults.tempOpens).toBe(0);
          await vi.advanceTimersByTimeAsync(1);
        } else {
          await projection.flush();
        }
        await Promise.all([first, update]);
        expect(faults.tempOpens).toBe(first === null ? 1 : 2);
        expect(store.durableWindowSnapshots()?.["window-a"]?.activeRoute).toBe(
          "/epics/second",
        );
      } finally {
        projection.dispose();
        await store.flush();
      }
    },
  );

  it("does not put back a draft main moved out after a projection whose write failed", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => perWindowState.update("window-a", patch),
    });

    faults.tempOpenFailures = 1;
    await expect(
      afterBatch(
        projection.update({
          landingDrafts: [draft("draft-a"), draft("draft-b")],
        }),
      ),
    ).rejects.toThrow("injected write failure");
    // Main moves draft-b into a new window and prunes it from the source, as
    // `openDraftInNewWindow` does, before this window hears of the prune.
    await afterBatch(
      perWindowState.update("window-b", {
        landingDrafts: [draft("draft-b")],
        activeLandingDraftId: "draft-b",
      }),
    );
    await afterBatch(
      perWindowState.update("window-a", {
        landingDrafts: perWindowState
          .get("window-a")
          .landingDrafts.filter((entry) => entry.id !== "draft-b"),
      }),
    );
    await afterBatch(
      projection.update({ canvasByTabId: { "tab-a": { split: "left" } } }),
    );
    await afterBatch(projection.flush());

    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    const draftIds = Object.fromEntries(
      Object.entries(reopened.getWindowSnapshots()).map(([id, snapshot]) => [
        id,
        snapshot.landingDrafts.map((entry) => entry.id),
      ]),
    );
    expect(draftIds).toEqual({
      "window-a": ["draft-a"],
      "window-b": ["draft-b"],
    });
    projection.dispose();
  });
});

/** A draft whose content names one image, as a pasted picture does. */
function draftWithImage(id: string, hash: string): PerWindowLandingDraft {
  return {
    ...draft(id),
    content: {
      type: "doc",
      content: [{ type: "image", attrs: { hash } }],
    },
  };
}

/** The image hashes the startup's garbage collection roots through the store. */
function rootedImageHashes(store: DesktopStateStore): ReadonlySet<string> {
  const roots = new Set<string>();
  hexHashesIn(store.allLandingRoots(), roots);
  return roots;
}

const ALICE_IMAGE = "a1".repeat(32);

/** Alice's window with one draft naming ALICE_IMAGE, saved to `filePath`. */
async function seedAliceImageDraft(): Promise<void> {
  const seed = new DesktopStateStore({ filePath, logger });
  await seed.load();
  seed.isolateLanding();
  const ledger = unreadLedger();
  ledger.read({ generation: 0, cutoff: 0 });
  const stop = seed.bindClearFence(ledger);
  await seed.mountLandingAccount(
    credentialAccountHash("alice"),
    () => true,
    () => true,
  );
  await afterBatch(
    seed.setWindowSnapshot("window-a", {
      ...snapshotWithTab("alice-tab", "Alice"),
      landingDrafts: [draftWithImage("alice-draft", ALICE_IMAGE)],
      activeLandingDraftId: "alice-draft",
    }),
  );
  stop();
  await seed.flush();
}

describe("DesktopStateStore across an account switch", () => {
  it("restores each admitted account's tabs, and only its own, after a switch and a cold reload", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const mounted = async (hash: string) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      store.isolateLanding();
      const ledger = unreadLedger();
      ledger.read({ generation: 0, cutoff: 0 });
      const stop = store.bindClearFence(ledger);
      await store.mountLandingAccount(
        hash,
        () => true,
        () => true,
      );
      return { store, stop };
    };

    const asAlice = await mounted(alice);
    await afterBatch(
      asAlice.store.setWindowSnapshots(
        { shared: snapshotWithTab("alice-tab", "Alice") },
        [],
        null,
      ),
    );
    await asAlice.store.mountLandingAccount(
      bob,
      () => true,
      () => true,
    );
    expect(asAlice.store.getWindowSnapshots().shared?.epicTabs).toEqual([]);
    asAlice.stop();
    await asAlice.store.flush();

    const coldBob = await mounted(bob);
    expect(coldBob.store.getWindowSnapshots().shared?.epicTabs).toEqual([]);
    coldBob.stop();
    await coldBob.store.flush();

    const coldAlice = await mounted(alice);
    expect(coldAlice.store.getWindowSnapshots().shared?.epicTabs).toEqual([
      { id: "alice-tab", epicId: "epic-a", name: "Alice" },
    ]);
    coldAlice.stop();
    await coldAlice.store.flush();
  });

  it("leaves no task tab of the account that left in any window after a switch, a cold reload as the new account or a reopened window, and gives each back to its own account", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const mounted = async (hash: string) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      store.isolateLanding();
      const ledger = unreadLedger();
      ledger.read({ generation: 0, cutoff: 0 });
      const stop = store.bindClearFence(ledger);
      await store.mountLandingAccount(
        hash,
        () => true,
        () => true,
      );
      return { store, stop };
    };
    const openTabIds = (store: DesktopStateStore): Record<string, string[]> =>
      Object.fromEntries(
        Object.entries(store.getWindowSnapshots()).map(([id, snapshot]) => [
          id,
          snapshot.epicTabs.map((tab) => tab.id),
        ]),
      );

    const asAlice = await mounted(alice);
    await afterBatch(
      asAlice.store.setWindowSnapshots(
        {
          first: snapshotWithTab("alice-first", "Alice first"),
          second: snapshotWithTab("alice-second", "Alice second"),
        },
        [],
        null,
      ),
    );
    // The same window and a second window that both show the account's tasks.
    await asAlice.store.mountLandingAccount(
      bob,
      () => true,
      () => true,
    );
    const afterSwitch = asAlice.store.getWindowSnapshots();
    for (const snapshot of Object.values(afterSwitch)) {
      expect(snapshot.epicTabs).toEqual([]);
      expect(snapshot.activeTabId).toBeNull();
      expect(JSON.stringify(snapshot)).not.toContain("alice-");
    }
    asAlice.stop();
    await asAlice.store.flush();

    // A window restored or reopened after the change.
    const coldBob = await mounted(bob);
    for (const snapshot of Object.values(coldBob.store.getWindowSnapshots())) {
      expect(snapshot.epicTabs).toEqual([]);
      expect(JSON.stringify(snapshot)).not.toContain("alice-");
    }
    coldBob.stop();
    await coldBob.store.flush();

    const coldAlice = await mounted(alice);
    expect(openTabIds(coldAlice.store)).toEqual({
      first: ["alice-first"],
      second: ["alice-second"],
    });
    coldAlice.stop();
    await coldAlice.store.flush();
  });

  it("seals a retired account's task tabs, landing drafts, placements and lineage whole for its return, hidden from other accounts", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const epicItem = {
      kind: "tab",
      id: "tab:epic:alice-tab",
      ref: { kind: "epic", id: "alice-tab" },
    } satisfies JsonValue;
    const draftItem = {
      kind: "tab",
      id: "tab:draft:alice-draft",
      ref: { kind: "draft", id: "alice-draft" },
    } satisfies JsonValue;
    const mixedLayout = {
      version: 2,
      items: [epicItem, draftItem],
      activeItemId: "tab:epic:alice-tab",
      systemTabs: { history: null, settings: null },
      activationHistory: [
        { kind: "epic", id: "alice-tab" },
        { kind: "draft", id: "alice-draft" },
      ],
    } satisfies JsonValue;
    const neutralLayout = {
      version: 2,
      items: [epicItem],
      activeItemId: "tab:epic:alice-tab",
      systemTabs: { history: null, settings: null },
      activationHistory: [{ kind: "epic", id: "alice-tab" }],
    } satisfies JsonValue;
    const aliceCanvas: Readonly<Record<string, JsonValue>> = {
      "alice-tab": { layout: "split", panes: ["a", "b"] },
    };
    const aliceRoute = "/epics/epic-a/alice-tab";
    const expectedTasks = {
      epicTabs: [{ id: "alice-tab", epicId: "epic-a", name: "Alice" }],
      activeTabId: "alice-tab",
      canvasByTabId: aliceCanvas,
      tabStripLayout: neutralLayout,
      activeRoute: aliceRoute,
    };
    const alicePlacement = {
      ref: { kind: "draft", id: "alice-draft" },
      index: 1,
      placement: {},
    } satisfies JsonValue;
    const aliceReturned = {
      epicTabs: expectedTasks.epicTabs,
      activeTabId: "alice-tab",
      canvasByTabId: aliceCanvas,
      tabStripLayout: mixedLayout,
      landingDrafts: [{ id: "alice-draft" }],
      activeLandingDraftId: "alice-draft",
      landingPlacements: [alicePlacement],
    };
    const emptyWindow = {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      tabStripLayout: null,
      activeRoute: null,
      landingDrafts: [],
      activeLandingDraftId: null,
    };
    const mounted = async (hash: string) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      store.isolateLanding();
      const ledger = unreadLedger();
      ledger.read({ generation: 0, cutoff: 0 });
      const stop = store.bindClearFence(ledger);
      await store.mountLandingAccount(
        hash,
        () => true,
        () => true,
      );
      return { store, stop };
    };

    const asAlice = await mounted(alice);
    await afterBatch(
      asAlice.store.setWindowSnapshots(
        {
          shared: {
            ...snapshotWithTab("alice-tab", "Alice"),
            canvasByTabId: aliceCanvas,
            tabStripLayout: mixedLayout,
            activeRoute: aliceRoute,
            landingDrafts: [draft("alice-draft")],
            activeLandingDraftId: "alice-draft",
            landingPlacements: [alicePlacement],
          },
        },
        [{ kind: "retire", draftId: "alice-retired-draft" }],
        null,
      ),
    );

    await afterBatch(asAlice.store.retireAccount(alice));
    expect(asAlice.store.getWindowSnapshots().shared).toMatchObject(
      emptyWindow,
    );
    const savedAfterRetire = await readFile(filePath, "utf8");
    expect(JSON.parse(savedAfterRetire)).toMatchObject({
      windows: { shared: emptyWindow },
      landingByAccount: {
        [alice]: {
          windows: {
            shared: {
              tasks: { ...expectedTasks, tabStripLayout: mixedLayout },
              landingDrafts: [{ id: "alice-draft" }],
              activeLandingDraftId: "alice-draft",
              placements: [alicePlacement],
            },
          },
          lineage: { "alice-retired-draft": { status: "retired" } },
        },
      },
    });

    // Closing the window while signed out or while another account is mounted
    // keeps Alice's task state and drafts for Alice alone.
    asAlice.store.deleteWindowSnapshot("shared", false);
    await asAlice.store.flush();
    await asAlice.store.mountLandingAccount(
      bob,
      () => true,
      () => true,
    );
    expect(asAlice.store.getWindowSnapshots().shared).toMatchObject(
      emptyWindow,
    );
    expect(asAlice.store.getRestorableWindowEntries()).toEqual([]);
    expect(JSON.stringify(asAlice.store.getWindowSnapshots())).not.toContain(
      "alice-draft",
    );
    asAlice.store.deleteWindowSnapshot("shared", false);
    await asAlice.store.flush();

    asAlice.store.resumeAccount(alice);
    await asAlice.store.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(
      asAlice.store
        .getRestorableWindowEntries()
        .map(({ windowId }) => windowId),
    ).toEqual(["shared"]);
    expect(asAlice.store.getWindowSnapshots().shared).toMatchObject(
      aliceReturned,
    );
    expect(asAlice.store.getLandingDraftLineage()).toMatchObject({
      "alice-retired-draft": { status: "retired" },
    });
    asAlice.stop();
    await asAlice.store.flush();

    const coldBob = await mounted(bob);
    expect(coldBob.store.getRestorableWindowEntries()).toEqual([]);
    expect(coldBob.store.getWindowSnapshots().shared).toMatchObject(
      emptyWindow,
    );
    expect(coldBob.store.getLandingDraftLineage()).toEqual({});
    coldBob.stop();
    await coldBob.store.flush();

    const coldAlice = await mounted(alice);
    expect(
      coldAlice.store
        .getRestorableWindowEntries()
        .map(({ windowId }) => windowId),
    ).toEqual(["shared"]);
    expect(coldAlice.store.getWindowSnapshots().shared).toMatchObject(
      aliceReturned,
    );
    expect(coldAlice.store.getLandingDraftLineage()).toMatchObject({
      "alice-retired-draft": { status: "retired" },
    });
    coldAlice.stop();
    await coldAlice.store.flush();
  });

  it("never serves a retired account's drafts or images to the next account, and returns them when it signs in again", async () => {
    const alice = credentialAccountHash("alice");
    await seedAliceImageDraft();

    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const stopFence = store.bindClearFence(ledger);
    const session = new DesktopAuthSession();
    const signIn = (userId: string) =>
      session.setVerified(
        {
          status: "signed-in",
          token: `synthetic-${userId}`,
          profile: {
            userId,
            userName: userId,
            email: `${userId}@example.test`,
          },
          credentialVersion: 0,
        },
        session.beginSet(),
      );
    const accounts = new DesktopStateAdmissions(session);
    const windows = new PerWindowState(store);
    const stopAccounts = windows.followAccounts(accounts);
    const bind = async (accountId: string) => {
      const { admissionId } = accounts.current();
      expect(accounts.bind("window-a", admissionId, accountId, 0)).toBe(true);
      expect(
        await windows.bindLandingAccount("window-a", accountId, admissionId),
      ).toBe(true);
    };
    const holdsAlice = (value: unknown) => {
      const text = JSON.stringify(value);
      return text.includes("alice-draft") || text.includes(ALICE_IMAGE);
    };
    try {
      signIn("alice");
      await bind("alice");
      expect(windows.get("window-a").landingDrafts).toMatchObject([
        { id: "alice-draft" },
      ]);

      await windows.retireAccount(alice);
      signIn("bob");
      await bind("bob");

      expect(holdsAlice(windows.get("window-a"))).toBe(false);
      expect(holdsAlice(windows.landingProjection("window-a"))).toBe(false);
      expect(holdsAlice(store.getWindowSnapshots())).toBe(false);
      expect(holdsAlice(store.getRestorableWindowEntries())).toBe(false);
      expect(rootedImageHashes(store).has(ALICE_IMAGE)).toBe(true);

      store.resumeAccount(alice);
      signIn("alice");
      await bind("alice");
      expect(windows.get("window-a").landingDrafts).toMatchObject([
        {
          id: "alice-draft",
          content: { content: [{ attrs: { hash: ALICE_IMAGE } }] },
        },
      ]);
      expect(rootedImageHashes(store).has(ALICE_IMAGE)).toBe(true);
    } finally {
      stopAccounts();
      accounts.dispose();
      stopFence();
      await store.flush();
    }
  });

  it("flushes tasks sealed before retireAccount, though the account had no drafts", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const aliceTasks = {
      epicTabs: [{ id: "legacy-tab", epicId: "epic-a", name: "Legacy" }],
      activeTabId: "legacy-tab",
      canvasByTabId: { "legacy-tab": { pane: "editor" } },
      tabStripLayout: {
        version: 2,
        items: [
          {
            kind: "tab",
            id: "tab:epic:legacy-tab",
            ref: { kind: "epic", id: "legacy-tab" },
          },
        ],
        activeItemId: "tab:epic:legacy-tab",
        systemTabs: { history: null, settings: null },
        activationHistory: [],
      },
      activeRoute: "/epics/epic-a/legacy-tab",
    };
    const legacy = new DesktopStateStore({ filePath, logger });
    await legacy.load();
    await afterBatch(
      legacy.setWindowSnapshots(
        {
          "window-a": {
            ...snapshotWithTab("legacy-tab", "Legacy"),
            ...aliceTasks,
          },
        },
        [],
        null,
      ),
    );

    const openMounted = async (hash: string) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      store.isolateLanding();
      const ledger = unreadLedger();
      ledger.read({ generation: 0, cutoff: 0 });
      const stop = store.bindClearFence(ledger);
      await store.mountLandingAccount(
        hash,
        () => true,
        () => true,
      );
      return { store, stop };
    };

    // Mounting takes the pre-account tasks without writing; unmounting before
    // retireAccount (as resetLandingAccounts does on live IPC sign-out) seals
    // them in memory without marking the store dirty.
    const first = await openMounted(alice);
    expect(first.store.isDrained()).toBe(true);
    await first.store.mountLandingAccount(
      null,
      () => false,
      () => true,
    );
    expect(first.store.isDrained()).toBe(true);
    await afterBatch(first.store.retireAccount(alice));
    first.stop();

    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      windows: { "window-a": { epicTabs: [], activeTabId: null } },
      landingByAccount: {
        [alice]: {
          windows: {
            "window-a": {
              tasks: aliceTasks,
              landingDrafts: [],
              activeLandingDraftId: null,
              activeRoute: null,
              placements: [],
            },
          },
          lineage: {},
        },
      },
    });

    const coldBob = await openMounted(bob);
    expect(coldBob.store.getRestorableWindowEntries()).toEqual([]);
    expect(coldBob.store.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      tabStripLayout: null,
      activeRoute: null,
    });
    coldBob.stop();
    await coldBob.store.flush();

    const coldAlice = await openMounted(alice);
    expect(coldAlice.store.getWindowSnapshots()["window-a"]).toMatchObject(
      aliceTasks,
    );
    coldAlice.stop();
    await coldAlice.store.flush();
  });

  it("keeps a retired account's task windows, drafts, placements, lineage and pending markers through unread late-read recovery", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const epicItem = {
      kind: "tab",
      id: "tab:epic:alice-tab",
      ref: { kind: "epic", id: "alice-tab" },
    } satisfies JsonValue;
    const draftItem = {
      kind: "tab",
      id: "tab:draft:alice-draft-1",
      ref: { kind: "draft", id: "alice-draft-1" },
    } satisfies JsonValue;
    const mixedLayout = {
      version: 2,
      items: [epicItem, draftItem],
      activeItemId: "tab:epic:alice-tab",
      systemTabs: { history: null, settings: null },
    } satisfies JsonValue;
    const neutralLayout = {
      version: 2,
      items: [epicItem],
      activeItemId: "tab:epic:alice-tab",
      systemTabs: { history: null, settings: null },
      activationHistory: [],
    } satisfies JsonValue;
    const expectedTasks = {
      epicTabs: [{ id: "alice-tab", epicId: "epic-a", name: "Alice" }],
      activeTabId: "alice-tab",
      canvasByTabId: { "alice-tab": { layout: "split" } },
      tabStripLayout: neutralLayout,
      activeRoute: "/epics/epic-a/alice-tab",
    };

    const seedBob = new DesktopStateStore({ filePath, logger });
    await seedBob.load();
    seedBob.isolateLanding();
    const bobLedger = unreadLedger();
    bobLedger.read({ generation: 0, cutoff: 0 });
    const stopSeedBob = seedBob.bindClearFence(bobLedger);
    await seedBob.mountLandingAccount(
      bob,
      () => true,
      () => true,
    );
    await afterBatch(
      seedBob.setWindowSnapshots(
        {
          "window-bob": {
            ...snapshotWithTab("bob-tab", "Bob"),
            landingDrafts: [draft("bob-draft")],
            activeLandingDraftId: "bob-draft",
          },
        },
        [],
        null,
      ),
    );
    stopSeedBob();

    // Seed Alice with an unread import index so pendingLandingWrites and
    // pendingLineageWrites are persisted on disk beside her drafts and tasks.
    const seedAlice = new DesktopStateStore({ filePath, logger });
    await seedAlice.load();
    seedAlice.isolateLanding();
    const stopSeedAlice = seedAlice.bindClearFence({
      ...unreadLedger(),
      unreadIndexRevision: () => 1,
      unreadIndexAllowsSends: () => true,
      savePendingIndexWrite: () => Promise.resolve(),
      removePendingIndexWrite: () => Promise.resolve(),
    });
    await seedAlice.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    await afterBatch(
      seedAlice.setWindowSnapshots(
        {
          "window-tasks": {
            ...snapshotWithTab("alice-tab", "Alice"),
            canvasByTabId: { "alice-tab": { layout: "split" } },
            tabStripLayout: mixedLayout,
            activeRoute: "/epics/epic-a/alice-tab",
            landingDrafts: [draft("alice-draft-1")],
            activeLandingDraftId: "alice-draft-1",
          },
          "window-draft-only": {
            epicTabs: [],
            activeTabId: null,
            canvasByTabId: {},
            tabStripLayout: null,
            activeRoute: "/draft/alice-draft-2",
            landingDrafts: [draft("alice-draft-2")],
            activeLandingDraftId: "alice-draft-2",
          },
        },
        [{ kind: "retire", draftId: "alice-lineage-draft" }],
        null,
      ),
    );
    stopSeedAlice();
    const seededText = await readFile(filePath, "utf8");
    expect(seededText).toContain("pendingLandingWrites");
    expect(seededText).toContain("pendingLineageWrites");

    // Fail the initial load so retireAccount recovers through mergeUnreadFile
    // after both of Alice's windows were closed during the unread window.
    faults.readFailures = 1;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    expect(store.loadedAuthoritatively()).toBe(false);
    const stopRecovery = store.bindClearFence({
      ...unreadLedger(),
      removePendingIndexWrite: () => Promise.resolve(),
    });
    store.isolateLanding();
    store.deleteWindowSnapshot("window-tasks", false);
    store.deleteWindowSnapshot("window-draft-only", false);
    await afterBatch(store.retireAccount(alice));
    stopRecovery();

    const recoveredText = await readFile(filePath, "utf8");
    for (const kept of [
      "alice-draft-1",
      "alice-draft-2",
      "alice-lineage-draft",
      "pendingLandingWrites",
      "pendingLineageWrites",
    ])
      expect(recoveredText).toContain(kept);
    const recoveredJson = JSON.parse(recoveredText);
    expect(Object.hasOwn(recoveredJson.windows, "window-tasks")).toBe(true);
    expect(recoveredJson.windows["window-draft-only"]).toMatchObject({
      epicTabs: [],
      landingDrafts: [],
    });
    expect(
      Object.keys(recoveredJson.landingByAccount[alice].windows).sort(),
    ).toEqual(["window-draft-only", "window-tasks"]);
    expect(recoveredJson).toMatchObject({
      landingByAccount: {
        [alice]: {
          windows: {
            "window-tasks": {
              tasks: expectedTasks,
              landingDrafts: [{ id: "alice-draft-1" }],
              activeLandingDraftId: "alice-draft-1",
            },
            "window-draft-only": {
              landingDrafts: [{ id: "alice-draft-2" }],
              activeLandingDraftId: "alice-draft-2",
            },
          },
          lineage: { "alice-lineage-draft": { status: "retired" } },
        },
        [bob]: {
          windows: {
            "window-bob": {
              tasks: {
                epicTabs: [{ id: "bob-tab", epicId: "epic-a", name: "Bob" }],
                activeTabId: "bob-tab",
              },
              landingDrafts: [{ id: "bob-draft" }],
              activeLandingDraftId: "bob-draft",
            },
          },
        },
      },
    });

    const reopen = async (hash: string) => {
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      reopened.isolateLanding();
      const ledger = unreadLedger();
      ledger.read({ generation: 0, cutoff: 0 });
      // Alice's pending markers name import writes the ledger still holds.
      const stop = reopened.bindClearFence({
        ...ledger,
        indexWriteWasCleared: () => false,
      });
      await reopened.mountLandingAccount(
        hash,
        () => true,
        () => true,
      );
      return { reopened, stop };
    };

    const coldAlice = await reopen(alice);
    expect(
      coldAlice.reopened
        .getRestorableWindowEntries()
        .map(({ windowId }) => windowId),
    ).toEqual(["window-draft-only", "window-tasks"]);
    expect(
      coldAlice.reopened.getWindowSnapshots()["window-tasks"],
    ).toMatchObject({
      epicTabs: expectedTasks.epicTabs,
      activeTabId: "alice-tab",
      landingDrafts: [{ id: "alice-draft-1" }],
      activeLandingDraftId: "alice-draft-1",
    });
    expect(
      coldAlice.reopened.getWindowSnapshots()["window-draft-only"],
    ).toMatchObject({
      landingDrafts: [{ id: "alice-draft-2" }],
      activeLandingDraftId: "alice-draft-2",
    });
    expect(coldAlice.reopened.getLandingDraftLineage()).toMatchObject({
      "alice-lineage-draft": { status: "retired" },
    });
    coldAlice.stop();
    await coldAlice.reopened.flush();

    const coldBob = await reopen(bob);
    expect(
      coldBob.reopened
        .getRestorableWindowEntries()
        .map(({ windowId }) => windowId),
    ).toEqual(["window-bob"]);
    expect(coldBob.reopened.getWindowSnapshots()["window-bob"]).toMatchObject({
      epicTabs: [{ id: "bob-tab", epicId: "epic-a", name: "Bob" }],
      landingDrafts: [{ id: "bob-draft" }],
    });
    coldBob.stop();
    await coldBob.reopened.flush();
  });

  it("keeps a retired account's task state, drafts, placements, lineage and pending markers in unreadable archives", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const charlie = credentialAccountHash("charlie");
    const pendingMarker = newPendingIndexWriteId();
    const epicItem = {
      kind: "tab",
      id: "tab:epic:alice-tab",
      ref: { kind: "epic", id: "alice-tab" },
    } satisfies JsonValue;
    const neutralLayout = {
      version: 2,
      items: [epicItem],
      activeItemId: "tab:epic:alice-tab",
      systemTabs: { history: null, settings: null },
    } satisfies JsonValue;
    const expectedTasks = {
      epicTabs: [{ id: "alice-tab", epicId: "epic-a", name: "Alice" }],
      activeTabId: "alice-tab",
      canvasByTabId: { "alice-tab": { layout: "split" } },
      tabStripLayout: neutralLayout,
      activeRoute: "/epics/epic-a/alice-tab",
    };
    const archivePath = join(tempDir, "desktop-windows.unreadable-1.json");
    await writeFile(
      archivePath,
      JSON.stringify(
        {
          version: 2,
          windows: {},
          ownership: [],
          landingByAccount: {
            [alice]: {
              windows: {
                "window-tasks": {
                  tasks: expectedTasks,
                  landingDrafts: [draft("alice-draft-1")],
                  activeLandingDraftId: "alice-draft-1",
                  activeRoute: "/draft/alice-draft-1",
                  placements: [
                    {
                      ref: { kind: "draft", id: "alice-draft-1" },
                      index: 1,
                      placement: {},
                    },
                  ],
                },
                "window-draft-only": {
                  landingDrafts: [draft("alice-draft-2")],
                  activeLandingDraftId: "alice-draft-2",
                  activeRoute: "/draft/alice-draft-2",
                  placements: [],
                },
              },
              lineage: {
                "alice-lineage-draft": {
                  key: "alice-lineage-draft",
                  status: "retired",
                  sequence: 1,
                },
              },
              pendingLandingWrites: { "alice-draft-1": pendingMarker },
              pendingLineageWrites: { "alice-lineage-draft": pendingMarker },
            },
            [charlie]: {
              windows: {
                "window-charlie": {
                  landingDrafts: [draft("charlie-draft")],
                  activeLandingDraftId: "charlie-draft",
                  activeRoute: "/draft/charlie-draft",
                  placements: [],
                },
              },
              lineage: {},
            },
            [bob]: {
              windows: {
                "window-bob": {
                  tasks: {
                    epicTabs: [
                      { id: "bob-tab", epicId: "epic-a", name: "Bob" },
                    ],
                    activeTabId: "bob-tab",
                    canvasByTabId: {},
                    tabStripLayout: null,
                    activeRoute: null,
                  },
                  landingDrafts: [draft("bob-draft")],
                  activeLandingDraftId: "bob-draft",
                  activeRoute: "/draft/bob-draft",
                  placements: [],
                },
              },
              lineage: {
                "bob-lineage": {
                  key: "bob-lineage",
                  status: "retired",
                  sequence: 1,
                },
              },
            },
          },
        },
        null,
        2,
      ),
    );

    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.isolateLanding();
    await afterBatch(store.retireAccount(alice));
    await afterBatch(store.retireAccount(charlie));

    const archiveText = await readFile(archivePath, "utf8");
    for (const kept of [
      "alice-draft-1",
      "alice-draft-2",
      "alice-lineage-draft",
      "charlie-draft",
      pendingMarker,
      "pendingLandingWrites",
      "pendingLineageWrites",
    ])
      expect(archiveText).toContain(kept);
    const archiveJson = JSON.parse(archiveText);
    expect(
      Object.keys(archiveJson.landingByAccount[alice].windows).sort(),
    ).toEqual(["window-draft-only", "window-tasks"]);
    expect(archiveJson).toMatchObject({
      landingByAccount: {
        [alice]: {
          windows: {
            "window-tasks": {
              tasks: expectedTasks,
              landingDrafts: [{ id: "alice-draft-1" }],
              activeLandingDraftId: "alice-draft-1",
              placements: [{ ref: { kind: "draft", id: "alice-draft-1" } }],
            },
          },
          lineage: { "alice-lineage-draft": { status: "retired" } },
          pendingLandingWrites: { "alice-draft-1": pendingMarker },
          pendingLineageWrites: { "alice-lineage-draft": pendingMarker },
        },
        [charlie]: {
          windows: {
            "window-charlie": {
              landingDrafts: [{ id: "charlie-draft" }],
              activeLandingDraftId: "charlie-draft",
            },
          },
        },
        [bob]: {
          windows: {
            "window-bob": {
              tasks: {
                epicTabs: [{ id: "bob-tab", epicId: "epic-a", name: "Bob" }],
                activeTabId: "bob-tab",
              },
              landingDrafts: [{ id: "bob-draft" }],
              activeLandingDraftId: "bob-draft",
              activeRoute: "/draft/bob-draft",
            },
          },
          lineage: {
            "bob-lineage": {
              key: "bob-lineage",
              status: "retired",
              sequence: 1,
            },
          },
        },
      },
    });
  });

  it("reopens a window kept for another account's landing draft only for that account", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const mounted = async (hash: string) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      const ledger = unreadLedger();
      ledger.read({ generation: 0, cutoff: 0 });
      const stop = store.bindClearFence(ledger);
      await store.mountLandingAccount(
        hash,
        () => true,
        () => true,
      );
      return { store, stop };
    };
    const restoredIds = (store: DesktopStateStore) =>
      store.getRestorableWindowEntries().map(({ windowId }) => windowId);

    const first = await mounted(alice);
    await afterBatch(
      first.store.setWindowSnapshots(
        {
          shared: {
            ...snapshotWithTab("tab-a", "Alpha"),
            epicTabs: [],
            activeTabId: null,
            landingDrafts: [draft("alice-draft")],
          },
        },
        [],
        null,
      ),
    );
    await first.store.mountLandingAccount(
      bob,
      () => true,
      () => true,
    );
    expect(restoredIds(first.store)).toEqual([]);
    first.store.deleteWindowSnapshot("shared", false);
    await first.store.flush();
    first.stop();

    const asBob = await mounted(bob);
    expect(restoredIds(asBob.store)).toEqual([]);
    asBob.stop();
    await asBob.store.flush();

    const asAlice = await mounted(alice);
    expect(restoredIds(asAlice.store)).toEqual(["shared"]);
    expect(
      asAlice.store
        .getWindowSnapshots()
        .shared?.landingDrafts.map(({ id }) => id),
    ).toEqual(["alice-draft"]);
    asAlice.stop();
    await asAlice.store.flush();
  });

  it("drops the groups another account saved in an older tab layout, from what a window is served, the next save and an archived copy", async () => {
    const items: readonly JsonValue[] = [
      {
        kind: "tab",
        id: "tab:epic:tab-c",
        ref: { kind: "epic", id: "tab-c" },
      },
      {
        kind: "split",
        id: "split-1",
        left: { kind: "tab", ref: { kind: "epic", id: "tab-a" } },
        right: { kind: "tab", ref: { kind: "epic", id: "tab-b" } },
        focusedSide: "left",
        routeBackingSide: "left",
        leftRatio: 0.4,
      },
    ];
    const keptLayout = {
      version: 2,
      items,
      activeItemId: "split-1",
      systemTabs: { history: null, settings: null },
    } satisfies JsonValue;
    const olderLayout = {
      ...keptLayout,
      customizations: {
        "epic:tab-a": { color: "#8ab4f8", icon: null, groupId: "alices-group" },
      },
      groups: {
        "alices-group": {
          name: "Alice's private group",
          color: "#8ab4f8",
          collapsed: false,
        },
      },
    } satisfies JsonValue;
    const retiredText = [
      '"groups"',
      '"customizations"',
      "Alice's private group",
    ];
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await afterBatch(
      seeded.setWindowSnapshot("window-a", {
        ...snapshotWithTab("tab-a", "Alpha"),
        tabStripLayout: olderLayout,
      }),
    );
    const olderFile = await readFile(filePath, "utf8");
    for (const text of retiredText) expect(olderFile).toContain(text);
    const archivePath = join(tempDir, "desktop-windows.unreadable-1.json");
    await writeFile(archivePath, olderFile);

    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const state = new PerWindowState(store);
    expect(state.get("window-a").tabStripLayout).toEqual(keptLayout);

    await afterBatch(
      state.update("window-a", { activeRoute: "/epics/epic-a/tab-a" }),
    );
    const saved = await readFile(filePath, "utf8");
    for (const text of retiredText) expect(saved).not.toContain(text);
    expect(JSON.parse(saved)).toMatchObject({
      windows: { "window-a": { tabStripLayout: keptLayout } },
    });

    await afterBatch(store.retireAccount(credentialAccountHash("alice")));
    const archive = await readFile(archivePath, "utf8");
    for (const text of retiredText) expect(archive).not.toContain(text);
    expect(JSON.parse(archive)).toMatchObject({
      windows: { "window-a": { tabStripLayout: keptLayout } },
    });
  });
});

describe("task tabs saved before account sections", () => {
  const alice = credentialAccountHash("alice");
  const bob = credentialAccountHash("bob");
  const legacyTab = { id: "legacy-tab", epicId: "epic-a", name: "Legacy" };

  /** The window file as the build before account sections writes it. */
  async function writeLegacyWindows(
    windows: Readonly<Record<string, PerWindowSnapshot>>,
  ): Promise<void> {
    const legacy = new DesktopStateStore({ filePath, logger });
    await legacy.load();
    await afterBatch(legacy.setWindowSnapshots(windows, [], null));
  }

  /** A start of this build: the file read and its tabs held, as at startup. */
  async function start(): Promise<DesktopStateStore> {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    store.bindClearFence(ledger);
    store.isolateLanding();
    return store;
  }

  async function mounted(
    hash: string,
    verified: boolean,
  ): Promise<DesktopStateStore> {
    const store = await start();
    await store.mountLandingAccount(
      hash,
      () => verified,
      () => true,
    );
    return store;
  }

  const tabsOf = (store: DesktopStateStore, windowId: string) =>
    store.getWindowSnapshots()[windowId]?.epicTabs;

  it("gives them to the first account to mount, and one write moves them into its section", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    const store = await mounted(alice, true);
    expect(tabsOf(store, "window-a")).toEqual([legacyTab]);

    const writes = faults.tempOpens;
    await afterBatch(
      store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
    );
    expect(faults.tempOpens - writes).toBe(1);
    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      windows: { "window-a": { epicTabs: [] } },
      landingByAccount: {
        [alice]: {
          windows: {
            "window-a": {
              tasks: { epicTabs: [legacyTab], activeTabId: "legacy-tab" },
            },
          },
        },
      },
    });
    expect(tabsOf(await mounted(alice, true), "window-a")).toEqual([legacyTab]);
  });

  it("leaves nothing for a second account, in the same run or the next start", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    const first = await mounted(alice, true);
    await afterBatch(
      first.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
    );
    await first.mountLandingAccount(
      bob,
      () => true,
      () => true,
    );
    expect(tabsOf(first, "window-a")).toEqual([]);

    expect(tabsOf(await mounted(bob, true), "window-a")).toEqual([]);
  });

  it("adds the held tabs after the tabs a window's section holds, and gives them to a window whose section holds only a route, after a mount that could not take them", async () => {
    const stripItem = (id: string) => ({
      kind: "tab",
      id: `tab:epic:${id}`,
      ref: { kind: "epic", id },
    });
    const strip = (id: string) => ({
      version: 2,
      items: [stripItem(id)],
      activeItemId: `tab:epic:${id}`,
    });
    const legacyCanvas = { tiles: ["legacy-tile"] };
    await writeLegacyWindows({
      "window-a": {
        ...snapshotWithTab("legacy-tab", "Legacy"),
        canvasByTabId: { "legacy-tab": legacyCanvas },
        tabStripLayout: strip("legacy-tab"),
      },
      "window-b": snapshotWithTab("legacy-b", "Legacy B"),
    });
    // While the import index cannot be read, the account mounts held: its
    // windows are served without the held tabs and save their own state.
    const held = new DesktopStateStore({ filePath, logger });
    await held.load();
    held.bindClearFence({
      ...unreadLedger(),
      unreadIndexRevision: () => 1,
      unreadIndexAllowsSends: () => true,
    });
    held.isolateLanding();
    await held.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(tabsOf(held, "window-b")).toEqual([]);
    await afterBatch(
      Promise.all([
        held.setWindowSnapshot("window-a", {
          ...snapshotWithTab("own-tab", "Own"),
          tabStripLayout: strip("own-tab"),
        }),
        held.setWindowSnapshot("window-b", {
          epicTabs: [],
          activeTabId: null,
          canvasByTabId: {},
          landingDrafts: [],
          activeLandingDraftId: null,
          activeRoute: "/",
        }),
      ]),
    );

    const next = await mounted(alice, true);
    expect(next.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [{ id: "own-tab", epicId: "epic-a", name: "Own" }, legacyTab],
      activeTabId: "own-tab",
      canvasByTabId: { "legacy-tab": legacyCanvas },
      tabStripLayout: {
        items: [stripItem("own-tab"), stripItem("legacy-tab")],
        activeItemId: "tab:epic:own-tab",
      },
    });
    expect(tabsOf(next, "window-b")).toEqual([
      { id: "legacy-b", epicId: "epic-a", name: "Legacy B" },
    ]);
  });

  it("holds them again at the next start when no write followed the take", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    const crashed = await mounted(alice, true);
    expect(tabsOf(crashed, "window-a")).toEqual([legacyTab]);
    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      windows: { "window-a": { epicTabs: [legacyTab] } },
    });

    const next = await start();
    expect(tabsOf(next, "window-a")).toEqual([]);
    await next.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(tabsOf(next, "window-a")).toEqual([legacyTab]);
  });

  it("keeps the held tabs of a window closed before any account took them, and gives them back when it reopens", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    // While the import index cannot be read, the account mounts held and
    // takes nothing; the window then closes.
    const held = new DesktopStateStore({ filePath, logger });
    await held.load();
    held.bindClearFence({
      ...unreadLedger(),
      unreadIndexRevision: () => 1,
      unreadIndexAllowsSends: () => true,
    });
    held.isolateLanding();
    await held.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    held.deleteWindowSnapshot("window-a", false);
    await afterBatch(held.flush());

    const next = await start();
    expect(
      next.getRestorableWindowEntries().map(({ windowId }) => windowId),
    ).toEqual(["window-a"]);
    await next.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(tabsOf(next, "window-a")).toEqual([legacyTab]);
  });

  it("takes pre-account tabs when the import index becomes readable for the same account, and withholds them from a later account", async () => {
    const legacyB = { id: "legacy-b", epicId: "epic-a", name: "Legacy B" };
    const ownTab = { id: "own-tab", epicId: "epic-a", name: "Own" };
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
      "window-b": snapshotWithTab("legacy-b", "Legacy B"),
    });
    let indexUnread = true;
    const ledger = unreadLedger();
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const stop = store.bindClearFence({
      ...ledger,
      unreadIndexRevision: () => (indexUnread ? 1 : null),
      unreadIndexAllowsSends: () => true,
      savePendingIndexWrite: () => Promise.resolve(),
      removePendingIndexWrite: () => Promise.resolve(),
    });
    try {
      store.isolateLanding();
      await store.mountLandingAccount(
        alice,
        () => true,
        () => true,
      );
      expect(tabsOf(store, "window-a")).toEqual([]);
      expect(tabsOf(store, "window-b")).toEqual([]);
      expect(store.allLandingRoots()[0]).toMatchObject({
        "window-a": { epicTabs: [legacyTab] },
        "window-b": { epicTabs: [legacyB] },
      });

      await afterBatch(
        store.setWindowSnapshot("window-b", snapshotWithTab("own-tab", "Own")),
      );
      expect(tabsOf(store, "window-b")).toEqual([ownTab]);

      indexUnread = false;
      ledger.read({ generation: 0, cutoff: 0 });
      await store.mountLandingAccount(
        alice,
        () => true,
        () => true,
      );
      expect(tabsOf(store, "window-a")).toEqual([legacyTab]);
      expect(tabsOf(store, "window-b")).toEqual([ownTab, legacyB]);
      expect(store.allLandingRoots()[0]).toEqual({});

      await afterBatch(
        store.setWindowSnapshot(
          "window-c",
          snapshotWithTab("tab-c", "Charlie"),
        ),
      );
      expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
        windows: {
          "window-a": { epicTabs: [] },
          "window-b": { epicTabs: [] },
        },
        landingByAccount: {
          [alice]: {
            windows: {
              "window-a": { tasks: { epicTabs: [legacyTab] } },
              "window-b": { tasks: { epicTabs: [ownTab, legacyB] } },
            },
          },
        },
      });

      await store.mountLandingAccount(
        bob,
        () => true,
        () => true,
      );
      expect(tabsOf(store, "window-a")).toEqual([]);
      expect(tabsOf(store, "window-b")).toEqual([]);
    } finally {
      stop();
      await store.flush();
    }

    const reopenedBob = await mounted(bob, true);
    expect(tabsOf(reopenedBob, "window-a")).toEqual([]);
    expect(tabsOf(reopenedBob, "window-b")).toEqual([]);
    const reopenedAlice = await mounted(alice, true);
    expect(tabsOf(reopenedAlice, "window-a")).toEqual([legacyTab]);
    expect(tabsOf(reopenedAlice, "window-b")).toEqual([ownTab, legacyB]);
  });

  it("keeps a closed pre-account window's held tabs when an account mounts later in the same launch", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
      "window-b": snapshotWithTab("tab-b", "Bravo"),
    });
    const store = await start();
    store.deleteWindowSnapshot("window-a", false);
    await store.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(tabsOf(store, "window-a")).toEqual([legacyTab]);

    await afterBatch(
      store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
    );
    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      landingByAccount: {
        [alice]: {
          windows: {
            "window-a": {
              tasks: { epicTabs: [legacyTab], activeTabId: "legacy-tab" },
            },
          },
        },
      },
    });
    expect(tabsOf(await mounted(alice, true), "window-a")).toEqual([legacyTab]);
  });

  it("keeps a closed sole pre-account window restorable while signed out so reopening restores its held tabs", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    const store = await start();
    store.deleteWindowSnapshot("window-a", false);
    await afterBatch(store.flush());

    expect(
      store.getRestorableWindowEntries().map(({ windowId }) => windowId),
    ).toEqual(["window-a"]);
    await store.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(tabsOf(store, "window-a")).toEqual([legacyTab]);
  });

  it("keeps a pre-account window's held tabs when the window is closed while desktop-windows.json is unread", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    faults.readFailures = 1;
    const store = await start();
    expect(store.loadedAuthoritatively()).toBe(false);
    store.deleteWindowSnapshot("window-a", false);
    await afterBatch(store.flush());

    expect(store.loadedAuthoritatively()).toBe(true);
    expect(
      store.getRestorableWindowEntries().map(({ windowId }) => windowId),
    ).toEqual(["window-a"]);
    await store.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(tabsOf(store, "window-a")).toEqual([legacyTab]);

    await afterBatch(
      store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
    );
    expect(tabsOf(await mounted(alice, true), "window-a")).toEqual([legacyTab]);
  });

  const noTasks: PerWindowSnapshot = {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
  };
  const systemTabs = {
    history: {
      id: "history",
      kind: "history",
      name: "History",
      lastPath: null,
    },
    settings: {
      id: "settings",
      kind: "settings",
      name: "Settings",
      lastPath: null,
    },
  };

  it.each<{
    readonly name: string;
    readonly saved: PerWindowSnapshot;
    readonly shown: Partial<PerWindowSnapshot>;
    readonly taken: boolean;
  }>([
    {
      name: "a task tab",
      saved: snapshotWithTab("legacy-tab", "Legacy"),
      shown: { epicTabs: [legacyTab], activeTabId: "legacy-tab" },
      taken: true,
    },
    {
      name: "History and Settings only",
      saved: {
        ...noTasks,
        tabStripLayout: {
          version: 2,
          items: [],
          activeItemId: null,
          systemTabs,
        },
      },
      shown: { epicTabs: [], tabStripLayout: { items: [], systemTabs } },
      taken: true,
    },
    {
      name: "only a route",
      saved: { ...noTasks, activeRoute: "/settings/general" },
      shown: { epicTabs: [], activeRoute: "/settings/general" },
      taken: true,
    },
    {
      name: "an empty shell",
      saved: {
        ...noTasks,
        tabStripLayout: {
          version: 2,
          items: [],
          activeItemId: null,
          activationHistory: [],
          systemTabs: { history: null, settings: null },
        },
      },
      shown: { epicTabs: [], tabStripLayout: null, activeRoute: null },
      taken: false,
    },
  ])(
    "takes a window saved before accounts only when it has something to show: $name",
    async ({ saved, shown, taken }) => {
      await writeLegacyWindows({ "window-a": saved });
      const store = await mounted(alice, true);
      expect(store.getWindowSnapshots()["window-a"]).toMatchObject(shown);

      await afterBatch(
        store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
      );
      const file = JSON.parse(await readFile(filePath, "utf8"));
      expect(file).toMatchObject({
        windows: { "window-a": { epicTabs: [], tabStripLayout: null } },
      });
      expect(
        Object.hasOwn(file.landingByAccount[alice].windows, "window-a"),
      ).toBe(taken);

      const next = await start();
      expect(next.allLandingRoots()[0]).toEqual({});
      await next.mountLandingAccount(
        alice,
        () => true,
        () => true,
      );
      expect(next.getWindowSnapshots()["window-a"]).toMatchObject(shown);
    },
  );

  /**
   * Main's account side over `store`, wired as desktop startup wires it: the
   * admissions follow the session, and a verified session binds the windows
   * again.
   */
  function followSession(store: DesktopStateStore) {
    const session = new DesktopAuthSession();
    const accounts = new DesktopStateAdmissions(session);
    const windows = new PerWindowState(store);
    const stopAccounts = windows.followAccounts(accounts);
    const refreshVerified = (): void => {
      if (session.get().verified) windows.refreshLandingAccounts();
    };
    session.on("change", refreshVerified);
    const pair = (userId: string) => ({
      token: `synthetic-${userId}`,
      profile: { userId, userName: userId, email: `${userId}@x.test` },
      credentialVersion: 0,
    });
    return {
      windows,
      /** The renderer hands main alice's stored pair before it is verified. */
      restoreLocal: () =>
        expect(
          session.setLocal(
            { ...pair("alice"), status: "unverified" },
            session.beginLocalSet(pair("alice").token),
          ),
        ).toBe(true),
      /** Main verifies a sign-in, as its session set does on success. */
      verify: (userId: string) =>
        expect(
          session.setVerified(
            { ...pair(userId), status: "signed-in" },
            session.beginSet(),
          ),
        ).toBe(true),
      /** Main refuses alice's pair: the set begins and is discarded. */
      refuseVerification: () =>
        session.discardCredentialSet(
          session.beginCredentialSet({ ...pair("alice"), status: "signed-in" }),
        ),
      /** A window loads the admitted account's records, as main binds it. */
      bind: async (windowId: string, accountId: string): Promise<number> => {
        const { admissionId } = accounts.current();
        expect(accounts.bind(windowId, admissionId, accountId, 0)).toBe(true);
        expect(
          await windows.bindLandingAccount(windowId, accountId, admissionId),
        ).toBe(true);
        return admissionId;
      },
      /** The next snapshot main sends `windowId`, as its renderer receives it. */
      nextSnapshot: (windowId: string) =>
        new Promise<PerWindowSnapshot>((resolve) => {
          const hear = (change: PerWindowStateChange): void => {
            if (change.windowId !== windowId) return;
            windows.off("change", hear);
            resolve(change.snapshot);
          };
          windows.on("change", hear);
        }),
      /** The window's own route write, under its admission. */
      route: (windowId: string, admissionId: number, activeRoute: string) =>
        afterBatch(
          windows.update(windowId, {
            landingAdmissionId: admissionId,
            activeRoute,
          }),
        ),
      stop: () => {
        session.off("change", refreshVerified);
        stopAccounts();
        accounts.dispose();
      },
    };
  }

  it("takes them at an unverified first bind, so the window's first snapshot holds them, and one write after verification saves them in the section", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    const main = followSession(await start());
    try {
      main.restoreLocal();
      const first = main.nextSnapshot("window-a");
      const admissionId = await main.bind("window-a", "alice");
      expect(await first).toMatchObject({
        epicTabs: [legacyTab],
        activeTabId: "legacy-tab",
        landingAccountChanged: true,
      });

      const rebound = main.nextSnapshot("window-a");
      main.verify("alice");
      expect((await rebound).epicTabs).toEqual([legacyTab]);

      const writes = faults.tempOpens;
      await main.route("window-a", admissionId, "/epics/epic-a");
      expect(faults.tempOpens - writes).toBe(1);
      expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
        windows: { "window-a": { epicTabs: [] } },
        landingByAccount: {
          [alice]: {
            windows: { "window-a": { tasks: { epicTabs: [legacyTab] } } },
          },
        },
      });
    } finally {
      main.stop();
    }
  });

  it("gives each of two windows its own held tabs in its first snapshot, and a later start restores both", async () => {
    const legacyB = { id: "legacy-b", epicId: "epic-a", name: "Legacy B" };
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
      "window-b": snapshotWithTab("legacy-b", "Legacy B"),
    });
    const main = followSession(await start());
    try {
      main.restoreLocal();
      const firstA = main.nextSnapshot("window-a");
      const admissionId = await main.bind("window-a", "alice");
      const firstB = main.nextSnapshot("window-b");
      await main.bind("window-b", "alice");
      expect((await firstA).epicTabs).toEqual([legacyTab]);
      expect((await firstB).epicTabs).toEqual([legacyB]);
      await main.route("window-b", admissionId, "/epics/epic-a");
    } finally {
      main.stop();
    }

    const next = await mounted(alice, false);
    expect(tabsOf(next, "window-a")).toEqual([legacyTab]);
    expect(tabsOf(next, "window-b")).toEqual([legacyB]);
  });

  it("keeps them in the unverified account's section through a session never verified, and restores them at its next start", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    const main = followSession(await start());
    try {
      main.restoreLocal();
      const admissionId = await main.bind("window-a", "alice");
      await main.route("window-a", admissionId, "/epics/epic-a");
    } finally {
      main.stop();
    }
    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      windows: { "window-a": { epicTabs: [] } },
      landingByAccount: {
        [alice]: {
          windows: { "window-a": { tasks: { epicTabs: [legacyTab] } } },
        },
      },
    });

    const next = followSession(await start());
    try {
      next.restoreLocal();
      const first = next.nextSnapshot("window-a");
      await next.bind("window-a", "alice");
      expect((await first).epicTabs).toEqual([legacyTab]);
    } finally {
      next.stop();
    }
  });

  it("keeps them with the account whose verification is refused, and gives none to the account signed in next", async () => {
    await writeLegacyWindows({
      "window-a": snapshotWithTab("legacy-tab", "Legacy"),
    });
    const main = followSession(await start());
    try {
      main.restoreLocal();
      await main.bind("window-a", "alice");
      main.refuseVerification();
      expect(main.windows.get("window-a").epicTabs).toEqual([legacyTab]);

      main.verify("bob");
      const first = main.nextSnapshot("window-a");
      const admissionId = await main.bind("window-a", "bob");
      expect((await first).epicTabs).toEqual([]);
      await main.route("window-a", admissionId, "/epics/epic-b");
    } finally {
      main.stop();
    }
    expect(JSON.parse(await readFile(filePath, "utf8"))).toMatchObject({
      windows: { "window-a": { epicTabs: [] } },
      landingByAccount: {
        [alice]: {
          windows: { "window-a": { tasks: { epicTabs: [legacyTab] } } },
        },
        [bob]: { windows: { "window-a": { tasks: { epicTabs: [] } } } },
      },
    });
    expect(tabsOf(await mounted(alice, false), "window-a")).toEqual([
      legacyTab,
    ]);
  });
});

describe("the first 1.5.4 multi-draft desktop start", () => {
  const alice = credentialAccountHash("alice");

  const landingRows = (
    prefix: string,
    activeId: string | null,
    count: number,
  ) => {
    const landingDrafts = Array.from({ length: count }, (_, index) => ({
      ...draft(`${prefix}-${String(index)}`),
      content: landingContent(prefix, index),
      lastTouchedAt: index + 1,
      closed: false,
    }));
    return { landingDrafts, activeLandingDraftId: activeId };
  };

  const landingContent = (prefix: string, index: number) => ({
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: `${prefix} content ${String(index)}` }],
      },
    ],
  });

  async function seedLegacyWindows(): Promise<void> {
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    await afterBatch(
      seed.setWindowSnapshots(
        {
          "window-front": {
            ...snapshotWithTab("front-tab", "Front"),
            epicTabs: [],
            activeTabId: null,
            ...landingRows("front", "front-2", 5),
          },
          "window-newest": {
            ...snapshotWithTab("newest-tab", "Newest"),
            epicTabs: [],
            activeTabId: null,
            ...landingRows("newest", null, 5),
          },
        },
        [],
        null,
      ),
    );
    expect(
      seed
        .getWindowSnapshots()
        ["window-front"]?.landingDrafts.map(({ id }) => id),
    ).toEqual(
      Array.from({ length: 5 }, (_, index) => `front-${String(index)}`),
    );
  }

  async function seedLargeLegacyWindows(): Promise<void> {
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    await afterBatch(
      seed.setWindowSnapshots(
        { seed: snapshotWithTab("seed-tab", "Seed") },
        [],
        null,
      ),
    );
    await seed.flush();
    const saved: unknown = JSON.parse(await readFile(filePath, "utf8"));
    if (!isRecord(saved)) throw new Error("expected the desktop state file");
    const { severalDraftTabs: _severalDraftTabs, ...mainWritten } = saved;
    const frontRows = landingRows("front", "front-127", 300);
    const newestRows = landingRows("newest", null, 7);
    await writeFile(
      filePath,
      JSON.stringify({
        ...mainWritten,
        windows: {},
        landingByAccount: {
          [alice]: {
            windows: {
              "window-front": {
                tasks: {
                  ...snapshotWithTab("front-tab", "Front"),
                  epicTabs: [],
                  activeTabId: null,
                },
                ...frontRows,
                placements: [],
              },
              "window-newest": {
                tasks: {
                  ...snapshotWithTab("newest-tab", "Newest"),
                  epicTabs: [],
                  activeTabId: null,
                },
                ...newestRows,
                placements: [],
              },
            },
            lineage: {},
          },
        },
      }),
    );
  }

  async function seedRoutedLegacyWindow(): Promise<void> {
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    await afterBatch(
      seed.setWindowSnapshots(
        { seed: snapshotWithTab("seed-tab", "Seed") },
        [],
        null,
      ),
    );
    await seed.flush();
    const saved: unknown = JSON.parse(await readFile(filePath, "utf8"));
    if (!isRecord(saved)) throw new Error("expected the desktop state file");
    const { severalDraftTabs: _severalDraftTabs, ...mainWritten } = saved;
    const rows = landingRows("routed", null, 3);
    await writeFile(
      filePath,
      JSON.stringify({
        ...mainWritten,
        windows: {},
        landingByAccount: {
          [alice]: {
            windows: {
              "window-routed": {
                tasks: {
                  ...snapshotWithTab("routed-task-tab", "Routed"),
                  epicTabs: [],
                  activeTabId: null,
                  activeRoute: null,
                },
                ...rows,
                activeRoute: "/draft/routed-0",
                placements: [],
              },
            },
            lineage: {},
          },
        },
      }),
    );
  }

  async function startAndClaim(): Promise<{
    store: DesktopStateStore;
    windows: PerWindowState;
    stop: () => void;
  }> {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const stop = store.bindClearFence(ledger);
    await afterBatch(
      store.mountLandingAccount(
        alice,
        () => true,
        () => true,
      ),
    );
    const windows = new PerWindowState(store);
    return { store, windows, stop };
  }

  it("keeps the front draft per window and folds every other legacy tab with content intact", async () => {
    await seedLegacyWindows();
    const { windows, stop } = await startAndClaim();
    try {
      for (const [windowId, frontId] of [
        ["window-front", "front-2"],
        ["window-newest", "newest-4"],
      ] as const) {
        const projection = windows.get(windowId);
        expect(
          projection.landingDrafts.find(({ id }) => id === frontId),
        ).not.toHaveProperty("closedOnThisDevice");
        for (const row of projection.landingDrafts) {
          const prefix = windowId === "window-front" ? "front" : "newest";
          expect(row.content).toEqual(
            landingContent(prefix, Number(row.id.slice(prefix.length + 1))),
          );
          if (row.id !== frontId) {
            expect(row.closedOnThisDevice).toBe(true);
          }
        }
      }
    } finally {
      stop();
    }
  });

  it("keeps the draft named by the legacy route when the saved selection is null", async () => {
    await seedRoutedLegacyWindow();
    const { windows, stop } = await startAndClaim();
    try {
      const projection = windows.get("window-routed");
      expect(projection.landingDrafts.map(({ id }) => id).sort()).toEqual([
        "routed-0",
        "routed-1",
        "routed-2",
      ]);
      expect(projection.activeLandingDraftId).toBe("routed-0");
      expect(
        projection.landingDrafts
          .filter((row) => row.closedOnThisDevice !== true)
          .map(({ id }) => id),
      ).toEqual(["routed-0"]);
      for (const row of projection.landingDrafts) {
        expect(row.content).toEqual(
          landingContent("routed", Number(row.id.slice("routed-".length))),
        );
        if (row.id !== "routed-0") expect(row.closedOnThisDevice).toBe(true);
      }
    } finally {
      stop();
    }
  });

  it("folds 300 interrupted account-claim rows per window while keeping each front and all text", async () => {
    await seedLargeLegacyWindows();
    const mainFile: unknown = JSON.parse(await readFile(filePath, "utf8"));
    expect(isRecord(mainFile) && "severalDraftTabs" in mainFile).toBe(false);
    expect(isRecord(mainFile) ? mainFile.windows : undefined).toEqual({});
    const first = await startAndClaim();
    try {
      for (const [windowId, frontId, prefix, count] of [
        ["window-front", "front-127", "front", 300],
        ["window-newest", "newest-6", "newest", 7],
      ] as const) {
        const rows = first.windows.get(windowId).landingDrafts;
        expect(rows).toHaveLength(count);
        expect(
          rows
            .filter((row) => row.closedOnThisDevice !== true)
            .map(({ id }) => id),
        ).toEqual([frontId]);
        expect(rows.find(({ id }) => id === frontId)?.content).toEqual({
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: `${prefix} content ${frontId.slice(prefix.length + 1)}`,
                },
              ],
            },
          ],
        });
      }
      await afterBatch(
        first.windows.update("window-front", {
          landingDraftEdits: ["front-1", "front-2"].map((draftId) => ({
            kind: "set" as const,
            draftId,
            ownershipEpoch: null,
            clearRevision: 0,
            fields: { closedOnThisDevice: null },
          })),
        }),
      );
      await first.store.flush();
    } finally {
      first.stop();
    }
    const written: unknown = JSON.parse(await readFile(filePath, "utf8"));
    expect(isRecord(written) && written.severalDraftTabs).toBe(true);

    const reopened = await startAndClaim();
    try {
      expect(
        reopened.windows
          .get("window-front")
          .landingDrafts.filter((row) => row.closedOnThisDevice !== true)
          .map(({ id }) => id)
          .sort(),
      ).toEqual(["front-1", "front-127", "front-2"].sort());
    } finally {
      reopened.stop();
    }
  });

  it("does not fold two drafts the person opened after the first start on the second start", async () => {
    await seedLegacyWindows();
    const first = await startAndClaim();
    const reopened = ["front-1", "front-3"];
    await afterBatch(
      first.windows.update("window-front", {
        landingDraftEdits: reopened.map((draftId) => ({
          kind: "set" as const,
          draftId,
          ownershipEpoch: null,
          clearRevision: 0,
          fields: { closedOnThisDevice: null },
        })),
        activeLandingDraftId: "front-3",
      }),
    );
    await first.store.flush();

    const secondStart = await startAndClaim();
    const projection = secondStart.windows.get("window-front");
    expect(projection.landingDrafts.map(({ id }) => id).sort()).toEqual(
      Array.from({ length: 5 }, (_, index) => `front-${String(index)}`).sort(),
    );
    for (const row of projection.landingDrafts) {
      expect(row.content).toEqual(
        landingContent("front", Number(row.id.slice("front-".length))),
      );
      if (!reopened.includes(row.id) && row.id !== "front-2")
        expect(row.closedOnThisDevice).toBe(true);
    }
    expect(
      projection.landingDrafts
        .filter((row) => row.closedOnThisDevice !== true)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["front-2", ...reopened].sort());
    for (const id of reopened) {
      expect(
        projection.landingDrafts.find((row) => row.id === id),
      ).not.toHaveProperty("closedOnThisDevice");
    }
    secondStart.stop();
    first.stop();
  });
});

describe("saved account task tabs while the import index is unread", () => {
  const alice = credentialAccountHash("alice");
  const emptyWindow: PerWindowSnapshot = {
    epicTabs: [],
    activeTabId: null,
    canvasByTabId: {},
    landingDrafts: [],
    activeLandingDraftId: null,
  };
  const stripItem = (id: string): JsonValue => ({
    kind: "tab",
    id: `tab:epic:${id}`,
    ref: { kind: "epic", id },
  });
  const strip = (id: string): JsonValue => ({
    version: 2,
    items: [stripItem(id)],
    activeItemId: `tab:epic:${id}`,
  });

  async function seedAccountWindows(
    windows: Readonly<Record<string, PerWindowSnapshot>>,
  ): Promise<void> {
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    seed.isolateLanding();
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const stop = seed.bindClearFence(ledger);
    await seed.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    await afterBatch(seed.setWindowSnapshots(windows, [], null));
    stop();
  }

  async function openWithUnreadIndex() {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.isolateLanding();
    const stop = store.bindClearFence({
      ...unreadLedger(),
      unreadIndexRevision: () => 1,
      unreadIndexAllowsSends: () => true,
      savePendingIndexWrite: () => Promise.resolve(),
      removePendingIndexWrite: () => Promise.resolve(),
    });
    await store.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    return { store, stop };
  }

  async function reopenReadable() {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.isolateLanding();
    const ledger = {
      ...unreadLedger(),
      indexWriteWasCleared: () => false,
      removePendingIndexWrite: () => Promise.resolve(),
    };
    ledger.read({ generation: 0, cutoff: 0 });
    const stop = store.bindClearFence(ledger);
    await store.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    return { store, stop };
  }

  it("tells each window its saved tabs are held until that window is bound again with them", async () => {
    const tabA = { id: "tab-a", epicId: "epic-a", name: "A" };
    const tabB = { id: "tab-b", epicId: "epic-b", name: "B" };
    await seedAccountWindows({
      "window-a": { ...emptyWindow, epicTabs: [tabA], activeTabId: tabA.id },
      "window-b": { ...emptyWindow, epicTabs: [tabB], activeTabId: tabB.id },
    });
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const index: { unread: number | null } = { unread: 1 };
    const ledger = unreadLedger();
    const stopFence = store.bindClearFence({
      ...ledger,
      unreadIndexRevision: () => index.unread,
      unreadIndexAllowsSends: () => true,
      indexWriteWasCleared: () => false,
      savePendingIndexWrite: () => Promise.resolve(),
      removePendingIndexWrite: () => Promise.resolve(),
    });
    const session = new DesktopAuthSession();
    session.setVerified(
      {
        status: "signed-in",
        token: "synthetic-alice",
        profile: {
          userId: "alice",
          userName: "alice",
          email: "alice@example.test",
        },
        credentialVersion: 0,
      },
      session.beginSet(),
    );
    const accounts = new DesktopStateAdmissions(session);
    const windows = new PerWindowState(store);
    const stopAccounts = windows.followAccounts(accounts);
    const bind = async (windowId: string) => {
      const { admissionId } = accounts.current();
      expect(accounts.bind(windowId, admissionId, "alice", 0)).toBe(true);
      expect(
        await windows.bindLandingAccount(windowId, "alice", admissionId),
      ).toBe(true);
    };
    const shown = (windowId: string) => {
      const { epicTabs, landingTabsHeld } = windows.landingProjection(windowId);
      return { epicTabs, landingTabsHeld };
    };
    try {
      await bind("window-a");
      await bind("window-b");
      const held = { epicTabs: [], landingTabsHeld: true };
      expect(shown("window-a")).toEqual(held);
      expect(shown("window-b")).toEqual(held);

      // Main binds the windows again by itself too, in no fixed order.
      const otherWhenFirstIsBound = new Promise((resolve) => {
        windows.on("change", ({ windowId }) => {
          if (shown(windowId).epicTabs.length === 0) return;
          resolve(shown(windowId === "window-a" ? "window-b" : "window-a"));
        });
      });
      index.unread = null;
      ledger.read({ generation: 0, cutoff: 0 });
      await Promise.all([bind("window-a"), bind("window-b")]);
      expect(await otherWhenFirstIsBound).toEqual(held);
      expect(shown("window-a")).toEqual({ epicTabs: [tabA] });
      expect(shown("window-b")).toEqual({ epicTabs: [tabB] });
    } finally {
      stopAccounts();
      accounts.dispose();
      stopFence();
      await store.flush();
    }
  });

  it("keeps an upgraded account's saved task tabs, canvas and strip layout when visiting Settings or opening a start-page draft while the import index is unread", async () => {
    const oldTabA = { id: "tab-old-a", epicId: "epic-old-a", name: "Old A" };
    const oldTabB = { id: "tab-old-b", epicId: "epic-old-b", name: "Old B" };
    const oldCanvasA: JsonValue = { tiles: ["tile-a"] };
    const oldCanvasB: JsonValue = { tiles: ["tile-b"] };
    await seedAccountWindows({
      "window-a": {
        ...emptyWindow,
        epicTabs: [oldTabA],
        activeTabId: oldTabA.id,
        canvasByTabId: { [oldTabA.id]: oldCanvasA },
        tabStripLayout: strip(oldTabA.id),
        activeRoute: `/epics/${oldTabA.epicId}/${oldTabA.id}`,
      },
      "window-b": {
        ...emptyWindow,
        epicTabs: [oldTabB],
        activeTabId: oldTabB.id,
        canvasByTabId: { [oldTabB.id]: oldCanvasB },
        tabStripLayout: strip(oldTabB.id),
        activeRoute: `/epics/${oldTabB.epicId}/${oldTabB.id}`,
      },
    });

    const held = await openWithUnreadIndex();
    await afterBatch(
      held.store.setWindowSnapshots(
        {
          "window-a": {
            ...emptyWindow,
            activeRoute: "/settings/general",
          },
          "window-b": {
            ...emptyWindow,
            tabStripLayout: {
              version: 2,
              items: [
                {
                  kind: "tab",
                  id: "tab:draft:held-draft",
                  ref: { kind: "draft", id: "held-draft" },
                },
              ],
              activeItemId: "tab:draft:held-draft",
            },
            landingDrafts: [draft("held-draft")],
            activeLandingDraftId: "held-draft",
            activeRoute: "/draft/held-draft",
          },
        },
        [],
        null,
      ),
    );
    await held.store.flush();
    held.stop();

    const next = await reopenReadable();
    expect(next.store.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [oldTabA],
      activeTabId: oldTabA.id,
      canvasByTabId: { [oldTabA.id]: oldCanvasA },
      tabStripLayout: {
        items: [stripItem(oldTabA.id)],
        activeItemId: `tab:epic:${oldTabA.id}`,
      },
      activeRoute: `/epics/${oldTabA.epicId}/${oldTabA.id}`,
    });
    expect(next.store.getWindowSnapshots()["window-b"]).toMatchObject({
      epicTabs: [oldTabB],
      activeTabId: oldTabB.id,
      canvasByTabId: { [oldTabB.id]: oldCanvasB },
      tabStripLayout: {
        items: [stripItem(oldTabB.id)],
        activeItemId: `tab:epic:${oldTabB.id}`,
      },
      landingDrafts: [expect.objectContaining({ id: "held-draft" })],
      activeLandingDraftId: "held-draft",
      activeRoute: "/draft/held-draft",
    });
    next.stop();
    await next.store.flush();
  });

  it("keeps both a newly opened task tab and an upgraded account's saved task tabs, canvas and strip layout when the import index is unread", async () => {
    const oldTab = { id: "tab-old", epicId: "epic-old", name: "Old" };
    const newTab = { id: "tab-new", epicId: "epic-new", name: "New" };
    const oldCanvas: JsonValue = { tiles: ["old-tile"] };
    const newCanvas: JsonValue = { tiles: ["new-tile"] };
    await seedAccountWindows({
      "window-a": {
        ...emptyWindow,
        epicTabs: [oldTab],
        activeTabId: oldTab.id,
        canvasByTabId: { [oldTab.id]: oldCanvas },
        tabStripLayout: strip(oldTab.id),
        activeRoute: `/epics/${oldTab.epicId}/${oldTab.id}`,
      },
    });

    const held = await openWithUnreadIndex();
    await afterBatch(
      held.store.setWindowSnapshots(
        {
          "window-a": {
            ...emptyWindow,
            epicTabs: [newTab],
            activeTabId: newTab.id,
            canvasByTabId: { [newTab.id]: newCanvas },
            tabStripLayout: strip(newTab.id),
            activeRoute: `/epics/${newTab.epicId}/${newTab.id}`,
          },
        },
        [],
        null,
      ),
    );
    await held.store.flush();
    held.stop();

    const next = await reopenReadable();
    expect(next.store.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [newTab, oldTab],
      activeTabId: newTab.id,
      activeRoute: `/epics/${newTab.epicId}/${newTab.id}`,
      canvasByTabId: { [oldTab.id]: oldCanvas, [newTab.id]: newCanvas },
      tabStripLayout: {
        items: [stripItem(newTab.id), stripItem(oldTab.id)],
        activeItemId: `tab:epic:${newTab.id}`,
      },
    });
    next.stop();
    await next.store.flush();
  });

  it("preserves a held split of two newly added task tabs with its ratio and focusedSide when merging into a window's own strip", async () => {
    const t1 = { id: "t1", epicId: "epic-1", name: "One" };
    const t2 = { id: "t2", epicId: "epic-2", name: "Two" };
    const ownTab = { id: "own-tab", epicId: "epic-own", name: "Own" };
    const canvas1: JsonValue = { tiles: ["tile-1"] };
    const canvas2: JsonValue = { tiles: ["tile-2"] };
    const ownCanvas: JsonValue = { tiles: ["tile-own"] };
    const splitItem: JsonValue = {
      kind: "split",
      id: "split-t1-t2",
      left: { kind: "tab", ref: { kind: "epic", id: t1.id } },
      right: { kind: "tab", ref: { kind: "epic", id: t2.id } },
      ratio: 0.35,
      focusedSide: "right",
    };
    await seedAccountWindows({
      "window-a": {
        ...emptyWindow,
        epicTabs: [t1, t2],
        activeTabId: t1.id,
        canvasByTabId: { [t1.id]: canvas1, [t2.id]: canvas2 },
        tabStripLayout: {
          version: 2,
          items: [splitItem],
          activeItemId: "split-t1-t2",
        },
        activeRoute: `/epics/${t1.epicId}/${t1.id}`,
      },
    });

    const held = await openWithUnreadIndex();
    await afterBatch(
      held.store.setWindowSnapshots(
        {
          "window-a": {
            ...emptyWindow,
            epicTabs: [ownTab],
            activeTabId: ownTab.id,
            canvasByTabId: { [ownTab.id]: ownCanvas },
            tabStripLayout: strip(ownTab.id),
            activeRoute: `/epics/${ownTab.epicId}/${ownTab.id}`,
          },
        },
        [],
        null,
      ),
    );
    await held.store.flush();
    held.stop();

    const saved = JSON.parse(await readFile(filePath, "utf8"));
    expect(
      saved.landingByAccount[alice].windows["window-a"].tasks.tabStripLayout
        .items,
    ).toEqual([stripItem(ownTab.id), splitItem]);

    const next = await reopenReadable();
    expect(next.store.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [ownTab, t1, t2],
      activeTabId: ownTab.id,
      canvasByTabId: {
        [t1.id]: canvas1,
        [t2.id]: canvas2,
        [ownTab.id]: ownCanvas,
      },
      tabStripLayout: {
        items: [stripItem(ownTab.id), splitItem],
        activeItemId: `tab:epic:${ownTab.id}`,
      },
    });
    next.stop();
    await next.store.flush();
  });

  it("keeps the window's placement for an overlapping split tab and appends only the newly added side as a standalone tab", async () => {
    const t1 = { id: "t1", epicId: "epic-1", name: "One" };
    const t2 = { id: "t2", epicId: "epic-2", name: "Two" };
    const t3 = { id: "t3", epicId: "epic-3", name: "Three" };
    const t4 = { id: "t4", epicId: "epic-4", name: "Four" };
    const t5 = { id: "t5", epicId: "epic-5", name: "Five" };
    const t6 = { id: "t6", epicId: "epic-6", name: "Six" };
    const otherTab = { id: "other-tab", epicId: "epic-other", name: "Other" };
    const rightAddedSplit: JsonValue = {
      kind: "split",
      id: "split-t1-t2",
      left: { kind: "tab", ref: { kind: "epic", id: t1.id } },
      right: { kind: "tab", ref: { kind: "epic", id: t2.id } },
      ratio: 0.4,
      focusedSide: "left",
    };
    const leftAddedSplit: JsonValue = {
      kind: "split",
      id: "split-t6-t5",
      left: { kind: "tab", ref: { kind: "epic", id: t6.id } },
      right: { kind: "tab", ref: { kind: "epic", id: t5.id } },
      ratio: 0.6,
      focusedSide: "right",
    };
    const bothExistingSplit: JsonValue = {
      kind: "split",
      id: "split-t3-t4",
      left: { kind: "tab", ref: { kind: "epic", id: t3.id } },
      right: { kind: "tab", ref: { kind: "epic", id: t4.id } },
      ratio: 0.5,
      focusedSide: "left",
    };
    await seedAccountWindows({
      "window-a": {
        ...emptyWindow,
        epicTabs: [t1, t2],
        activeTabId: t1.id,
        tabStripLayout: {
          version: 2,
          items: [rightAddedSplit],
          activeItemId: "split-t1-t2",
        },
        activeRoute: `/epics/${t1.epicId}/${t1.id}`,
      },
      "window-b": {
        ...emptyWindow,
        epicTabs: [t6, t5, t3, t4],
        activeTabId: t6.id,
        tabStripLayout: {
          version: 2,
          items: [leftAddedSplit, bothExistingSplit],
          activeItemId: "split-t6-t5",
        },
        activeRoute: `/epics/${t6.epicId}/${t6.id}`,
      },
    });

    const held = await openWithUnreadIndex();
    await afterBatch(
      held.store.setWindowSnapshots(
        {
          "window-a": {
            ...emptyWindow,
            epicTabs: [otherTab, t1],
            activeTabId: t1.id,
            tabStripLayout: {
              version: 2,
              items: [stripItem(otherTab.id), stripItem(t1.id)],
              activeItemId: `tab:epic:${t1.id}`,
            },
            activeRoute: `/epics/${t1.epicId}/${t1.id}`,
          },
          "window-b": {
            ...emptyWindow,
            epicTabs: [t5, t3, t4],
            activeTabId: t5.id,
            tabStripLayout: {
              version: 2,
              items: [stripItem(t5.id), stripItem(t3.id), stripItem(t4.id)],
              activeItemId: `tab:epic:${t5.id}`,
            },
            activeRoute: `/epics/${t5.epicId}/${t5.id}`,
          },
        },
        [],
        null,
      ),
    );
    await held.store.flush();
    held.stop();

    const saved = JSON.parse(await readFile(filePath, "utf8"));
    expect(
      saved.landingByAccount[alice].windows["window-a"].tasks.tabStripLayout
        .items,
    ).toEqual([stripItem(otherTab.id), stripItem(t1.id), stripItem(t2.id)]);
    expect(
      saved.landingByAccount[alice].windows["window-b"].tasks.tabStripLayout
        .items,
    ).toEqual([
      stripItem(t5.id),
      stripItem(t3.id),
      stripItem(t4.id),
      stripItem(t6.id),
    ]);

    const next = await reopenReadable();
    expect(next.store.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [otherTab, t1, t2],
      activeTabId: t1.id,
      tabStripLayout: {
        items: [stripItem(otherTab.id), stripItem(t1.id), stripItem(t2.id)],
        activeItemId: `tab:epic:${t1.id}`,
      },
    });
    expect(next.store.getWindowSnapshots()["window-b"]).toMatchObject({
      epicTabs: [t5, t3, t4, t6],
      activeTabId: t5.id,
      tabStripLayout: {
        items: [
          stripItem(t5.id),
          stripItem(t3.id),
          stripItem(t4.id),
          stripItem(t6.id),
        ],
        activeItemId: `tab:epic:${t5.id}`,
      },
    });
    next.stop();
    await next.store.flush();
  });

  it("keeps a window's open system tab in tabStripLayout while appending held task tabs when epicTabs is empty", async () => {
    const oldTab = { id: "tab-old", epicId: "epic-old", name: "Old" };
    const oldCanvas: JsonValue = { tiles: ["old-tile"] };
    const historySystemTabs: JsonValue = {
      history: {
        id: "history",
        kind: "history",
        name: "History",
        lastPath: null,
      },
      settings: null,
    };
    await seedAccountWindows({
      "window-a": {
        ...emptyWindow,
        epicTabs: [oldTab],
        activeTabId: oldTab.id,
        canvasByTabId: { [oldTab.id]: oldCanvas },
        tabStripLayout: strip(oldTab.id),
        activeRoute: `/epics/${oldTab.epicId}/${oldTab.id}`,
      },
    });

    const held = await openWithUnreadIndex();
    await afterBatch(
      held.store.setWindowSnapshots(
        {
          "window-a": {
            ...emptyWindow,
            tabStripLayout: {
              version: 2,
              items: [],
              activeItemId: "system:history",
              systemTabs: historySystemTabs,
            },
            activeRoute: "/epics",
          },
        },
        [],
        null,
      ),
    );
    await held.store.flush();
    held.stop();

    const next = await reopenReadable();
    expect(next.store.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [oldTab],
      activeTabId: null,
      activeRoute: "/epics",
      canvasByTabId: { [oldTab.id]: oldCanvas },
      tabStripLayout: {
        items: [stripItem(oldTab.id)],
        activeItemId: "system:history",
        systemTabs: historySystemTabs,
      },
    });
    next.stop();
    await next.store.flush();
  });

  it("preserves a held split containing one newly added task tab and one empty pane when merging into a window's own strip", async () => {
    const t1 = { id: "t1", epicId: "epic-1", name: "One" };
    const t2 = { id: "t2", epicId: "epic-2", name: "Two" };
    const ownTabA = { id: "own-tab-a", epicId: "epic-own-a", name: "Own A" };
    const ownTabB = { id: "own-tab-b", epicId: "epic-own-b", name: "Own B" };
    const rightEmptySplit: JsonValue = {
      kind: "split",
      id: "split-t1-empty",
      left: { kind: "tab", ref: { kind: "epic", id: t1.id } },
      right: { kind: "empty" },
      leftRatio: 0.35,
      focusedSide: "left",
      routeBackingSide: "left",
    };
    const leftEmptySplit: JsonValue = {
      kind: "split",
      id: "split-empty-t2",
      left: { kind: "empty" },
      right: { kind: "tab", ref: { kind: "epic", id: t2.id } },
      leftRatio: 0.65,
      focusedSide: "right",
      routeBackingSide: "right",
    };
    const bothEmptySplit: JsonValue = {
      kind: "split",
      id: "split-empty-empty",
      left: { kind: "empty" },
      right: { kind: "empty" },
      leftRatio: 0.5,
      focusedSide: "left",
      routeBackingSide: "left",
    };
    await seedAccountWindows({
      "window-a": {
        ...emptyWindow,
        epicTabs: [t1],
        activeTabId: t1.id,
        tabStripLayout: {
          version: 2,
          items: [rightEmptySplit, bothEmptySplit],
          activeItemId: "split-t1-empty",
          systemTabs: { history: null, settings: null },
          activationHistory: [],
        },
        activeRoute: `/epics/${t1.epicId}/${t1.id}`,
      },
      "window-b": {
        ...emptyWindow,
        epicTabs: [t2],
        activeTabId: t2.id,
        tabStripLayout: {
          version: 2,
          items: [leftEmptySplit],
          activeItemId: "split-empty-t2",
          systemTabs: { history: null, settings: null },
          activationHistory: [],
        },
        activeRoute: `/epics/${t2.epicId}/${t2.id}`,
      },
    });

    const held = await openWithUnreadIndex();
    await afterBatch(
      held.store.setWindowSnapshots(
        {
          "window-a": {
            ...emptyWindow,
            epicTabs: [ownTabA],
            activeTabId: ownTabA.id,
            tabStripLayout: strip(ownTabA.id),
            activeRoute: `/epics/${ownTabA.epicId}/${ownTabA.id}`,
          },
          "window-b": {
            ...emptyWindow,
            epicTabs: [ownTabB],
            activeTabId: ownTabB.id,
            tabStripLayout: strip(ownTabB.id),
            activeRoute: `/epics/${ownTabB.epicId}/${ownTabB.id}`,
          },
        },
        [],
        null,
      ),
    );
    await held.store.flush();
    held.stop();

    const saved = JSON.parse(await readFile(filePath, "utf8"));
    expect(
      saved.landingByAccount[alice].windows["window-a"].tasks.tabStripLayout
        .items,
    ).toEqual([stripItem(ownTabA.id), rightEmptySplit]);
    expect(
      saved.landingByAccount[alice].windows["window-b"].tasks.tabStripLayout
        .items,
    ).toEqual([stripItem(ownTabB.id), leftEmptySplit]);

    const next = await reopenReadable();
    expect(next.store.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [ownTabA, t1],
      activeTabId: ownTabA.id,
      tabStripLayout: {
        items: [stripItem(ownTabA.id), rightEmptySplit],
        activeItemId: `tab:epic:${ownTabA.id}`,
      },
    });
    expect(next.store.getWindowSnapshots()["window-b"]).toMatchObject({
      epicTabs: [ownTabB, t2],
      activeTabId: ownTabB.id,
      tabStripLayout: {
        items: [stripItem(ownTabB.id), leftEmptySplit],
        activeItemId: `tab:epic:${ownTabB.id}`,
      },
    });
    next.stop();
    await next.store.flush();
  });

  it("synthesizes a valid v2 tabStripLayout when the window's own strip is null and held tabs carry a v2 split", async () => {
    const t1 = { id: "t1", epicId: "epic-1", name: "One" };
    const t2 = { id: "t2", epicId: "epic-2", name: "Two" };
    const ownTab = { id: "own-tab", epicId: "epic-own", name: "Own" };
    const splitItem: JsonValue = {
      kind: "split",
      id: "split-t1-t2",
      left: { kind: "tab", ref: { kind: "epic", id: t1.id } },
      right: { kind: "tab", ref: { kind: "epic", id: t2.id } },
      leftRatio: 0.4,
      focusedSide: "right",
      routeBackingSide: "right",
    };
    await seedAccountWindows({
      "window-a": {
        ...emptyWindow,
        epicTabs: [t1, t2],
        activeTabId: t1.id,
        tabStripLayout: {
          version: 2,
          items: [splitItem],
          activeItemId: "split-t1-t2",
          systemTabs: { history: null, settings: null },
          activationHistory: [],
        },
        activeRoute: `/epics/${t1.epicId}/${t1.id}`,
      },
    });

    const held = await openWithUnreadIndex();
    await afterBatch(
      held.store.setWindowSnapshots(
        {
          "window-a": {
            ...emptyWindow,
            epicTabs: [ownTab],
            activeTabId: ownTab.id,
            tabStripLayout: null,
            activeRoute: `/epics/${ownTab.epicId}/${ownTab.id}`,
          },
        },
        [],
        null,
      ),
    );
    await held.store.flush();
    held.stop();

    const expectedLayout: JsonValue = {
      version: 2,
      items: [stripItem(ownTab.id), splitItem],
      activeItemId: `tab:epic:${ownTab.id}`,
      systemTabs: { history: null, settings: null },
      activationHistory: [],
    };
    const saved = JSON.parse(await readFile(filePath, "utf8"));
    expect(
      saved.landingByAccount[alice].windows["window-a"].tasks.tabStripLayout,
    ).toEqual(expectedLayout);

    const next = await reopenReadable();
    expect(next.store.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [ownTab, t1, t2],
      activeTabId: ownTab.id,
      tabStripLayout: expectedLayout,
    });
    next.stop();
    await next.store.flush();
  });
});

describe("a Clear of local data", () => {
  it("removes every account's drafts and keeps each account's open task tabs, in memory and on disk", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const alpha = { id: "tab-a", epicId: "epic-a", name: "Alpha" };
    const bravo = { id: "tab-b", epicId: "epic-a", name: "Bravo" };
    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const seed = new DesktopStateStore({ filePath, logger });
    await seed.load();
    const stopSeed = seed.bindClearFence(ledger);
    for (const [hash, windowId, tabId, name] of [
      [bob, "window-b", "tab-b", "Bravo"],
      [alice, "window-a", "tab-a", "Alpha"],
    ]) {
      await seed.mountLandingAccount(
        hash,
        () => true,
        () => true,
      );
      await afterBatch(
        seed.setWindowSnapshot(windowId, {
          ...snapshotWithTab(tabId, name),
          landingDrafts: [draft(`${name}-draft`)],
        }),
      );
    }
    stopSeed();

    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const stopFence = store.bindClearFence(ledger);
    const session = new DesktopAuthSession();
    const signIn = (userId: string, userName: string) =>
      session.setVerified(
        {
          status: "signed-in",
          token: `synthetic-${userId}`,
          profile: { userId, userName, email: `${userId}@example.test` },
          credentialVersion: 0,
        },
        session.beginSet(),
      );
    signIn("alice", "Alice");
    const accounts = new DesktopStateAdmissions(session);
    const windows = new PerWindowState(store);
    let acceptedClear = 0;
    windows.followAcceptedClear(() => acceptedClear);
    const stopAccounts = windows.followAccounts(accounts);
    const bind = async (windowId: string, accountId: string) => {
      const { admissionId } = accounts.current();
      expect(
        accounts.bind(windowId, admissionId, accountId, acceptedClear),
      ).toBe(true);
      expect(
        await windows.bindLandingAccount(windowId, accountId, admissionId),
      ).toBe(true);
    };
    try {
      await bind("window-a", "alice");
      expect(windows.get("window-a")).toMatchObject({
        epicTabs: [alpha],
        landingDrafts: [{ id: "Alpha-draft" }],
      });

      // As the desktop state's channel hears an accepted Clear.
      acceptedClear = 1;
      ledger.clear({ generation: 1, cutoff: 1 });
      await afterBatch(windows.clearLandingDrafts(1));
      accounts.renew(1);

      await bind("window-a", "alice");
      expect(windows.get("window-a")).toMatchObject({
        epicTabs: [alpha],
        landingDrafts: [],
      });
      signIn("bob", "Bob");
      await bind("window-b", "bob");
      expect(windows.get("window-b")).toMatchObject({
        epicTabs: [bravo],
        landingDrafts: [],
      });
      await store.flush();
    } finally {
      stopAccounts();
      accounts.dispose();
      stopFence();
    }

    const saved = await readFile(filePath, "utf8");
    expect(saved).not.toContain("Alpha-draft");
    expect(saved).not.toContain("Bravo-draft");
    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    reopened.bindClearFence(ledger);
    await reopened.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(reopened.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [alpha],
      landingDrafts: [],
    });
    await reopened.mountLandingAccount(
      bob,
      () => true,
      () => true,
    );
    expect(reopened.getWindowSnapshots()["window-b"]).toMatchObject({
      epicTabs: [bravo],
      landingDrafts: [],
    });
  });

  it("removes a retired account's drafts and their image roots when a Clear lands while it is signed out", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    await seedAliceImageDraft();

    const ledger = unreadLedger();
    ledger.read({ generation: 0, cutoff: 0 });
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.isolateLanding();
    const stop = store.bindClearFence(ledger);
    try {
      await store.mountLandingAccount(
        alice,
        () => true,
        () => true,
      );
      await afterBatch(store.retireAccount(alice));
      await store.mountLandingAccount(
        bob,
        () => true,
        () => true,
      );
      expect(rootedImageHashes(store).has(ALICE_IMAGE)).toBe(true);

      ledger.clear({ generation: 1, cutoff: 1 });
      await afterBatch(store.flush());
      expect(rootedImageHashes(store).has(ALICE_IMAGE)).toBe(false);
    } finally {
      stop();
      await store.flush();
    }

    const saved = await readFile(filePath, "utf8");
    expect(saved).not.toContain("alice-draft");
    expect(saved).not.toContain(ALICE_IMAGE);
    expect(
      JSON.parse(saved).landingByAccount[alice].windows["window-a"],
    ).toMatchObject({
      tasks: {
        epicTabs: [{ id: "alice-tab", epicId: "epic-a", name: "Alice" }],
      },
      landingDrafts: [],
    });

    const returned = new DesktopStateStore({ filePath, logger });
    await returned.load();
    returned.isolateLanding();
    returned.bindClearFence(ledger);
    returned.resumeAccount(alice);
    await returned.mountLandingAccount(
      alice,
      () => true,
      () => true,
    );
    expect(returned.getWindowSnapshots()["window-a"]).toMatchObject({
      epicTabs: [{ id: "alice-tab", epicId: "epic-a", name: "Alice" }],
      landingDrafts: [],
    });
    expect(rootedImageHashes(returned).has(ALICE_IMAGE)).toBe(false);
  });

  it("keeps draft-only windows with an empty projected v2 tabStripLayout through retirement and drops them on Clear", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const draftOnlyWindow = (draftId: string): PerWindowSnapshot => ({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      tabStripLayout: {
        version: 2,
        items: [
          {
            kind: "tab",
            id: `tab:draft:${draftId}`,
            ref: { kind: "draft", id: draftId },
          },
        ],
        activeItemId: `tab:draft:${draftId}`,
        systemTabs: { history: null, settings: null },
        activationHistory: [],
      },
      landingDrafts: [draft(draftId)],
      activeLandingDraftId: draftId,
      activeRoute: `/draft/${draftId}`,
    });

    const retireLedger = unreadLedger();
    retireLedger.read({ generation: 0, cutoff: 0 });
    const retireStore = new DesktopStateStore({ filePath, logger });
    await retireStore.load();
    const stopRetire = retireStore.bindClearFence(retireLedger);
    try {
      retireStore.isolateLanding();
      await retireStore.mountLandingAccount(
        alice,
        () => true,
        () => true,
      );
      await afterBatch(
        retireStore.setWindowSnapshot(
          "window-draft-only",
          draftOnlyWindow("alice-draft"),
        ),
      );
      await retireStore.mountLandingAccount(
        bob,
        () => true,
        () => true,
      );
      await afterBatch(
        retireStore.setWindowSnapshots(
          {
            "window-bob-tasks": snapshotWithTab("bob-tab", "Bob"),
            "window-bob-draft": draftOnlyWindow("bob-draft"),
          },
          [],
          null,
        ),
      );

      await afterBatch(retireStore.retireAccount(alice));
      await afterBatch(retireStore.retireAccount(bob));
    } finally {
      stopRetire();
      await retireStore.flush();
    }

    const savedAfterRetire = JSON.parse(await readFile(filePath, "utf8"));
    expect(savedAfterRetire.landingByAccount[alice]).toMatchObject({
      windows: {
        "window-draft-only": { landingDrafts: [{ id: "alice-draft" }] },
      },
    });
    expect(
      Object.keys(savedAfterRetire.landingByAccount[alice].windows),
    ).toEqual(["window-draft-only"]);
    expect(
      Object.keys(savedAfterRetire.landingByAccount[bob].windows).sort(),
    ).toEqual(["window-bob-draft", "window-bob-tasks"]);
    expect(
      savedAfterRetire.landingByAccount[bob].windows["window-bob-tasks"].tasks
        .epicTabs,
    ).toEqual([{ id: "bob-tab", epicId: "epic-a", name: "Bob" }]);

    const clearPath = join(tempDir, "clear-draft-only.json");
    const clearLedger = unreadLedger();
    clearLedger.read({ generation: 0, cutoff: 0 });
    const clearStore = new DesktopStateStore({ filePath: clearPath, logger });
    await clearStore.load();
    const stopClear = clearStore.bindClearFence(clearLedger);
    try {
      clearStore.isolateLanding();
      await clearStore.mountLandingAccount(
        alice,
        () => true,
        () => true,
      );
      await afterBatch(
        clearStore.setWindowSnapshot(
          "window-draft-only",
          draftOnlyWindow("alice-draft"),
        ),
      );
      await clearStore.mountLandingAccount(
        bob,
        () => true,
        () => true,
      );
      await afterBatch(
        clearStore.setWindowSnapshots(
          {
            "window-bob-tasks": snapshotWithTab("bob-tab", "Bob"),
            "window-bob-draft": draftOnlyWindow("bob-draft"),
          },
          [],
          null,
        ),
      );
      await clearStore.mountLandingAccount(
        null,
        () => true,
        () => true,
      );

      clearLedger.clear({ generation: 1, cutoff: 1 });
      await afterBatch(clearStore.flush());
    } finally {
      stopClear();
      await clearStore.flush();
    }

    const savedAfterClear = JSON.parse(await readFile(clearPath, "utf8"));
    expect(Object.hasOwn(savedAfterClear.landingByAccount, alice)).toBe(false);
    expect(Object.keys(savedAfterClear.landingByAccount[bob].windows)).toEqual([
      "window-bob-tasks",
    ]);
    expect(
      savedAfterClear.landingByAccount[bob].windows["window-bob-tasks"].tasks
        .epicTabs,
    ).toEqual([{ id: "bob-tab", epicId: "epic-a", name: "Bob" }]);
  });
});

describe("DesktopStateStore with a file it could not read", () => {
  it("keeps the windows of a file whose first read failed, under the startup probe and a new window's write", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await afterBatch(
      Promise.all([
        seeded.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
        seeded.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
      ]),
    );

    faults.readFailures = 1;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    expect(store.getRestorableWindowEntries()).toEqual([]);
    expect(store.loadedAuthoritatively()).toBe(false);
    const perWindowState = new PerWindowState(store);
    await afterBatch(perWindowState.update("window-c", {}));
    expect(store.loadedAuthoritatively()).toBe(true);
    await afterBatch(
      perWindowState.update("window-c", {
        epicTabs: [{ id: "tab-c", epicId: "epic-a", name: "Charlie" }],
      }),
    );

    expect(await reopenedNames(filePath)).toEqual({
      "window-a": "Alpha",
      "window-b": "Bravo",
      "window-c": "Charlie",
    });
  });

  it("refuses a write while the file still cannot be read, and leaves it as it was", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await afterBatch(
      seeded.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    );
    const before = await readFile(filePath, "utf8");

    faults.readFailures = 2;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    await expect(
      afterBatch(
        store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
      ),
    ).rejects.toMatchObject({
      name: "DesktopStateFileUnreadableError",
      cause: { code: "EIO" },
    });
    expect(await readFile(filePath, "utf8")).toBe(before);
    store.deleteWindowSnapshot("window-a", false);

    await store.flush();
    expect(await reopenedNames(filePath)).toEqual({ "window-b": "Bravo" });
  });

  it("rereads an unreadable file once per retry, not once per change, and keeps every change for when it reads", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await afterBatch(
      seeded.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    );

    faults.readFailures = Number.MAX_SAFE_INTEGER;
    faults.reads = 0;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    logger.error.mockClear();
    // A burst: a change every batch for three seconds.
    const answers: Promise<void>[] = [];
    for (let index = 0; index < 30; index += 1) {
      const answer = store.setWindowSnapshot(
        "window-b",
        snapshotWithTab("tab-b", `Bravo ${index}`),
      );
      answer.catch(() => undefined);
      answers.push(answer);
      await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS);
    }
    const settled = await Promise.allSettled(answers);
    expect(settled.every(({ status }) => status === "rejected")).toBe(true);
    // The load, the first write, and the retry one second later.
    expect(faults.reads).toBe(3);
    expect(logger.error).toHaveBeenCalledTimes(1);

    faults.readFailures = 0;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(faults.reads).toBe(4);
    await store.flush();
    expect(await reopenedNames(filePath)).toEqual({
      "window-a": "Alpha",
      "window-b": "Bravo 29",
    });
  });

  it("keeps a change made during a failed reread on the retry's schedule", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await afterBatch(
      seeded.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    );

    faults.readFailures = Number.MAX_SAFE_INTEGER;
    faults.reads = 0;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    await expect(
      afterBatch(
        store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
      ),
    ).rejects.toMatchObject({
      name: "DesktopStateFileUnreadableError",
      cause: { code: "EIO" },
    });
    expect(faults.reads).toBe(2);

    const held = Promise.withResolvers<void>();
    faults.holdRead = held.promise;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(faults.reads).toBe(3);
    const during = store.setWindowSnapshot(
      "window-b",
      snapshotWithTab("tab-b", "Latest"),
    );
    during.catch(() => undefined);
    held.resolve();
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS);
    await expect(during).rejects.toMatchObject({
      name: "DesktopStateFileUnreadableError",
      cause: { code: "EIO" },
    });
    // The next read waits for the five-second retry.
    expect(faults.reads).toBe(3);

    faults.holdRead = null;
    faults.readFailures = 0;
    await store.flush();
    expect(await reopenedNames(filePath)).toEqual({
      "window-a": "Alpha",
      "window-b": "Latest",
    });
  });

  it("saves, without a flush, a change answered while the recovery write was landing", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await afterBatch(
      seeded.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    );

    faults.readFailures = 2;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    await expect(
      afterBatch(
        store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
      ),
    ).rejects.toMatchObject({
      name: "DesktopStateFileUnreadableError",
      cause: { code: "EIO" },
    });

    const recoveryOnDisk = Promise.withResolvers<void>();
    // Fires once the recovery's payload is on disk, before its write settles.
    const stop = store.onDurableLandingLineage(() => {
      stop();
      store
        .setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Latest"))
        .catch(() => undefined);
      recoveryOnDisk.resolve();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    await recoveryOnDisk.promise;
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS);
    await vi.waitFor(async () => {
      expect(await reopenedNames(filePath)).toEqual({
        "window-a": "Alpha",
        "window-b": "Latest",
      });
    });
  });

  it("keeps an unparsable file it cannot set aside on one retry chain, then sets it aside", async () => {
    await writeFile(filePath, "{ not json");
    faults.setAsideFailures = Number.MAX_SAFE_INTEGER;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    logger.error.mockClear();
    for (const name of ["Beta", "Latest"]) {
      await expect(
        afterBatch(
          store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", name)),
        ),
      ).rejects.toMatchObject({
        name: "DesktopStateFileUnreadableError",
        cause: { code: "EACCES" },
      });
    }
    // The load and the first write; the second change waits for the retry.
    expect(faults.reads).toBe(2);
    expect(logger.error).toHaveBeenCalledTimes(1);

    faults.setAsideFailures = 0;
    await store.flush();
    expect(await reopenedNames(filePath)).toEqual({ "window-a": "Latest" });
    const aside = (await readdir(tempDir)).filter((name) =>
      name.startsWith("desktop-windows.unreadable-"),
    );
    expect(aside).toHaveLength(1);
  });

  it("sets an unparsable file aside and starts from no windows", async () => {
    await writeFile(filePath, "{ not json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    // No windows are served in place of the set-aside file's.
    expect(store.loadedAuthoritatively()).toBe(false);
    await afterBatch(
      store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    );

    const aside = (await readdir(tempDir)).filter((name) =>
      name.startsWith("desktop-windows.unreadable-"),
    );
    expect(aside).toHaveLength(1);
    expect(await readFile(join(tempDir, aside[0] ?? ""), "utf8")).toBe(
      "{ not json",
    );
    expect(await reopenedNames(filePath)).toEqual({ "window-a": "Alpha" });
  });
});

/** The import ledger's clear state, unreadable until `read` answers it. */
function unreadLedger() {
  let fence: { generation: number; cutoff: number } | null = null;
  const listeners = new Set<(change: { readonly kind: string }) => void>();
  return {
    clearFence: () => fence,
    onChange(listener: (change: { readonly kind: string }) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    read(next: { generation: number; cutoff: number }) {
      fence = next;
      for (const listener of listeners) listener({ kind: "ledger-ready" });
    },
    clear(next: { generation: number; cutoff: number }) {
      fence = next;
      for (const listener of listeners) listener({ kind: "cleared" });
    },
  };
}

describe("landing drafts while the import ledger cannot be read", () => {
  it("cuts pre-Clear drafts from unread recovery, disk, and retained roots, and keeps their task windows", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await afterBatch(
      seeded.setWindowSnapshot("window-a", {
        ...snapshotWithTab("old-tab", "Old task state"),
        canvasByTabId: { "old-tab": { image: "old-image" } },
        tabStripLayout: {
          version: 2,
          items: [{ kind: "tab", ref: { kind: "epic", id: "old-tab" } }],
        },
        landingDrafts: [draft("old-draft")],
        activeLandingDraftId: "old-draft",
      }),
    );

    faults.readFailures = 1;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    expect(store.loadedAuthoritatively()).toBe(false);
    const ledger = unreadLedger();
    store.bindClearFence(ledger);
    store.isolateLanding();
    ledger.clear({ generation: 1, cutoff: 1 });
    expect(store.allLandingRoots()).toEqual([
      {},
      {},
      {},
      [],
      [],
      {},
      {},
      undefined,
    ]);

    await store.flush();

    const tasks = {
      epicTabs: [{ id: "old-tab", epicId: "epic-a", name: "Old task state" }],
      activeTabId: "old-tab",
      canvasByTabId: { "old-tab": { image: "old-image" } },
    };
    const saved = await readFile(filePath, "utf8");
    expect(saved).not.toContain("old-draft");
    expect(JSON.parse(saved)).toMatchObject({
      landingClearGeneration: 1,
      landingByAccount: {},
      landingDraftLineage: {},
      windows: {
        "window-a": {
          ...tasks,
          landingDrafts: [],
          activeLandingDraftId: null,
        },
      },
    });
    expect(store.allLandingRoots()).toEqual([
      { "window-a": expect.objectContaining(tasks) },
      {},
      {},
      [],
      [],
      {},
      {},
      undefined,
    ]);
  });

  it.each([
    { cutoff: 2, kept: true },
    { cutoff: 3, kept: false },
  ])(
    "holds them, keeps them on disk, and serves them only if no clear came after them (cutoff $cutoff)",
    async ({ cutoff, kept }) => {
      const writer = new DesktopStateStore({ filePath, logger });
      await writer.load();
      const written = unreadLedger();
      written.read({ generation: 2, cutoff: 1 });
      writer.bindClearFence(written);
      await afterBatch(
        writer.setWindowSnapshots(
          {
            "window-a": {
              ...snapshotWithTab("tab-a", "Alpha"),
              landingDrafts: [draft("held")],
            },
          },
          [],
          null,
        ),
      );

      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      const ledger = unreadLedger();
      store.bindClearFence(ledger);
      const windows = new PerWindowState(store);
      expect(windows.get("window-a").landingDrafts).toEqual([]);
      await afterBatch(windows.update("window-a", { activeRoute: "/home" }));
      expect(await readFile(filePath, "utf8")).toContain('"held"');
      // No generation can be given to a draft written now: it lands, but is
      // not answered as saved.
      await expect(
        afterBatch(
          windows.update("window-a", {
            landingDraftEdits: [
              { kind: "create", draft: draft("fresh"), clearRevision: 0 },
            ],
          }),
        ),
      ).rejects.toThrow("not proven saved");
      expect(await readFile(filePath, "utf8")).toContain('"fresh"');

      const changed: string[] = [];
      windows.on("change", ({ windowId }) => changed.push(windowId));
      ledger.read({ generation: 3, cutoff });
      expect(windows.get("window-a").landingDrafts.map(({ id }) => id)).toEqual(
        kept ? ["fresh", "held"] : ["fresh"],
      );
      expect(changed).toEqual(kept ? ["window-a"] : []);
      // Once the ledger can say, the window's next write is answered.
      await afterBatch(windows.update("window-a", {}));

      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      reopened.bindClearFence(ledger);
      expect(
        reopened
          .getWindowSnapshots()
          ["window-a"]?.landingDrafts.map(({ id }) => id),
      ).toEqual(kept ? ["fresh", "held"] : ["fresh"]);
    },
  );

  it("answers no landing write as saved while the ledger is unknown, though the window file is unread too", async () => {
    await writeFile(filePath, JSON.stringify({ version: 2, windows: {} }));
    faults.readFailures = 1;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    expect(store.loadedAuthoritatively()).toBe(false);
    const ledger = unreadLedger();
    store.bindClearFence(ledger);
    const windows = new PerWindowState(store);
    await expect(
      afterBatch(
        windows.update("window-a", {
          landingDraftEdits: [
            { kind: "create", draft: draft("fresh"), clearRevision: 0 },
          ],
        }),
      ),
    ).rejects.toThrow("not proven saved");

    ledger.read({ generation: 2, cutoff: 1 });
    await afterBatch(windows.update("window-a", {}));
    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    reopened.bindClearFence(ledger);
    expect(
      reopened
        .getWindowSnapshots()
        ["window-a"]?.landingDrafts.map(({ id }) => id),
    ).toEqual(["fresh"]);
  });
});
