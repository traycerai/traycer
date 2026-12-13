import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { accountOwnerKey } from "@traycer-clients/shared/account-owner-key";
import type { PerWindowSnapshot } from "../../../ipc-contracts/window-types";
import { DesktopStateStore } from "../desktop-state-store";
import { EpicWindowOwnership } from "../epic-window-ownership";
import { PerWindowState, type PerWindowStateChange } from "../per-window-state";

const logger = {
  warn: vi.fn(),
  error: vi.fn(),
};

const DRAFT_SETTINGS_PAYLOAD = {
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
} as const;

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "traycer-desktop-state-"));
  logger.warn.mockClear();
  logger.error.mockClear();
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

describe("PerWindowState + EpicWindowOwnership persistence", () => {
  it("acknowledges the persisted revision and preserves opaque layout with its route", async () => {
    const perWindowState = new PerWindowState(null);

    const acknowledgement = await perWindowState.update("window-a", {
      tabStripLayout: {
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
      },
      activeRoute: "/settings/general",
    });

    expect(acknowledgement).toEqual({
      capabilities: {
        schemaVersion: 2,
        features: ["tab-strip-layout-v2", "active-route-v1"],
      },
      revision: 1,
    });
    expect(perWindowState.get("window-a")).toMatchObject({
      revision: 1,
      tabStripLayout: {
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
      },
      activeRoute: "/settings/general",
    });
  });

  it("acknowledges a revision only after its snapshot is durable", async () => {
    const filePath = join(tempDir, "durable-ack.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);

    const acknowledgement = await perWindowState.update("window-a", {
      activeRoute: "/settings/general",
      tabStripLayout: {
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
      },
    });

    const raw = await readFile(filePath, "utf8");
    expect(acknowledgement.revision).toBe(1);
    expect(JSON.parse(raw)).toMatchObject({
      windows: {
        "window-a": {
          revision: 1,
          activeRoute: "/settings/general",
        },
      },
    });
  });

  it("propagates one failed durable update and recovers the following revision", async () => {
    const filePath = join(tempDir, "durable-retry.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);
    const failure = new Error("disk unavailable");
    vi.spyOn(store, "setWindowSnapshots").mockRejectedValueOnce(failure);

    await expect(
      perWindowState.update("window-a", { activeRoute: "/epics" }),
    ).rejects.toBe(failure);

    const acknowledgement = await perWindowState.update("window-a", {
      activeRoute: "/settings",
    });
    expect(acknowledgement.revision).toBe(2);
    await store.flush();
    const reopened = new DesktopStateStore({ filePath, logger });
    await reopened.load();
    expect(reopened.getWindowSnapshots()["window-a"]).toMatchObject({
      revision: 2,
      activeRoute: "/settings",
    });
  });

  it("persists per-window snapshots and ownership in the desktop state file", async () => {
    const filePath = join(tempDir, "desktop-windows.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const perWindowState = new PerWindowState(store);
    const ownership = new EpicWindowOwnership(store);
    const observedSnapshots: string[] = [];
    perWindowState.on("change", (change) => {
      observedSnapshots.push(change.windowId);
    });

    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { split: "left" } },
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: DRAFT_SETTINGS_PAYLOAD,
          runSettingsKey: "original-draft-id",
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });
    perWindowState.update("window-a", {
      canvasByTabId: { "tab-b": ["nested", 1, true] },
    });
    expect(ownership.claim("tab-a", "epic-a", "window-a")).toEqual({
      ok: true,
    });
    await store.flush();

    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    const reloadedState = new PerWindowState(reloaded);
    const reloadedOwnership = new EpicWindowOwnership(reloaded);

    expect(reloadedState.get("window-a")).toEqual({
      revision: 2,
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: {
        "tab-a": { split: "left" },
        "tab-b": ["nested", 1, true],
      },
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: DRAFT_SETTINGS_PAYLOAD,
          runSettingsKey: "original-draft-id",
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
      tabStripLayout: null,
      activeRoute: null,
    });
    expect(reloadedState.get("missing")).toEqual({
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    expect(reloadedOwnership.getOwner("tab-a")).toBe("window-a");
    expect(observedSnapshots).toEqual(["window-a", "window-a"]);
  });

  it("clears a window: removes the snapshot, deletes the disk entry, emits empty", async () => {
    const filePath = join(tempDir, "desktop-windows-clear.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const deleteSpy = vi.spyOn(store, "deleteWindowSnapshot");
    const perWindowState = new PerWindowState(store);

    perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { split: "left" } },
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: DRAFT_SETTINGS_PAYLOAD,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    const emitted: PerWindowSnapshot[] = [];
    perWindowState.on("change", (change) => {
      emitted.push(change.snapshot);
    });

    perWindowState.clear("window-a");

    const empty = {
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    };
    // In-memory snapshot is gone -> get falls back to the empty snapshot.
    expect(perWindowState.get("window-a")).toEqual(empty);
    // Disk entry removed via the store.
    expect(deleteSpy).toHaveBeenCalledWith("window-a");
    // The change event carries the empty snapshot.
    expect(emitted).toEqual([empty]);

    // The cleared window does not survive a persisted reload.
    await store.flush();
    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    expect(reloaded.getWindowSnapshots()).toEqual({});
  });

  it("tags update changes as origin:update and clear changes as origin:clear", async () => {
    const filePath = join(tempDir, "desktop-windows-origin.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const deleteSpy = vi.spyOn(store, "deleteWindowSnapshot");
    const perWindowState = new PerWindowState(store);

    const origins: PerWindowStateChange["origin"][] = [];
    perWindowState.on("change", (change) => {
      origins.push(change.origin);
    });

    // A store-backed `update` emits `change` only once its durable write lands,
    // so the acknowledgement has to be awaited before the origin is observable.
    await perWindowState.update("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    expect(origins).toEqual(["update"]);

    perWindowState.clear("window-a");
    expect(origins).toEqual(["update", "clear"]);
    // Durable delete still happens on clear (IPC only suppresses the push).
    expect(deleteSpy).toHaveBeenCalledWith("window-a");
    expect(perWindowState.get("window-a")).toEqual({
      revision: 0,
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
      tabStripLayout: null,
      activeRoute: null,
    });
    // `clear` enqueues an async disk delete; await it before `afterEach`
    // removes the temp dir, or the in-flight write races teardown (ENOTEMPTY).
    await store.flush();
  });

  it("refuses duplicate Epic claims and supports transfer/release", () => {
    const ownership = new EpicWindowOwnership(null);

    expect(ownership.claim("tab-a", "epic-a", "window-a")).toEqual({
      ok: true,
    });
    expect(ownership.claim("tab-a", "epic-a", "window-b")).toEqual({
      ok: false,
      currentOwner: "window-a",
    });
    ownership.transfer("tab-a", "window-a", "window-b");
    expect(ownership.getOwner("tab-a")).toBe("window-b");
    expect(ownership.getOwnedTabs("window-b")).toEqual(["tab-a"]);
    ownership.release("tab-a", "window-b");
    expect(ownership.getOwner("tab-a")).toBeNull();
  });

  it("releases every owned tab for a closed window", () => {
    const ownership = new EpicWindowOwnership(null);
    ownership.claim("tab-a", "epic-a", "window-a");
    ownership.claim("tab-b", "epic-b", "window-a");
    ownership.claim("tab-c", "epic-c", "window-b");

    ownership.releaseWindow("window-a");

    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-c", epicId: "epic-c", windowId: "window-b" },
    ]);
  });

  it("deduplicates repeated per-window tabs and drafts", () => {
    const perWindowState = new PerWindowState(null);

    perWindowState.update("window-a", {
      epicTabs: [
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
        { id: "tab-a", epicId: "epic-a", name: "Alpha" },
      ],
      landingDrafts: [
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: null,
          closed: null,
        },
        {
          id: "draft-a",
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: null,
          closed: null,
        },
      ],
      activeLandingDraftId: "draft-a",
    });

    expect(perWindowState.get("window-a").epicTabs).toEqual([
      { id: "tab-a", epicId: "epic-a", name: "Alpha" },
    ]);
    expect(perWindowState.get("window-a").landingDrafts).toEqual([
      {
        id: "draft-a",
        content: { type: "doc" },
        selection: null,
        lastTouchedAt: 0,
        settings: null,
        workspace: null,
        closed: null,
      },
    ]);
  });

  it("keeps an empty-named (untitled) tab but drops malformed ones across a persisted reload", async () => {
    const filePath = join(tempDir, "desktop-windows-untitled.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.setWindowSnapshot("live-window", {
      epicTabs: [
        // Untitled epic/agent: empty name, valid id + epicId - must survive
        // the persisted-snapshot parse (the renderer derives the title).
        { id: "tab-untitled", epicId: "epic-untitled", name: "" },
        // Structurally malformed: no epicId - dropped on parse.
        { id: "tab-bad", epicId: "", name: "Bad" },
      ],
      activeTabId: "tab-untitled",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    await store.flush();

    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    const perWindowState = new PerWindowState(reloaded);

    expect(perWindowState.get("live-window").epicTabs).toEqual([
      { id: "tab-untitled", epicId: "epic-untitled", name: "" },
    ]);
  });

  it("restores every persisted window separately under its persisted id", async () => {
    const filePath = join(tempDir, "desktop-windows.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    store.setWindowSnapshot("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: { "tab-a": { layout: "left" } },
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setWindowSnapshot("window-b", {
      epicTabs: [{ id: "tab-b", epicId: "epic-b", name: "Beta" }],
      activeTabId: "tab-b",
      canvasByTabId: { "tab-b": { layout: "right" } },
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    await store.flush();

    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    const restorable = reloaded.getRestorableWindowEntries();
    const result = reloaded.reconcileRestoredWindows({
      liveWindowIds: restorable.map((entry) => entry.windowId),
    });
    await reloaded.flush();
    const perWindowState = new PerWindowState(reloaded);
    const ownership = new EpicWindowOwnership(reloaded);

    expect(restorable.map((entry) => entry.windowId)).toEqual([
      "window-a",
      "window-b",
    ]);
    expect(result.restoredWindowIds).toEqual(["window-a", "window-b"]);
    expect(result.removedDuplicateTabCount).toBe(0);
    // Snapshots stay separate - no fold into a single target.
    expect(perWindowState.get("window-a").epicTabs).toEqual([
      { id: "tab-a", epicId: "epic-a", name: "Alpha" },
    ]);
    expect(perWindowState.get("window-b").epicTabs).toEqual([
      { id: "tab-b", epicId: "epic-b", name: "Beta" },
    ]);
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
      { tabId: "tab-b", epicId: "epic-b", windowId: "window-b" },
    ]);
  });

  it("keeps same-epic tabs with distinct tab ids within and across windows", async () => {
    const store = new DesktopStateStore({
      filePath: join(tempDir, "desktop-windows.json"),
      logger,
    });
    store.setWindowSnapshot("window-a", {
      epicTabs: [
        { id: "tab-1", epicId: "epic-shared", name: "One" },
        { id: "tab-2", epicId: "epic-shared", name: "Two" },
      ],
      activeTabId: "tab-2",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setWindowSnapshot("window-b", {
      epicTabs: [{ id: "tab-3", epicId: "epic-shared", name: "Three" }],
      activeTabId: "tab-3",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });

    const result = store.reconcileRestoredWindows({
      liveWindowIds: ["window-a", "window-b"],
    });
    const perWindowState = new PerWindowState(store);
    const ownership = new EpicWindowOwnership(store);

    expect(result.removedDuplicateTabCount).toBe(0);
    expect(perWindowState.get("window-a").epicTabs).toEqual([
      { id: "tab-1", epicId: "epic-shared", name: "One" },
      { id: "tab-2", epicId: "epic-shared", name: "Two" },
    ]);
    expect(perWindowState.get("window-b").epicTabs).toEqual([
      { id: "tab-3", epicId: "epic-shared", name: "Three" },
    ]);
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-1", epicId: "epic-shared", windowId: "window-a" },
      { tabId: "tab-2", epicId: "epic-shared", windowId: "window-a" },
      { tabId: "tab-3", epicId: "epic-shared", windowId: "window-b" },
    ]);
    await store.flush();
  });

  it("repairs cross-window duplicate tab ids as corruption, keeping the deterministic winner", async () => {
    const store = new DesktopStateStore({
      filePath: join(tempDir, "desktop-windows.json"),
      logger,
    });
    store.setWindowSnapshot("window-a", {
      epicTabs: [{ id: "tab-dup", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-dup",
      canvasByTabId: { "tab-dup": { layout: "left" } },
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setWindowSnapshot("window-b", {
      epicTabs: [{ id: "tab-dup", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-dup",
      canvasByTabId: { "tab-dup": { layout: "right" } },
      landingDrafts: [],
      activeLandingDraftId: null,
    });

    const result = store.reconcileRestoredWindows({
      liveWindowIds: ["window-b", "window-a"],
    });
    const perWindowState = new PerWindowState(store);
    const ownership = new EpicWindowOwnership(store);

    // window-a wins deterministically (localeCompare order), window-b loses.
    expect(result.removedDuplicateTabCount).toBe(1);
    expect(perWindowState.get("window-a").epicTabs).toEqual([
      { id: "tab-dup", epicId: "epic-a", name: "Alpha" },
    ]);
    expect(perWindowState.get("window-b")).toEqual({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-dup", epicId: "epic-a", windowId: "window-a" },
    ]);
    await store.flush();
  });

  it("prunes ownership for tab ids absent from the repaired live snapshots", async () => {
    const store = new DesktopStateStore({
      filePath: join(tempDir, "desktop-windows.json"),
      logger,
    });
    store.setWindowSnapshot("window-a", {
      epicTabs: [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }],
      activeTabId: "tab-a",
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setOwnershipEntries([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
      { tabId: "tab-ghost", epicId: "epic-ghost", windowId: "dead-window" },
    ]);

    const result = store.reconcileRestoredWindows({
      liveWindowIds: ["window-a"],
    });
    const ownership = new EpicWindowOwnership(store);

    expect(result.prunedOwnershipCount).toBe(1);
    expect(ownership.snapshot()).toEqual([
      { tabId: "tab-a", epicId: "epic-a", windowId: "window-a" },
    ]);
    await store.flush();
  });

  it("preserves restored empty windows while repairing derived ownership", async () => {
    const store = new DesktopStateStore({
      filePath: join(tempDir, "desktop-windows.json"),
      logger,
    });
    store.setWindowSnapshot("empty-window", {
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    store.setOwnershipEntries([
      { tabId: "tab-ghost", epicId: "epic-ghost", windowId: "dead-window" },
    ]);

    const result = store.reconcileRestoredWindows({
      liveWindowIds: ["empty-window"],
    });
    const perWindowState = new PerWindowState(store);
    const ownership = new EpicWindowOwnership(store);

    expect(result.prunedOwnershipCount).toBe(1);
    expect(perWindowState.get("empty-window")).toEqual({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [],
      activeLandingDraftId: null,
    });
    expect(ownership.snapshot()).toEqual([]);
    await store.flush();
  });
});

describe("PerWindowState account switch", () => {
  const TABS_A = [{ id: "tab-a", epicId: "epic-a", name: "Alpha" }];
  const TABS_B = [{ id: "tab-b", epicId: "epic-b", name: "Beta" }];
  const layoutOf = (name: string) => ({
    version: 2,
    items: [name],
    activeItemId: null,
    systemTabs: { history: null, settings: null },
  });
  const draft = (id: string) => ({
    id,
    content: { type: "doc" },
    selection: null,
    lastTouchedAt: 0,
    settings: DRAFT_SETTINGS_PAYLOAD,
    workspace: null,
    closed: null,
  });
  const writeTabs = (
    state: PerWindowState,
    tabs: typeof TABS_A,
    name: string,
  ) =>
    state.update("w", {
      epicTabs: tabs,
      activeTabId: tabs[0]?.id ?? null,
      tabStripLayout: layoutOf(name),
      activeRoute: `/${name}`,
      accountEpoch: state.get("w").accountEpoch ?? 0,
    });

  async function signedInAs(state: PerWindowState, account: string) {
    state.switchAccount(account);
    await writeTabs(state, TABS_A, "alpha");
  }

  it("serves the incoming person none of the outgoing person's tabs and announces the switch", async () => {
    const state = new PerWindowState(null);
    await signedInAs(state, "user-a");
    const before = state.get("w").accountEpoch ?? 0;
    const origins: Array<PerWindowStateChange["origin"]> = [];
    state.on("change", (change) => origins.push(change.origin));

    state.switchAccount("user-b");

    const served = state.get("w");
    expect(served.epicTabs).toEqual([]);
    expect(served.activeTabId).toBeNull();
    expect(served.tabStripLayout ?? null).toBeNull();
    expect(served.activeRoute ?? null).toBeNull();
    expect(JSON.stringify(served)).not.toContain("Alpha");
    expect(served.accountEpoch).toBeGreaterThan(before);
    expect(origins).toContain("account-switch");
  });

  it("returns each person their own tabs when they sign back in", async () => {
    const state = new PerWindowState(null);
    await signedInAs(state, "user-a");
    state.switchAccount("user-b");
    await writeTabs(state, TABS_B, "beta");

    state.switchAccount("user-a");
    expect(state.get("w")).toMatchObject({
      epicTabs: TABS_A,
      activeRoute: "/alpha",
      tabStripLayout: layoutOf("alpha"),
    });
    state.switchAccount("user-b");
    expect(state.get("w")).toMatchObject({
      epicTabs: TABS_B,
      activeRoute: "/beta",
    });
  });

  it("drops the tabs of an update quoting an older epoch and keeps its draft under the earlier person", async () => {
    const state = new PerWindowState(null);
    await signedInAs(state, "user-a");
    const quoted = state.get("w").accountEpoch;
    state.switchAccount("user-b");

    await state.update("w", {
      epicTabs: TABS_A,
      activeTabId: "tab-a",
      landingDrafts: [draft("late")],
      accountEpoch: quoted,
    });

    const served = state.get("w");
    expect(served.epicTabs).toEqual([]);
    expect(served.landingDrafts).toMatchObject([
      { id: "late", ownerAccountHash: credentialAccountHash("user-a") },
    ]);
  });

  it("stamps a draft with its person and still serves it after another signs in", async () => {
    const state = new PerWindowState(null);
    state.switchAccount("user-a");
    await state.update("w", {
      landingDrafts: [draft("d")],
      accountEpoch: state.get("w").accountEpoch ?? 0,
    });
    // The key a renderer derives for the same person, so it shows them theirs.
    expect(state.get("w").landingDrafts[0]?.ownerAccountHash).toBe(
      accountOwnerKey("user-a"),
    );

    state.switchAccount("user-b");

    expect(state.get("w").landingDrafts).toMatchObject([
      { id: "d", ownerAccountHash: credentialAccountHash("user-a") },
    ]);
  });

  it("keeps the tabs of a file from before owners for the first person and stamps its drafts", async () => {
    const state = new PerWindowState(null);
    await state.update("w", { epicTabs: TABS_A, landingDrafts: [draft("d")] });
    expect(state.get("w").landingDrafts[0]?.ownerAccountHash).toBeUndefined();

    state.switchAccount("user-a");

    expect(state.get("w").epicTabs).toEqual(TABS_A);
    expect(state.get("w").landingDrafts[0]?.ownerAccountHash).toBe(
      credentialAccountHash("user-a"),
    );
  });

  it("serves no tabs while signed out and gives them back to the person who signs in again", async () => {
    const state = new PerWindowState(null);
    await signedInAs(state, "user-a");

    state.switchAccount(null);
    expect(state.get("w").epicTabs).toEqual([]);
    state.switchAccount("user-a");

    expect(state.get("w").epicTabs).toEqual(TABS_A);
  });

  it("serves no tabs and takes none until the session names someone, then gives the file's tabs to their person", async () => {
    const state = new PerWindowState(null);
    await signedInAs(state, "user-a");
    state.holdTabsUntilAccount();
    const changes: PerWindowStateChange[] = [];
    state.on("change", (change) => changes.push(change));

    expect(state.get("w").epicTabs).toEqual([]);
    expect(JSON.stringify(state.get("w"))).not.toContain("Alpha");
    await writeTabs(state, TABS_B, "beta");
    const held = state.get("w").accountEpoch ?? 0;

    state.switchAccount("user-a");

    expect(state.get("w")).toMatchObject({
      epicTabs: TABS_A,
      activeRoute: "/alpha",
    });
    expect(state.get("w").accountEpoch).toBeGreaterThan(held);
    expect(changes.map((change) => change.origin)).toContain("account-switch");
  });

  it("gives a held window none of the file's tabs when someone else's session is restored", async () => {
    const state = new PerWindowState(null);
    await signedInAs(state, "user-a");
    state.holdTabsUntilAccount();

    state.switchAccount("user-b");

    expect(state.get("w").epicTabs).toEqual([]);
    state.switchAccount("user-a");
    expect(state.get("w").epicTabs).toEqual(TABS_A);
  });

  it("leaves no parked tabs after a clear of local state", async () => {
    const state = new PerWindowState(null);
    await signedInAs(state, "user-a");
    state.switchAccount("user-b");

    await state.clearLandingDrafts(1);
    state.switchAccount("user-a");

    expect(state.get("w").epicTabs).toEqual([]);
  });

  it("keeps parked tabs across a reload of the file", async () => {
    const filePath = join(tempDir, "parked.json");
    const store = new DesktopStateStore({ filePath, logger });
    await store.load();
    const state = new PerWindowState(store);
    await signedInAs(state, "user-a");
    state.switchAccount("user-b");
    await store.flush();

    const reloaded = new DesktopStateStore({ filePath, logger });
    await reloaded.load();
    const next = new PerWindowState(reloaded);
    next.switchAccount("user-a");

    expect(next.get("w")).toMatchObject({
      epicTabs: TABS_A,
      activeRoute: "/alpha",
    });
  });
});
