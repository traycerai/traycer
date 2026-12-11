/** Two-window coverage for member operations, claims and confirmed theme saves. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopStateRecordValue } from "../../../../../desktop/src/ipc-contracts/desktop-state-types";
import {
  DesktopStateTestMain,
  type DesktopStateTestBridge,
} from "./desktop-state-test-bridge";

const MIRROR_KEY = "traycer-gui-app:composer-mirror-line-seen";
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
  retryOpened: (() => void) | undefined,
): Promise<DesktopStateTestBridge> {
  vi.resetModules();
  const storage = await import("@/lib/persist/preference-storage");
  const bridge = trackWrites(main.openWindow("window-2"));
  const open = bridge.open.bind(bridge);
  vi.spyOn(bridge, "open")
    .mockRejectedValueOnce(new Error("main did not answer the open"))
    .mockImplementationOnce(async (request) => {
      const snapshot = await open(request);
      retryOpened?.();
      return snapshot;
    });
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

describe("preference writes across windows", () => {
  beforeEach(() => {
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

  it("refuses a theme save from a stale library revision", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/settings/theme-library-store");
    await openWindow(main, "window-2");
    const second = await import("@/stores/settings/theme-library-store");

    expect(
      await Promise.all([
        first.useThemeLibraryStore
          .getState()
          .saveTheme(lightTheme("saved-first")),
        second.useThemeLibraryStore
          .getState()
          .saveTheme(lightTheme("stale-second")),
      ]),
    ).toEqual([true, false]);

    const library = await reopenedState(main, THEME_KEY);
    expect(library.themes).toEqual([lightTheme("saved-first")]);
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

  it("a failed theme save returns without sending another save", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const themes = await import("@/stores/settings/theme-library-store");
    const bridge = main.bridge;
    const save = vi
      .spyOn(bridge, "saveConfirmed")
      .mockRejectedValueOnce(new Error("the theme file could not be written"));

    expect(
      await themes.useThemeLibraryStore
        .getState()
        .saveTheme(lightTheme("failed")),
    ).toBe(false);
    expect(save).toHaveBeenCalledOnce();
    expect(themes.useThemeLibraryStore.getState().themes).toEqual([]);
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

  it("holds settings writes until open while a failed theme save keeps its draft", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const settingsA = await import("@/stores/settings/settings-store");
    // A copy an older build left, which this window must never serve.
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ version: 1, state: { theme: "dark" } }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const retryOpened = Promise.withResolvers<void>();
    const bridge = await openRefusedWindow(main, () => retryOpened.resolve());
    const settingsWrite = Promise.withResolvers<void>();
    const sendSetItem = bridge.setItem.bind(bridge);
    vi.spyOn(bridge, "setItem").mockImplementation(async (request) => {
      const result = await sendSetItem(request);
      if (request.id.key === SETTINGS_KEY) settingsWrite.resolve();
      return result;
    });
    const settingsB = await import("@/stores/settings/settings-store");
    const themesB = await import("@/stores/settings/theme-library-store");
    const theme = lightTheme("from-b");
    themesB.useThemeLibraryStore.getState().setDraft(theme);
    const saveConfirmed = vi.spyOn(bridge, "saveConfirmed");
    expect(settingsB.useSettingsStore.getState().theme).toBe("system");

    settingsB.useSettingsStore.getState().setPointerCursors(false);
    expect(await themesB.useThemeLibraryStore.getState().saveTheme(theme)).toBe(
      false,
    );
    expect(themesB.useThemeLibraryStore.getState().draft).toEqual(theme);
    expect(saveConfirmed).not.toHaveBeenCalled();
    await vi.runOnlyPendingTimersAsync();
    await Promise.all([retryOpened.promise, settingsWrite.promise]);
    await main.flush();
    expect(settingsA.useSettingsStore.getState().pointerCursors).toBe(false);
    expect(themesB.useThemeLibraryStore.getState().draft).toEqual(theme);
    expect(themesB.useThemeLibraryStore.getState().themes).toEqual([]);
    expect(saveConfirmed).not.toHaveBeenCalled();
    vi.useRealTimers();
    expect((await reopenedState(main, SETTINGS_KEY)).pointerCursors).toBe(
      false,
    );
  });

  it("keeps an edit made after a clear it heard while the open was out", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await openRefusedWindow(main, undefined);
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
    const bridge = await openRefusedWindow(main, undefined);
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
    await openRefusedWindow(main, undefined);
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

  it("keeps a theme draft while a held settings edit lands in Local Storage", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ version: 1, state: { theme: "dark" } }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.resetModules();
    const storage = await import("@/lib/persist/preference-storage");
    const bridge = trackWrites(main.openWindow("window-2"));
    const open = bridge.open.bind(bridge);
    const retryOpened = Promise.withResolvers<void>();
    vi.spyOn(bridge, "open")
      .mockRejectedValueOnce(new Error("main did not answer the open"))
      .mockImplementationOnce(async (request) => {
        const snapshot = await open(request);
        retryOpened.resolve();
        return { ...snapshot, localStorageKeys: [SETTINGS_KEY, THEME_KEY] };
      });
    await storage.openDesktopPreferences(bridge);
    const settingsB = await import("@/stores/settings/settings-store");
    const themesB = await import("@/stores/settings/theme-library-store");
    const setItem = vi.spyOn(bridge, "setItem");
    const saveConfirmed = vi.spyOn(bridge, "saveConfirmed");
    const settingsLocalWrite = Promise.withResolvers<void>();
    const localSetItem = window.localStorage.setItem.bind(window.localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      localSetItem(key, value);
      if (key === SETTINGS_KEY && value.includes('"pointerCursors":false')) {
        settingsLocalWrite.resolve();
      }
    });
    const theme = lightTheme("from-b");
    themesB.useThemeLibraryStore.getState().setDraft(theme);

    settingsB.useSettingsStore.getState().setPointerCursors(false);
    expect(await themesB.useThemeLibraryStore.getState().saveTheme(theme)).toBe(
      false,
    );
    expect(themesB.useThemeLibraryStore.getState().draft).toEqual(theme);
    await vi.runOnlyPendingTimersAsync();
    await retryOpened.promise;
    await settingsLocalWrite.promise;

    expect(setItem).not.toHaveBeenCalled();
    expect(saveConfirmed).not.toHaveBeenCalled();
    expect(settingsB.useSettingsStore.getState()).toMatchObject({
      theme: "dark",
      pointerCursors: false,
    });
    expect(themesB.useThemeLibraryStore.getState().themes).toEqual([]);
    expect(themesB.useThemeLibraryStore.getState().draft).toEqual(theme);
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
