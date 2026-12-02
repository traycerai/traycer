/// <reference types="node" />
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { UndeliveredSendWrite } from "@traycer-clients/shared/undelivered-sends-operations";
import type { CreateChatCommand } from "@/lib/commands/actions/new-chat";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  nodeUndeliveredSendsFs,
  type UndeliveredSendsFs,
} from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { DesktopStateAdmissions } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-admissions";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestBridge,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import type { PendingSandboxSendDispatch } from "@/stores/sandboxes/pending-sandbox-send-store";
import type { StagedSandboxTarget } from "@/stores/composer/staged-sandbox-store";

// What Clear local app state reaches beyond the stores under test, as the
// wipe suite stubs it.
vi.mock("@/lib/windows/per-window-projection-debounce", () => ({
  drainActiveDesktopPerWindowProjection: () => Promise.resolve(),
}));
vi.mock("@/stores/tabs/desktop-tabs-persistence", () => ({
  drainDesktopTabsPersistence: () => Promise.resolve(),
}));
vi.mock("@/lib/tab-recovery/history", () => ({
  resetTabRecoveryHistory: () => Promise.resolve(),
}));
vi.mock("@/stores/epics/canvas/canvas-browser-storage", () => ({
  CANVAS_BROWSER_DB_NAME: "traycer-gui-app:epic-canvas",
  retireCanvasBrowserStorage: () => Promise.resolve(),
}));
vi.mock("@/lib/appearance/appearance-cache", () => ({
  APPEARANCE_DB_NAME: "traycer-gui-app:appearance",
  clearAppearanceCache: () => Promise.resolve(),
}));

const USER = "user-1";
const SENDS = "traycer-gui-app:pending-sandbox-sends";
const STAGES = "traycer-gui-app:staged-sandbox-sends";
const HANDOFFS = "traycer-gui-app:initial-chat-handoffs";
const SANDBOX_HOST = "host-sbx";
const COMPOSER_SURFACE = "landing:draft-1";
const HASH = "a".repeat(64);

const TARGET: StagedSandboxTarget = {
  kind: "new",
  configuration: { kind: "personal" },
  shape: {
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: null,
    region: "us-east",
    idleMinutes: 30,
    destroyAfterRestingMinutes: null,
  },
  name: "api-refactor",
  wakeString: null,
};

const IMAGE_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "imageAttachment", attrs: { id: "image-1", hash: HASH } }],
};

/** One renderer: its own module graph, reaching main through its own bridge. */
interface SendsWindow {
  readonly pending: typeof import("@/stores/sandboxes/pending-sandbox-send-store");
  readonly staged: typeof import("@/stores/composer/staged-sandbox-store");
  readonly handoffs: typeof import("@/stores/epics/initial-chat-handoff-store");
  readonly handing: typeof import("@/lib/sandboxes/pending-sandbox-send");
  readonly ownership: typeof import("@/lib/sandboxes/pending-sandbox-send-ownership");
  readonly budget: typeof import("@/lib/composer/landing-image-budget");
  readonly preferences: typeof import("@/lib/persist/preference-storage");
  readonly wipe: typeof import("@/lib/persist/wipe");
}

async function openWindow(
  main: UndeliveredSendsTestMain,
  windowId: string,
): Promise<SendsWindow> {
  vi.resetModules();
  const port = await import("@/lib/persist/undelivered-sends-port");
  // The desktop entry installs the channel, and hands main what an earlier
  // build kept in Local Storage, before the app's stores load.
  port.installDesktopUndeliveredSends(main.bridgeFor(windowId));
  const { importLegacyLocalStorage } =
    await import("@/lib/persist/desktop-draft-import");
  await importLegacyLocalStorage(
    { importLegacy: (request) => main.service.importLegacy(request) },
    window.localStorage,
  );
  const auth = await import("@/stores/auth/auth-store");
  auth.useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER, userName: "one", email: "one@example.com" },
    contextMetadata: { userId: USER, username: "one" },
  });
  return {
    pending: await import("@/stores/sandboxes/pending-sandbox-send-store"),
    staged: await import("@/stores/composer/staged-sandbox-store"),
    handoffs: await import("@/stores/epics/initial-chat-handoff-store"),
    handing: await import("@/lib/sandboxes/pending-sandbox-send"),
    ownership: await import("@/lib/sandboxes/pending-sandbox-send-ownership"),
    budget: await import("@/lib/composer/landing-image-budget"),
    preferences: await import("@/lib/persist/preference-storage"),
    wipe: await import("@/lib/persist/wipe"),
  };
}

/** A composer's staged create handed to its task, as Send does it. */
function handSend(
  window: SendsWindow,
  content: JsonContent,
  epicConfirmed: boolean,
  now: number,
): string | null {
  window.staged.useStagedSandboxStore
    .getState()
    .stage(COMPOSER_SURFACE, TARGET);
  return window.handing.handPendingSandboxSend({
    fromSurfaceKey: COMPOSER_SURFACE,
    epicId: "epic-1",
    request: { kind: "chat", parentId: null, placement: null },
    content,
    text: "fix the login bug",
    settings: PICKED_SETTINGS,
    epicConfirmed,
    now,
  });
}

/** The create ran: its sandbox exists and the stage is ready to deliver. */
function created(window: SendsWindow, id: string): string | null {
  const surface = window.pending.pendingSendSurfaceKey(id);
  const store = window.staged.useStagedSandboxStore.getState();
  const key = store.begin(surface, false, 1_000, false);
  store.report(surface, {
    phase: "handoff",
    createdSandboxId: "sbx-1",
    createdHostId: SANDBOX_HOST,
  });
  return key;
}

function dispatchFor(chatId: string): PendingSandboxSendDispatch {
  return {
    input: {
      epicId: "epic-1",
      hostId: SANDBOX_HOST,
      parentId: null,
      title: "",
      chatId,
      workspaceMode: "folderless",
      worktreeIntent: null,
      settings: PICKED_SETTINGS,
      initialMessage: null,
    },
    status: "sending",
    delivery: {
      chatId,
      hostId: SANDBOX_HOST,
      sandboxId: "sbx-1",
      readySeconds: 1,
    },
  };
}

async function claim(
  window: SendsWindow,
  id: string,
  chatId: string,
): Promise<boolean> {
  const ownership = window.ownership.holdPendingSandboxSendOwnership(id);
  await ownership.ready;
  try {
    return window.pending.usePendingSandboxSendStore
      .getState()
      .beginDispatch(id, dispatchFor(chatId));
  } finally {
    ownership.release();
  }
}

/** A new chat's first message, registered before its create is sent. */
function handoffFor(
  epicId: string,
  action: string,
): Parameters<SendsWindow["handoffs"]["registerInitialChatHandoff"]>[0] {
  return {
    hostId: "host-a",
    userId: USER,
    epicId,
    chatId: `chat-${action}`,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
    placement: null,
    messageId: `message-${action}`,
    clientActionId: action,
    createdAt: 1,
  };
}

function recordKey(name: string, id: string): string {
  return `${name}:records:${encodeURIComponent(id)}`;
}

function seedLegacyHandoff(): string {
  const id = `${USER}\x1fepic-legacy`;
  localStorage.setItem(
    HANDOFFS,
    JSON.stringify({
      version: 4,
      state: {
        handoffs: {
          [id]: {
            ...handoffFor("epic-legacy", "legacy"),
            key: id,
            status: "pending",
            failureReason: null,
            updatedAt: 1,
          },
        },
      },
    }),
  );
  return id;
}

function stored(
  main: UndeliveredSendsTestMain,
  name: string,
  id: string,
): Record<string, unknown> | null {
  const raw = main.read(recordKey(name, id));
  const parsed: unknown = raw === null ? null : JSON.parse(raw);
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? Object.fromEntries(Object.entries(parsed))
    : null;
}

/** Node's file calls; a test can fail the next write or every read. */
class SwitchableFs implements UndeliveredSendsFs {
  failWrites = false;
  failRead = false;

  readFile(path: string): string {
    if (this.failRead) throw Object.assign(new Error("EIO"), { code: "EIO" });
    return nodeUndeliveredSendsFs.readFile(path);
  }

  writeFile(path: string, data: string): void {
    if (this.failWrites) throw Object.assign(new Error("EIO"), { code: "EIO" });
    nodeUndeliveredSendsFs.writeFile(path, data);
  }

  rename(from: string, to: string): void {
    nodeUndeliveredSendsFs.rename(from, to);
  }

  syncDirectory(path: string): void {
    nodeUndeliveredSendsFs.syncDirectory(path);
  }

  unlink(path: string): void {
    nodeUndeliveredSendsFs.unlink(path);
  }

  mkdir(path: string): string | undefined {
    return nodeUndeliveredSendsFs.mkdir(path);
  }

  readdir(path: string): readonly string[] {
    return nodeUndeliveredSendsFs.readdir(path);
  }

  link(existing: string, path: string): void {
    nodeUndeliveredSendsFs.link(existing, path);
  }
}

const mains: UndeliveredSendsTestMain[] = [];

async function start(
  directory: string | null,
  fs: UndeliveredSendsFs,
): Promise<UndeliveredSendsTestMain> {
  const main = await UndeliveredSendsTestMain.start(directory, fs);
  mains.push(main);
  return main;
}

beforeEach(() => {
  localStorage.clear();
  Object.defineProperty(window, "location", {
    configurable: true,
    writable: true,
    value: { ...window.location, reload: vi.fn() },
  });
});

afterEach(async () => {
  const folders = new Set(mains.map((main) => main.directory));
  for (const main of mains.splice(0)) await main.close();
  for (const folder of folders) {
    await rm(folder, { recursive: true, force: true });
  }
});

describe("undelivered sends on the desktop", () => {
  it("keeps a claimed send and its create key across a Chromium wipe and a relaunch", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const id = handSend(first, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const key = created(first, id);
    expect(key).not.toBeNull();
    expect(await claim(first, id, "chat-1")).toBe(true);

    // Chromium loses its storage, and the app restarts.
    localStorage.clear();
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    const after = await openWindow(relaunched, "w1");

    const surface = after.pending.pendingSendSurfaceKey(id);
    expect(
      after.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: key, createdSandboxId: "sbx-1" });
    expect(
      after.pending.usePendingSandboxSendStore.getState().sends[id],
    ).toMatchObject({
      text: "fix the login bug",
      dispatch: { input: { chatId: "chat-1" } },
      delivery: null,
    });
    // The relaunched window replays that one claim, never a second identity.
    expect(after.pending.pendingSandboxSendWithdrawalState(id)).toBe("claimed");
    expect(await claim(after, id, "chat-2")).toBe(false);
  });

  it("saves the stage account on the first write before it publishes the send", async () => {
    const snapshots: string[] = [];
    const fs: UndeliveredSendsFs = {
      ...nodeUndeliveredSendsFs,
      rename(from, to) {
        nodeUndeliveredSendsFs.rename(from, to);
        const text = nodeUndeliveredSendsFs.readFile(to);
        if (text.includes(recordKey(STAGES, "pending-send:")))
          snapshots.push(text);
      },
    };
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");

    const published = z
      .object({
        body: z.object({ entries: z.record(z.string(), z.string()) }),
      })
      .parse(JSON.parse(snapshots[0] ?? "null")).body.entries;
    expect(published).not.toHaveProperty(recordKey(SENDS, id));
    const stage =
      published[recordKey(STAGES, window.pending.pendingSendSurfaceKey(id))];
    expect(JSON.parse(stage)).toMatchObject({
      userId: USER,
      target: TARGET,
    });
  });

  it("lets no stale window roll back another window's create key or claim", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const owner = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    const id = handSend(owner, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const surface = owner.pending.pendingSendSurfaceKey(id);
    const firstKey = created(owner, id);
    expect(
      stale.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: firstKey });

    // A fresh create key and the claim, whose notices have not reached the
    // second window yet.
    main.hold("w2");
    const freshKey = owner.staged.useStagedSandboxStore
      .getState()
      .begin(surface, true, 2_000, false);
    expect(freshKey).not.toBeNull();
    owner.staged.useStagedSandboxStore.getState().report(surface, {
      phase: "handoff",
      createdSandboxId: "sbx-1",
      createdHostId: SANDBOX_HOST,
    });
    expect(await claim(owner, id, "chat-1")).toBe(true);

    // The second window writes its whole stage from what it last saw.
    const reloaded = new Promise<void>((resolve) => {
      const stop = stale.staged.useStagedSandboxStore.persist.onFinishHydration(
        () => {
          stop();
          resolve();
        },
      );
    });
    stale.staged.useStagedSandboxStore
      .getState()
      .report(surface, { step: "booting" });
    expect(
      stale.pending.usePendingSandboxSendStore.getState().holdStop(id),
    ).toBe(false);

    expect(stored(main, STAGES, surface)).toMatchObject({
      clientRequestId: freshKey,
    });
    expect(stored(main, SENDS, id)).toMatchObject({
      dispatch: { input: { chatId: "chat-1" } },
    });
    expect(stored(main, SENDS, id)?.stopRequested).toBeUndefined();
    // The refused window loads what main has.
    await reloaded;
    expect(
      stale.staged.useStagedSandboxStore.getState().bySurface[surface],
    ).toMatchObject({ clientRequestId: freshKey });
  });

  it("gives exactly one of two racing windows the claim", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    const id = handSend(first, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    created(first, id);
    main.hold("w1");
    main.hold("w2");

    const claims = [
      await claim(first, id, "chat-1"),
      await claim(second, id, "chat-2"),
    ];

    expect(claims).toEqual([true, false]);
    expect(stored(main, SENDS, id)).toMatchObject({
      dispatch: { input: { chatId: "chat-1" } },
    });
  });

  it("imports Local Storage once, and never a copy left behind", async () => {
    const legacy = pendingSend({ id: "legacy-1", userId: USER });
    const handoffKey = `${USER}\x1fepic-legacy`;
    const seedLocalStorage = (text: string): void => {
      localStorage.setItem(
        SENDS,
        JSON.stringify({
          state: { sends: {} },
          version: 1,
          recordStorage: true,
        }),
      );
      localStorage.setItem(
        recordKey(SENDS, "legacy-1"),
        JSON.stringify({ ...legacy, text }),
      );
      localStorage.setItem(
        HANDOFFS,
        JSON.stringify({
          state: {
            handoffs: {
              [handoffKey]: {
                key: handoffKey,
                hostId: "host-a",
                userId: USER,
                epicId: "epic-legacy",
                chatId: "chat-legacy",
                status: "pending",
                content: MESSAGE_CONTENT,
                settings: PICKED_SETTINGS,
                worktreeIntent: null,
                placement: null,
                clientActionId: "action-legacy",
                messageId: "message-legacy",
                failureReason: null,
                createdAt: 1,
                updatedAt: 1,
              },
            },
          },
          version: 4,
        }),
      );
    };
    seedLocalStorage("sent before the upgrade");
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");

    expect(
      first.pending.usePendingSandboxSendStore.getState().sends["legacy-1"],
    ).toMatchObject({ text: "sent before the upgrade" });
    expect(
      first.handoffs.useInitialChatHandoffStore.getState().handoffs[handoffKey],
    ).toMatchObject({ chatId: "chat-legacy" });
    expect(localStorage.getItem(recordKey(SENDS, "legacy-1"))).toBeNull();
    expect(localStorage.getItem(HANDOFFS)).toBeNull();

    // A copy that comes back is never read.
    seedLocalStorage("a stale copy");
    const second = await openWindow(main, "w2");
    expect(
      second.pending.usePendingSandboxSendStore.getState().sends["legacy-1"],
    ).toMatchObject({ text: "sent before the upgrade" });
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(relaunched, SENDS, "legacy-1")).toMatchObject({
      text: "sent before the upgrade",
    });
  });

  it("imports the old handoff once the import index recovers in the same window", async () => {
    const initial = await start(null, nodeUndeliveredSendsFs);
    await initial.close();
    const index = join(initial.directory, "import.json");
    await writeFile(index, "{unreadable");
    const id = seedLegacyHandoff();
    const main = await start(initial.directory, nodeUndeliveredSendsFs);
    const renderer = await openWindow(main, "w1");
    expect(
      renderer.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});
    expect(main.read(HANDOFFS)).toBeNull();
    expect(localStorage.getItem(HANDOFFS)).toContain("message-legacy");

    await rm(index);
    main.clock.advance(30_000);
    await main.service.flush();
    await vi.waitFor(
      () => {
        expect(
          renderer.handoffs.useInitialChatHandoffStore.getState().handoffs[id]
            ?.content,
        ).toEqual(MESSAGE_CONTENT);
        expect(localStorage.getItem(HANDOFFS)).toBeNull();
      },
      { timeout: 6_000 },
    );
    expect(stored(main, HANDOFFS, id)).toMatchObject({
      content: MESSAGE_CONTENT,
    });
  });

  it("leaves an unreadable first-launch Local Storage handoff unmarked and imports it when readable", async () => {
    const id = seedLegacyHandoff();
    const main = await start(null, nodeUndeliveredSendsFs);
    const getItem = localStorage.getItem.bind(localStorage);
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation((key) => {
        if (key === HANDOFFS) throw new Error("unreadable source");
        return getItem(key);
      });
    const remove = vi.spyOn(Storage.prototype, "removeItem");
    try {
      const renderer = await openWindow(main, "w1");
      expect(remove).not.toHaveBeenCalledWith(HANDOFFS);
      expect(
        await main.service.importLegacy({
          family: "sends",
          scan: { kind: "status" },
        }),
      ).toMatchObject({ kind: "kept" });
      expect(main.read(HANDOFFS)).toBeNull();
      read.mockRestore();

      await vi.waitFor(
        () => {
          expect(
            renderer.handoffs.useInitialChatHandoffStore.getState().handoffs[id]
              ?.content,
          ).toEqual(MESSAGE_CONTENT);
          expect(localStorage.getItem(HANDOFFS)).toBeNull();
        },
        { timeout: 6_000 },
      );
      expect(stored(main, HANDOFFS, id)).toMatchObject({
        content: MESSAGE_CONTENT,
      });
    } finally {
      read.mockRestore();
      remove.mockRestore();
    }
  });

  it("Clear local app state removes them; a refused clear keeps them", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    await main.close();

    // The ledger cannot be read, so main refuses the clear.
    await writeFile(join(main.directory, "import.json"), "{ not json");
    const refusing = await start(main.directory, nodeUndeliveredSendsFs);
    const blocked = await openWindow(refusing, "w1");
    await blocked.preferences.openDesktopPreferences(connect(refusing));
    await expect(
      blocked.wipe.clearAllPersistedStores({ hostClear: null }),
    ).rejects.toThrow();
    await refusing.close();
    await rm(join(main.directory, "import.json"));

    const kept = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(kept, SENDS, id)).not.toBeNull();
    const clearing = await openWindow(kept, "w1");
    await clearing.preferences.openDesktopPreferences(connect(kept));
    await clearing.wipe.clearAllPersistedStores({ hostClear: null });
    expect(stored(kept, SENDS, id)).toBeNull();
    await kept.close();

    const reopened = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(reopened, SENDS, id)).toBeNull();
    expect(stored(reopened, STAGES, `pending-send:${id}`)).toBeNull();
  });

  it("follows another window's handoff, so a side chat in that epic starts", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    expect(
      first.handoffs.registerInitialChatHandoff(
        handoffFor("epic-1", "action-1"),
      ),
    ).toBe(true);
    expect(
      Object.values(
        second.handoffs.useInitialChatHandoffStore.getState().handoffs,
      ),
    ).toMatchObject([{ clientActionId: "action-1" }]);

    expect(
      second.handoffs.registerInitialChatHandoff(
        handoffFor("epic-1", "action-2"),
      ),
    ).toBe(true);
    expect(
      Object.values(
        first.handoffs.useInitialChatHandoffStore.getState().handoffs,
      ),
    ).toMatchObject([{ clientActionId: "action-2" }]);
  });

  it("empties every window's handoffs on a clear, and the next one is saved", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const first = await openWindow(main, "w1");
    const second = await openWindow(main, "w2");
    first.handoffs.registerInitialChatHandoff(handoffFor("epic-1", "action-1"));

    await first.preferences.openDesktopPreferences(connect(main));
    await first.wipe.clearAllPersistedStores({ hostClear: null });

    expect(
      second.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});
    expect(
      second.handoffs.registerInitialChatHandoff(
        handoffFor("epic-2", "action-2"),
      ),
    ).toBe(true);
  });

  it("creates and sends nothing for a message main did not save", async () => {
    const fs = new SwitchableFs();
    const main = await start(null, fs);
    const window = await openWindow(main, "w1");
    fs.failWrites = true;

    expect(handSend(window, MESSAGE_CONTENT, true, 1_000)).toBeNull();
    // The composer keeps its stage; nothing was handed.
    expect(
      window.staged.useStagedSandboxStore.getState().bySurface[
        COMPOSER_SURFACE
      ],
    ).toMatchObject({ target: TARGET });
    expect(window.pending.usePendingSandboxSendStore.getState().sends).toEqual(
      {},
    );
    expect(
      window.handoffs.registerInitialChatHandoff(
        handoffFor("epic-2", "action-2"),
      ),
    ).toBe(false);
    expect(
      window.handoffs.useInitialChatHandoffStore.getState().handoffs,
    ).toEqual({});

    fs.failWrites = false;
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    const surface = window.pending.pendingSendSurfaceKey(id);
    const handedKey = stored(main, STAGES, surface)?.clientRequestId;
    fs.failWrites = true;
    // No create may name a key main did not save.
    expect(
      window.staged.useStagedSandboxStore
        .getState()
        .begin(surface, true, 2_000, false),
    ).toBeNull();
    expect(stored(main, STAGES, surface)?.clientRequestId).toBe(handedKey);

    fs.failWrites = false;
    created(window, id);
    fs.failWrites = true;
    expect(await claim(window, id, "chat-1")).toBe(false);
    fs.failWrites = false;
    await main.close();
    const relaunched = await start(main.directory, nodeUndeliveredSendsFs);
    expect(stored(relaunched, SENDS, id)).toMatchObject({ dispatch: null });
  });

  it("tells a writer when main could neither save nor put back its change", async () => {
    vi.resetModules();
    const port = await import("@/lib/persist/undelivered-sends-port");
    port.installDesktopUndeliveredSends({
      call: () => ({ kind: "undecided", reason: "not settled" }),
      onChange: () => ({ dispose: () => undefined }),
    });
    const write = (): unknown =>
      port.writeUndeliveredSends(
        [
          {
            kind: "put",
            key: recordKey(SENDS, "s1"),
            value: "{}",
            expected: null,
          },
        ],
        0,
      );
    expect(write).toThrow(port.UndeliveredSendsUndecidedError);
    // Every caller that builds nothing on an unsaved write builds nothing here.
    expect(write).toThrow(port.UndeliveredSendsUnavailableError);
  });

  it("holds image collection while the sends cannot be read, then serves them", async () => {
    const first = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(first, "w1");
    const id = handSend(window, IMAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    await first.close();

    const fs = new SwitchableFs();
    fs.failRead = true;
    const held = await start(first.directory, fs);
    const reopened = await openWindow(held, "w1");
    expect(() => reopened.budget.landingLiveImageRootHashes()).toThrow(
      reopened.budget.LandingImageRootsUnreadableError,
    );

    fs.failRead = false;
    held.clock.advance(1_000);
    expect(
      reopened.pending.usePendingSandboxSendStore.getState().sends[id],
    ).toMatchObject({ text: "fix the login bug" });
    expect(reopened.budget.landingLiveImageRootHashes().has(HASH)).toBe(true);
  });

  it("stays bounded while a second window never reloads; its first fresh send is taken, and it brings no removed send back", async () => {
    // Main keeps 4 tombstones for a window that does not list again.
    const main = await UndeliveredSendsTestMain.startKeeping(
      null,
      nodeUndeliveredSendsFs,
      4,
    );
    mains.push(main);
    const busy = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    // The second window hears nothing again.
    main.hold("w2");
    const delivered: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const id = handSend(busy, MESSAGE_CONTENT, true, 1_000 + index);
      if (id === null) throw new Error(`send ${index} not handed`);
      created(busy, id);
      const chatId = `chat-${index}`;
      expect(await claim(busy, id, chatId)).toBe(true);
      const ownership = busy.ownership.holdPendingSandboxSendOwnership(id);
      await ownership.ready;
      expect(
        busy.pending.usePendingSandboxSendStore
          .getState()
          .markDelivered(id, dispatchFor(chatId).delivery),
      ).toBe(true);
      ownership.release();
      delivered.push(id);
    }
    // The delivered sends leave by name, as at sign-out.
    busy.pending.usePendingSandboxSendStore.getState().clearDelivered();

    // The window that never listed again sends: its first fresh send goes
    // through on the first try.
    const fresh = handSend(stale, MESSAGE_CONTENT, true, 2_000);
    if (fresh === null) throw new Error("the fresh send was refused");
    expect(stored(main, SENDS, fresh)).toMatchObject({ createdAt: 2_000 });
    expect(
      stored(main, STAGES, stale.pending.pendingSendSurfaceKey(fresh)),
    ).not.toBeNull();
    // Its commit reclaimed all but the tail main keeps for that window.
    expect(await tombstonesOnDisk(main, SENDS)).toBeLessThanOrEqual(4);
    expect(await tombstonesOnDisk(main, STAGES)).toBeLessThanOrEqual(4 + 1);

    // The stale window still holds the first send's absence from its one
    // list, and puts the send back as new.
    const first = delivered[0];
    expect(stored(main, SENDS, first)).toBeNull();
    const reloaded = new Promise<void>((resolve) => {
      const stop =
        stale.pending.usePendingSandboxSendStore.persist.onFinishHydration(
          () => {
            stop();
            resolve();
          },
        );
    });
    stale.pending.usePendingSandboxSendStore.setState((state) => ({
      sends: {
        ...state.sends,
        [first]: pendingSend({ id: first, userId: USER }),
      },
    }));
    expect(stored(main, SENDS, first)).toBeNull();
    // Refused, it loads again and no longer holds it.
    await reloaded;
    expect(
      stale.pending.usePendingSandboxSendStore.getState().sends[first],
    ).toBeUndefined();
  });

  it("saves a first message from a window main has fenced, in a new or an existing epic, and refuses its stale write of a removed handoff and a delayed dispatch's handoff", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = await openWindow(main, "w1");
    const stale = await openWindow(main, "w2");
    const fenced = await openWindow(main, "w3");
    main.hold("w2");
    main.hold("w3");
    const removed = handoffFor("epic-removed", "action-removed");
    expect(writer.handoffs.registerInitialChatHandoff(removed)).toBe(true);
    const removedRecord =
      writer.handoffs.useInitialChatHandoffStore.getState().handoffs[
        `${USER}\x1fepic-removed`
      ];
    // Another window removes the store: the other two windows' lists are older.
    expect(
      main.bridgeFor("w1").call({
        kind: "write",
        clearRevision: 0,
        writes: [{ kind: "remove-store", name: HANDOFFS }],
      }),
    ).toMatchObject({ kind: "written" });

    // A new epic: its handoff key is minted, and goes as a create.
    expect(
      stale.handoffs.registerMintedFirstMessageHandoff(
        handoffFor("epic-new", "action-new"),
      ),
    ).toBe(true);
    // A write from the old list that puts the removed handoff back.
    stale.handoffs.useInitialChatHandoffStore.setState((state) => ({
      handoffs: {
        ...state.handoffs,
        [`${USER}\x1fepic-removed`]: removedRecord,
      },
    }));
    expect(
      main.read(recordKey(HANDOFFS, `${USER}\x1fepic-removed`)),
    ).toBeNull();

    // A dispatch the host already accepted is not a gesture: one attempt.
    expect(
      fenced.handoffs.registerInitialChatHandoff(
        handoffFor("epic-dispatched", "action-dispatched"),
      ),
    ).toBe(false);
    expect(
      main.read(recordKey(HANDOFFS, `${USER}\x1fepic-dispatched`)),
    ).toBeNull();
    // An existing epic, on the first gesture: the window lists again and
    // decides once more.
    expect(
      fenced.handoffs.registerFirstMessageHandoff(
        handoffFor("epic-existing", "action-existing"),
      ),
    ).toBe(true);
    expect(
      main.read(recordKey(HANDOFFS, `${USER}\x1fepic-existing`)),
    ).not.toBeNull();
  });

  it("starts a new side chat in an existing epic on the first gesture after unrelated handoffs were reclaimed", async () => {
    // Main keeps 4 tombstones for a window that does not list again.
    const main = await UndeliveredSendsTestMain.startKeeping(
      null,
      nodeUndeliveredSendsFs,
      4,
    );
    mains.push(main);
    const busy = await openWindow(main, "w1");
    await openWindow(main, "w2");
    const { startSideChat } =
      await import("@/lib/commands/actions/start-side-chat");
    main.hold("w2");
    for (let index = 0; index < 8; index += 1) {
      const input = handoffFor(`other-epic-${index}`, `action-${index}`);
      expect(busy.handoffs.registerInitialChatHandoff(input)).toBe(true);
      busy.handoffs.useInitialChatHandoffStore.getState().consume(input);
    }

    const createChat = vi.fn<CreateChatCommand>();
    const stop = startSideChat({
      epicId: "existing-epic-with-no-prior-handoff",
      tabId: "source-tab",
      hostId: SANDBOX_HOST,
      userId: USER,
      sourceChatId: "source-chat",
      sourceChatTitle: "",
      sourceOwnerUserId: USER,
      command: "btw",
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      accountContext: { type: "PERSONAL" },
      worktreeIntent: null,
      placement: null,
      createChat,
      onHistoryUnavailable: vi.fn(),
    });
    expect(stop).not.toBeNull();
    expect(createChat).toHaveBeenCalledOnce();
    expect(createChat.mock.calls[0]?.[0].initialMessage).not.toBeNull();
  });

  it("keeps no history of the handoffs a window consumed, and saves each epic's next one before and after main reclaims it", async () => {
    const main = await UndeliveredSendsTestMain.startKeeping(
      null,
      nodeUndeliveredSendsFs,
      4,
    );
    mains.push(main);
    const bridgeFor = main.bridgeFor.bind(main);
    let lists = 0;
    const expectingTombstone = new Set<string>();
    vi.spyOn(main, "bridgeFor").mockImplementation((windowId) => {
      const bridge = bridgeFor(windowId);
      return {
        ...bridge,
        call: (request) => {
          if (request.kind === "list" && request.name === HANDOFFS) lists += 1;
          if (request.kind === "write") {
            for (const write of request.writes) {
              if (write.kind === "put" && write.expected === "null")
                expectingTombstone.add(write.key);
            }
          }
          return bridge.call(request);
        },
      };
    });
    const window = await openWindow(main, "w1");
    lists = 0;
    const epics = Array.from({ length: 40 }, (_, index) => `epic-${index}`);
    for (const epic of epics) {
      const input = handoffFor(epic, `first-${epic}`);
      expect(window.handoffs.registerFirstMessageHandoff(input)).toBe(true);
      window.handoffs.useInitialChatHandoffStore.getState().consume(input);
    }
    // The last one's tombstone stands; the commits after the others took
    // theirs. The window never listed again.
    const last = recordKey(HANDOFFS, `${USER}\x1fepic-39`);
    expect(main.read(last)).toBe("null");
    expect(main.read(recordKey(HANDOFFS, `${USER}\x1fepic-0`))).toBeNull();
    await Promise.resolve();
    expect(lists).toBe(0);

    for (const epic of epics) {
      expect(
        window.handoffs.registerFirstMessageHandoff(
          handoffFor(epic, `again-${epic}`),
        ),
      ).toBe(true);
    }
    expect(expectingTombstone).toEqual(new Set());
    expect(main.read(last)).not.toBe("null");
  });

  it("saves a first message where a replay brought back a removal, before the window hears the reload, and refuses a dispatch's one attempt there", async () => {
    const first = await start(null, nodeUndeliveredSendsFs);
    await first.close();
    const ledger = join(first.directory, "import.json");
    await writeFile(ledger, "{ not json");
    const main = await start(first.directory, nodeUndeliveredSendsFs);
    expect(main.service.clearFence()).toBeNull();
    const writer = await openWindow(main, "w1");
    main.hold("w1");
    // Held in the journal: handed off and consumed twice.
    for (const action of ["first", "still-held"]) {
      const input = handoffFor("epic-replay", action);
      expect(writer.handoffs.registerFirstMessageHandoff(input)).toBe(true);
      writer.handoffs.useInitialChatHandoffStore.getState().consume(input);
    }
    const key = recordKey(HANDOFFS, `${USER}\x1fepic-replay`);
    expect(main.read(key)).toBe("null");
    await rm(ledger);
    await main.service.flush();
    expect(main.service.clearFence()).not.toBeNull();
    expect(main.read(key)).toBe("null");

    // A dispatch's one attempt, from the list before the replay, is refused.
    expect(
      writer.handoffs.registerInitialChatHandoff(
        handoffFor("epic-replay", "dispatched"),
      ),
    ).toBe(false);
    expect(main.read(key)).toBe("null");
    // A person's first message lists the replayed store and is saved.
    expect(
      writer.handoffs.registerFirstMessageHandoff(
        handoffFor("epic-replay", "first-after-replay"),
      ),
    ).toBe(true);
    expect(stored(main, HANDOFFS, `${USER}\x1fepic-replay`)).toMatchObject({
      clientActionId: "first-after-replay",
    });
  });

  it("keeps the handoff another window saves between a stale refusal and the refresh", async () => {
    const main = await UndeliveredSendsTestMain.startKeeping(
      null,
      nodeUndeliveredSendsFs,
      4,
    );
    mains.push(main);
    const other = await openWindow(main, "w1");
    const bridgeFor = main.bridgeFor.bind(main);
    const epicId = "existing-epic-with-concurrent-handoff";
    let sawStale = false;
    let savedSibling = false;
    // Another window saves its first message for the epic just before this
    // window lists the handoffs again.
    vi.spyOn(main, "bridgeFor").mockImplementation((windowId) => {
      const bridge = bridgeFor(windowId);
      if (windowId !== "w2") return bridge;
      return {
        ...bridge,
        call: (request) => {
          if (
            sawStale &&
            !savedSibling &&
            request.kind === "list" &&
            request.name === HANDOFFS
          ) {
            savedSibling = true;
            expect(
              other.handoffs.registerFirstMessageHandoff(
                handoffFor(epicId, "sibling-action"),
              ),
            ).toBe(true);
          }
          const answer = bridge.call(request);
          if (answer.kind === "written" && answer.outcomes.includes("stale"))
            sawStale = true;
          return answer;
        },
      };
    });
    const contender = await openWindow(main, "w2");
    main.hold("w2");
    for (let index = 0; index < 8; index += 1) {
      const input = handoffFor(`other-epic-${index}`, `action-${index}`);
      expect(other.handoffs.registerInitialChatHandoff(input)).toBe(true);
      other.handoffs.useInitialChatHandoffStore.getState().consume(input);
    }

    expect(
      contender.handoffs.registerFirstMessageHandoff(
        handoffFor(epicId, "contender-action"),
      ),
    ).toBe(false);
    expect(savedSibling).toBe(true);
    expect(
      z
        .object({ clientActionId: z.string() })
        .parse(
          JSON.parse(
            main.read(recordKey(HANDOFFS, `${USER}\x1f${epicId}`)) ?? "null",
          ),
        ).clientActionId,
    ).toBe("sibling-action");
  });

  it("tells the writing window what its cap evicted, and every other window all it changed", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const writer = main.bridgeFor("w1");
    const other = main.bridgeFor("w2");
    const heard = new Map<string, string[]>([
      ["w1", []],
      ["w2", []],
    ]);
    writer.onChange((keys) => heard.get("w1")?.push(...keys));
    other.onChange((keys) => heard.get("w2")?.push(...keys));
    const deliveredAt = (id: string, createdAt: number): string =>
      JSON.stringify(
        pendingSend({
          id,
          userId: USER,
          createdAt,
          delivery: dispatchFor(`chat-${id}`).delivery,
        }),
      );
    const write = (writes: UndeliveredSendWrite[]): void => {
      expect(
        writer.call({ kind: "write", clearRevision: 0, writes }),
      ).toMatchObject({ kind: "written" });
    };
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "a"),
        value: deliveredAt("a", 1),
        expected: null,
      },
    ]);
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "b"),
        value: deliveredAt("b", 2),
        expected: null,
      },
    ]);
    heard.set("w2", []);

    write([
      {
        kind: "put",
        key: recordKey(SENDS, "c"),
        value: deliveredAt("c", 3),
        expected: null,
      },
      { kind: "cap-delivered", name: SENDS, keep: 2 },
    ]);

    expect(heard.get("w1")).toEqual([recordKey(SENDS, "a")]);
    expect(new Set(heard.get("w2"))).toEqual(
      new Set([recordKey(SENDS, "a"), recordKey(SENDS, "c")]),
    );

    // A put the same batch's cap evicts: the writer's own view of it is out
    // of date, so it hears it too.
    heard.set("w1", []);
    heard.set("w2", []);
    write([
      {
        kind: "put",
        key: recordKey(SENDS, "d"),
        value: deliveredAt("d", 0),
        expected: null,
      },
      { kind: "cap-delivered", name: SENDS, keep: 2 },
    ]);
    expect(stored(main, SENDS, "d")).toBeNull();
    expect(heard.get("w1")).toEqual([recordKey(SENDS, "d")]);
    expect(heard.get("w2")).toEqual([recordKey(SENDS, "d")]);
  });

  it("keeps no replay request once a send is delivered", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const window = await openWindow(main, "w1");
    const id = handSend(window, MESSAGE_CONTENT, true, 1_000);
    if (id === null) throw new Error("not handed");
    created(window, id);
    expect(await claim(window, id, "chat-1")).toBe(true);

    const ownership = window.ownership.holdPendingSandboxSendOwnership(id);
    await ownership.ready;
    expect(
      window.pending.usePendingSandboxSendStore
        .getState()
        .markDelivered(id, dispatchFor("chat-1").delivery),
    ).toBe(true);
    ownership.release();

    expect(stored(main, SENDS, id)).toMatchObject({
      dispatch: null,
      delivery: { chatId: "chat-1" },
    });
  });
});

/** The tombstones of `name` in main's file. */
async function tombstonesOnDisk(
  main: UndeliveredSendsTestMain,
  name: string,
): Promise<number> {
  const file: unknown = JSON.parse(
    await readFile(join(main.directory, "undelivered-sends.json"), "utf8"),
  );
  const entries = z
    .object({ body: z.object({ entries: z.record(z.string(), z.string()) }) })
    .parse(file).body.entries;
  return Object.entries(entries).filter(
    ([key, value]) => key.startsWith(`${name}:records:`) && value === "null",
  ).length;
}

/** The preference bridge a window opens, on the same service as the sends. */
function connect(main: UndeliveredSendsTestMain): DesktopStateTestBridge {
  const session = new DesktopStateTestAuthSession();
  const admissions = new DesktopStateAdmissions(session);
  const bridge = new DesktopStateTestBridge(
    main.service,
    admissions,
    "sends-window",
    false,
  );
  const stop = main.service.onChange((change) => {
    if (change.kind === "cleared") admissions.renew(change.revision);
    bridge.receive(change);
  });
  main.disposeFns.push(() => {
    stop();
    bridge.close();
    admissions.dispose();
  });
  return bridge;
}
