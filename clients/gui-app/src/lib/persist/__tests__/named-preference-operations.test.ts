/**
 * Two windows on one main process edit the same record from the same base,
 * each before hearing the other. Main applies each window's named operation
 * to the live record, so both edits land and every cap holds at apply.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopStateRecordValue } from "../../../../../desktop/src/ipc-contracts/desktop-state-types";
import {
  DesktopStateTestMain,
  type DesktopStateTestBridge,
} from "./desktop-state-test-bridge";

const viewer = vi.hoisted(() => ({ id: "viewer" }));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  readCloudChatViewerId: () => viewer.id,
}));

const MOVE_KEY = "traycer-gui-app:task-moves-told";
const MIRROR_KEY = "traycer-gui-app:composer-mirror-line-seen";
const BOT_CONFIRMS_KEY = "traycer-gui-app:bot-rules-list-hidden";
const FOLDERS_KEY = "traycer-gui-app:workspace-folders";
const NUDGE_KEY = "traycer-gui-app:share-on-x-nudge";
const ANNOUNCEMENTS_KEY = "traycer-gui-app:feature-announcements";
const THEME_KEY = "traycer-gui-app:theme-library";
const FILE_TREE_KEY = "traycer-gui-app:file-tree";
const PALETTE_KEY = "traycer-gui-app:command-palette";
const SETTINGS_KEY = "traycer-gui-app:settings";
const HOST_ID = "host-1";
const DAY_MS = 24 * 60 * 60 * 1_000;

const mains: DesktopStateTestMain[] = [];
/** Every write a window sent to main, so a test awaits main's answer. */
const sentWrites: Array<Promise<unknown>> = [];

function trackWrites(bridge: DesktopStateTestBridge): DesktopStateTestBridge {
  const track = <Args extends unknown[], Result>(
    send: (...args: Args) => Promise<Result>,
  ): ((...args: Args) => Promise<Result>) => {
    return (...args) => {
      const sent = send(...args);
      sentWrites.push(sent.catch(() => undefined));
      return sent;
    };
  };
  bridge.setItem = track(bridge.setItem.bind(bridge));
  bridge.markSeen = track(bridge.markSeen.bind(bridge));
  bridge.setPins = track(bridge.setPins.bind(bridge));
  bridge.removeItem = track(bridge.removeItem.bind(bridge));
  bridge.setClearTime = track(bridge.setClearTime.bind(bridge));
  return bridge;
}

async function createMain(): Promise<DesktopStateTestMain> {
  const main = await DesktopStateTestMain.create();
  mains.push(main);
  return main;
}

/** A window: its own module graph, opened on its own bridge to `main`. */
async function openWindow(
  main: DesktopStateTestMain,
  windowId: string,
): Promise<void> {
  vi.resetModules();
  const storage = await import("@/lib/persist/preference-storage");
  await storage.openDesktopPreferences(
    trackWrites(
      windowId === "window-1" ? main.bridge : main.openWindow(windowId),
    ),
  );
}

async function seed(
  main: DesktopStateTestMain,
  key: string,
  value: DesktopStateRecordValue,
): Promise<void> {
  await main.service.open({
    requestId: "seed-open",
    importReport: { kind: "complete", values: {} },
  });
  await main.service.setItem({
    requestId: `seed-${key}`,
    id: { key, accountId: null },
    value,
  });
  await main.flush();
}

/**
 * A second window whose first open is refused once: it serves defaults and
 * holds its writes until the open it asks again after 250ms answers.
 */
async function openRefusedWindow(
  main: DesktopStateTestMain,
): Promise<DesktopStateTestBridge> {
  vi.resetModules();
  const storage = await import("@/lib/persist/preference-storage");
  const bridge = trackWrites(main.openWindow("window-2"));
  vi.spyOn(bridge, "open").mockRejectedValueOnce(
    new Error("main did not answer the open"),
  );
  await storage.openDesktopPreferences(bridge);
  return bridge;
}

/** What a fresh main process reads from disk for `key`. */
async function reopenedState(
  main: DesktopStateTestMain,
  key: string,
): Promise<Record<string, unknown>> {
  await main.flush();
  const fresh = await main.reopen();
  const snapshot = await fresh.open({
    requestId: "reopen",
    importReport: { kind: "complete", values: {} },
  });
  const value = snapshot.records[key]?.value ?? null;
  if (value === null) throw new Error(`no record for ${key}`);
  const state = key === THEME_KEY ? value : value.state;
  if (typeof state !== "object" || state === null || Array.isArray(state)) {
    throw new Error(`record for ${key} has no state`);
  }
  return { ...state };
}

/** Resolves once main has answered every write sent so far, and any they cause. */
async function settle(): Promise<void> {
  for (let answered = -1; answered !== sentWrites.length;) {
    answered = sentWrites.length;
    await Promise.all(sentWrites);
    for (let step = 0; step < 30; step += 1) await Promise.resolve();
  }
}

function lightTheme(id: string) {
  return {
    version: 1 as const,
    id,
    name: id,
    appearance: "light" as const,
    base: "neutral" as const,
    colors: { primary: "#123456ff" },
    syntax: null,
  };
}

afterEach(() => {
  sentWrites.length = 0;
});

describe("named preference operations across windows", () => {
  beforeEach(() => {
    viewer.id = "viewer";
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const main of mains.splice(0)) await main.close();
  });

  it("two windows each marking a mirror task at the cap keep the cap and both marks", async () => {
    const main = await createMain();
    const seen: Record<string, number> = {};
    for (let index = 0; index < 500; index += 1)
      seen[`old\u0000${index}`] = index;
    await seed(main, MIRROR_KEY, { version: 1, state: { seen } });

    await openWindow(main, "window-1");
    const first =
      await import("@/stores/epics/composer-mirror-line-seen-store");
    await openWindow(main, "window-2");
    const second =
      await import("@/stores/epics/composer-mirror-line-seen-store");
    vi.spyOn(Date, "now").mockReturnValueOnce(10_000).mockReturnValue(10_001);

    first.useComposerMirrorLineSeenStore.getState().markSeen("viewer", "a");
    second.useComposerMirrorLineSeenStore.getState().markSeen("viewer", "b");
    await settle();

    const state = await reopenedState(main, MIRROR_KEY);
    const marks = Object.keys(state.seen ?? {});
    expect(marks).toHaveLength(500);
    expect(marks).toContain("viewer\u0000a");
    expect(marks).toContain("viewer\u0000b");
  });

  it("announces one moved task after the desktop applies its seen mark", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/task-move/task-move-told-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/task-move/task-move-told-store");
    const told = vi.fn();
    vi.spyOn(Date, "now").mockReturnValue(10_000);

    first.tellMoveOnce("viewer", "task", "move", told);
    second.tellMoveOnce("viewer", "task", "move", told);
    expect(sentWrites).toHaveLength(2);
    await Promise.all(sentWrites);

    expect(told).toHaveBeenCalledTimes(1);
    expect(await reopenedState(main, MOVE_KEY)).toMatchObject({
      seen: { "viewer\u0000task\nmove": 10_000 },
    });
  });

  it.each([
    "applied",
    "unchanged",
    "refused",
    "cleared",
    "new viewer",
  ] as const)(
    "waits for the held move mark's own decision (%s)",
    async (decision) => {
      const main = await createMain();
      const record = { value: null, revision: 0 };
      const mark = vi
        .spyOn(main.bridge, "markSeen")
        .mockImplementation(({ requestId }) =>
          Promise.resolve({
            requestId,
            record,
            outcome: "held" as const,
          }),
        );
      await openWindow(main, "window-1");
      const { tellMoveOnce } =
        await import("@/stores/task-move/task-move-told-store");
      const told = vi.fn();
      tellMoveOnce("viewer", "task", "move", told);
      await Promise.all(sentWrites);
      expect(mark).toHaveBeenCalledOnce();
      const { id, requestId } = mark.mock.calls[0][0];
      main.bridge.receive({
        kind: "record",
        id,
        requestId: "other",
        record,
        applied: { outcome: "applied" },
      });
      expect(told).not.toHaveBeenCalled();
      if (decision === "new viewer") viewer.id = "second";
      if (decision === "cleared")
        main.bridge.receive({
          kind: "cleared",
          requestId: "clear",
          revision: 1,
        });
      main.bridge.receive({
        kind: "record",
        id,
        requestId,
        record,
        applied:
          decision === "refused"
            ? { outcome: "refused", refusal: "stale" }
            : { outcome: decision === "unchanged" ? "unchanged" : "applied" },
      });
      expect(told).toHaveBeenCalledTimes(decision === "applied" ? 1 : 0);
    },
  );

  it.each(["failed", "old bridge"] as const)(
    "handles a move mark with no outcome (%s)",
    async (mode) => {
      const main = await createMain();
      const mark = vi
        .spyOn(main.bridge, "markSeen")
        .mockImplementation(({ requestId }) =>
          mode === "failed"
            ? Promise.reject(new Error("write failed"))
            : Promise.resolve({
                requestId,
                record: { value: null, revision: 0 },
              }),
        );
      await openWindow(main, "window-1");
      const { tellMoveOnce } =
        await import("@/stores/task-move/task-move-told-store");
      const told = vi.fn();
      tellMoveOnce("viewer", "task", "move", told);
      await Promise.all(sentWrites);
      expect(mark).toHaveBeenCalledOnce();
      expect(told).toHaveBeenCalledTimes(mode === "failed" ? 0 : 1);
    },
  );

  it("a window takes back a skipped bot question another window chose, and keeps the other one", async () => {
    const main = await createMain();
    // What a build before the two choices left behind.
    await seed(main, BOT_CONFIRMS_KEY, {
      version: 1,
      state: { seen: { "viewer\u0000archive-and-delete": 1 } },
    });
    await openWindow(main, "window-1");
    const first = await import("@/stores/task-bots/bot-rules-list-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/task-bots/bot-rules-list-store");

    first.setBotConfirmSkipped("viewer", "archive", true);
    first.setBotConfirmSkipped("viewer", "delete", true);
    first.setBotConfirmSkipped("viewer", "inner-worktrees", true);
    await settle();
    expect(second.botConfirmSkipped("viewer", "archive")).toBe(true);
    second.setBotConfirmSkipped("viewer", "archive", false);
    await settle();

    expect(first.botConfirmSkipped("viewer", "archive")).toBe(false);
    expect(first.botConfirmSkipped("viewer", "delete")).toBe(true);
    expect(first.botConfirmSkipped("viewer", "inner-worktrees")).toBe(true);
    const state = await reopenedState(main, BOT_CONFIRMS_KEY);
    expect(state.skipped).toEqual({
      "viewer:delete": true,
      "viewer:inner-worktrees": true,
    });
  });

  it("two windows each adding a folder to the same bucket keep both folders and their metadata", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/workspace/workspace-folders-store");
    first.useWorkspaceFoldersStore
      .getState()
      .addResolvedFolders(HOST_ID, [
        { path: "/base", name: "base", repoIdentifier: null, hostId: HOST_ID },
      ]);
    await settle();
    await main.flush();
    await openWindow(main, "window-2");
    const second = await import("@/stores/workspace/workspace-folders-store");

    first.useWorkspaceFoldersStore
      .getState()
      .addResolvedFolders(HOST_ID, [
        { path: "/a", name: "a", repoIdentifier: null, hostId: HOST_ID },
      ]);
    second.useWorkspaceFoldersStore
      .getState()
      .addResolvedFolders(HOST_ID, [
        { path: "/b", name: "b", repoIdentifier: null, hostId: HOST_ID },
      ]);
    await settle();

    const state = await reopenedState(main, FOLDERS_KEY);
    expect(state.byHost).toEqual({
      [HOST_ID]: {
        folders: ["/base", "/a", "/b"],
        folderInfoByPath: {
          "/base": {
            path: "/base",
            name: "base",
            repoIdentifier: null,
            hostId: HOST_ID,
          },
          "/a": {
            path: "/a",
            name: "a",
            repoIdentifier: null,
            hostId: HOST_ID,
          },
          "/b": {
            path: "/b",
            name: "b",
            repoIdentifier: null,
            hostId: HOST_ID,
          },
        },
        primaryPath: "/base",
      },
    });
  });

  it("two windows closing the same nudge count both showings", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/settings/share-on-x-nudge-store");
    first.useShareOnXNudgeStore.getState().noteSeen(0);
    await settle();
    await main.flush();
    await openWindow(main, "window-2");
    const second = await import("@/stores/settings/share-on-x-nudge-store");

    first.useShareOnXNudgeStore.getState().recordClose(5 * DAY_MS);
    second.useShareOnXNudgeStore.getState().recordClose(5 * DAY_MS);
    await settle();

    const state = await reopenedState(main, NUDGE_KEY);
    expect(state.countedShowings).toBe(2);
    expect(state.nextEligibleAt).toBe(19 * DAY_MS);
  });

  it("two windows claiming the same announcement before either hears the other show it once", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/settings/feature-announcements-store");
    await openWindow(main, "window-2");
    const second =
      await import("@/stores/settings/feature-announcements-store");

    const claims = await Promise.all([
      first.useFeatureAnnouncementsStore.getState().claim("login-import"),
      second.useFeatureAnnouncementsStore.getState().claim("login-import"),
    ]);
    await settle();

    expect(claims.filter(Boolean)).toHaveLength(1);
    const state = await reopenedState(main, ANNOUNCEMENTS_KEY);
    expect(Object.keys(state.consumed ?? {})).toEqual(["login-import"]);
  });

  it("a dark selection and a light theme added from the same base both save", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/settings/theme-library-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/settings/theme-library-store");
    const { THEME_PRESETS } = await import("@/lib/theme-presets");
    const preset = THEME_PRESETS[0].id;

    const saved = await Promise.all([
      first.useThemeLibraryStore.getState().selectTheme("dark", preset),
      second.useThemeLibraryStore
        .getState()
        .saveTheme(lightTheme("light-from-b")),
    ]);

    expect(saved).toEqual([true, true]);
    const library = await reopenedState(main, THEME_KEY);
    expect(library.selected).toEqual({ light: "light-from-b", dark: preset });
    expect(library.themes).toEqual([lightTheme("light-from-b")]);
  });

  it("a claim whose answer was lost is asked again and still wins", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/settings/feature-announcements-store");
    const bridge = main.bridge;
    const answered = bridge.saveConfirmed;
    vi.spyOn(bridge, "saveConfirmed").mockImplementationOnce(
      async (request) => {
        await answered(request);
        // Main applied the claim; the answer never reached the window.
        throw new Error("the answer was lost");
      },
    );

    expect(
      await first.useFeatureAnnouncementsStore.getState().claim("login-import"),
    ).toBe(true);
    expect(bridge.confirmedSaves).toMatchObject([
      { saved: true },
      { saved: true },
    ]);
    await openWindow(main, "window-2");
    const second =
      await import("@/stores/settings/feature-announcements-store");
    expect(
      await second.useFeatureAnnouncementsStore
        .getState()
        .claim("login-import"),
    ).toBe(false);
  });

  it("a theme save main holds is asked again with no notice and saves", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const themes = await import("@/stores/settings/theme-library-store");
    const bridge = main.bridge;
    const answered = bridge.saveConfirmed;
    let sends = 0;
    vi.spyOn(bridge, "saveConfirmed").mockImplementation((request) => {
      sends += 1;
      if (sends > 1) return answered(request);
      // The record could not take the write yet; nothing was applied.
      return Promise.resolve({
        requestId: request.requestId,
        saved: false,
        held: true,
        record: { value: null, revision: 0 },
      });
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const saved = themes.useThemeLibraryStore
      .getState()
      .saveTheme(lightTheme("held-then-saved"));
    await vi.waitFor(() => {
      expect(sends).toBe(1);
    });
    await vi.advanceTimersByTimeAsync(250);

    expect(await saved).toBe(true);
    vi.useRealTimers();
    const library = await reopenedState(main, THEME_KEY);
    expect(library.themes).toEqual([lightTheme("held-then-saved")]);
  });

  it("a directory one window prunes stays pruned while another window expands a sibling", async () => {
    const main = await createMain();
    const scope = ["epic-1", HOST_ID, "/repo"].join("\u0000");
    await seed(main, FILE_TREE_KEY, {
      version: 1,
      state: {
        selectedWorkspaceByEpicAndHost: {},
        expandedPathsByScope: { [scope]: ["d/", "d/x/"] },
      },
    });
    await openWindow(main, "window-1");
    const first = await import("@/stores/file-tree/file-tree-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/file-tree/file-tree-store");
    expect(
      second.useFileTreeStore.getState().expandedPathsByScope[scope],
    ).toEqual(["d/", "d/x/"]);

    first.useFileTreeStore
      .getState()
      .pruneExpandedPaths("epic-1", HOST_ID, "/repo", ["d/"]);
    second.useFileTreeStore
      .getState()
      .setExpandedPaths("epic-1", HOST_ID, "/repo", ["d/", "d/x/", "e/"]);
    await settle();

    const state = await reopenedState(main, FILE_TREE_KEY);
    expect(state.expandedPathsByScope).toEqual({ [scope]: ["e/"] });
  });

  it("of two windows pinning into the last slot, one is refused and shows the other's pins", async () => {
    const main = await createMain();
    await seed(main, PALETTE_KEY, {
      version: 1,
      state: { recentIds: [], pinnedIds: ["p1", "p2", "p3", "p4"] },
    });
    await openWindow(main, "window-1");
    const first =
      await import("@/stores/command-palette/command-palette-store");
    await openWindow(main, "window-2");
    const storage = await import("@/lib/persist/preference-storage");
    const second =
      await import("@/stores/command-palette/command-palette-store");
    const refusals: string[] = [];
    storage.preferenceStorage.subscribeRefusals(PALETTE_KEY, (_op, reason) => {
      refusals.push(reason);
    });

    expect(first.useCommandPaletteStore.getState().togglePin("p5")).toBe(true);
    expect(second.useCommandPaletteStore.getState().togglePin("p6")).toBe(true);

    await vi.waitFor(() => {
      expect(refusals).toEqual(["list-full"]);
      expect(second.useCommandPaletteStore.getState().pinnedIds).toEqual([
        "p1",
        "p2",
        "p3",
        "p4",
        "p5",
      ]);
    });
    const state = await reopenedState(main, PALETTE_KEY);
    expect(state.pinnedIds).toEqual(["p1", "p2", "p3", "p4", "p5"]);
  });
});

describe("a window whose first open is refused", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const main of mains.splice(0)) await main.close();
  });

  it("serves defaults, answers no save until it opens, then lands its edits for every window", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const settingsA = await import("@/stores/settings/settings-store");
    // A copy an older build left, which this window must never serve.
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ version: 1, state: { theme: "dark" } }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await openRefusedWindow(main);
    const settingsB = await import("@/stores/settings/settings-store");
    const themesB = await import("@/stores/settings/theme-library-store");
    expect(settingsB.useSettingsStore.getState().theme).toBe("system");

    settingsB.useSettingsStore.getState().setPointerCursors(false);
    let answered = false;
    const saving = themesB.useThemeLibraryStore
      .getState()
      .saveTheme(lightTheme("from-b"))
      .then((saved) => {
        answered = true;
        return saved;
      });
    await vi.advanceTimersByTimeAsync(200);
    expect(answered).toBe(false);
    await vi.advanceTimersByTimeAsync(50);

    expect(await saving).toBe(true);
    await vi.waitFor(() => {
      expect(settingsA.useSettingsStore.getState().pointerCursors).toBe(false);
    });
    vi.useRealTimers();
    expect((await reopenedState(main, SETTINGS_KEY)).pointerCursors).toBe(
      false,
    );
    expect((await reopenedState(main, THEME_KEY)).themes).toEqual([
      lightTheme("from-b"),
    ]);
  });

  it("keeps an edit made after a clear it heard while the open was out", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await openRefusedWindow(main);
    const settingsB = await import("@/stores/settings/settings-store");
    await main.bridge.clear({ requestId: "clear-before-edit" });

    settingsB.useSettingsStore.getState().setPointerCursors(false);
    await vi.advanceTimersByTimeAsync(250);
    await main.flush();

    vi.useRealTimers();
    expect((await reopenedState(main, SETTINGS_KEY)).pointerCursors).toBe(
      false,
    );
  });

  it("drops an edit made before a clear whose notice arrives after the open", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const bridge = await openRefusedWindow(main);
    bridge.holdCleared = true;
    const settingsB = await import("@/stores/settings/settings-store");
    // The window has read main's clear revision before it edits.
    await vi.advanceTimersByTimeAsync(0);

    settingsB.useSettingsStore.getState().setPointerCursors(false);
    await main.bridge.clear({ requestId: "clear-after-edit" });
    await vi.advanceTimersByTimeAsync(250);
    bridge.releaseCleared();
    await main.flush();

    expect(settingsB.useSettingsStore.getState().pointerCursors).toBe(true);
    vi.useRealTimers();
    const fresh = await main.reopen();
    const snapshot = await fresh.open({
      requestId: "reopen",
      importReport: { kind: "complete", values: {} },
    });
    expect(snapshot.records[SETTINGS_KEY]?.value ?? null).toBeNull();
  });

  it("shows the saved theme library and seen marks once the open answers", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const themesA = await import("@/stores/settings/theme-library-store");
    const seenA =
      await import("@/stores/hosts/team-host-disclosure-seen-store");
    expect(
      await themesA.useThemeLibraryStore
        .getState()
        .saveTheme(lightTheme("saved")),
    ).toBe(true);
    seenA.useTeamHostDisclosureSeenStore.getState().markSeen("user-1", HOST_ID);
    await main.flush();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await openRefusedWindow(main);
    const themesB = await import("@/stores/settings/theme-library-store");
    const seenB =
      await import("@/stores/hosts/team-host-disclosure-seen-store");
    expect(themesB.useThemeLibraryStore.getState().themes).toEqual([]);

    await vi.advanceTimersByTimeAsync(250);

    const library = themesB.useThemeLibraryStore.getState();
    expect(library.themes).toEqual([lightTheme("saved")]);
    expect(library.selected.light).toBe("saved");
    expect(
      seenB.teamHostDisclosureSeen(
        seenB.useTeamHostDisclosureSeenStore.getState().seen,
        "user-1",
        HOST_ID,
      ),
    ).toBe(true);
  });

  it("lands edits held for a key the open leaves in Local Storage there", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ version: 1, state: { theme: "dark" } }),
    );
    window.localStorage.setItem(
      MOVE_KEY,
      JSON.stringify({
        version: 1,
        state: { seen: { "viewer\u0000task\nold": 1 } },
      }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.resetModules();
    const storage = await import("@/lib/persist/preference-storage");
    const bridge = trackWrites(main.openWindow("window-2"));
    const open = bridge.open.bind(bridge);
    vi.spyOn(bridge, "open")
      .mockRejectedValueOnce(new Error("main did not answer the open"))
      .mockImplementationOnce(async (request) => ({
        ...(await open(request)),
        localStorageKeys: [SETTINGS_KEY, THEME_KEY, MOVE_KEY],
      }));
    await storage.openDesktopPreferences(bridge);
    const { tellMoveOnce } =
      await import("@/stores/task-move/task-move-told-store");
    const told = vi.fn<(move: string) => void>();
    tellMoveOnce("viewer", "task", "old", () => told("old"));
    tellMoveOnce("viewer", "task", "new", () => told("new"));
    expect(told).not.toHaveBeenCalled();
    const settingsB = await import("@/stores/settings/settings-store");
    const themesB = await import("@/stores/settings/theme-library-store");
    const setItem = vi.spyOn(bridge, "setItem");
    const saveConfirmed = vi.spyOn(bridge, "saveConfirmed");

    settingsB.useSettingsStore.getState().setPointerCursors(false);
    const saving = themesB.useThemeLibraryStore
      .getState()
      .saveTheme(lightTheme("from-b"));
    await vi.advanceTimersByTimeAsync(250);

    expect(await saving).toBe(true);
    expect(told.mock.calls).toEqual([["new"]]);
    expect(setItem).not.toHaveBeenCalled();
    expect(saveConfirmed).not.toHaveBeenCalled();
    expect(settingsB.useSettingsStore.getState()).toMatchObject({
      theme: "dark",
      pointerCursors: false,
    });
    expect(themesB.useThemeLibraryStore.getState().themes).toEqual([
      lightTheme("from-b"),
    ]);
    expect(
      JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "null"),
    ).toMatchObject({ state: { theme: "dark", pointerCursors: false } });
  });
});

// Owner ruling: "All windows show the clear".
describe("a window that hears another window's Clear shows it", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const main of mains.splice(0)) await main.close();
  });

  it("puts a store that follows no other window back on its defaults, and its next write brings nothing back", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    await openWindow(main, "window-2");
    const second = await import("@/stores/file-tree/file-tree-store");
    second.useFileTreeStore
      .getState()
      .setExpandedPaths("epic-1", HOST_ID, "/repo", ["d/"]);
    await settle();
    await main.bridge.clear({ requestId: "clear-in-window-1" });
    await settle();
    expect(second.useFileTreeStore.getState().expandedPathsByScope).toEqual({});

    second.useFileTreeStore
      .getState()
      .setSelectedWorkspace("epic-1", HOST_ID, "/repo");
    await settle();

    expect(await reopenedState(main, FILE_TREE_KEY)).toEqual({
      selectedWorkspaceByEpicAndHost: { "epic-1": { [HOST_ID]: "/repo" } },
    });
  });

  it("empties its pins, and its next pin is the only one", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    await openWindow(main, "window-2");
    const second =
      await import("@/stores/command-palette/command-palette-store");
    expect(second.useCommandPaletteStore.getState().togglePin("p1")).toBe(true);
    expect(second.useCommandPaletteStore.getState().togglePin("p2")).toBe(true);
    await settle();
    await main.bridge.clear({ requestId: "clear-in-window-1" });
    await settle();
    expect(second.useCommandPaletteStore.getState().pinnedIds).toEqual([]);

    expect(second.useCommandPaletteStore.getState().togglePin("p3")).toBe(true);
    await settle();

    const state = await reopenedState(main, PALETTE_KEY);
    expect(second.useCommandPaletteStore.getState().pinnedIds).toEqual(["p3"]);
    expect(state.pinnedIds).toEqual(["p3"]);
  });

  it("empties its seen marks, and its next mark is the only one", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    await openWindow(main, "window-2");
    const second =
      await import("@/stores/epics/composer-mirror-line-seen-store");
    second.useComposerMirrorLineSeenStore
      .getState()
      .markSeen("viewer", "before");
    await settle();
    await main.bridge.clear({ requestId: "clear-in-window-1" });
    await settle();
    expect(second.useComposerMirrorLineSeenStore.getState().seen).toEqual({});

    second.useComposerMirrorLineSeenStore
      .getState()
      .markSeen("viewer", "after");
    await settle();

    const state = await reopenedState(main, MIRROR_KEY);
    expect(Object.keys(state.seen ?? {})).toEqual(["viewer\u0000after"]);
  });
});
