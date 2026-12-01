/**
 * A write the renderer sends later than it was made (a confirmed save's
 * retry, a write held until the open attaches) carries the clear it was made
 * under, so main refuses it once a Clear has ended that lifetime, whatever
 * the window has heard by the time it is sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";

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
    seen.useTeamHostDisclosureSeenStore
      .getState()
      .markSeen("user-1", HOST_ID);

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
