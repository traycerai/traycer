import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { setImmediate as waitImmediate } from "node:timers/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type {
  JsonValue,
  PerWindowLandingDraft,
  PerWindowSnapshot,
} from "../../../ipc-contracts/window-types";
import { PerWindowState } from "../per-window-state";
import { DesktopStateStore } from "../desktop-state-store";

// Faults at the fs boundary. Everything not overridden passes through to the
// real filesystem; the store's durable temp write opens its file with `open`.
const faults = vi.hoisted(() => ({
  tempOpenFailures: 0,
  readFailures: 0,
  setAsideFailures: 0,
  tempOpens: 0,
  reads: 0,
  holdRead: null as Promise<void> | null,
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

describe("DesktopStateStore window retirement", () => {
  it("does not restore legacy unowned task state after a deliberate window close", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    await afterBatch(
      store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    );

    // The first account-isolation pass parks legacy task state as unowned.
    // A deliberate close must retire that parked copy as well as the visible
    // window snapshot, or the next restart writes it back into the window.
    store.isolateLanding();
    store.deleteWindowSnapshot("window-a", false);
    await afterBatch(store.flush());

    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    expect(reopened.getWindowSnapshots()).not.toHaveProperty("window-a");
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

describe("DesktopStateStore across an account switch", () => {
  it("keeps legacy tabs unclaimed and restores each admitted account's tabs after a cold reload", async () => {
    const alice = credentialAccountHash("alice");
    const bob = credentialAccountHash("bob");
    const legacy = new DesktopStateStore({ filePath, logger });
    await legacy.load();
    await afterBatch(
      legacy.setWindowSnapshot(
        "shared",
        snapshotWithTab("legacy-tab", "Legacy"),
      ),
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

    const asAlice = await mounted(alice);
    expect(asAlice.store.getWindowSnapshots().shared?.epicTabs).toEqual([]);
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
  it("cuts pre-Clear task windows from unread recovery, disk, and retained roots", async () => {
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

    const saved = await readFile(filePath, "utf8");
    expect(saved).not.toContain("old-tab");
    expect(saved).not.toContain("old-image");
    expect(saved).not.toContain("Old task state");
    expect(saved).not.toContain("old-draft");
    expect(JSON.parse(saved)).toMatchObject({
      landingClearGeneration: 1,
      landingByAccount: {},
      landingDraftLineage: {},
      windows: {
        "window-a": {
          epicTabs: [],
          activeTabId: null,
          canvasByTabId: {},
          landingDrafts: [],
          activeLandingDraftId: null,
        },
      },
    });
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
