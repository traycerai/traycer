/**
 * A write the renderer sends later than it was made (a confirmed save's
 * retry, a write held until the open attaches) carries the clear it was made
 * under, so main refuses it once a Clear has ended that lifetime, whatever
 * the window has heard by the time it is sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { isIndexFile } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/desktop-state-test-support";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";

const THEME_KEY = "traycer-gui-app:theme-library";
const SEEN_KEY = "traycer-gui-app:team-host-disclosure-seen";
const HOST_ID = "host-1";

const mains: DesktopStateTestMain[] = [];

async function createMain(): Promise<DesktopStateTestMain> {
  const main = await DesktopStateTestMain.create();
  mains.push(main);
  return main;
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

/** The record a fresh main process reads from disk for `key`. */
async function reopenedRecord(
  main: DesktopStateTestMain,
  key: string,
): Promise<unknown> {
  await main.flush();
  const fresh = await main.reopen();
  const snapshot = await fresh.open({
    requestId: "reopen",
    importReport: { kind: "complete", values: {} },
  });
  return snapshot.records[key]?.value ?? null;
}

/**
 * Window 1 clears; window 2 saves a theme whose first confirmed save fails,
 * so it is asked again on a timer.
 */
async function windowWithRetriedThemeSave(main: DesktopStateTestMain) {
  vi.resetModules();
  const storage = await import("@/lib/persist/preference-storage");
  await storage.openDesktopPreferences(main.bridge);
  vi.resetModules();
  const saverStorage = await import("@/lib/persist/preference-storage");
  const bridge = main.openWindow("window-2");
  await saverStorage.openDesktopPreferences(bridge);
  const themes = await import("@/stores/settings/theme-library-store");
  vi.spyOn(bridge, "saveConfirmed").mockRejectedValueOnce(
    new Error("the theme file could not be written"),
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const saving = themes.useThemeLibraryStore
    .getState()
    .saveTheme(lightTheme("before-clear"));
  // The first save has failed and its retry is on the timer.
  await vi.advanceTimersByTimeAsync(0);
  expect(bridge.saveConfirmed).toHaveBeenCalledTimes(1);
  return { bridge, saving };
}

describe("a write sent later than it was made", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const main of mains.splice(0)) await main.close();
  });

  it("a confirmed save retried after a Clear the window heard does not bring the theme back", async () => {
    const main = await createMain();
    const { saving } = await windowWithRetriedThemeSave(main);

    await main.bridge.clear({ requestId: "clear-while-retry-waits" });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await saving).toBe(false);
    vi.useRealTimers();
    expect(await reopenedRecord(main, THEME_KEY)).toBeNull();
  });

  it("a confirmed save retried after a Clear whose notice has not arrived does not bring the theme back", async () => {
    const main = await createMain();
    const { bridge, saving } = await windowWithRetriedThemeSave(main);
    bridge.holdCleared = true;

    await main.bridge.clear({ requestId: "clear-notice-late" });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await saving).toBe(false);
    vi.useRealTimers();
    expect(await reopenedRecord(main, THEME_KEY)).toBeNull();
    bridge.releaseCleared();
  });

  it("a held reply cannot restore an edit main dropped during Clear", async () => {
    const key = "traycer-gui-app:settings";
    let ledgerReadable = false;
    const main = await DesktopStateTestMain.createWithSessionAndFs(
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        readFile: (path) =>
          !ledgerReadable && isIndexFile(path)
            ? Promise.reject(
                Object.assign(new Error("ledger unreadable"), { code: "EIO" }),
              )
            : nodeDesktopStateFs.readFile(path),
      },
    );
    mains.push(main);
    vi.resetModules();
    const { preferenceStorage, openDesktopPreferences } =
      await import("@/lib/persist/preference-storage");
    const bridge = main.bridge;
    await openDesktopPreferences(bridge);

    bridge.holdReplies = true;
    const asked = vi.spyOn(bridge, "setItem");
    const parked = bridge.replyParked();
    const sent = preferenceStorage.sendEdit(
      key,
      {
        version: 1,
        fields: [{ kind: "set", path: ["pointerCursors"], value: false }],
      },
      preferenceStorage.editClearRevision(),
    );
    await parked;

    ledgerReadable = true;
    const { revision } = await main.service.clear({
      requestId: "clear-while-held",
    });
    expect(preferenceStorage.getItem(key)).toBeNull();

    bridge.holdReplies = false;
    bridge.releaseReplies();
    const heldReply: unknown = asked.mock.results[0]?.value;
    await expect(heldReply).resolves.toMatchObject({ outcome: "held" });
    await expect(sent).resolves.toEqual({
      outcome: "refused",
      refusal: "dropped",
    });

    const postClear = { version: 1, state: { theme: "dark" } };
    await main.service.setItem({
      requestId: "post-clear-edit",
      id: { key, accountId: null },
      value: postClear,
      clearRevision: revision,
    });
    expect(await reopenedRecord(main, key)).toEqual(postClear);
    expect(JSON.parse(preferenceStorage.getItem(key) ?? "null")).toEqual(
      postClear,
    );
  });

  it("a seen mark held until the open answers does not land after a Clear main accepted meanwhile", async () => {
    const main = await createMain();
    vi.resetModules();
    const clearing = await import("@/lib/persist/preference-storage");
    await clearing.openDesktopPreferences(main.bridge);
    vi.resetModules();
    const storage = await import("@/lib/persist/preference-storage");
    const bridge = main.openWindow("window-2");
    bridge.holdReplies = true;
    bridge.holdCleared = true;
    const parked = bridge.replyParked();
    const opening = storage.openDesktopPreferences(bridge);
    await parked;
    const seen = await import("@/stores/hosts/team-host-disclosure-seen-store");
    seen.useTeamHostDisclosureSeenStore.getState().markSeen("user-1", HOST_ID);

    // Main renews the window's admission at the new clear before its notice.
    await main.bridge.clear({ requestId: "clear-before-open-answers" });
    bridge.holdReplies = false;
    bridge.releaseReplies();
    await opening;
    await main.flush();
    bridge.releaseCleared();

    expect(await reopenedRecord(main, SEEN_KEY)).toBeNull();
  });
});
