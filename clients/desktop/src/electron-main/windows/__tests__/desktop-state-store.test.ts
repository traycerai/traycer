import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PerWindowSnapshot } from "../../../ipc-contracts/window-types";
import { PerWindowState } from "../per-window-state";
import { DesktopStateStore } from "../desktop-state-store";

// Faults at the fs boundary. Everything not overridden passes through to the
// real filesystem; the store's durable temp write opens its file with `open`.
const faults = vi.hoisted(() => ({
  tempOpenFailures: 0,
  readFailures: 0,
  tempOpens: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const open: typeof actual.open = (path, ...rest) => {
    if (String(path).endsWith(".tmp")) {
      faults.tempOpens += 1;
      if (faults.tempOpenFailures > 0) {
        faults.tempOpenFailures -= 1;
        return Promise.reject(new Error("injected write failure"));
      }
    }
    return actual.open(path, ...rest);
  };
  const readFileWithFaults = ((path: string, options: "utf8") => {
    if (
      String(path).endsWith("desktop-windows.json") &&
      faults.readFailures > 0
    ) {
      faults.readFailures -= 1;
      const error: NodeJS.ErrnoException = new Error("injected EIO");
      error.code = "EIO";
      return Promise.reject(error);
    }
    return actual.readFile(path, options);
  }) as typeof actual.readFile;
  // Mirror the stubs onto `default` too - vite/esbuild CJS interop can read
  // `default.open`, and a spread of the real namespace would otherwise leave
  // the un-mocked implementation reachable there.
  const mocked = { ...actual, open, readFile: readFileWithFaults };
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
  faults.tempOpens = 0;
  tempDir = await mkdtemp(join(tmpdir(), "traycer-desktop-state-store-"));
  filePath = join(tempDir, "desktop-windows.json");
  logger.warn.mockClear();
  logger.error.mockClear();
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(tempDir, { recursive: true, force: true });
});

describe("DesktopStateStore writes", () => {
  it("rejects a write that fails, keeps the change owed, and lands it on the next retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    await store.setWindowSnapshot(
      "window-a",
      snapshotWithTab("tab-a", "Alpha"),
    );

    faults.tempOpenFailures = 1;
    await expect(
      store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Beta")),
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
      store.setWindowSnapshot("window-a", snapshotWithTab("tab-a", "Alpha")),
    ).rejects.toThrow("injected write failure");
    await expect(store.flush()).rejects.toThrow("injected write failure");

    await store.flush();
    expect(await reopenedNames(filePath)).toEqual({ "window-a": "Alpha" });
  });

  it("writes changes made during a write together, in the one write after it", async () => {
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const first = store.setWindowSnapshot(
      "window-a",
      snapshotWithTab("tab-a", "Alpha"),
    );
    const second = store.setWindowSnapshot(
      "window-b",
      snapshotWithTab("tab-b", "Bravo"),
    );
    const third = store.setWindowSnapshot(
      "window-c",
      snapshotWithTab("tab-c", "Charlie"),
    );
    await Promise.all([first, second, third]);

    expect(faults.tempOpens).toBe(2);
    expect(await reopenedNames(filePath)).toEqual({
      "window-a": "Alpha",
      "window-b": "Bravo",
      "window-c": "Charlie",
    });
  });
});

describe("DesktopStateStore with a file it could not read", () => {
  it("keeps the windows of a file whose first read failed, under the startup probe and a new window's write", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await seeded.setWindowSnapshot(
      "window-a",
      snapshotWithTab("tab-a", "Alpha"),
    );
    await seeded.setWindowSnapshot(
      "window-b",
      snapshotWithTab("tab-b", "Bravo"),
    );

    faults.readFailures = 1;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    expect(store.loadedAuthoritatively()).toBe(false);
    expect(store.getRestorableWindowEntries()).toEqual([]);
    const perWindowState = new PerWindowState(store);
    await perWindowState.update("window-c", {});
    await perWindowState.update("window-c", {
      epicTabs: [{ id: "tab-c", epicId: "epic-a", name: "Charlie" }],
    });

    expect(store.loadedAuthoritatively()).toBe(true);
    expect(await reopenedNames(filePath)).toEqual({
      "window-a": "Alpha",
      "window-b": "Bravo",
      "window-c": "Charlie",
    });
  });

  it("refuses a write while the file still cannot be read, and leaves it as it was", async () => {
    const seeded = new DesktopStateStore({ filePath, logger });
    await seeded.load();
    await seeded.setWindowSnapshot(
      "window-a",
      snapshotWithTab("tab-a", "Alpha"),
    );
    const before = await readFile(filePath, "utf8");

    faults.readFailures = 2;
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    await expect(
      store.setWindowSnapshot("window-b", snapshotWithTab("tab-b", "Bravo")),
    ).rejects.toThrow("injected EIO");
    expect(await readFile(filePath, "utf8")).toBe(before);
    store.deleteWindowSnapshot("window-a");

    await store.flush();
    expect(await reopenedNames(filePath)).toEqual({ "window-b": "Bravo" });
  });

  it("sets an unparsable file aside and starts from no windows", async () => {
    await writeFile(filePath, "{ not json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    expect(store.loadedAuthoritatively()).toBe(true);
    await store.setWindowSnapshot(
      "window-a",
      snapshotWithTab("tab-a", "Alpha"),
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
