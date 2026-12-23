import { EventEmitter } from "node:events";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { log } from "../../app/logger";
import type { MainConfirmation } from "../../app/confirm-destructive";
import {
  BrowserViewDownloads,
  HELD_DOWNLOAD_EXTENSION,
  type BrowserDownloadFiles,
  type BrowserDownloadItem,
  type BrowserDownloadWebContents,
  type BrowserSessionDownloadChange,
} from "../browser-download";

vi.mock("../../app/logger", () => ({
  log: {
    info: vi.fn(),
    warn: vi.fn(),
  },
  describeLogError: (error: unknown): string => String(error),
}));

const DIRECTORY = join("downloads-root", "Downloads");

class FakeItem implements BrowserDownloadItem {
  readonly emitter = new EventEmitter();
  savePath = "";
  cancelCalls = 0;
  receivedBytes = 0;

  constructor(
    readonly filename: string,
    readonly totalBytes: number,
  ) {}

  getURL(): string {
    return `https://app.test/${this.filename}`;
  }

  getFilename(): string {
    return this.filename;
  }

  getMimeType(): string {
    return "application/octet-stream";
  }

  getTotalBytes(): number {
    return this.totalBytes;
  }

  getReceivedBytes(): number {
    return this.receivedBytes;
  }

  getSavePath(): string {
    return this.savePath;
  }

  setSavePath(path: string): void {
    this.savePath = path;
  }

  cancel(): void {
    this.cancelCalls += 1;
  }

  on(
    event: "updated" | "done",
    listener: (downloadEvent: unknown, state: string) => void,
  ): void {
    this.emitter.on(event, listener);
  }

  emitUpdated(state: string, receivedBytes: number): void {
    this.receivedBytes = receivedBytes;
    this.emitter.emit("updated", {}, state);
  }

  emitDone(state: string): void {
    if (state === "completed") this.receivedBytes = this.totalBytes;
    this.emitter.emit("done", {}, state);
  }
}

class FakeWebContents implements BrowserDownloadWebContents {
  private readonly emitter = new EventEmitter();

  constructor(readonly id: number) {}

  getURL(): string {
    return "https://app.test/";
  }

  removeListenerCalls = 0;

  once(event: "destroyed", listener: () => void): void {
    this.emitter.once(event, listener);
  }

  removeListener(event: "destroyed", listener: () => void): void {
    this.removeListenerCalls += 1;
    this.emitter.removeListener(event, listener);
  }

  destroyedListenerCount(): number {
    return this.emitter.listenerCount("destroyed");
  }

  fireDestroyed(): void {
    this.emitter.emit("destroyed");
  }
}

interface PublishCall {
  readonly from: string;
  readonly to: string;
}

interface Harness {
  readonly downloads: BrowserViewDownloads;
  /** The disk: path to the bytes written there. */
  readonly disk: Map<string, string>;
  readonly changes: BrowserSessionDownloadChange[];
  readonly confirmations: Array<PromiseWithResolvers<boolean>>;
  readonly confirmCalls: MainConfirmation[];
  readonly publishCalls: PublishCall[];
  readonly removeCalls: string[];
  readonly removeSyncCalls: string[];
  readonly state: {
    rejectPublish: boolean;
    onScreen: boolean;
    /** When set, `publish` waits for it after recording the call. */
    publishGate: PromiseWithResolvers<void> | null;
    /** When set, `remove` waits for it after recording the call. */
    removeGate: PromiseWithResolvers<void> | null;
    /** Total calls into the files double, whatever the method. */
    filesCalls: number;
  };
}

/**
 * `foldNames` makes the disk treat names that differ only by case or by a
 * composed against a decomposed character as one name, like a case-insensitive
 * macOS volume.
 */
function createHarness(directory: () => string, foldNames: boolean): Harness {
  const disk = new Map<string, string>();
  const changes: BrowserSessionDownloadChange[] = [];
  const confirmations: Array<PromiseWithResolvers<boolean>> = [];
  const confirmCalls: MainConfirmation[] = [];
  const publishCalls: PublishCall[] = [];
  const removeCalls: string[] = [];
  const removeSyncCalls: string[] = [];
  const state: Harness["state"] = {
    rejectPublish: false,
    onScreen: true,
    publishGate: null,
    removeGate: null,
    filesCalls: 0,
  };
  const key = (path: string): string =>
    foldNames ? path.normalize("NFC").toLowerCase() : path;
  const findKey = (path: string): string | undefined =>
    [...disk.keys()].find((existing) => key(existing) === key(path));
  const files: BrowserDownloadFiles = {
    publish: async (from, to) => {
      state.filesCalls += 1;
      publishCalls.push({ from, to });
      if (state.publishGate !== null) await state.publishGate.promise;
      if (state.rejectPublish) throw new Error("publish failed");
      const bytes = disk.get(from);
      if (bytes === undefined) throw new Error(`no held file at ${from}`);
      // No-replace: a taken name answers `exists` and changes nothing.
      if (findKey(to) !== undefined) return "exists";
      disk.delete(from);
      disk.set(to, bytes);
      return "published";
    },
    remove: async (path) => {
      state.filesCalls += 1;
      removeCalls.push(path);
      if (state.removeGate !== null) await state.removeGate.promise;
      disk.delete(path);
    },
    removeSync: (path) => {
      state.filesCalls += 1;
      removeSyncCalls.push(path);
      disk.delete(path);
    },
  };
  const downloads = new BrowserViewDownloads({
    downloadsDirectory: directory,
    files,
    confirm: (confirmation) => {
      confirmCalls.push(confirmation);
      const pending = Promise.withResolvers<boolean>();
      confirmations.push(pending);
      return pending.promise;
    },
    isOnScreen: () => state.onScreen,
    emit: (change) => {
      changes.push(change);
    },
  });
  return {
    downloads,
    disk,
    changes,
    confirmations,
    confirmCalls,
    publishCalls,
    removeCalls,
    removeSyncCalls,
    state,
  };
}

function harness(): Harness {
  return createHarness(() => DIRECTORY, false);
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

function pendingConfirmation(
  h: Harness,
  index: number,
): PromiseWithResolvers<boolean> {
  const pending = h.confirmations[index];
  if (pending === undefined) throw new Error("confirmation missing");
  return pending;
}

function lastChange(h: Harness): BrowserSessionDownloadChange {
  const change = h.changes.at(-1);
  if (change === undefined) throw new Error("no change emitted");
  return change;
}

function firstDownloadId(h: Harness): string {
  const first = h.changes[0];
  if (first === undefined) throw new Error("no change emitted");
  return first.downloadId;
}

/** Starts a download on a tab a person is looking at. */
function start(
  h: Harness,
  webContents: FakeWebContents,
  filename: string,
): FakeItem {
  const item = new FakeItem(filename, 10);
  h.downloads.handle(item, webContents);
  return item;
}

/** The file reaches disk under its held name, as Electron writes it. */
function complete(h: Harness, item: FakeItem): void {
  h.disk.set(item.savePath, `bytes of ${item.filename}`);
  item.emitDone("completed");
}

describe("BrowserViewDownloads plain downloads", () => {
  it("holds a plain file under the held name, touches no file and asks nothing", () => {
    const h = harness();
    const item = new FakeItem("file.txt", 100);

    h.downloads.handle(item, new FakeWebContents(1));

    expect(h.state.filesCalls).toBe(0);
    expect(h.confirmCalls).toHaveLength(0);
    expect(dirname(item.savePath)).toBe(DIRECTORY);
    expect(basename(item.savePath).startsWith("Unconfirmed ")).toBe(true);
    expect(item.savePath.endsWith(HELD_DOWNLOAD_EXTENSION)).toBe(true);
    expect(item.savePath).not.toContain("file.txt");
    expect(h.changes.map((change) => change.state)).toEqual(["progressing"]);
    expect(lastChange(h)).toMatchObject({ savePath: null, canCancel: true });
  });

  it("reports no path while in flight and publishes to the file's own name on completion", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "file.txt");
    const heldPath = item.savePath;

    item.emitUpdated("progressing", 50);
    expect(lastChange(h)).toMatchObject({
      state: "progressing",
      savePath: null,
      receivedBytes: 50,
    });

    complete(h, item);
    await flush();

    expect(h.publishCalls).toEqual([
      { from: heldPath, to: join(DIRECTORY, "file.txt") },
    ]);
    expect(lastChange(h)).toMatchObject({
      state: "completed",
      savePath: join(DIRECTORY, "file.txt"),
      canCancel: false,
    });
    expect(h.disk.has(heldPath)).toBe(false);
    expect(h.disk.get(join(DIRECTORY, "file.txt"))).toBe("bytes of file.txt");
  });

  it("moves to the next numbered name when the file's own name is taken", async () => {
    const h = harness();
    h.disk.set(join(DIRECTORY, "file.txt"), "old bytes");
    const item = start(h, new FakeWebContents(1), "file.txt");

    complete(h, item);
    await flush();

    expect(h.publishCalls.map((call) => call.to)).toEqual([
      join(DIRECTORY, "file.txt"),
      join(DIRECTORY, "file (1).txt"),
    ]);
    expect(lastChange(h)).toMatchObject({
      state: "completed",
      savePath: join(DIRECTORY, "file (1).txt"),
    });
    expect(h.disk.get(join(DIRECTORY, "file.txt"))).toBe("old bytes");
  });

  it("ends two same-name downloads that complete in one turn at two different names", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    const first = start(h, webContents, "file.txt");
    const second = start(h, webContents, "file.txt");

    complete(h, first);
    complete(h, second);
    await flush();

    const completed = h.changes
      .filter((change) => change.state === "completed")
      .map((change) => change.savePath);
    expect(completed).toEqual([
      join(DIRECTORY, "file.txt"),
      join(DIRECTORY, "file (1).txt"),
    ]);
  });

  it("does not overwrite when the disk treats canonically equivalent names as one", async () => {
    const h = createHarness(() => DIRECTORY, true);
    const webContents = new FakeWebContents(1);
    const composed = start(h, webContents, "café.txt");
    const decomposed = start(h, webContents, "café.txt");

    complete(h, composed);
    complete(h, decomposed);
    await flush();

    const completed = h.changes
      .filter((change) => change.state === "completed")
      .map((change) => change.savePath);
    expect(completed).toEqual([
      join(DIRECTORY, "café.txt"),
      join(DIRECTORY, "café (1).txt"),
    ]);
    expect(h.disk.size).toBe(2);
    expect(h.disk.get(join(DIRECTORY, "café.txt"))).toBe("bytes of café.txt");
  });

  it("removes the held file and reports interrupted when publishing rejects", async () => {
    const h = harness();
    h.state.rejectPublish = true;
    const item = start(h, new FakeWebContents(1), "file.txt");
    const heldPath = item.savePath;

    complete(h, item);
    await flush();

    expect(h.removeCalls).toEqual([heldPath]);
    expect(h.disk.has(heldPath)).toBe(false);
    expect(lastChange(h)).toMatchObject({
      state: "interrupted",
      savePath: null,
    });
  });

  it("cancels in the turn and touches no file when there is no Downloads folder", () => {
    const h = createHarness(() => {
      throw new Error("no downloads folder");
    }, false);
    const item = new FakeItem("file.txt", 100);

    h.downloads.handle(item, new FakeWebContents(1));

    expect(item.cancelCalls).toBe(1);
    expect(item.savePath).toBe("");
    expect(h.state.filesCalls).toBe(0);
    expect(h.changes).toHaveLength(1);
    expect(lastChange(h)).toMatchObject({ state: "cancelled" });
  });

  it("cancels in flight from the tile and removes the held file", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "file.txt");
    const heldPath = item.savePath;
    h.disk.set(heldPath, "partial");

    expect(h.downloads.cancel(firstDownloadId(h))).toBe(true);
    expect(item.cancelCalls).toBe(1);
    item.emitDone("cancelled");
    await flush();

    expect(item.cancelCalls).toBe(1);
    expect(h.removeCalls).toEqual([heldPath]);
    expect(h.disk.has(heldPath)).toBe(false);
    expect(h.publishCalls).toHaveLength(0);
    expect(lastChange(h)).toMatchObject({ state: "cancelled" });
  });

  it("discards a plain download still in flight when the app goes away", () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "file.txt");
    const heldPath = item.savePath;
    h.disk.set(heldPath, "partial");

    h.downloads.discardHeld();

    expect(item.cancelCalls).toBe(1);
    expect(h.removeSyncCalls).toEqual([heldPath]);
    expect(h.disk.has(heldPath)).toBe(false);
  });
});

describe("BrowserViewDownloads dangerous downloads", () => {
  it("refuses a dangerous type on a tab nobody can see, in the turn, with nothing set", () => {
    const h = harness();
    h.state.onScreen = false;
    const item = new FakeItem("install.sh", 10);

    h.downloads.handle(item, new FakeWebContents(1));

    expect(item.cancelCalls).toBe(1);
    expect(item.savePath).toBe("");
    expect(h.confirmCalls).toHaveLength(0);
    expect(h.state.filesCalls).toBe(0);
    expect(h.changes).toHaveLength(1);
    expect(lastChange(h)).toMatchObject({
      state: "cancelled",
      dangerType: ".sh",
    });
  });

  it("refuses .pif off screen and holds it on screen", () => {
    const off = harness();
    off.state.onScreen = false;
    const offItem = new FakeItem("setup.pif", 10);
    off.downloads.handle(offItem, new FakeWebContents(1));
    expect(offItem.cancelCalls).toBe(1);
    expect(offItem.savePath).toBe("");
    expect(off.confirmCalls).toHaveLength(0);
    expect(lastChange(off)).toMatchObject({
      state: "cancelled",
      dangerType: ".pif",
    });

    const on = harness();
    const onItem = start(on, new FakeWebContents(1), "setup.pif");
    expect(onItem.savePath.endsWith(HELD_DOWNLOAD_EXTENSION)).toBe(true);
    expect(on.confirmCalls).toHaveLength(1);
    expect(on.changes[0]).toMatchObject({
      state: "prompting",
      dangerType: ".pif",
    });
  });

  it("holds a dangerous type on screen under a name that never runs", () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");

    expect(dirname(item.savePath)).toBe(DIRECTORY);
    expect(basename(item.savePath).startsWith("Unconfirmed ")).toBe(true);
    expect(item.savePath.endsWith(HELD_DOWNLOAD_EXTENSION)).toBe(true);
    expect(item.savePath.endsWith(".sh")).toBe(false);
    expect(item.savePath).not.toContain("install.sh");
    expect(h.changes[0]).toMatchObject({
      state: "prompting",
      savePath: null,
      dangerType: ".sh",
    });
    expect(h.confirmCalls).toHaveLength(1);
    expect(h.state.filesCalls).toBe(0);
  });

  it("publishes a confirmed download only after it completed", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");
    const heldPath = item.savePath;

    pendingConfirmation(h, 0).resolve(true);
    await flush();

    expect(h.publishCalls).toHaveLength(0);
    expect(lastChange(h)).toMatchObject({ state: "progressing" });

    complete(h, item);
    await flush();

    expect(h.publishCalls).toEqual([
      { from: heldPath, to: join(DIRECTORY, "install.sh") },
    ]);
    expect(lastChange(h)).toMatchObject({
      state: "completed",
      savePath: join(DIRECTORY, "install.sh"),
      canCancel: false,
    });
  });

  it("publishes once when the download completed before the answer", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");
    const heldPath = item.savePath;

    complete(h, item);
    await flush();
    expect(h.publishCalls).toHaveLength(0);

    pendingConfirmation(h, 0).resolve(true);
    await flush();

    expect(h.publishCalls).toEqual([
      { from: heldPath, to: join(DIRECTORY, "install.sh") },
    ]);
    expect(lastChange(h)).toMatchObject({
      state: "completed",
      savePath: join(DIRECTORY, "install.sh"),
    });
  });

  it("removes a completed download answered Cancel", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");
    const heldPath = item.savePath;

    complete(h, item);
    pendingConfirmation(h, 0).resolve(false);
    await flush();

    expect(item.cancelCalls).toBe(0);
    expect(h.removeCalls).toEqual([heldPath]);
    expect(h.disk.has(heldPath)).toBe(false);
    expect(h.publishCalls).toHaveLength(0);
    expect(lastChange(h)).toMatchObject({
      state: "cancelled",
      savePath: null,
    });
  });

  it("cancels an in-flight download answered Cancel and removes it on done", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");
    const heldPath = item.savePath;

    pendingConfirmation(h, 0).resolve(false);
    await flush();

    expect(item.cancelCalls).toBe(1);
    expect(h.removeCalls).toHaveLength(0);

    item.emitDone("cancelled");
    await flush();

    expect(h.removeCalls).toEqual([heldPath]);
    expect(lastChange(h)).toMatchObject({ state: "cancelled" });
  });

  it("treats the tab being destroyed while the question is open as a Cancel", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    const item = start(h, webContents, "install.sh");
    const heldPath = item.savePath;

    complete(h, item);
    webContents.fireDestroyed();
    await flush();

    expect(h.removeCalls).toEqual([heldPath]);
    expect(lastChange(h)).toMatchObject({ state: "cancelled" });

    pendingConfirmation(h, 0).resolve(true);
    await flush();
    expect(h.publishCalls).toHaveLength(0);
  });

  it("does not cancel a confirmed download when its tab is destroyed", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    const item = start(h, webContents, "install.sh");
    const heldPath = item.savePath;

    pendingConfirmation(h, 0).resolve(true);
    await flush();
    webContents.fireDestroyed();
    expect(item.cancelCalls).toBe(0);

    complete(h, item);
    await flush();

    expect(h.publishCalls).toEqual([
      { from: heldPath, to: join(DIRECTORY, "install.sh") },
    ]);
    expect(lastChange(h)).toMatchObject({ state: "completed" });
  });

  it("discards every held download when the app goes away", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    const completed = start(h, webContents, "one.sh");
    const inFlight = start(h, webContents, "two.sh");
    const completedPath = completed.savePath;
    const inFlightPath = inFlight.savePath;
    complete(h, completed);

    h.downloads.discardHeld();

    expect(h.removeSyncCalls).toEqual([completedPath, inFlightPath]);
    expect(inFlight.cancelCalls).toBe(1);
    expect(completed.cancelCalls).toBe(0);

    pendingConfirmation(h, 0).resolve(true);
    pendingConfirmation(h, 1).resolve(true);
    await flush();
    expect(h.publishCalls).toHaveLength(0);
  });

  it("answers Cancel through cancel(downloadId) for a held download", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");

    expect(h.changes[0]).toMatchObject({ state: "prompting" });
    expect(h.downloads.cancel(firstDownloadId(h))).toBe(true);
    expect(item.cancelCalls).toBe(1);
    expect(h.downloads.cancel("no-such-download")).toBe(false);

    item.emitDone("cancelled");
    await flush();
    expect(h.removeCalls).toEqual([item.savePath]);
    expect(lastChange(h)).toMatchObject({ state: "cancelled" });
  });

  it("reports interrupted and removes the held file when publishing rejects", async () => {
    const h = harness();
    h.state.rejectPublish = true;
    const item = start(h, new FakeWebContents(1), "install.sh");
    const heldPath = item.savePath;

    complete(h, item);
    pendingConfirmation(h, 0).resolve(true);
    await flush();

    expect(h.publishCalls).toHaveLength(1);
    expect(h.removeCalls).toEqual([heldPath]);
    expect(lastChange(h)).toMatchObject({
      state: "interrupted",
      savePath: null,
    });
  });

  it("treats a rejected confirmation as a Cancel", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");

    pendingConfirmation(h, 0).reject(new Error("dialog failed"));
    await flush();

    expect(item.cancelCalls).toBe(1);
    item.emitDone("cancelled");
    await flush();
    expect(h.removeCalls).toEqual([item.savePath]);
    expect(h.publishCalls).toHaveLength(0);
    expect(lastChange(h)).toMatchObject({ state: "cancelled" });
  });

  it("cancels in flight after Save anyway through the tile", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");
    const heldPath = item.savePath;
    const downloadId = firstDownloadId(h);

    pendingConfirmation(h, 0).resolve(true);
    await flush();
    expect(h.downloads.cancel(downloadId)).toBe(true);
    expect(item.cancelCalls).toBe(1);

    item.emitDone("cancelled");
    await flush();

    expect(h.removeCalls).toEqual([heldPath]);
    expect(h.publishCalls).toHaveLength(0);
    expect(lastChange(h)).toMatchObject({ state: "cancelled" });
  });

  it("keeps the person's save once the publish has started", async () => {
    const h = harness();
    h.state.publishGate = Promise.withResolvers<void>();
    const item = start(h, new FakeWebContents(1), "install.sh");
    const downloadId = firstDownloadId(h);

    complete(h, item);
    pendingConfirmation(h, 0).resolve(true);
    await flush();
    expect(h.publishCalls).toHaveLength(1);

    expect(h.downloads.cancel(downloadId)).toBe(false);
    expect(item.cancelCalls).toBe(0);

    h.state.publishGate.resolve();
    await flush();
    expect(lastChange(h)).toMatchObject({
      state: "completed",
      savePath: join(DIRECTORY, "install.sh"),
    });
    expect(h.removeCalls).toHaveLength(0);
  });

  it("takes the dialog's answer once: a late Save anyway after Cancel publishes nothing", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "install.sh");

    expect(h.downloads.cancel(firstDownloadId(h))).toBe(true);
    expect(item.cancelCalls).toBe(1);
    pendingConfirmation(h, 0).resolve(true);
    await flush();
    item.emitDone("cancelled");
    await flush();

    expect(h.publishCalls).toHaveLength(0);
    expect(h.removeCalls).toEqual([item.savePath]);
    expect(lastChange(h)).toMatchObject({ state: "cancelled" });
  });

  it("removes synchronously a held file whose async unlink is still in flight", async () => {
    const h = harness();
    h.state.removeGate = Promise.withResolvers<void>();
    const item = start(h, new FakeWebContents(1), "install.sh");
    const heldPath = item.savePath;

    complete(h, item);
    pendingConfirmation(h, 0).resolve(false);
    await flush();
    expect(h.removeCalls).toEqual([heldPath]);
    expect(h.removeSyncCalls).toHaveLength(0);

    h.downloads.discardHeld();

    expect(h.removeSyncCalls).toEqual([heldPath]);
    h.state.removeGate.resolve();
    await flush();
  });

  it("leaves a publish in flight alone when the app goes away", async () => {
    const h = harness();
    h.state.publishGate = Promise.withResolvers<void>();
    const item = start(h, new FakeWebContents(1), "install.sh");

    complete(h, item);
    pendingConfirmation(h, 0).resolve(true);
    await flush();
    expect(h.publishCalls).toHaveLength(1);

    h.downloads.discardHeld();

    expect(h.removeSyncCalls).toEqual([]);
    expect(item.cancelCalls).toBe(0);
    h.state.publishGate.resolve();
    await flush();
    expect(lastChange(h)).toMatchObject({ state: "completed" });
  });

  it("publishes two confirmed downloads of equivalent names to different paths", async () => {
    const h = createHarness(() => DIRECTORY, true);
    const webContents = new FakeWebContents(1);
    const first = start(h, webContents, "café.sh");
    const second = start(h, webContents, "café.sh");
    complete(h, first);
    complete(h, second);

    pendingConfirmation(h, 0).resolve(true);
    pendingConfirmation(h, 1).resolve(true);
    await flush();

    const completed = h.changes
      .filter((change) => change.state === "completed")
      .map((change) => change.savePath);
    expect(completed).toHaveLength(2);
    const [one, two] = completed;
    if (one === null || one === undefined) throw new Error("first path");
    if (two === null || two === undefined) throw new Error("second path");
    const fold = (path: string): string => path.normalize("NFC").toLowerCase();
    expect(fold(one)).not.toBe(fold(two));
    expect(h.disk.size).toBe(2);
  });
});

describe("BrowserViewDownloads tab watching", () => {
  it("registers no listener for a plain download", () => {
    const h = harness();
    const webContents = new FakeWebContents(1);

    start(h, webContents, "file.txt");

    expect(webContents.destroyedListenerCount()).toBe(0);
  });

  it("watches the tab while the question is open and stops once it is answered Save anyway", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    start(h, webContents, "install.sh");
    expect(webContents.destroyedListenerCount()).toBe(1);

    pendingConfirmation(h, 0).resolve(true);
    await flush();

    expect(webContents.destroyedListenerCount()).toBe(0);
  });

  it("stops watching the tab after the dialog answers Cancel", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    start(h, webContents, "install.sh");
    expect(webContents.destroyedListenerCount()).toBe(1);

    pendingConfirmation(h, 0).resolve(false);
    await flush();

    expect(webContents.destroyedListenerCount()).toBe(0);
  });

  it("stops watching the tab after the dialog rejects", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    start(h, webContents, "install.sh");

    pendingConfirmation(h, 0).reject(new Error("dialog failed"));
    await flush();

    expect(webContents.destroyedListenerCount()).toBe(0);
  });

  it("stops watching the tab after the tile's Cancel while the question is open", () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    start(h, webContents, "install.sh");
    expect(webContents.destroyedListenerCount()).toBe(1);

    expect(h.downloads.cancel(firstDownloadId(h))).toBe(true);

    expect(webContents.destroyedListenerCount()).toBe(0);
  });

  it("leaves no listener behind after eleven confirmed downloads on one tab", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);

    for (let index = 0; index < 11; index += 1) {
      start(h, webContents, `install-${index}.sh`);
      pendingConfirmation(h, index).resolve(true);
      await flush();
    }

    expect(h.confirmCalls).toHaveLength(11);
    expect(webContents.destroyedListenerCount()).toBe(0);
  });

  it("cancels on a destroyed tab without touching the destroyed web contents again", async () => {
    const h = harness();
    const webContents = new FakeWebContents(1);
    const item = start(h, webContents, "install.sh");
    h.disk.set(item.savePath, "partial");

    webContents.fireDestroyed();
    await flush();

    expect(item.cancelCalls).toBe(1);
    expect(webContents.removeListenerCalls).toBe(0);
    expect(webContents.destroyedListenerCount()).toBe(0);
  });
});

describe("BrowserViewDownloads publishing", () => {
  it("keeps Cancel on the last change only: nothing without Cancel is emitted during a slow publish", async () => {
    const h = harness();
    h.state.publishGate = Promise.withResolvers<void>();
    const item = start(h, new FakeWebContents(1), "file.txt");
    const downloadId = firstDownloadId(h);

    complete(h, item);
    await flush();

    expect(h.publishCalls).toHaveLength(1);
    expect(h.changes.some((change) => !change.canCancel)).toBe(false);
    expect(lastChange(h)).toMatchObject({ canCancel: true });
    expect(h.downloads.cancel(downloadId)).toBe(false);
    expect(item.cancelCalls).toBe(0);
    expect(h.removeCalls).toHaveLength(0);

    h.state.publishGate.resolve();
    await flush();

    const withoutCancel = h.changes.filter((change) => !change.canCancel);
    expect(withoutCancel).toHaveLength(1);
    expect(withoutCancel[0]).toMatchObject({
      state: "completed",
      savePath: join(DIRECTORY, "file.txt"),
    });
    expect(lastChange(h)).toBe(withoutCancel[0]);
    expect(h.disk.get(join(DIRECTORY, "file.txt"))).toBe("bytes of file.txt");
  });
});

interface LifecycleScenario {
  readonly name: string;
  readonly run: () => Promise<Harness>;
}

const LIFECYCLES: readonly LifecycleScenario[] = [
  {
    name: "plain download completed",
    run: async () => {
      const h = harness();
      const item = start(h, new FakeWebContents(1), "file.txt");
      complete(h, item);
      await flush();
      return h;
    },
  },
  {
    name: "plain download cancelled in flight from the tile",
    run: async () => {
      const h = harness();
      const item = start(h, new FakeWebContents(1), "file.txt");
      h.downloads.cancel(firstDownloadId(h));
      item.emitDone("cancelled");
      await flush();
      return h;
    },
  },
  {
    name: "plain download interrupted by the item",
    run: async () => {
      const h = harness();
      const item = start(h, new FakeWebContents(1), "file.txt");
      item.emitUpdated("progressing", 5);
      item.emitDone("interrupted");
      await flush();
      return h;
    },
  },
  {
    name: "plain download whose publish rejects",
    run: async () => {
      const h = harness();
      h.state.rejectPublish = true;
      const item = start(h, new FakeWebContents(1), "file.txt");
      complete(h, item);
      await flush();
      return h;
    },
  },
  {
    name: "dangerous download refused off screen",
    run: async () => {
      const h = harness();
      h.state.onScreen = false;
      start(h, new FakeWebContents(1), "install.sh");
      await flush();
      return h;
    },
  },
  {
    name: "dangerous download confirmed then completed",
    run: async () => {
      const h = harness();
      const item = start(h, new FakeWebContents(1), "install.sh");
      pendingConfirmation(h, 0).resolve(true);
      await flush();
      complete(h, item);
      await flush();
      return h;
    },
  },
  {
    name: "dangerous download declined",
    run: async () => {
      const h = harness();
      const item = start(h, new FakeWebContents(1), "install.sh");
      pendingConfirmation(h, 0).resolve(false);
      await flush();
      item.emitDone("cancelled");
      await flush();
      return h;
    },
  },
  {
    name: "dangerous download cancelled by the tile while the question is open",
    run: async () => {
      const h = harness();
      const item = start(h, new FakeWebContents(1), "install.sh");
      h.downloads.cancel(firstDownloadId(h));
      item.emitDone("cancelled");
      await flush();
      return h;
    },
  },
  {
    name: "dangerous download whose tab is destroyed while the question is open",
    run: async () => {
      const h = harness();
      const webContents = new FakeWebContents(1);
      const item = start(h, webContents, "install.sh");
      webContents.fireDestroyed();
      item.emitDone("cancelled");
      await flush();
      return h;
    },
  },
  {
    name: "missing Downloads folder",
    run: async () => {
      const h = createHarness(() => {
        throw new Error("no downloads folder");
      }, false);
      h.downloads.handle(new FakeItem("file.txt", 10), new FakeWebContents(1));
      await flush();
      return h;
    },
  },
];

describe("BrowserViewDownloads Cancel contract", () => {
  it.each(LIFECYCLES)(
    "every download emits exactly one change without Cancel, and it is its last: $name",
    async (scenario) => {
      const h = await scenario.run();

      const downloadId = firstDownloadId(h);
      const mine = h.changes.filter(
        (change) => change.downloadId === downloadId,
      );
      expect(mine).toEqual(h.changes);
      const withoutCancel = mine.filter((change) => !change.canCancel);
      expect(withoutCancel).toHaveLength(1);
      expect(mine.at(-1)).toBe(withoutCancel[0]);
    },
  );
});

describe("BrowserViewDownloads published name", () => {
  it("reports the numbered name the file was actually published to", async () => {
    const h = harness();
    h.disk.set(join(DIRECTORY, "file.txt"), "old bytes");
    const item = start(h, new FakeWebContents(1), "file.txt");
    item.emitUpdated("progressing", 5);

    complete(h, item);
    await flush();

    const completed = lastChange(h);
    expect(completed).toMatchObject({
      state: "completed",
      filename: "file (1).txt",
      savePath: join(DIRECTORY, "file (1).txt"),
    });
    const progress = h.changes.filter(
      (change) => change.state === "progressing",
    );
    expect(progress.length).toBeGreaterThan(0);
    for (const change of progress) expect(change.filename).toBe("file.txt");
  });

  it("keeps the suggested name when it was free", async () => {
    const h = harness();
    const item = start(h, new FakeWebContents(1), "file.txt");

    complete(h, item);
    await flush();

    expect(lastChange(h)).toMatchObject({
      state: "completed",
      filename: "file.txt",
      savePath: join(DIRECTORY, "file.txt"),
    });
  });
});

describe("BrowserViewDownloads private connector URLs", () => {
  const callbackUrl =
    "https://authn.dev.traycer.ai/api/connector-returns/callback/jira?code=synthetic-test";
  const callbackRoute =
    "https://authn.dev.traycer.ai/api/connector-returns/callback/jira";

  class PrivateUrlItem extends FakeItem {
    getURL(): string {
      return callbackUrl;
    }
  }

  class PrivateUrlWebContents extends FakeWebContents {
    getURL(): string {
      return callbackUrl;
    }
  }

  it("reports and logs only the route of a download that started on a private URL", () => {
    const h = harness();

    h.downloads.handle(
      new PrivateUrlItem("file.txt", 100),
      new PrivateUrlWebContents(1),
    );

    expect(lastChange(h).url).toBe(callbackRoute);
    expect(log.info).toHaveBeenCalledWith(
      "[browser-view] download accepted",
      expect.objectContaining({
        url: callbackRoute,
        initiatedBy: callbackRoute,
      }),
    );
    expect(
      JSON.stringify([h.changes, vi.mocked(log.info).mock.calls]),
    ).not.toContain("synthetic-test");
  });
});
