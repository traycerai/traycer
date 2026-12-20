import { beforeEach, describe, expect, it } from "vitest";
import { BOT_BOX_DRAFTS_ROUTE_KEY } from "@traycer-clients/shared/draft-entry-operations";
import { isRecord } from "@/lib/editor/prosemirror-json";
import {
  DEVICE_PREFERENCE_KEYS,
  ROUTED_PREFERENCE_KEYS,
} from "@/lib/persist/routed-preference-keys";
import {
  openDesktopPreferences,
  type DesktopPreferenceBridge,
  type PreferenceRecord,
  type PreferenceRecordValue,
  type PreferenceSnapshot,
} from "@/lib/persist/preference-storage";
import { ScriptedPreferenceRecords } from "./scripted-preference-records";

const THEME_KEY = "traycer-gui-app:theme-library";
/** Routes without a zustand persist store, including the retained legacy route. */
const OWN_WRITER_KEYS: ReadonlySet<string> = new Set([
  THEME_KEY,
  BOT_BOX_DRAFTS_ROUTE_KEY,
  "traycer-gui-app:interview-drafts-by-task",
]);
const PR_PANEL_KEY = "traycer-gui-app:pr-panel";
const THEME_ID = "routed-theme";

const storeLoaders = import.meta.glob<Record<string, unknown>>(
  "../../../stores/**/*store.ts",
);

interface ProbeValue {
  readonly state: { readonly preferenceRouteProbe: string };
  readonly version: number;
}

interface PersistHandle {
  readonly name: string;
  readonly version: number;
  /** The state the store persists now, as its own writes project it. */
  readonly persisted: () => Record<string, unknown>;
  readonly getItem: (name: string) => unknown;
  readonly setItem: (name: string, value: ProbeValue) => unknown;
}

interface ProbeResult {
  readonly name: string;
  readonly error: string | null;
  readonly readSentinel: boolean;
}

interface BridgeWrite {
  readonly key: string;
  readonly probe: string | null;
}

function deviceSet(): ReadonlySet<string> {
  return new Set(DEVICE_PREFERENCE_KEYS);
}

function memberKeys(): ReadonlySet<string> {
  return new Set(
    ROUTED_PREFERENCE_KEYS.filter(
      (entry) => entry.scope === "device" && entry.members !== null,
    ).map((entry) => entry.key),
  );
}

function themeLibraryRecord(): PreferenceRecordValue {
  return {
    version: 2,
    themes: [
      {
        version: 1,
        id: THEME_ID,
        name: THEME_ID,
        appearance: "dark",
        base: "neutral",
        colors: { primary: "#123456ff" },
        syntax: null,
      },
    ],
    selected: { light: null, dark: THEME_ID },
    promptFontFamily: null,
    promptFontSize: 14,
    fontLigatures: true,
    panelAnimations: true,
    panelAnimationDuration: 100,
    contrast: 100,
  };
}

function routingSnapshot(): PreferenceSnapshot {
  const records: Record<string, PreferenceRecord> = {};
  for (const key of DEVICE_PREFERENCE_KEYS) {
    records[key] = {
      value: key === THEME_KEY ? themeLibraryRecord() : null,
      revision: 1,
    };
  }
  return {
    requestId: "routing",
    revision: 1,
    records,
    localStorageKeys: [],
    retiredKeys: [],
  };
}

class RecordingBridge implements DesktopPreferenceBridge {
  readonly noticeFrom = 0;
  readonly writes: BridgeWrite[] = [];
  opened: PreferenceSnapshot = routingSnapshot();
  private held: ScriptedPreferenceRecords | null = null;

  private records(): ScriptedPreferenceRecords {
    this.held ??= new ScriptedPreferenceRecords(this.opened);
    return this.held;
  }

  open: DesktopPreferenceBridge["open"] = () => Promise.resolve(this.opened);

  setItem: DesktopPreferenceBridge["setItem"] = (request) => {
    const value = this.records().write(request);
    this.writes.push({ key: request.id.key, probe: probeName(value) });
    return Promise.resolve({
      requestId: request.requestId,
      record: { value, revision: 2 },
    });
  };

  removeItem: DesktopPreferenceBridge["removeItem"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: 2 },
      removeLocalStorage: true,
    });

  saveConfirmed: DesktopPreferenceBridge["saveConfirmed"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      saved: true,
      record: { value: this.records().confirm(request), revision: 2 },
    });

  setClearTime: DesktopPreferenceBridge["setClearTime"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: 1 },
    });

  markSeen: DesktopPreferenceBridge["markSeen"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: 1 },
    });

  clear: DesktopPreferenceBridge["clear"] = (request) =>
    Promise.reject(
      new Error(`this bridge serves no clear: ${request.requestId}`),
    );

  setPins: DesktopPreferenceBridge["setPins"] = (request) =>
    Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: 1 },
    });

  // This window stays signed out: no account is ever admitted.
  admission: DesktopPreferenceBridge["admission"] = () =>
    Promise.resolve({ admissionId: 1, accountId: null });

  loadAccount: DesktopPreferenceBridge["loadAccount"] = () =>
    Promise.reject(new Error("no account is admitted in this test"));

  onAdmission: DesktopPreferenceBridge["onAdmission"] = () => ({
    dispose: () => undefined,
  });

  onChange: DesktopPreferenceBridge["onChange"] = () => ({
    dispose: () => undefined,
  });
}

function probeName(value: PreferenceRecordValue | null): string | null {
  if (value === null || !isRecord(value.state)) return null;
  const name = value.state.preferenceRouteProbe;
  return typeof name === "string" ? name : null;
}

interface PersistApi {
  getOptions(): unknown;
}

interface StorageApi {
  getItem(name: string): unknown;
  setItem(name: string, value: ProbeValue): unknown;
}

function isPersistApi(value: object): value is PersistApi {
  return "getOptions" in value && typeof value.getOptions === "function";
}

function isStorageApi(value: object): value is StorageApi {
  return (
    "getItem" in value &&
    typeof value.getItem === "function" &&
    "setItem" in value &&
    typeof value.setItem === "function"
  );
}

function persistHandle(value: unknown): PersistHandle | null {
  if (typeof value !== "function" && typeof value !== "object") return null;
  if (value === null || !("persist" in value) || !isRecord(value.persist)) {
    return null;
  }
  if (!isPersistApi(value.persist)) return null;
  const options = value.persist.getOptions();
  if (!isRecord(options) || typeof options.name !== "string") return null;
  if (!isRecord(options.storage) || !isStorageApi(options.storage)) return null;
  const storage = options.storage;
  const store = value;
  return {
    name: options.name,
    version: typeof options.version === "number" ? options.version : 0,
    persisted: () => {
      const getState: unknown = Reflect.get(store, "getState");
      const state: unknown =
        typeof getState === "function"
          ? Reflect.apply(getState, store, [])
          : null;
      const partialize: unknown = options.partialize;
      const projected: unknown =
        typeof partialize === "function"
          ? Reflect.apply(partialize, options, [state])
          : state;
      const plain: unknown = JSON.parse(JSON.stringify(projected));
      return isRecord(plain) ? plain : {};
    },
    getItem: (name) => storage.getItem(name),
    setItem: (name, probe) => storage.setItem(name, probe),
  };
}

async function loadPersistStores(): Promise<{
  readonly handles: readonly PersistHandle[];
  readonly failures: readonly string[];
}> {
  const handles: PersistHandle[] = [];
  const failures: string[] = [];
  for (const [file, load] of Object.entries(storeLoaders)) {
    try {
      const loaded = await load();
      for (const value of Object.values(loaded)) {
        const handle = persistHandle(value);
        if (handle !== null) handles.push(handle);
      }
    } catch (error) {
      failures.push(
        `${file}: ${error instanceof Error ? error.message : "import failed"}`,
      );
    }
  }
  return { handles, failures };
}

async function probeStore(handle: PersistHandle): Promise<ProbeResult> {
  let error: string | null = null;
  try {
    // The probe adds one field and keeps the others: a write that removed
    // a field main changes by named operation would be refused.
    await Promise.resolve(
      handle.setItem(handle.name, {
        state: { ...handle.persisted(), preferenceRouteProbe: handle.name },
        version: handle.version,
      }),
    );
  } catch (caught) {
    error = caught instanceof Error ? caught.message : "probe failed";
  }
  let read: unknown;
  try {
    read = await Promise.resolve(handle.getItem(handle.name));
  } catch (caught) {
    read = caught instanceof Error ? caught.message : "read failed";
  }
  return {
    name: handle.name,
    error,
    readSentinel: containsSentinel(read),
  };
}

function containsSentinel(value: unknown): boolean {
  if (value === undefined) return false;
  return JSON.stringify(value).includes('"sentinel"');
}

function missingDeviceKeys(handles: readonly PersistHandle[]): string[] {
  const names = new Set(handles.map((handle) => handle.name));
  return DEVICE_PREFERENCE_KEYS.filter(
    (key) => !OWN_WRITER_KEYS.has(key) && !names.has(key),
  );
}

function foreignKeys(writes: readonly BridgeWrite[]): string[] {
  const device = deviceSet();
  const foreign = new Set<string>();
  for (const write of writes) {
    if (!device.has(write.key)) foreign.add(write.key);
  }
  return [...foreign].sort();
}

function probeCounts(
  writes: readonly BridgeWrite[],
  from: number,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const write of writes.slice(from)) {
    if (write.probe === null) continue;
    counts.set(write.key, (counts.get(write.key) ?? 0) + 1);
  }
  return counts;
}

function unprobedDeviceKeys(counts: ReadonlyMap<string, number>): string[] {
  const members = memberKeys();
  return DEVICE_PREFERENCE_KEYS.filter(
    (key) =>
      !OWN_WRITER_KEYS.has(key) &&
      !members.has(key) &&
      (counts.get(key) ?? 0) < 1,
  );
}

function probedMemberKeys(counts: ReadonlyMap<string, number>): string[] {
  return [...memberKeys()].filter((key) => (counts.get(key) ?? 0) > 0);
}

function misroutedStores(results: readonly ProbeResult[]): string[] {
  const device = deviceSet();
  return results
    .filter(
      (result) =>
        !device.has(result.name) &&
        result.error !== null &&
        result.error.includes("not a routed preference key"),
    )
    .map((result) => result.name)
    .sort();
}

function deviceProbeErrors(results: readonly ProbeResult[]): string[] {
  const device = deviceSet();
  return results
    .filter((result) => device.has(result.name) && result.error !== null)
    .map((result) => `${result.name}: ${result.error}`);
}

function memberSentinels(results: readonly ProbeResult[]): string[] {
  const members = memberKeys();
  return results
    .filter((result) => members.has(result.name) && result.readSentinel)
    .map((result) => result.name);
}

function localStorageDrift(): string[] {
  const drifted: string[] = [];
  for (const key of DEVICE_PREFERENCE_KEYS) {
    const raw = window.localStorage.getItem(key);
    const expected =
      key === THEME_KEY ? "not-json" : JSON.stringify({ sentinel: key });
    if (raw !== expected) drifted.push(key);
  }
  return drifted;
}

describe("desktop preference routing", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("gives each routed store the desktop storage and leaves every other store on local storage", async () => {
    for (const key of DEVICE_PREFERENCE_KEYS) {
      window.localStorage.setItem(key, JSON.stringify({ sentinel: key }));
    }
    window.localStorage.setItem(THEME_KEY, "not-json");
    const bridge = new RecordingBridge();
    await openDesktopPreferences(bridge);

    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "route-probe-user", username: "route-probe" },
    });

    const themes = await import("@/stores/settings/theme-library-store");
    expect(themes.useThemeLibraryStore.getState().error).toBeNull();
    expect(
      themes.useThemeLibraryStore.getState().themes.map((theme) => theme.id),
    ).toContain(THEME_ID);

    const loaded = await loadPersistStores();
    expect(loaded.failures).toEqual([]);
    expect(missingDeviceKeys(loaded.handles)).toEqual([]);

    const beforeProbe = bridge.writes.length;
    const results: ProbeResult[] = [];
    for (const handle of loaded.handles) {
      results.push(await probeStore(handle));
    }
    const counts = probeCounts(bridge.writes, beforeProbe);

    expect(foreignKeys(bridge.writes)).toEqual([]);
    expect(unprobedDeviceKeys(counts)).toEqual([]);
    expect(probedMemberKeys(counts)).toEqual([]);
    expect(misroutedStores(results)).toEqual([]);
    expect(deviceProbeErrors(results)).toEqual([]);
    expect(memberSentinels(results)).toEqual([]);
    expect(localStorageDrift()).toEqual([]);
  });

  it("translates an older device record without writing until a real edit", async () => {
    const bridge = new RecordingBridge();
    bridge.opened = {
      ...bridge.opened,
      records: {
        ...bridge.opened.records,
        [PR_PANEL_KEY]: {
          value: { state: { openOnly: false }, version: 1 },
          revision: 2,
        },
      },
    };
    await openDesktopPreferences(bridge);

    const { usePrPanelStore } = await import("@/stores/epics/pr-panel-store");
    await usePrPanelStore.persist.rehydrate();
    expect(usePrPanelStore.getState().stateFilter).toBe("all");
    expect(bridge.writes).toEqual([]);

    usePrPanelStore.getState().setStateFilter("merged");
    expect(bridge.writes).toEqual([{ key: PR_PANEL_KEY, probe: null }]);
  });
});
