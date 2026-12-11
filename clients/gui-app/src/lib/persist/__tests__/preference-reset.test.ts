import { beforeEach, describe, expect, it, vi } from "vitest";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import type {
  DesktopPreferenceBridge,
  PreferenceChange,
  PreferenceRecord,
  PreferenceRecordValue,
  PreferenceSnapshot,
} from "@/lib/persist/preference-storage";
import { ScriptedPreferenceRecords } from "./scripted-preference-records";

function deviceKey(leaf: string): string {
  const key = `traycer-gui-app:${leaf}`;
  if (!DEVICE_PREFERENCE_KEYS.includes(key)) {
    throw new Error(`missing device preference key ${key}`);
  }
  return key;
}

const SETTINGS_KEY = deviceKey("settings");
const LAYOUT_KEY = deviceKey("layout");

function envelope(state: PreferenceRecordValue): PreferenceRecordValue {
  return { state, version: 1 };
}

function record(
  value: PreferenceRecordValue | null,
  revision: number,
): PreferenceRecord {
  return { value, revision };
}

function snapshotFor(
  records: Readonly<Record<string, PreferenceRecord>>,
  revision: number,
): PreferenceSnapshot {
  return {
    requestId: "snapshot",
    revision,
    records,
    localStorageKeys: [],
    retiredKeys: [],
  };
}

class ScriptedBridge implements DesktopPreferenceBridge {
  readonly noticeFrom = 0;
  readonly written: {
    readonly key: string;
    readonly value: PreferenceRecordValue | null;
  }[] = [];
  readonly removes: string[] = [];
  duringOpen: PreferenceChange[] = [];
  holdRemoves = false;
  rejectRemoves = false;
  private readonly listeners = new Set<(change: PreferenceChange) => void>();

  private readonly records: ScriptedPreferenceRecords;

  constructor(private readonly opened: PreferenceSnapshot) {
    this.records = new ScriptedPreferenceRecords(opened);
  }

  open: DesktopPreferenceBridge["open"] = () => {
    this.opens += 1;
    if (this.opens === 1) {
      for (const change of this.duringOpen) this.emit(change);
    }
    return Promise.resolve(this.opened);
  };

  setItem: DesktopPreferenceBridge["setItem"] = (request) => {
    const value = this.records.write(request);
    this.written.push({ key: request.id.key, value });
    return Promise.resolve({
      requestId: request.requestId,
      record: { value, revision: this.opened.revision + 1 },
    });
  };

  removeItem: DesktopPreferenceBridge["removeItem"] = (request) => {
    this.removes.push(request.id.key);
    if (this.holdRemoves) return new Promise(() => undefined);
    if (this.rejectRemoves) {
      const refused = Promise.reject(new Error("remove refused"));
      this.lastRemoval = refused;
      return refused;
    }
    const returned = Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: this.opened.revision + 1 },
      removeLocalStorage: true as const,
    });
    this.lastRemoval = returned;
    return returned;
  };

  saveConfirmed: DesktopPreferenceBridge["saveConfirmed"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      saved: true,
      record: {
        value: this.records.confirm(request),
        revision: this.opened.revision + 1,
      },
    });

  setClearTime: DesktopPreferenceBridge["setClearTime"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: this.opened.revision },
    });

  markSeen: DesktopPreferenceBridge["markSeen"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: this.opened.revision },
    });

  clear: DesktopPreferenceBridge["clear"] = (request) =>
    Promise.reject(
      new Error(`this bridge serves no clear: ${request.requestId}`),
    );

  setPins: DesktopPreferenceBridge["setPins"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: this.opened.revision },
    });

  // This window stays signed out: no account is ever admitted.
  admission: DesktopPreferenceBridge["admission"] = () =>
    Promise.resolve({ admissionId: 1, accountId: null });

  loadAccount: DesktopPreferenceBridge["loadAccount"] = () =>
    Promise.reject(new Error("no account is admitted in this test"));

  onAdmission: DesktopPreferenceBridge["onAdmission"] = () => ({
    dispose: () => undefined,
  });

  onChange: DesktopPreferenceBridge["onChange"] = (handler) => {
    this.listeners.add(handler);
    return {
      dispose: () => {
        this.listeners.delete(handler);
      },
    };
  };

  emit(change: PreferenceChange): void {
    if (change.kind === "cleared") this.records.clear();
    for (const listener of this.listeners) listener(change);
  }

  /** Replays `duringOpen` on the first open only. */
  opens = 0;
  lastRemoval: Promise<unknown> | null = null;
}

async function openPreferences(bridge: ScriptedBridge): Promise<void> {
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(bridge);
}

async function untilHydrated(
  hasHydrated: () => boolean,
  onFinishHydration: (listener: () => void) => () => void,
): Promise<void> {
  if (hasHydrated()) return;
  await new Promise<void>((resolve) => {
    let unsubscribe = (): void => undefined;
    const finish = (): void => {
      unsubscribe();
      resolve();
    };
    unsubscribe = onFinishHydration(finish);
    if (hasHydrated()) finish();
  });
}

async function untilTheme(theme: string): Promise<void> {
  const settings = await import("@/stores/settings/settings-store");
  const store = settings.useSettingsStore;
  if (store.getState().theme === theme) return;
  await new Promise<void>((resolve) => {
    let unsubscribe = (): void => undefined;
    const check = (): void => {
      if (store.getState().theme !== theme) return;
      unsubscribe();
      resolve();
    };
    unsubscribe = store.subscribe(check);
    check();
  });
}

function lastSettingsState(bridge: ScriptedBridge): Record<string, unknown> {
  const last = bridge.written.at(-1);
  if (last === undefined || last.key !== SETTINGS_KEY) {
    throw new Error("settings was not written");
  }
  if (last.value === null || !isRecord(last.value.state)) {
    throw new Error("settings write has no state");
  }
  return last.value.state;
}

describe("preference reset", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  it("puts settings back on its defaults, and the next edit leaves cleared fields cleared", async () => {
    const bridge = new ScriptedBridge(
      snapshotFor(
        {
          [SETTINGS_KEY]: record(
            envelope({
              theme: "dark",
              pointerCursors: false,
              workspaceFileWordWrap: true,
            }),
            4,
          ),
        },
        4,
      ),
    );
    await openPreferences(bridge);
    const settings = await import("@/stores/settings/settings-store");
    await untilHydrated(
      () => settings.useSettingsStore.persist.hasHydrated(),
      (listener) =>
        settings.useSettingsStore.persist.onFinishHydration(listener),
    );
    expect(settings.useSettingsStore.getState().theme).toBe("dark");
    expect(settings.useSettingsStore.getState().pointerCursors).toBe(false);
    expect(settings.useSettingsStore.getState().workspaceFileWordWrap).toBe(
      true,
    );

    bridge.holdRemoves = true;
    const storage = settings.useSettingsStore.persist.getOptions().storage;
    if (storage === undefined) throw new Error("settings store has no storage");
    storage.removeItem(SETTINGS_KEY);
    await settings.useSettingsStore.persist.rehydrate();
    expect(settings.useSettingsStore.getState().workspaceFileWordWrap).toBe(
      true,
    );
    expect(settings.useSettingsStore.getState().theme).toBe("dark");

    bridge.emit({ kind: "cleared", requestId: "clear", revision: 5 });
    expect(settings.useSettingsStore.getState().workspaceFileWordWrap).toBe(
      null,
    );
    expect(settings.useSettingsStore.getState().theme).toBe("system");
    expect(settings.useSettingsStore.getState().pointerCursors).toBe(true);

    const writes = bridge.written.length;
    settings.useSettingsStore.getState().setWorkspaceFileWordWrap(false);
    expect(bridge.written.length).toBe(writes + 1);
    // The edit names only the field it changed; the cleared fields stay
    // absent, so a reread serves their defaults.
    const written = lastSettingsState(bridge);
    expect(written).toEqual({ workspaceFileWordWrap: false });
    await settings.useSettingsStore.persist.rehydrate();
    expect(settings.useSettingsStore.getState().workspaceFileWordWrap).toBe(
      false,
    );
    expect(settings.useSettingsStore.getState().theme).toBe("system");
    expect(settings.useSettingsStore.getState().pointerCursors).toBe(true);
  });

  it("keeps a write that lands between the two deliveries of one clear", async () => {
    const bridge = new ScriptedBridge(
      snapshotFor(
        { [SETTINGS_KEY]: record(envelope({ theme: "dark" }), 4) },
        4,
      ),
    );
    await openPreferences(bridge);
    const settings = await import("@/stores/settings/settings-store");
    await untilTheme("dark");

    bridge.emit({ kind: "cleared", requestId: "clear-answer", revision: 5 });
    expect(settings.useSettingsStore.getState().theme).toBe("system");

    bridge.emit({
      kind: "record",
      requestId: null,
      id: { key: SETTINGS_KEY, accountId: null },
      record: record(envelope({ theme: "light" }), 6),
    });
    await untilTheme("light");

    bridge.emit({
      kind: "cleared",
      requestId: "clear-broadcast",
      revision: 5,
    });
    expect(settings.useSettingsStore.getState().theme).toBe("light");
  });

  it("accepts a retired change just before a clear while opening, and the clear removes local copies", async () => {
    const settingsCopy = JSON.stringify(envelope({ theme: "dark" }));
    const layoutCopy = JSON.stringify(envelope({ name: "layout-copy" }));
    window.localStorage.setItem(SETTINGS_KEY, settingsCopy);
    window.localStorage.setItem(LAYOUT_KEY, layoutCopy);
    const bridge = new ScriptedBridge({
      requestId: "snapshot",
      revision: 4,
      records: { [SETTINGS_KEY]: record(envelope({ theme: "dark" }), 4) },
      localStorageKeys: [LAYOUT_KEY],
      retiredKeys: [],
    });
    bridge.duringOpen = [
      { kind: "retired", keys: [SETTINGS_KEY, LAYOUT_KEY] },
      { kind: "cleared", requestId: "clear", revision: 5 },
    ];
    await openPreferences(bridge);
    const settings = await import("@/stores/settings/settings-store");
    await untilHydrated(
      () => settings.useSettingsStore.persist.hasHydrated(),
      (listener) =>
        settings.useSettingsStore.persist.onFinishHydration(listener),
    );
    expect(settings.useSettingsStore.getState().theme).toBe("system");
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBeNull();
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it("removes the local storage copy before a refused remove answer", async () => {
    const layoutCopy = JSON.stringify(envelope({ name: "layout-copy" }));
    window.localStorage.setItem(LAYOUT_KEY, layoutCopy);
    const bridge = new ScriptedBridge(
      snapshotFor({ [LAYOUT_KEY]: record(envelope({ name: "kept" }), 4) }, 4),
    );
    bridge.rejectRemoves = true;
    await openPreferences(bridge);
    const layout = await import("@/stores/layout/layout-store");
    await untilHydrated(
      () => layout.useLayoutStore.persist.hasHydrated(),
      (listener) => layout.useLayoutStore.persist.onFinishHydration(listener),
    );
    const storage = layout.useLayoutStore.persist.getOptions().storage;
    if (storage === undefined) throw new Error("layout store has no storage");
    storage.removeItem(LAYOUT_KEY);
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBeNull();
    expect(bridge.removes).toEqual([LAYOUT_KEY]);
    const removal = bridge.lastRemoval;
    if (removal === null) throw new Error("the remove was not sent");
    await removal.then(
      () => undefined,
      () => undefined,
    );
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });
});
