import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import {
  bindAccountPreferences,
  installedAccountPreferences,
  memberWrittenPreferenceStorage,
  openDesktopPreferences,
  preferenceStorage,
  type DesktopPreferenceBridge,
  type PreferenceChange,
  type PreferenceRecord,
  type PreferenceRecordValue,
  type PreferenceSnapshot,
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
const HISTORY_KEY = deviceKey("history-search");
const LAYOUT_KEY = deviceKey("layout");
const LEFT_PANEL_KEY = deviceKey("left-panel");
const SEEN_KEY = deviceKey("team-host-disclosure-seen");
const PALETTE_KEY = deviceKey("command-palette");

// The export declares no parameters. A member store calls it with the key and value.
interface WholeRecordWrite {
  setItem(key: string, value: string): void;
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
  return snapshotWithLocal(records, revision, []);
}

function snapshotWithLocal(
  records: Readonly<Record<string, PreferenceRecord>>,
  revision: number,
  localStorageKeys: readonly string[],
): PreferenceSnapshot {
  return {
    requestId: "snapshot",
    revision,
    records,
    localStorageKeys: [...localStorageKeys],
    retiredKeys: [],
  };
}

function stateRecord(name: string): PreferenceRecordValue {
  return { state: { name }, version: 1 };
}

class ScriptedBridge implements DesktopPreferenceBridge {
  readonly noticeFrom = 0;
  readonly setItems: { readonly requestId: string; readonly key: string }[] =
    [];
  readonly removes: string[] = [];
  readonly marks: string[] = [];
  readonly clears: string[] = [];
  readonly saves: string[] = [];
  delaySets = false;
  private readonly listeners = new Set<(change: PreferenceChange) => void>();
  private readonly pending = new Map<
    string,
    (record: PreferenceRecord) => void
  >();
  private readonly results = new Map<
    string,
    Promise<{ readonly requestId: string; readonly record: PreferenceRecord }>
  >();

  private readonly records: ScriptedPreferenceRecords;

  constructor(private readonly opened: PreferenceSnapshot) {
    this.records = new ScriptedPreferenceRecords(opened);
  }

  open: DesktopPreferenceBridge["open"] = () => Promise.resolve(this.opened);

  setItem: DesktopPreferenceBridge["setItem"] = (request) => {
    this.setItems.push({ requestId: request.requestId, key: request.id.key });
    let deliver: (record: PreferenceRecord) => void = () => undefined;
    const result = new Promise<PreferenceRecord>((resolve) => {
      deliver = resolve;
    });
    const returned = result.then((answered) => ({
      requestId: request.requestId,
      record: answered,
    }));
    this.results.set(request.requestId, returned);
    if (this.delaySets) {
      this.pending.set(request.requestId, deliver);
    } else {
      deliver({
        value: this.records.write(request),
        revision: this.opened.revision + 1,
      });
    }
    return returned;
  };

  removeItem: DesktopPreferenceBridge["removeItem"] = (request) => {
    this.removes.push(request.id.key);
    const answered: PreferenceRecord = {
      value: null,
      revision: this.opened.revision + 1,
    };
    const returned = Promise.resolve({
      requestId: request.requestId,
      record: answered,
      removeLocalStorage: true as const,
    });
    this.lastRemoval = returned;
    return returned;
  };

  saveConfirmed: DesktopPreferenceBridge["saveConfirmed"] = (request) => {
    this.saves.push(request.id.key);
    return Promise.resolve({
      requestId: request.requestId,
      saved: true,
      record: {
        value: stateRecord("confirmed"),
        revision: this.opened.revision + 1,
      },
    });
  };

  setClearTime: DesktopPreferenceBridge["setClearTime"] = (request) => {
    this.clears.push(request.id.key);
    return Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: this.opened.revision },
    });
  };

  markSeen: DesktopPreferenceBridge["markSeen"] = (request) => {
    this.marks.push(request.id.key);
    return Promise.resolve({
      requestId: request.requestId,
      record: { value: null, revision: this.opened.revision },
    });
  };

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
    for (const listener of this.listeners) listener(change);
  }

  finish(requestId: string, answered: PreferenceRecord): Promise<void> {
    const deliver = this.pending.get(requestId);
    const result = this.results.get(requestId);
    if (deliver === undefined || result === undefined) {
      throw new Error(`no write is held for ${requestId}`);
    }
    this.pending.delete(requestId);
    deliver(answered);
    // preferenceStorage settles on this promise, the one setItem returned.
    return result.then(() => undefined);
  }

  lastRemoval: Promise<unknown> | null = null;
}

function parsed(raw: string | null): unknown {
  if (raw === null) return null;
  return JSON.parse(raw);
}

function recordVersion(value: unknown): number | null {
  const recordValue = typeof value === "string" ? parsed(value) : value;
  if (
    typeof recordValue !== "object" ||
    recordValue === null ||
    !("version" in recordValue)
  ) {
    return null;
  }
  return typeof recordValue.version === "number" ? recordValue.version : null;
}

function envelope(state: PreferenceRecordValue): PreferenceRecordValue {
  return { state, version: 1 };
}

async function untilHydrated(hasHydrated: () => boolean): Promise<void> {
  for (let step = 0; step < 20; step += 1) {
    if (hasHydrated()) return;
    await Promise.resolve();
  }
  throw new Error("the store did not hydrate");
}

describe("preference storage ordering", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("applies the newest result held while an own write is in flight", async () => {
    const bridge = new ScriptedBridge(
      snapshotFor({ [SETTINGS_KEY]: record(stateRecord("snapshot"), 4) }, 4),
    );
    bridge.delaySets = true;
    await openDesktopPreferences(bridge);
    let heard = 0;
    const unsubscribe = preferenceStorage.subscribe(SETTINGS_KEY, () => {
      heard += 1;
    });
    const optimistic = JSON.stringify(stateRecord("optimistic"));
    preferenceStorage.setItem(SETTINGS_KEY, optimistic);
    if (bridge.setItems.length === 0) {
      throw new Error("the write was not sent");
    }
    const sent = bridge.setItems[0];

    bridge.emit({
      kind: "record",
      requestId: null,
      id: { key: SETTINGS_KEY, accountId: null },
      record: record(stateRecord("newer"), 8),
    });
    bridge.emit({
      kind: "record",
      requestId: "other-window",
      id: { key: SETTINGS_KEY, accountId: null },
      record: record(stateRecord("older"), 6),
    });
    expect(preferenceStorage.getItem(SETTINGS_KEY)).toBe(optimistic);
    expect(heard).toBe(0);

    await bridge.finish(sent.requestId, record(stateRecord("write-result"), 7));
    unsubscribe();
    expect(parsed(preferenceStorage.getItem(SETTINGS_KEY))).toEqual(
      stateRecord("newer"),
    );
    expect(heard).toBe(1);
  });

  it("ignores a result no newer than the snapshot", async () => {
    const current = stateRecord("snapshot");
    const bridge = new ScriptedBridge({
      ...snapshotFor({ [SETTINGS_KEY]: record(current, 5) }, 5),
      clearRevision: 5,
    });
    await openDesktopPreferences(bridge);
    let heard = 0;
    const unsubscribe = preferenceStorage.subscribe(SETTINGS_KEY, () => {
      heard += 1;
    });
    bridge.emit({
      kind: "record",
      requestId: null,
      id: { key: SETTINGS_KEY, accountId: null },
      record: record(stateRecord("same-revision"), 5),
    });
    bridge.emit({
      kind: "record",
      requestId: null,
      id: { key: SETTINGS_KEY, accountId: null },
      record: record(stateRecord("older"), 4),
    });
    bridge.emit({ kind: "cleared", requestId: "clear-old", revision: 5 });
    unsubscribe();
    expect(parsed(preferenceStorage.getItem(SETTINGS_KEY))).toEqual(current);
    expect(heard).toBe(0);
  });

  it("clears every routed copy, including a key still read from local storage", async () => {
    const bridge = new ScriptedBridge(
      snapshotFor(
        {
          [SETTINGS_KEY]: record(stateRecord("settings"), 5),
          [HISTORY_KEY]: record(stateRecord("history"), 5),
        },
        5,
      ),
    );
    window.localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify(stateRecord("layout")),
    );
    await openDesktopPreferences(bridge);
    let heard = 0;
    const unsubscribe = preferenceStorage.subscribe(SETTINGS_KEY, () => {
      heard += 1;
    });
    bridge.emit({ kind: "cleared", requestId: "clear", revision: 9 });
    window.localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify(stateRecord("later")),
    );
    unsubscribe();
    expect(preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(preferenceStorage.getItem(HISTORY_KEY)).toBeNull();
    expect(preferenceStorage.getItem(LAYOUT_KEY)).toBeNull();
    expect(heard).toBe(1);
  });

  it("drops retired local copies except keys this window still serves from local storage", async () => {
    const bridge = new ScriptedBridge(
      snapshotWithLocal(
        { [SETTINGS_KEY]: record(stateRecord("settings"), 5) },
        5,
        [LAYOUT_KEY],
      ),
    );
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify(stateRecord("leftover")),
    );
    window.localStorage.setItem(
      LAYOUT_KEY,
      JSON.stringify(stateRecord("keep")),
    );
    await openDesktopPreferences(bridge);
    bridge.emit({ kind: "retired", keys: [SETTINGS_KEY, LAYOUT_KEY] });
    expect(preferenceStorage.servesFromLocalStorage(LAYOUT_KEY)).toBe(true);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(parsed(window.localStorage.getItem(LAYOUT_KEY))).toEqual(
      stateRecord("keep"),
    );
  });

  it("never sends a local-storage key's writes to the bridge", async () => {
    const bridge = new ScriptedBridge(
      snapshotWithLocal(
        { [SETTINGS_KEY]: record(stateRecord("settings"), 5) },
        5,
        [LAYOUT_KEY, PALETTE_KEY],
      ),
    );
    await openDesktopPreferences(bridge);
    expect(preferenceStorage.servesFromLocalStorage(LAYOUT_KEY)).toBe(true);
    const saved = await preferenceStorage.saveOperation(PALETTE_KEY, 1, {
      kind: "list-add",
      list: "palette-pins",
      item: "pinned-command",
    });
    preferenceStorage.setItem(LAYOUT_KEY, JSON.stringify(stateRecord("item")));
    preferenceStorage.markSeen({
      key: LAYOUT_KEY,
      version: 1,
      markKey: "alice\u0000host",
      seenAt: 10,
      cap: 10,
    });
    preferenceStorage.setClearTime({
      key: LAYOUT_KEY,
      version: 1,
      scopeKey: "user::host",
      clearedAt: 10,
      clearRevision: 0,
    });
    preferenceStorage.removeItem(LAYOUT_KEY);
    expect(saved).toEqual({ saved: true });
    expect(window.localStorage.getItem(PALETTE_KEY)).toContain(
      "pinned-command",
    );
    expect(bridge.setItems).toEqual([]);
    expect(bridge.saves).toEqual([]);
    expect(bridge.marks).toEqual([]);
    expect(bridge.clears).toEqual([]);
    expect(bridge.removes).toEqual([]);
    expect(preferenceStorage.servesFromLocalStorage(LAYOUT_KEY)).toBe(true);
    expect(window.localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });

  it("does not let a whole-record member write replace another window's mark", async () => {
    const bridge = new ScriptedBridge(
      snapshotFor({ [SEEN_KEY]: record(null, 5) }, 5),
    );
    await openDesktopPreferences(bridge);
    preferenceStorage.markSeen({
      key: SEEN_KEY,
      version: 1,
      markKey: "alice\u0000host",
      seenAt: 10,
      cap: 500,
    });
    const marked = preferenceStorage.getItem(SEEN_KEY);
    const wholeRecord: WholeRecordWrite = memberWrittenPreferenceStorage;
    wholeRecord.setItem(
      SEEN_KEY,
      JSON.stringify({ state: { seen: {} }, version: 1 }),
    );
    expect(marked).toContain("alice");
    expect(preferenceStorage.getItem(SEEN_KEY)).toBe(marked);
    expect(bridge.setItems).toEqual([]);
    expect(bridge.marks).toEqual([SEEN_KEY]);
  });

  it("hydrates a missing layout record as version 0, then reads null once that record is removed", async () => {
    const bridge = new ScriptedBridge(
      snapshotFor(
        {
          [SETTINGS_KEY]: record(envelope({ homeTabEnabled: false }), 4),
          [LEFT_PANEL_KEY]: record(envelope({}), 4),
          [LAYOUT_KEY]: record(null, 4),
        },
        4,
      ),
    );
    await openDesktopPreferences(bridge);
    const layout = await import("@/stores/layout/layout-store");
    await untilHydrated(() => layout.useLayoutStore.persist.hasHydrated());
    const hydrated = layout.useLayoutStore.getState();
    // Version 0 with the legacy records is the earlier arrangement. A missing
    // read that skipped migrate would still be the shipped defaults.
    expect(hydrated.overrides).toEqual({
      railFileTree: { shown: "shown" },
    });
    expect(hydrated.arrangement.tabStripPlacement).toBe("top");
    expect(hydrated.arrangement.sidebarSide).toBe("left");
    const writes = bridge.setItems.length;
    preferenceStorage.removeItem(LAYOUT_KEY);
    const removal = bridge.lastRemoval;
    if (removal === null) throw new Error("the remove was not sent");
    await removal.then(() => undefined);
    const storage = layout.useLayoutStore.persist.getOptions().storage;
    if (storage === undefined) throw new Error("layout store has no storage");
    const read = storage.getItem(LAYOUT_KEY);
    expect(read).toBeNull();
    expect(recordVersion(read)).toBeNull();
    const afterAnswer = storage.getItem(LAYOUT_KEY);
    expect(afterAnswer).toBeNull();
    expect(bridge.setItems.length).toBe(writes);
  });

  it.each(["snapshot", "early notice"] as const)(
    "preserves a local value edited during the open when retirement comes from the %s",
    async (delivery) => {
      const scanned = JSON.stringify(stateRecord("scanned"));
      const changed = JSON.stringify(stateRecord("edited after scan"));
      const retired = [SETTINGS_KEY, HISTORY_KEY];
      window.localStorage.setItem(SETTINGS_KEY, scanned);
      window.localStorage.setItem(HISTORY_KEY, scanned);
      const snapshot = snapshotFor({}, 1);
      const bridge = new ScriptedBridge(snapshot);
      const held = Promise.withResolvers<PreferenceSnapshot>();
      bridge.open = () => held.promise;
      const opened = openDesktopPreferences(bridge);
      window.localStorage.setItem(SETTINGS_KEY, changed);
      if (delivery === "early notice")
        bridge.emit({ kind: "retired", keys: retired });
      held.resolve({
        ...snapshot,
        retiredKeys: delivery === "snapshot" ? retired : [],
      });
      await opened;
      expect(window.localStorage.getItem(SETTINGS_KEY)).toBe(changed);
      expect(window.localStorage.getItem(HISTORY_KEY)).toBeNull();
    },
  );

  it("preserves a nested own JSON field named __proto__ through the desktop write", async () => {
    const bridge = new ScriptedBridge(snapshotFor({}, 1));
    await openDesktopPreferences(bridge);
    const raw =
      '{"version":1,"state":{"__proto__":{"label":"own data"},"name":"saved"}}';
    const write = vi.spyOn(bridge, "setItem");
    preferenceStorage.setItem(SETTINGS_KEY, raw);
    expect(JSON.stringify(write.mock.calls[0]?.[0].value)).toContain(
      '"__proto__":{"label":"own data"}',
    );
  });

  it("retries a rejected account load without a new admission", async () => {
    vi.useFakeTimers();
    try {
      const bridge = new ScriptedBridge(snapshotFor({}, 1));
      bridge.admission = () =>
        Promise.resolve({ admissionId: 1, accountId: "alice" });
      const load = vi
        .fn<DesktopPreferenceBridge["loadAccount"]>()
        .mockRejectedValueOnce(new Error("transient"));
      load.mockImplementation((request) =>
        Promise.resolve({
          ...request,
          kind: "loaded",
          revision: 1,
          records: {},
          retiredKeys: [],
          retiredEmailKeys: [],
        }),
      );
      bridge.loadAccount = load;
      await openDesktopPreferences(bridge);
      bindAccountPreferences({ accountId: "alice", legacyEmail: null });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(installedAccountPreferences()).toBe("alice");
      expect(load).toHaveBeenCalledTimes(2);
    } finally {
      bindAccountPreferences(null);
      vi.useRealTimers();
    }
  });

  it("serves a missing record from main when the snapshot did not leave it in local storage", async () => {
    const bridge = new ScriptedBridge(snapshotFor({}, 1));
    await openDesktopPreferences(bridge);
    expect(preferenceStorage.servesFromLocalStorage(PALETTE_KEY)).toBe(false);
    const saved = await preferenceStorage.saveOperation(PALETTE_KEY, 1, {
      kind: "list-add",
      list: "palette-pins",
      item: "pinned-command",
    });
    expect(saved).toEqual({ saved: true });
    expect(bridge.saves).toEqual([PALETTE_KEY]);
    expect(preferenceStorage.getItem(PALETTE_KEY)).toContain("confirmed");
  });

  it("ignores a record for a key this window serves from local storage", async () => {
    const local = JSON.stringify({ state: { theme: "dark" }, version: 1 });
    window.localStorage.setItem(SETTINGS_KEY, local);
    const bridge = new ScriptedBridge(snapshotWithLocal({}, 3, [SETTINGS_KEY]));
    await openDesktopPreferences(bridge);
    const settings = await import("@/stores/settings/settings-store");
    await settings.useSettingsStore.persist.rehydrate();
    expect(settings.useSettingsStore.getState().theme).toBe("dark");
    // A null record resets only once a copy is already held, and getItem keeps
    // reading Local Storage while the key is local. Both have to be ignored:
    // applying them resets this window to the default.
    bridge.emit({
      kind: "record",
      requestId: null,
      id: { key: SETTINGS_KEY, accountId: null },
      record: record({ state: { theme: "light" }, version: 1 }, 6),
    });
    bridge.emit({
      kind: "record",
      requestId: null,
      id: { key: SETTINGS_KEY, accountId: null },
      record: record(null, 7),
    });
    expect(settings.useSettingsStore.getState().theme).toBe("dark");
    expect(preferenceStorage.servesFromLocalStorage(SETTINGS_KEY)).toBe(true);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe(local);
  });
});
