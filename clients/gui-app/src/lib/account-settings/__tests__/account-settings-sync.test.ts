import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withPool } from "@/hooks/account-settings/__tests__/account-settings-surface";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  startAccountSettingsSync,
  type AccountSettingsSync,
} from "@/lib/account-settings/account-settings-sync";
import { ACTION_IDS, getDefaultBindings } from "@/lib/keybindings/actions";
import * as mobileApp from "@/lib/mobile-app";
import { preferenceStorage } from "@/lib/persist/preference-storage";
import { THEME_PRESETS } from "@/lib/theme-presets";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import { THEME_LIBRARY_UNREADABLE } from "@/lib/themes/theme-library-operations";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  recordAccountLastPick,
  useAccountLastPickStore,
} from "@/stores/composer/account-last-pick-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { setWebApp } from "@/lib/mobile-app";
import { useAccountSettingsSyncStore } from "@/stores/settings/account-settings-sync-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { resetDevice, StandInCloud } from "./stand-in-cloud";

const running: AccountSettingsSync[] = [];
let cloud: StandInCloud;

/** Lets every answer, save and put that is under way finish. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

/** Past the wait for the person to stop changing settings. */
async function afterSendWait(): Promise<void> {
  await vi.advanceTimersByTimeAsync(2_000);
}

async function start(
  accountId: string,
  account: StandInCloud,
): Promise<AccountSettingsSync> {
  const sync = startAccountSettingsSync({
    accountId,
    cloud: account,
    onFirstAnswer: () => undefined,
  });
  running.push(sync);
  await settle();
  return sync;
}

async function readAgain(sync: AccountSettingsSync): Promise<void> {
  await vi.advanceTimersByTimeAsync(60_000);
  sync.refresh();
  await settle();
}

const settings = () => useSettingsStore.getState();
const library = () => useThemeLibraryStore.getState();
const setMode = (mode: "light" | "dark" | "system") => {
  settings().setTheme(mode);
};

function theme(id: string, appearance: "light" | "dark"): ThemeDefinition {
  return {
    version: 1,
    id,
    name: id,
    appearance,
    base: "neutral",
    colors: { primary: "#123456ff" },
    syntax: null,
  };
}

const OWN_LOOK = {
  preset: "neutral",
  light: theme("paper", "light"),
  dark: theme("ink", "dark"),
};

/** Everything a device keeps, to move between two of them in one window. */
function snapshotDevice() {
  const saved = {
    settings: settings(),
    keys: useKeybindingStore.getState(),
    pick: useAccountLastPickStore.getState(),
    record: useAccountSettingsSyncStore.getState(),
  };
  return () => {
    useSettingsStore.setState(saved.settings, true);
    useKeybindingStore.setState(saved.keys, true);
    useAccountLastPickStore.setState(saved.pick, true);
    useAccountSettingsSyncStore.setState(saved.record, true);
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetDevice();
  cloud = new StandInCloud();
});

afterEach(() => {
  setWebApp(false);
  for (const sync of running.splice(0)) sync.stop();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("account settings: a device meets an account", () => {
  it("gets the theme, sounds, alerts and tour, and sends nothing back", async () => {
    cloud.seed({
      "theme.mode": "dark",
      "alerts.sound.done": "none",
      "alerts.notify.info": !settings().notificationNotify.info,
      "tour.completedAt": 123,
      "from.a.newer.app": 1,
    });

    await start("a", cloud);
    await afterSendWait();

    expect(settings().theme).toBe("dark");
    expect(settings().notificationChimeSounds.done).toBe("none");
    expect(settings().notificationNotify.info).toBe(
      cloud.settings["alerts.notify.info"],
    );
    expect(useOnboardingStore.getState().completedAt).toBe(123);
    expect(cloud.merges).toEqual([]);
  });

  it("gets own themes with their colours, chosen, in one save that sends nothing back", async () => {
    cloud.seed({ "theme.look": OWN_LOOK });
    const saves = vi.spyOn(preferenceStorage, "saveOperation");

    await start("a", cloud);
    await afterSendWait();

    expect(library().themes).toEqual([OWN_LOOK.light, OWN_LOOK.dark]);
    expect(library().selected).toEqual({ light: "paper", dark: "ink" });
    expect(saves).toHaveBeenCalledTimes(1);
    expect(cloud.merges).toEqual([]);
  });

  it("keeps the old look when a save is refused, notes nothing and sends nothing", async () => {
    cloud.seed({ "theme.look": OWN_LOOK });
    const save = vi
      .spyOn(preferenceStorage, "saveOperation")
      .mockResolvedValue({ saved: false, refusal: "theme-invalid" });

    const sync = await start("a", cloud);
    await afterSendWait();

    expect(library().selected).toEqual({ light: null, dark: null });
    expect(useAccountSettingsSyncStore.getState().known).not.toHaveProperty([
      "theme.look",
    ]);
    expect(cloud.merges).toEqual([]);

    save.mockRestore();
    await readAgain(sync);
    expect(library().selected).toEqual({ light: "paper", dark: "ink" });
  });

  it("fills an empty account with its own choices only", async () => {
    setMode("dark");

    await start("a", cloud);

    expect(cloud.merges).toEqual([
      [{ name: "theme.mode", value: "dark", onlyIfEmpty: true }],
    ]);
  });

  it("sends nothing from a device with only defaults", async () => {
    await start("a", cloud);
    await afterSendWait();

    expect(cloud.merges).toEqual([]);
  });

  it("ends equal when two fresh devices both found the account empty", async () => {
    const fresh = snapshotDevice();
    setMode("dark");
    await start("a", cloud);
    running.splice(0)[0]?.stop();
    fresh();
    setMode("light");
    // The second read was answered before the first device's merge arrived.
    vi.spyOn(cloud, "read").mockResolvedValueOnce({
      settings: {},
      revision: null,
    });
    const second = startAccountSettingsSync({
      accountId: "a",
      cloud: { read: cloud.read, merge: cloud.merge },
      onFirstAnswer: () => undefined,
    });
    running.push(second);
    await settle();

    expect(cloud.settings["theme.mode"]).toBe("dark");
    expect(settings().theme).toBe("dark");
  });

  it("keeps a change made before the first answer, and it wins", async () => {
    cloud.seed({ "theme.mode": "dark" });
    const release = cloud.hold();
    await start("a", cloud);

    setMode("light");
    release();
    await afterSendWait();

    expect(settings().theme).toBe("light");
    expect(cloud.settings["theme.mode"]).toBe("light");
  });
});

describe("account settings: changes after that", () => {
  it("sends a change made while a merge is on its way, and keeps it on screen", async () => {
    await start("a", cloud);
    const release = cloud.hold();
    setMode("dark");
    await afterSendWait();

    setMode("light");
    release();
    await settle();

    expect(settings().theme).toBe("light");
    expect(cloud.settings["theme.mode"]).toBe("light");
  });

  it("sends a reset to the default as a change", async () => {
    const initial = settings().theme;
    cloud.seed({ "theme.mode": "dark" });
    await start("a", cloud);

    setMode(initial);
    await afterSendWait();

    expect(cloud.settings["theme.mode"]).toBe(initial);
  });

  it("keeps two sounds changed on two devices with no network", async () => {
    await start("a", cloud);
    running.splice(0)[0]?.stop();
    const base = snapshotDevice();
    cloud.offline = true;

    settings().setNotificationChimeSoundForEvent("done", "none");
    await start("a", cloud);
    running.splice(0)[0]?.stop();
    const first = snapshotDevice();
    base();
    settings().setNotificationChimeSoundForEvent("failure", "none");
    await start("a", cloud);
    running.splice(0)[0]?.stop();

    cloud.offline = false;
    await start("a", cloud);
    running.splice(0)[0]?.stop();
    first();
    await start("a", cloud);

    expect(cloud.settings).toMatchObject({
      "alerts.sound.done": "none",
      "alerts.sound.failure": "none",
    });
    expect(settings().notificationChimeSounds.failure).toBe("none");
  });

  it("changes nothing for an answer older than the record", async () => {
    cloud.seed({ "theme.mode": "dark" });
    const sync = await start("a", cloud);
    cloud.seed({ "theme.mode": "light" });
    await readAgain(sync);

    cloud.settings = { "theme.mode": "dark" };
    cloud.revision = 1;
    await readAgain(sync);

    expect(settings().theme).toBe("light");
    expect(useAccountSettingsSyncStore.getState().revision).toBe(2);
    expect(cloud.merges).toEqual([]);
  });

  it("reads again on a return to the front at most once a minute", async () => {
    const sync = await start("a", cloud);

    await vi.advanceTimersByTimeAsync(59_000);
    sync.refresh();
    await settle();
    expect(cloud.reads).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1_000);
    sync.refresh();
    await settle();
    expect(cloud.reads).toHaveLength(2);
  });

  it("sends nothing after a failed read, and loses nothing", async () => {
    cloud.offline = true;
    setMode("dark");
    const sync = await start("a", cloud);
    await afterSendWait();
    expect(cloud.merges).toEqual([]);

    cloud.offline = false;
    await readAgain(sync);

    expect(cloud.settings["theme.mode"]).toBe("dark");
  });

  it("does not send a value the server refused until it changes", async () => {
    await start("a", cloud);
    const refuse = vi.fn(() =>
      Promise.reject(
        new HostRpcError({
          code: "E_INVALID_ARGUMENT",
          message: "too big",
          requestId: "test",
          method: "userSettings.merge",
          fatalDetails: null,
        }),
      ),
    );
    running.splice(0)[0]?.stop();
    running.push(
      startAccountSettingsSync({
        accountId: "a",
        cloud: { read: cloud.read, merge: refuse },
        onFirstAnswer: () => undefined,
      }),
    );
    await settle();

    setMode("dark");
    await afterSendWait();
    settings().setThemePreset(settings().themePreset);
    await afterSendWait();
    expect(refuse).toHaveBeenCalledTimes(1);

    setMode("light");
    await afterSendWait();
    expect(refuse).toHaveBeenCalledTimes(2);
  });

  it("keeps a theme over the size limit on the device, and sends the rest", async () => {
    await start("a", cloud);
    const big: ThemeDefinition = {
      ...theme("big", "dark"),
      syntax: {
        colors: {},
        tokenColors: Array.from({ length: 2_000 }, () => ({
          scope: "s".repeat(64),
          settings: {},
        })),
      },
    };

    await expect(library().saveThemes([big])).resolves.toBe(true);
    setMode("dark");
    await afterSendWait();

    expect(library().themes).toContainEqual(big);
    expect(cloud.merges.flat().map((change) => change.name)).toEqual([
      "theme.mode",
    ]);
  });

  it("sends no look while the theme library cannot be read", async () => {
    await start("a", cloud);

    useThemeLibraryStore.setState({ error: THEME_LIBRARY_UNREADABLE });
    const other = THEME_PRESETS.find(
      (preset) => preset.id !== settings().themePreset,
    );
    if (other === undefined) throw new Error("expected a second preset");
    useSettingsStore.setState({ themePreset: other.id });
    await afterSendWait();

    expect(cloud.merges).toEqual([]);
  });
});

describe("account settings: another person, or nobody", () => {
  it.each(["website", "desktop"])(
    "keeps the first person's choices out of a second account on the %s",
    async (shell) => {
      setWebApp(shell === "website");
      const pick = {
        harnessId: "codex",
        model: "gpt-5",
        reasoningEffort: "high",
        serviceTier: null,
      } as const;
      setMode("dark");
      useSettingsStore.setState((state) => ({
        notificationChimeSounds: {
          ...state.notificationChimeSounds,
          done: "none",
        },
      }));
      useOnboardingStore.setState({ completedAt: 111 });
      useAccountLastPickStore.setState({ pick });
      await start("a", cloud);
      await afterSendWait();
      expect(cloud.settings).toMatchObject({
        "tour.completedAt": 111,
        "model.lastPick": pick,
      });
      running.splice(0)[0]?.stop();
      const revision = cloud.revision;
      const other = new StandInCloud();

      for (let launch = 0; launch < 3; launch += 1) {
        await start("b", other);
        await afterSendWait();
        expect(useOnboardingStore.getState().completedAt).toBe(
          shell === "website" ? null : 111,
        );
        expect(useAccountLastPickStore.getState().pick).toBeNull();
        if (launch < 2) running.splice(0)[0]?.stop();
      }
      expect(settings().theme).toBe("dark");
      expect(settings().notificationChimeSounds.done).toBe("none");
      expect(other.merges).toEqual([]);

      useOnboardingStore.setState({ completedAt: 222 });
      await afterSendWait();
      expect(other.merges).toEqual([
        [expect.objectContaining({ name: "tour.completedAt", value: 222 })],
      ]);

      running.splice(0)[0]?.stop();
      await start("a", cloud);
      await afterSendWait();
      expect(useOnboardingStore.getState().completedAt).toBe(111);
      expect(cloud.revision).toBe(revision);
    },
  );

  it("offers a tour finished before anybody signed in to the first person", async () => {
    useOnboardingStore.setState({ completedAt: 111 });

    await start("a", cloud);
    await afterSendWait();

    expect(useOnboardingStore.getState().completedAt).toBe(111);
    expect(cloud.settings["tour.completedAt"]).toBe(111);
  });

  it("writes nothing when the person signs out while an answer is on its way", async () => {
    cloud.seed({ "theme.mode": "dark" });
    const initial = settings().theme;
    const release = cloud.hold();
    const sync = await start("a", cloud);

    sync.stop();
    release();
    await settle();

    expect(settings().theme).toBe(initial);
    // The record is in their name since they signed in; the answer is not in it.
    expect(useAccountSettingsSyncStore.getState()).toMatchObject({
      revision: 0,
      known: {},
    });
  });

  it("writes nothing for the first person once another has taken over", async () => {
    cloud.seed({ "theme.mode": "dark", "alerts.sound.done": "none" });
    const release = cloud.hold();
    const first = await start("a", cloud);
    const other = new StandInCloud();
    other.seed({ "theme.mode": "light" });

    first.stop();
    await start("b", other);
    release();
    await settle();
    await afterSendWait();

    expect(settings().theme).toBe("light");
    expect(settings().notificationChimeSounds.done).not.toBe("none");
    expect(useAccountSettingsSyncStore.getState().accountId).toBe("b");
    expect(other.merges).toEqual([]);
  });
});

const [FIRST_ACTION, SECOND_ACTION] = ACTION_IDS;
const keys = () => useKeybindingStore.getState();
const shortcut = (action: string) => `shortcuts.desktop.${action}`;

describe("account settings: the website is cleared in another tab", () => {
  it("sends nothing, and puts the account's values back on the next read", async () => {
    vi.spyOn(mobileApp, "isWebApp").mockReturnValue(true);
    window.localStorage.clear();
    await useKeybindingStore.persist.rehydrate();
    const sync = await start("a", cloud);
    setMode("dark");
    settings().setNotificationChimeSoundForEvent("done", "none");
    keys().setBinding(FIRST_ACTION, "mod+shift+y");
    await afterSendWait();
    expect(cloud.settings[`shortcuts.web.${FIRST_ACTION}`]).toEqual({
      chord: "mod+shift+y",
    });
    const account = { ...cloud.settings };
    const sends = cloud.merges.length;

    // What this tab hears of the other one's sweep: each row, gone.
    for (const key of Object.keys(window.localStorage)) {
      window.localStorage.removeItem(key);
      window.dispatchEvent(
        new StorageEvent("storage", { key, newValue: null }),
      );
    }
    await afterSendWait();

    expect(cloud.merges).toHaveLength(sends);
    expect(cloud.settings).toEqual(account);
    await readAgain(sync);
    expect(settings().theme).toBe("dark");
    expect(settings().notificationChimeSounds.done).toBe("none");
    expect(keys().bindings[FIRST_ACTION]).toBe("mod+shift+y");
    expect(cloud.merges).toHaveLength(sends);
  });
});

describe("account settings: shortcuts", () => {
  it("sends a changed key as one name, and no other", async () => {
    await start("a", cloud);

    keys().setBinding(FIRST_ACTION, "mod+alt+9");
    await afterSendWait();

    expect(cloud.settings).toEqual({
      [shortcut(FIRST_ACTION)]: { chord: "mod+alt+9" },
    });
  });

  it("sends nothing for a reset of a key that was never sent", async () => {
    await start("a", cloud);

    keys().setBinding(FIRST_ACTION, "mod+alt+9");
    keys().setBinding(FIRST_ACTION, getDefaultBindings()[FIRST_ACTION] ?? "");
    await afterSendWait();

    expect(cloud.merges).toEqual([]);
  });

  it.each([
    ["no key", { chord: null }, null],
    ["a reset", { default: true }, getDefaultBindings()[FIRST_ACTION]],
  ])("takes %s from the account", async (_title, value, chord) => {
    keys().setBinding(FIRST_ACTION, "mod+alt+9");
    const sync = await start("a", cloud);

    cloud.seed({ [shortcut(FIRST_ACTION)]: value });
    await readAgain(sync);

    expect(keys().bindings[FIRST_ACTION]).toBe(chord);
  });

  it("sends a reset of a key that was sent", async () => {
    await start("a", cloud);
    keys().setBinding(FIRST_ACTION, "mod+alt+9");
    await afterSendWait();

    keys().resetAll();
    await afterSendWait();

    expect(cloud.settings[shortcut(FIRST_ACTION)]).toEqual({ default: true });
  });

  it("keeps the website's keys and the desktop app's apart", async () => {
    vi.spyOn(mobileApp, "isWebApp").mockReturnValue(true);
    // As the website does: it says so, then reads its keys again.
    window.localStorage.clear();
    await useKeybindingStore.persist.rehydrate();
    cloud.seed({ [shortcut(FIRST_ACTION)]: { chord: "mod+alt+9" } });
    const before = keys().bindings[FIRST_ACTION];
    await start("a", cloud);

    keys().setBinding(SECOND_ACTION, "mod+alt+8");
    await afterSendWait();

    expect(keys().bindings[FIRST_ACTION]).toBe(before);
    expect(cloud.settings).toEqual({
      [shortcut(FIRST_ACTION)]: { chord: "mod+alt+9" },
      [`shortcuts.web.${SECOND_ACTION}`]: { chord: "mod+alt+8" },
    });
  });

  it("sends no key from the phone app", async () => {
    vi.spyOn(mobileApp, "isMobileApp").mockReturnValue(true);
    await start("a", cloud);

    keys().setBinding(FIRST_ACTION, "mod+alt+9");
    await afterSendWait();

    expect(cloud.merges).toEqual([]);
  });

  it("keeps two keys changed on two devices with no network, and a newer app's action", async () => {
    cloud.seed({ "shortcuts.desktop.from.a.newer.app": { chord: "mod+j" } });
    await start("a", cloud);
    running.splice(0)[0]?.stop();
    const base = snapshotDevice();
    cloud.offline = true;

    keys().setBinding(FIRST_ACTION, "mod+alt+9");
    await start("a", cloud);
    running.splice(0)[0]?.stop();
    const first = snapshotDevice();
    base();
    keys().setBinding(SECOND_ACTION, "mod+alt+8");
    await start("a", cloud);
    running.splice(0)[0]?.stop();

    cloud.offline = false;
    await start("a", cloud);
    running.splice(0)[0]?.stop();
    first();
    await start("a", cloud);

    expect(cloud.settings).toEqual({
      "shortcuts.desktop.from.a.newer.app": { chord: "mod+j" },
      [shortcut(FIRST_ACTION)]: { chord: "mod+alt+9" },
      [shortcut(SECOND_ACTION)]: { chord: "mod+alt+8" },
    });
  });
});

describe("account settings: a saved theme under the id of the account's", () => {
  const recoloured = (name: string): ThemeDefinition => ({
    ...OWN_LOOK.light,
    name,
    colors: { primary: "#abcdefff" },
  });
  const names = () => library().themes.map(({ name }) => name);

  it("stays beside it when another person made it here", async () => {
    const own = recoloured("my paper");
    cloud.offline = true;
    await start("a", cloud);
    await library().saveThemes([own]);
    await library().clearSelection();
    running.splice(0)[0]?.stop();

    const theirs = new StandInCloud();
    theirs.seed({ "theme.look": OWN_LOOK });
    await start("b", theirs);
    await afterSendWait();

    expect(library().selected).toEqual({ light: "paper", dark: "ink" });
    expect(library().themes).toContainEqual(OWN_LOOK.light);
    const [kept] = library().themes.filter(({ id }) => id !== "paper");
    expect(kept).toEqual({
      ...own,
      id: kept.id,
      name: "my paper (this device)",
    });
    expect(theirs.merges).toEqual([]);
  });

  it("stays when that person left it chosen", async () => {
    cloud.offline = true;
    await start("a", cloud);
    await library().saveThemes([recoloured("my paper")]);
    running.splice(0)[0]?.stop();

    const theirs = new StandInCloud();
    // The first answer has no look, the next one has.
    const sync = await start("b", theirs);
    theirs.seed({ "theme.look": OWN_LOOK });
    await readAgain(sync);

    expect(library().selected).toEqual({ light: "paper", dark: "ink" });
    expect(names()).toContain("my paper (this device)");
  });

  it("gives way to its own next version from another device", async () => {
    cloud.seed({ "theme.look": OWN_LOOK });
    const sync = await start("a", cloud);
    cloud.seed({
      "theme.look": { ...OWN_LOOK, light: recoloured("paper 2") },
    });
    await readAgain(sync);

    expect(names().toSorted()).toEqual(["ink", "paper 2"]);
  });
});

const PICK = {
  harnessId: "codex",
  model: "gpt-own",
  reasoningEffort: "high",
  serviceTier: null,
} as const;
const OTHER_PICK = { ...PICK, model: "gpt-other" };
const setPick = (pick: typeof PICK | typeof OTHER_PICK) => {
  useAccountLastPickStore.setState({ pick });
};
const shownPick = () => useAccountLastPickStore.getState().pick;

describe("account settings: the last model pick", () => {
  it("sends a pick once, and keeps it over a restart without sending again", async () => {
    await start("a", cloud);
    setPick(PICK);
    await afterSendWait();
    running.splice(0)[0]?.stop();

    useAccountLastPickStore.setState({ pick: null });
    await start("a", cloud);
    await afterSendWait();

    expect(shownPick()).toEqual(PICK);
    expect(cloud.merges).toHaveLength(1);
  });

  it("takes the newer pick another window wrote, and does not send its old one back", async () => {
    await start("a", cloud);
    setPick(PICK);
    await afterSendWait();

    // The other window sent, and wrote the record both share.
    cloud.seed({ "model.lastPick": OTHER_PICK });
    useAccountSettingsSyncStore.setState((record) => ({
      revision: cloud.revision ?? 0,
      known: { ...record.known, "model.lastPick": OTHER_PICK },
    }));
    await afterSendWait();

    expect(shownPick()).toEqual(OTHER_PICK);
    expect(cloud.merges).toHaveLength(1);
  });

  it("sends nothing when the store is emptied for another account", async () => {
    await start("a", cloud);
    setPick(PICK);
    await afterSendWait();

    useAccountLastPickStore.setState({ pick: null });
    await afterSendWait();

    expect(cloud.merges).toHaveLength(1);
  });
});

/** The app starts again: the record is what storage holds. */
async function reload(): Promise<void> {
  const stored = { ...window.localStorage };
  useAccountSettingsSyncStore.setState(
    useAccountSettingsSyncStore.getInitialState(),
    true,
  );
  for (const [key, value] of Object.entries(stored))
    window.localStorage.setItem(key, String(value));
  await useAccountSettingsSyncStore.persist.rehydrate();
}

/** `accountId` signs in while the cloud does not answer, and `act` happens. */
async function signedInUnanswered(
  accountId: string,
  act: () => void,
): Promise<void> {
  cloud.offline = true;
  const sync = await start(accountId, cloud);
  act();
  await afterSendWait();
  sync.stop();
  cloud.offline = false;
}

/** The person picks `pick` in a message box, signed in as `accountId`. */
function choose(accountId: string, pick: typeof PICK | typeof OTHER_PICK) {
  withPool(true);
  useAuthStore.setState({
    contextMetadata: { userId: accountId, username: accountId },
  });
  recordAccountLastPick({
    ...pick,
    ultracode: false,
    permissionMode: "supervised",
    agentMode: "regular",
    profileId: null,
  });
}

/** {@link reload}, which also empties what only memory holds. */
async function reloadPage(): Promise<void> {
  running.splice(0)[0]?.stop();
  useAccountLastPickStore.setState({ pick: null });
  await reload();
}

describe("account settings: a pick the cloud does not have yet", () => {
  afterEach(() => {
    useAuthStore.setState({ contextMetadata: null });
  });

  it.each([
    ["before it is sent", false],
    ["after sending it failed", true],
  ])("is sent after a reload %s", async (_name, sendFails) => {
    cloud.seed({ "model.lastPick": PICK });
    await start("a", cloud);
    if (sendFails) cloud.offline = true;
    choose("a", OTHER_PICK);
    if (sendFails) await afterSendWait();
    await reloadPage();
    cloud.offline = false;

    await start("a", cloud);
    await afterSendWait();

    expect(shownPick()).toEqual(OTHER_PICK);
    expect(cloud.settings["model.lastPick"]).toEqual(OTHER_PICK);
    expect(useAccountSettingsSyncStore.getState().unsent).toEqual({});
  });

  it("gives way after a restart to a later one from another device", async () => {
    await start("a", cloud);
    choose("a", PICK);
    await afterSendWait();
    cloud.seed({ "model.lastPick": OTHER_PICK });
    await reloadPage();

    await start("a", cloud);
    await afterSendWait();

    expect(shownPick()).toEqual(OTHER_PICK);
    expect(cloud.settings["model.lastPick"]).toEqual(OTHER_PICK);
  });

  it("is never given to the next account", async () => {
    await start("a", cloud);
    choose("a", PICK);
    await reloadPage();

    const theirs = new StandInCloud();
    await start("b", theirs);
    await afterSendWait();

    expect(shownPick()).toBeNull();
    expect(theirs.merges).toEqual([]);
  });
});

describe("account settings: the first read fails", () => {
  it.each([
    ["at once", () => Promise.resolve()],
    ["after a restart", reload],
  ])(
    "never gives what that person chose to the next account, %s",
    async (_name, between) => {
      await signedInUnanswered("a", () => {
        setMode("dark");
        useOnboardingStore.setState({ completedAt: 123 });
      });
      await between();
      const next = new StandInCloud();

      await start("b", next);
      await afterSendWait();

      expect(next.merges).toEqual([]);
    },
  );

  it("sends what that person chose meanwhile once the read works, also after a restart", async () => {
    cloud.seed({ "theme.mode": "light" });
    await signedInUnanswered("a", () => setMode("dark"));
    await reload();

    await start("a", cloud);
    await afterSendWait();

    expect(cloud.settings["theme.mode"]).toBe("dark");
    expect(settings().theme).toBe("dark");
  });

  it("offers a choice made before anybody signed in to the first account alone", async () => {
    setMode("dark");
    await signedInUnanswered("a", () => undefined);
    const next = new StandInCloud();

    await start("b", next);
    await afterSendWait();
    expect(next.merges).toEqual([]);
  });
});

/** Holds the first save of the theme library until the returned call. */
function holdFirstSave(): () => void {
  const gate = Promise.withResolvers<undefined>();
  const original = preferenceStorage.saveOperation.bind(preferenceStorage);
  vi.spyOn(preferenceStorage, "saveOperation").mockImplementationOnce(
    async (key, version, operation) => {
      await gate.promise;
      return original(key, version, operation);
    },
  );
  return () => gate.resolve(undefined);
}

describe("account settings: an answer that a newer one overtakes", () => {
  it("writes nothing more once a newer answer was used during its save", async () => {
    cloud.seed({ "theme.look": OWN_LOOK, "tour.completedAt": 111 });
    const newer = new StandInCloud();
    const look = {
      ...OWN_LOOK,
      light: theme("chalk", "light"),
      dark: theme("coal", "dark"),
    };
    newer.seed({});
    newer.seed({ "theme.look": look });
    const release = holdFirstSave();

    // Two windows on one record: the older answer is still being saved.
    await start("a", cloud);
    await start("a", newer);
    release();
    await settle();
    await afterSendWait();

    expect(library().selected).toEqual({ light: "chalk", dark: "coal" });
    expect(useOnboardingStore.getState().completedAt).toBeNull();
    expect(useAccountSettingsSyncStore.getState()).toMatchObject({
      revision: 2,
      known: { "theme.look": look },
    });
    expect(cloud.merges).toEqual([]);
    expect(newer.merges).toEqual([]);
  });

  it("leaves a theme the person picks during the save, with no error", async () => {
    cloud.seed({ "theme.look": OWN_LOOK });
    const release = holdFirstSave();
    await start("a", cloud);

    await library().installThemes([theme("mine", "light")], [], null);
    await library().selectTheme("light", "mine");
    release();
    await settle();

    expect(library().selected).toEqual({ light: "mine", dark: null });
    expect(library().error).toBeNull();
  });

  it("corrects again when an even newer answer is used during the correction", async () => {
    const other = {
      ...OWN_LOOK,
      light: theme("chalk", "light"),
      dark: theme("coal", "dark"),
    };
    // The account's look as each revision has it: the device shows the first.
    const at = (revision: number, look: typeof OWN_LOOK): StandInCloud => {
      const account = new StandInCloud();
      for (let step = 0; step < revision; step += 1)
        account.seed({ "theme.look": look });
      return account;
    };
    const two = at(2, other);
    const three = at(3, OWN_LOOK);
    const four = at(4, other);
    await start("a", at(1, OWN_LOOK));
    const releaseOld = holdFirstSave();
    await start("a", two);
    await start("a", three);
    // Revision two's save lands now, and the save that puts three's back is held.
    const correction = Promise.withResolvers<undefined>();
    const original = preferenceStorage.saveOperation.bind(preferenceStorage);
    const corrected = vi
      .spyOn(preferenceStorage, "saveOperation")
      .mockImplementationOnce(async (key, version, operation) => {
        await correction.promise;
        return original(key, version, operation);
      });
    releaseOld();
    await settle();
    // Revision two's own save and the one that corrects it.
    expect(corrected).toHaveBeenCalledTimes(2);
    await start("a", four);

    correction.resolve(undefined);
    await settle();
    await afterSendWait();

    expect(library().selected).toEqual({ light: "chalk", dark: "coal" });
    expect(useAccountSettingsSyncStore.getState().known["theme.look"]).toEqual(
      other,
    );
    expect([...two.merges, ...three.merges, ...four.merges]).toEqual([]);
  });
});
