/**
 * Two windows on one main process edit the same record from the same base,
 * each before hearing the other. Main applies each window's named operation
 * to the live record, so both edits land and every cap holds at apply.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopStateRecordValue } from "../../../../../desktop/src/ipc-contracts/desktop-state-types";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";

const MIRROR_KEY = "traycer-gui-app:composer-mirror-line-seen";
const FOLDERS_KEY = "traycer-gui-app:workspace-folders";
const NUDGE_KEY = "traycer-gui-app:share-on-x-nudge";
const ANNOUNCEMENTS_KEY = "traycer-gui-app:feature-announcements";
const THEME_KEY = "traycer-gui-app:theme-library";
const HOST_ID = "host-1";
const DAY_MS = 24 * 60 * 60 * 1_000;

const mains: DesktopStateTestMain[] = [];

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
    windowId === "window-1" ? main.bridge : main.openWindow(windowId),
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

async function settle(): Promise<void> {
  for (let step = 0; step < 30; step += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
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

describe("named preference operations across windows", () => {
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
});
