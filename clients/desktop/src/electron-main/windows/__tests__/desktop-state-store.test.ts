import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { landingDraftContentFingerprint } from "@traycer-clients/shared/landing-send-operations";
import { createDesktopPerWindowProjectionBridge } from "@/lib/windows/per-window-projection-debounce";
import type {
  PerWindowLandingDraft,
  PerWindowSnapshot,
  PerWindowStatePatch,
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

describe("a window's projection through main to disk", () => {
  it("retries an unapplied undo offer together with its pending link", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    await afterBatch(
      windows.update("window-a", { landingDrafts: [draft("a")] }),
    );
    let registered = false;
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) =>
        registered
          ? windows.update("window-a", patch)
          : Promise.resolve(undefined),
    });
    await expect(
      projection.update({
        landingLineageEdits: [
          {
            kind: "offer-undo",
            draftId: "a",
            ownershipEpoch: null,
            undoOfferId: "hold",
          },
        ],
      }),
    ).rejects.toThrow("main did not apply");
    registered = true;
    const neutral = projection.update({ activeTabId: "tab-a" });
    const drain = projection.flush();
    vi.advanceTimersByTime(WRITE_BATCH_MS);
    const restored = projection.update({
      landingLineageEdits: [
        {
          kind: "link",
          predecessor: "a",
          draftId: "b",
          ownershipEpoch: null,
          undoOfferId: "hold",
        },
      ],
    });
    await neutral;
    await vi.advanceTimersByTimeAsync(0);
    await afterBatch(restored);
    await afterBatch(drain);
    projection.dispose();
    expect(store.getLandingDraftLineage().b).toMatchObject({
      key: "a",
      status: "live",
    });
  });

  it("a recovery retry cannot overwrite another draft's applied edit after a disk failure", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    await afterBatch(
      windows.update("window-a", { landingDrafts: [draft("a")] }),
    );
    let attempts = 0;
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => {
        const edits = patch.landingDraftEdits ?? [];
        if (
          edits.some((edit) => edit.kind === "confirm-recovery") &&
          ++attempts === 1
        )
          return Promise.reject(new Error("confirmation failed"));
        return windows.update("window-a", {
          ...patch,
          landingDraftEdits: edits.filter(
            (edit) => edit.kind !== "confirm-recovery",
          ),
        });
      },
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    await expect(
      projection.update({
        landingDraftEdits: [
          {
            kind: "confirm-recovery",
            draftId: "x",
            token: "x",
            clearRevision: 0,
          },
        ],
      }),
    ).rejects.toThrow("confirmation failed");
    const edit = (lastTouchedAt: number) =>
      projection.update({
        landingDraftEdits: [
          {
            kind: "set",
            draftId: "a",
            ownershipEpoch: null,
            clearRevision: 0,
            fields: { lastTouchedAt },
          },
        ],
      });
    const first = edit(1);
    await Promise.resolve();
    vi.advanceTimersByTime(WRITE_BATCH_MS);
    const later = edit(2);
    const drain = projection.flushForSend?.() ?? projection.flush();
    await first;
    faults.tempOpenFailures = 1;
    await expect(afterBatch(later)).rejects.toThrow("injected write failure");
    await afterBatch(drain);
    projection.dispose();
    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    expect(
      reopened.getWindowSnapshots()["window-a"]?.landingDrafts[0]
        ?.lastTouchedAt,
    ).toBe(2);
  });

  it("keeps the shared timer after a failed write", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-a", patch),
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    faults.tempOpenFailures = 1;
    const first = projection.update({ activeTabId: "tab-a" });
    const other = windows.update("window-b", { activeTabId: "tab-b" });
    const sent = projection.flushForSend?.() ?? projection.flush();
    const firstBatch = Promise.allSettled([first, other]);
    await afterBatch(firstBatch);
    await vi.advanceTimersByTimeAsync(0);
    const later = windows.update("window-b", { activeTabId: "tab-c" });
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS);
    await store.flush();
    await Promise.all([sent, later]);
    projection.dispose();
    expect(faults.tempOpens).toBe(2);
  });

  it.each([
    "before",
    "during",
    "with late reply",
    "after replacement reply",
    "during second write",
    "both during separate writes",
    "same turn after flush",
    "same turn after Send",
  ])(
    "keeps the newer draft when the first edit goes unacknowledged (%s)",
    async (when) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      const windows = new PerWindowState(store);
      await afterBatch(
        windows.update("window-a", { landingDrafts: [draft("a")] }),
      );
      const refused = Promise.withResolvers<undefined>();
      let registered = false;
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) =>
          registered ? windows.update("window-a", patch) : refused.promise,
      });
      const edit = (lastTouchedAt: number) =>
        projection.update({
          landingDraftEdits: [
            {
              kind: "set",
              draftId: "a",
              ownershipEpoch: null,
              clearRevision: 0,
              fields: { lastTouchedAt },
            },
          ],
        });
      if (when.startsWith("same turn")) {
        refused.resolve(undefined);
        await expect(edit(1)).rejects.toThrow("main did not apply");
        registered = true;
        const drain = when.endsWith("Send")
          ? (projection.flushForSend?.() ?? projection.flush())
          : projection.flush();
        const replacement = edit(2);
        await vi.advanceTimersByTimeAsync(0);
        await afterBatch(Promise.all([drain, replacement]));
        projection.dispose();
        const reopened = new DesktopStateStore({ filePath, logger });
        await reopened.load();
        expect(
          reopened.getWindowSnapshots()["window-a"]?.landingDrafts[0]
            ?.lastTouchedAt,
        ).toBe(2);
        return;
      }
      if (
        when === "before" ||
        when === "during" ||
        when === "both during separate writes" ||
        when === "during second write"
      )
        refused.resolve(undefined);
      if (when === "before" || when === "during second write")
        await expect(edit(1)).rejects.toThrow("main did not apply");
      registered = true;
      const neutral = projection.update({ activeTabId: "tab-a" });
      const drain = projection.flush();
      vi.advanceTimersByTime(WRITE_BATCH_MS);
      if (when === "during" || when === "both during separate writes") {
        registered = false;
        await expect(edit(1)).rejects.toThrow("main did not apply");
        registered = true;
      }
      let late: Promise<void> | undefined;
      if (when === "with late reply" || when === "after replacement reply") {
        registered = false;
        late = expect(edit(1)).rejects.toThrow("main did not apply");
        await Promise.resolve();
        registered = true;
      }
      if (
        when === "during second write" ||
        when === "both during separate writes"
      ) {
        const second = projection.update({ activeTabId: "tab-b" });
        await neutral;
        await vi.advanceTimersByTimeAsync(0);
        const final = edit(2);
        await afterBatch(Promise.all([second, final]));
        await afterBatch(drain);
        projection.dispose();
        expect(windows.get("window-a").landingDrafts[0]?.lastTouchedAt).toBe(2);
        return;
      }
      const replacement = edit(2);
      await neutral;
      await vi.advanceTimersByTimeAsync(0);
      if (when === "with late reply") refused.resolve(undefined);
      await afterBatch(replacement);
      if (when === "after replacement reply") refused.resolve(undefined);
      await late;
      await afterBatch(drain);
      projection.dispose();
      const reopened = new DesktopStateStore({ filePath, logger });
      await reopened.load();
      expect(
        reopened.getWindowSnapshots()["window-a"]?.landingDrafts[0]
          ?.lastTouchedAt,
      ).toBe(2);
    },
  );

  it("does not split a tab ownership change from the next window snapshot", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const pending = windows.update("window-a", { activeRoute: "/settings" });
    store.setOwnershipEntries([
      { tabId: "tab-b", epicId: "task-b", windowId: "window-b" },
    ]);
    const sending = windows.requestWrite?.("window-a", "send");
    const other = windows.update("window-b", { activeTabId: "tab-b" });
    const timers = vi.getTimerCount();
    await store.flush();
    await Promise.all([pending, other, sending]);
    expect(timers).toBe(1);
    expect(faults.tempOpens).toBe(1);
  });

  it.each(["snapshot", "delete", "stash"])(
    "keeps a second window's %s on its batch timer",
    async (kind) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      const windows = new PerWindowState(store);
      const pending = windows.update("window-a", { activeRoute: "/settings" });
      const other =
        kind === "snapshot"
          ? store.setWindowSnapshot("window-b", snapshotWithTab("b", "Other"))
          : kind === "stash"
            ? store.stageUnclaimedLanding("window-b", [draft("b")], 1)
            : store.deleteWindowSnapshot("window-b", false);
      const sending = windows.requestWrite?.("window-a", "send");
      const timers = vi.getTimerCount();
      await afterBatch(Promise.all([other, pending, sending]));
      expect(timers).toBe(1);
    },
  );

  it("saves the required key before a later unrelated receipt can cover the drain", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const missing = Promise.withResolvers<undefined>();
    let registered = false;
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) =>
        registered ? windows.update("window-a", patch) : missing.promise,
    });
    const a = projection.update({ landingDrafts: [draft("a")] });
    const drain = projection.flush();
    const b = projection.update({ landingDrafts: [draft("b")] });
    await Promise.resolve();
    registered = true;
    const neutral = projection.update({ activeTabId: "tab" });
    missing.resolve(undefined);
    await Promise.allSettled([a, b]);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(WRITE_BATCH_MS);
    const c = projection.update({ landingDrafts: [draft("c")] });
    await neutral;
    await drain;
    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    await afterBatch(c);
    projection.dispose();
    expect(
      reopened.getWindowSnapshots()["window-a"]?.landingDrafts[0]?.id,
    ).toBe("b");
  });

  it.each(["completed", "declined"])(
    "does not hold another window after the shared-file check was %s",
    async (mode) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      const windows = new PerWindowState(store);
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) => windows.update("window-a", patch),
        requestWrite: (mode) => windows.requestWrite("window-a", mode),
      });
      const shared =
        mode === "declined"
          ? windows.update("window-b", { activeRoute: "/" })
          : undefined;
      const first = projection.update({ activeTabId: "a" });
      await afterBatch(
        Promise.all([
          shared,
          first,
          projection.flushForSend?.() ?? projection.flush(),
        ]),
      );
      if (mode === "completed") await projection.flush();
      const other = windows.update("window-b", { activeRoute: "/settings" });
      let done = false;
      const drain = projection.flush().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      const released = done;
      await afterBatch(Promise.all([other, drain]));
      projection.dispose();
      expect(released).toBe(true);
    },
  );

  it("both drains await the retry of a draft main did not apply", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const update = vi.fn((patch: PerWindowStatePatch) =>
      // A window the shell cannot resolve gets no acknowledgement.
      patch.landingDraftEdits !== undefined
        ? Promise.resolve(undefined)
        : windows.update("window-a", patch),
    );
    const projection = createDesktopPerWindowProjectionBridge({
      update,
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    await expect(
      projection.update({
        landingDraftEdits: [
          { kind: "remove", draftId: "a", ownershipEpoch: null },
        ],
      }),
    ).rejects.toThrow("main did not apply");
    const neutral = projection.update({ activeTabId: "one" });
    const first = projection.flush();
    const send = projection.flushForSend?.() ?? projection.flush();
    const joined = Promise.allSettled([first, send]);
    const later = projection.update({ activeTabId: "two" });
    await afterBatch(Promise.all([neutral, later]));
    const statuses = (await joined).map(({ status }) => status);
    projection.dispose();
    expect(statuses).toEqual(["rejected", "rejected"]);
    expect(update).toHaveBeenCalledTimes(4);
  });

  it("uses each ordered create receipt once across overlapping direct sends", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const update = vi.fn((patch: PerWindowStatePatch) =>
      windows.update("window-a", patch),
    );
    const projection = createDesktopPerWindowProjectionBridge({
      update,
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    const submit = (id: string) => {
      const edit = projection.update({
        landingDraftEdits: [
          { kind: "create", draft: draft(id), clearRevision: 0 },
        ],
      });
      const sent = projection.flushForSend?.() ?? projection.flush();
      return Promise.all([edit, sent]);
    };
    const a = submit("a");
    const b = submit("b");
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS);
    await store.flush();
    await Promise.all([a, b]);
    projection.dispose();
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("keeps ordinary writes batched and flushes pending and in-flight projections", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-a", patch),
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    const flushForSend = () =>
      projection.flushForSend?.() ?? projection.flush();

    const ordinary = projection.update({
      landingDrafts: [draft("ordinary")],
    });
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS - 1);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    await ordinary;

    const pending = projection.update({
      landingDrafts: [draft("draft-a")],
    });
    // The editor has already projected this edit into main's batch before Send.
    await Promise.resolve();
    expect(vi.getTimerCount()).toBe(1);
    const pendingFlush = flushForSend();
    expect(vi.getTimerCount()).toBe(0);

    // The first write is in flight through its async filesystem setup. Queue a
    // newer projection before it yields, so flush must also drain that write.
    const behind = projection.update({
      landingDrafts: [draft("draft-a"), draft("draft-b")],
    });
    const behindFlush = flushForSend();
    await Promise.all([pending, pendingFlush, behind, behindFlush]);

    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    expect(
      reopened
        .getWindowSnapshots()
        ["window-a"]?.landingDrafts.map((row) => row.id),
    ).toEqual(["draft-a", "draft-b"]);
    projection.dispose();
  });

  it("leaves another window's queued edit batched when the sender is already writing", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-a", patch),
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    const flushForSend = () =>
      projection.flushForSend?.() ?? projection.flush();
    const first = projection.update({ landingDrafts: [draft("a")] });
    const writing = flushForSend();
    expect(vi.getTimerCount()).toBe(0);
    const later = windows.update("window-b", { landingDrafts: [draft("b")] });
    await Promise.all([first, writing, flushForSend()]);
    projection.dispose();
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS - 1);
    expect(faults.tempOpens).toBe(1);
    await afterBatch(later);
    expect(faults.tempOpens).toBe(2);
  });

  it("joins a later edit already in main without resending it or rushing its timer", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const update = vi.fn((patch: PerWindowStatePatch) =>
      windows.update("window-a", patch),
    );
    const projection = createDesktopPerWindowProjectionBridge({
      update,
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    const first = projection.update({ landingDrafts: [draft("a")] });
    const sent = projection.flushForSend?.() ?? projection.flush();
    expect(vi.getTimerCount()).toBe(0);
    const later = projection.update({ landingDrafts: [draft("b")] });
    await first;
    await vi.advanceTimersByTimeAsync(0);
    const timers = vi.getTimerCount();
    // Start the later write. A third edit is still in flight at its receipt.
    vi.advanceTimersByTime(WRITE_BATCH_MS);
    const third = projection.update({ landingDrafts: [draft("c")] });
    await later;
    await afterBatch(Promise.all([sent, third]));
    projection.dispose();
    expect(update).toHaveBeenCalledTimes(3);
    expect(timers).toBe(1);
  });

  it("cannot finish Send on two failed writes and a third pending edit", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-a", patch),
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    faults.tempOpenFailures = 10;
    const first = projection.update({ landingDrafts: [draft("a")] });
    const sent = projection.flushForSend?.() ?? projection.flush();
    expect(vi.getTimerCount()).toBe(0);
    const settled = Promise.allSettled([sent]);
    const second = projection.update({ landingDrafts: [draft("b")] });
    await expect(first).rejects.toThrow("injected write failure");
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(WRITE_BATCH_MS);
    const third = projection.update({ landingDrafts: [draft("c")] });
    await expect(second).rejects.toThrow("injected write failure");
    await expect(afterBatch(third)).rejects.toThrow("injected write failure");
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS);
    expect((await settled)[0]?.status).toBe("rejected");
    projection.dispose();
  });

  it.each(["snapshot", "create"])(
    "does not replay a %s made while an ordinary flush waits for a shared file",
    async (kind) => {
      const store = new DesktopStateStore({ filePath, logger });
      await store.load();
      const windows = new PerWindowState(store);
      const update = vi.fn((patch: PerWindowStatePatch) =>
        windows.update("window-a", patch),
      );
      const projection = createDesktopPerWindowProjectionBridge({
        update,
        requestWrite: (mode) => windows.requestWrite("window-a", mode),
      });
      const first = projection.update({ landingDrafts: [draft("a")] });
      const sent = projection.flushForSend?.() ?? projection.flush();
      expect(vi.getTimerCount()).toBe(0);
      const drain = projection.flush();
      const other = windows.update("window-b", { activeRoute: "/settings" });
      await Promise.all([first, sent]);
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(WRITE_BATCH_MS);
      const later = projection.update(
        kind === "snapshot"
          ? { landingDrafts: [draft("b")] }
          : {
              landingDraftEdits: [
                { kind: "create", draft: draft("b"), clearRevision: 0 },
              ],
            },
      );
      await other;
      await afterBatch(Promise.all([drain, later]));
      projection.dispose();
      expect(update).toHaveBeenCalledTimes(2);
    },
  );

  it("does not inherit another window's failed save after Send", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-a", patch),
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    const first = projection.update({ activeRoute: "/settings" });
    await afterBatch(
      Promise.all([first, projection.flushForSend?.() ?? projection.flush()]),
    );
    faults.tempOpenFailures = 1;
    const other = windows.update("window-b", { activeRoute: "/" });
    const results = Promise.allSettled([other, projection.flush()]);
    await vi.advanceTimersByTimeAsync(0);
    const [failed, own] = await afterBatch(results);
    await store.flush();
    projection.dispose();
    expect(failed.status).toBe("rejected");
    expect(own.status).toBe("fulfilled");
  });

  it("keeps the batch timer if a second window joins while the writer is busy", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const windows = new PerWindowState(store);
    const first = windows.update("window-a", { activeRoute: "/" });
    const writing = store.flush();
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update("window-a", patch),
      requestWrite: (mode) => windows.requestWrite("window-a", mode),
    });
    const edit = projection.update({ landingDrafts: [draft("a")] });
    const send = projection.flushForSend?.() ?? projection.flush();
    const joined = windows.update("window-b", { activeRoute: "/settings" });
    await Promise.all([first, writing]);
    await vi.advanceTimersByTimeAsync(WRITE_BATCH_MS - 1);
    const timers = vi.getTimerCount();
    await afterBatch(Promise.all([edit, send, joined]));
    projection.dispose();
    expect(timers).toBe(1);
    expect(faults.tempOpens).toBe(2);
  });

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
  };
}

describe("landing drafts while the import ledger cannot be read", () => {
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
