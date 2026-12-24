import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import type {
  DraftImagePrepare,
  DraftImageSettled,
} from "../../../ipc-contracts/draft-image-types";
import { FakeClock } from "../../desktop-state/__tests__/desktop-state-test-support";
import { DraftImageStore } from "../../draft-images/draft-image-store";
import {
  registerDraftImagesIpc,
  type DraftImagesIpcBridge,
} from "../draft-images-ipc";

class FakeContents extends EventEmitter {
  readonly mainFrame = { id: "main" };
  isDestroyed(): boolean {
    return false;
  }
}

const contentsById = vi.hoisted(() => new Map<number, unknown>());

vi.mock("electron", () => ({
  webContents: { fromId: (id: number) => contentsById.get(id) },
}));

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

interface Window {
  readonly windowId: string;
  readonly webContentsId: number;
  readonly contents: FakeContents;
  readonly prepares: DraftImagePrepare[];
}

type Handler = (event: unknown, ...args: unknown[]) => unknown;

let root: string;
let store: DraftImageStore;
let windows: Window[];
let handlers: Map<string, Handler>;
let settled: DraftImageSettled[];
let registryListeners: Array<() => void>;

function addWindow(windowId: string): Window {
  const webContentsId = windows.length + 1;
  const contents = new FakeContents();
  contentsById.set(webContentsId, contents);
  const window = { windowId, webContentsId, contents, prepares: [] };
  windows.push(window);
  return window;
}

function bridge(): DraftImagesIpcBridge {
  return {
    windowRegistry: {
      records: () => windows,
      on: (_event, listener) => registryListeners.push(listener),
      off: () => undefined,
    },
    disposeFns: [],
    handleInvoke: (channel, handler) => {
      handlers.set(channel, (event, ...args) =>
        handler(event as Parameters<typeof handler>[0], ...args),
      );
    },
    resolveSenderWindowId: (event) =>
      windows.find((window) => window.contents === event.sender)?.windowId ??
      null,
    safeSendToWindow: (windowId, channel, payload) => {
      const window = windows.find((entry) => entry.windowId === windowId);
      if (window === undefined) return false;
      if (channel === RunnerHostEvent.draftImagesPrepare) {
        window.prepares.push(payload as DraftImagePrepare);
      }
      return true;
    },
    fanOut: (channel, payload) => {
      if (channel === RunnerHostEvent.draftImagesSettled) {
        settled.push(payload as DraftImageSettled);
      }
    },
  };
}

function invoke(channel: string, event: unknown, ...args: unknown[]): unknown {
  const handler = handlers.get(channel);
  if (handler === undefined) throw new Error(`no handler for ${channel}`);
  return handler(event, ...args);
}

function fromMainFrame(window: Window): unknown {
  return { sender: window.contents, senderFrame: window.contents.mainFrame };
}

async function put(text: string): Promise<string> {
  const bytes = Buffer.from(text);
  const hash = createHash("sha256").update(bytes).digest("hex");
  await invoke(RunnerHostInvoke.draftImagesPut, {}, hash, bytes, 0);
  return hash;
}

/** Starts a collection and waits until every window has been asked. */
async function collecting(): Promise<{ readonly done: Promise<unknown> }> {
  const done = Promise.resolve(invoke(RunnerHostInvoke.draftImagesCollect, {}));
  await vi.waitUntil(() =>
    windows.every((window) => window.prepares.length > 0),
  );
  return { done };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "draft-images-ipc-"));
  store = new DraftImageStore({
    directory: join(root, "draft-images"),
    logger: { info: vi.fn(), warn: vi.fn() },
    ledger: {
      legacyImageCollection: () => ({ held: false, pinLegacy: false }),
      indexSaved: () => true,
      clearFence: () => ({
        revision: 0,
        generation: 0,
        cutoff: 0,
        imagesFrom: 0,
      }),
      onChange: () => () => undefined,
    },
    clock: new FakeClock(0),
  });
  await store.load();
  windows = [];
  handlers = new Map();
  settled = [];
  registryListeners = [];
  contentsById.clear();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("draft images IPC collection", () => {
  it("deletes what no window roots and settles every window", async () => {
    const a = addWindow("a");
    const b = addWindow("b");
    registerDraftImagesIpc(bridge(), store);
    const orphan = await put("orphan");
    const kept = await put("kept");

    const { done } = await collecting();
    const { id } = a.prepares[0];
    invoke(RunnerHostInvoke.draftImagesAnswer, fromMainFrame(a), {
      id,
      rooted: [kept],
    });
    invoke(RunnerHostInvoke.draftImagesAnswer, fromMainFrame(b), {
      id,
      rooted: [],
    });
    await done;

    expect(settled).toEqual([{ id, collected: [orphan] }]);
    expect((await readdir(join(root, "draft-images"))).sort()).toEqual(
      ["cleared.json", kept].sort(),
    );
  });

  it("deletes nothing with no window open", async () => {
    registerDraftImagesIpc(bridge(), store);
    const orphan = await put("orphan");

    await invoke(RunnerHostInvoke.draftImagesCollect, {});

    expect(await store.get(orphan)).not.toBeNull();
  });

  it("ignores an answer from a frame that is not the window's main frame", async () => {
    const a = addWindow("a");
    registerDraftImagesIpc(bridge(), store);
    const orphan = await put("orphan");

    const { done } = await collecting();
    const { id } = a.prepares[0];
    invoke(
      RunnerHostInvoke.draftImagesAnswer,
      { sender: a.contents, senderFrame: { id: "replaced" } },
      { id, rooted: [] },
    );
    // A navigation follows the replaced frame and abandons the pass.
    a.contents.emit("did-start-navigation", {}, "about:blank", false, true);
    await done;

    expect(await store.get(orphan)).not.toBeNull();
    expect(settled).toEqual([{ id, collected: [] }]);
  });

  it.each([
    [
      "navigates",
      (window: Window) =>
        window.contents.emit("did-start-navigation", {}, "x", false, true),
    ],
    [
      "crashes",
      (window: Window) => window.contents.emit("render-process-gone", {}, {}),
    ],
  ])("abandons the pass when a window %s mid-pass", async (_name, lose) => {
    const a = addWindow("a");
    const b = addWindow("b");
    registerDraftImagesIpc(bridge(), store);
    const orphan = await put("orphan");

    const { done } = await collecting();
    const { id } = a.prepares[0];
    invoke(RunnerHostInvoke.draftImagesAnswer, fromMainFrame(a), {
      id,
      rooted: [],
    });
    lose(b);
    invoke(RunnerHostInvoke.draftImagesAnswer, fromMainFrame(b), {
      id,
      rooted: [],
    });
    await done;

    expect(await store.get(orphan)).not.toBeNull();
  });

  it("keeps every candidate when a window registers between the last answer and the decision", async () => {
    const a = addWindow("a");
    registerDraftImagesIpc(bridge(), store);
    const first = await put("first");
    const second = await put("second");

    const { done } = await collecting();
    const { id } = a.prepares[0];
    invoke(RunnerHostInvoke.draftImagesAnswer, fromMainFrame(a), {
      id,
      rooted: [],
    });
    // Registered before its renderer loads, and before the decision runs.
    addWindow("b");
    for (const listener of registryListeners) listener();
    await done;

    expect(await store.get(first)).not.toBeNull();
    expect(await store.get(second)).not.toBeNull();
    expect(settled).toEqual([{ id, collected: [] }]);
  });

  it("abandons the pass when a window opens mid-pass", async () => {
    const a = addWindow("a");
    registerDraftImagesIpc(bridge(), store);
    const orphan = await put("orphan");

    const { done } = await collecting();
    const { id } = a.prepares[0];
    addWindow("b");
    for (const listener of registryListeners) listener();
    invoke(RunnerHostInvoke.draftImagesAnswer, fromMainFrame(a), {
      id,
      rooted: [],
    });
    await done;

    expect(await store.get(orphan)).not.toBeNull();
  });
});
