import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import {
  bindAccountPreferences,
  accountPreferenceStorage,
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
const DEVICE_TEST_KEY = deviceKey("left-panel");
const LAYOUT_KEY = deviceKey("layout");
const SEEN_KEY = deviceKey("team-host-disclosure-seen");
const PALETTE_KEY = deviceKey("command-palette");
const COMPOSER_DRAFTS_KEY = deviceKey("composer-drafts-by-task");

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
    return Promise.resolve({
      requestId: request.requestId,
      record: answered,
      removeLocalStorage: true,
    });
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
}

function parsed(raw: string | null): unknown {
  if (raw === null) return null;
  return JSON.parse(raw);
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
          [DEVICE_TEST_KEY]: record(stateRecord("panel"), 5),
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
    expect(preferenceStorage.getItem(DEVICE_TEST_KEY)).toBeNull();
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

  it.each(["snapshot", "early notice"] as const)(
    "preserves a local value edited during the open when retirement comes from the %s",
    async (delivery) => {
      const scanned = JSON.stringify(stateRecord("scanned"));
      const changed = JSON.stringify(stateRecord("edited after scan"));
      const retired = [SETTINGS_KEY, DEVICE_TEST_KEY];
      window.localStorage.setItem(SETTINGS_KEY, scanned);
      window.localStorage.setItem(DEVICE_TEST_KEY, scanned);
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
      expect(window.localStorage.getItem(DEVICE_TEST_KEY)).toBeNull();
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

  it("does not expose a phase pick when account IPC rejects and uses the committed key on retry", async () => {
    vi.useFakeTimers();
    const key = "traycer-gui-app:worktree-intent-staging";
    const name = key + ":alice";
    const task = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90";
    const old = "owner:host:" + task + ":chat:" + task + "-phase-conversation";
    const current =
      "owner:host:" + task + ":chat:c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    const bucket = (slot: string) => ({
      version: 2,
      state: {
        intentByKey: {
          [slot]: {
            entries: [
              {
                kind: "local",
                workspacePath: "/repo",
                repoIdentifier: null,
                isPrimary: true,
              },
            ],
          },
        },
      },
    });
    localStorage.setItem(name, JSON.stringify(bucket(old)));
    try {
      const bridge = new ScriptedBridge(snapshotFor({}, 1));
      bridge.admission = () =>
        Promise.resolve({ admissionId: 1, accountId: "alice" });
      const load = vi
        .fn<DesktopPreferenceBridge["loadAccount"]>()
        .mockRejectedValueOnce(new Error("IPC unavailable"));
      load.mockImplementation((request) =>
        Promise.resolve({
          ...request,
          kind: "loaded",
          revision: 2,
          records: { [key]: record(bucket(current), 2) },
          retiredKeys: [key],
          retiredEmailKeys: [],
        }),
      );
      bridge.loadAccount = load;
      await openDesktopPreferences(bridge);
      bindAccountPreferences({ accountId: "alice", legacyEmail: null });
      await vi.advanceTimersByTimeAsync(0);
      expect(load).toHaveBeenCalledTimes(1);
      expect(accountPreferenceStorage.getItem(name)).toBeNull();
      expect(localStorage.getItem(name)).toContain(old);
      await vi.advanceTimersByTimeAsync(10000);
      expect(accountPreferenceStorage.getItem(name)).toContain(current);
      expect(accountPreferenceStorage.getItem(name)).not.toContain(old);
      expect(localStorage.getItem(name)).toBeNull();
    } finally {
      bindAccountPreferences(null);
      vi.useRealTimers();
    }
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

  it("preserves draftProjection when an equal-revision projection arrives while writes are held", async () => {
    const bridge = new ScriptedBridge(
      snapshotFor(
        {
          [COMPOSER_DRAFTS_KEY]: record(
            {
              state: {
                ownerlessClaim: "account-a",
                drafts: {},
                pendingSubmittedDraftDeletes: {},
              },
              version: 1,
            },
            4,
          ),
        },
        4,
      ),
    );
    bridge.delaySets = true;
    await openDesktopPreferences(bridge);
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "account-a", username: "account-a" },
    });
    const { stampDraftKey } =
      await import("@traycer-clients/shared/draft-entry-operations");
    const composer = await import("@/stores/composer/composer-draft-store");
    const { chatDraftKey } = await import("@/lib/drafts/chat-draft-address");
    await composer.useComposerDraftStore.persist.rehydrate();
    const addr = { epicId: "epic-hold", chatId: "chat-hold" };
    const doc = (text: string) => ({
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text }],
        },
      ],
    });
    composer.useComposerDraftStore
      .getState()
      .replaceDraft(addr, doc("first"), null);
    composer.useComposerDraftStore
      .getState()
      .replaceDraft(addr, doc("second"), null);
    const localDraftId = composer.readComposerDraftSnapshot(addr).draftId;
    expect(localDraftId).not.toBeNull();
    expect(bridge.setItems).toHaveLength(2);
    const [first, second] = bridge.setItems;

    const projectedId = "leased-hold-id";
    const projectedValue: PreferenceRecordValue = {
      state: {
        ownerlessClaim: "account-a",
        drafts: {
          [stampDraftKey("account-a", chatDraftKey(addr))]: JSON.stringify({
            content: doc("second"),
            selection: null,
            draftId: projectedId,
            draftEditId: "editor:2",
          }),
        },
        pendingSubmittedDraftDeletes: {},
      },
      version: 1,
    };
    await bridge.finish(first.requestId, record(projectedValue, 6));
    bridge.emit({
      kind: "record",
      requestId: null,
      id: { key: COMPOSER_DRAFTS_KEY, accountId: null },
      record: { value: projectedValue, revision: 6, draftProjection: true },
    });
    await bridge.finish(second.requestId, record(projectedValue, 6));

    expect(composer.readComposerDraftSnapshot(addr).draftId).toBe(projectedId);
  });

  it("rehydrates when an equal-revision draftProjection arrives after a write settled that revision", async () => {
    const bridge = new ScriptedBridge(
      snapshotFor(
        {
          [COMPOSER_DRAFTS_KEY]: record(
            {
              state: {
                ownerlessClaim: "account-a",
                drafts: {},
                pendingSubmittedDraftDeletes: {},
              },
              version: 1,
            },
            4,
          ),
        },
        4,
      ),
    );
    bridge.delaySets = true;
    await openDesktopPreferences(bridge);
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "account-a", username: "account-a" },
    });
    const { stampDraftKey } =
      await import("@traycer-clients/shared/draft-entry-operations");
    const composer = await import("@/stores/composer/composer-draft-store");
    const { chatDraftKey } = await import("@/lib/drafts/chat-draft-address");
    await composer.useComposerDraftStore.persist.rehydrate();
    const addr = { epicId: "epic-settled", chatId: "chat-settled" };
    const doc = {
      type: "doc" as const,
      content: [
        {
          type: "paragraph" as const,
          content: [{ type: "text" as const, text: "typed" }],
        },
      ],
    };
    composer.useComposerDraftStore.getState().replaceDraft(addr, doc, null);
    const localDraftId = composer.readComposerDraftSnapshot(addr).draftId;
    expect(localDraftId).not.toBeNull();
    expect(bridge.setItems).toHaveLength(1);
    const first = bridge.setItems[0];

    const projectedId = "leased-settled-id";
    const projectedValue: PreferenceRecordValue = {
      state: {
        ownerlessClaim: "account-a",
        drafts: {
          [stampDraftKey("account-a", chatDraftKey(addr))]: JSON.stringify({
            content: doc,
            selection: null,
            draftId: projectedId,
            draftEditId: "editor:1",
          }),
        },
        pendingSubmittedDraftDeletes: {},
      },
      version: 1,
    };
    await bridge.finish(first.requestId, record(projectedValue, 6));
    expect(composer.readComposerDraftSnapshot(addr).draftId).toBe(localDraftId);

    bridge.emit({
      kind: "record",
      requestId: null,
      id: { key: COMPOSER_DRAFTS_KEY, accountId: null },
      record: { value: projectedValue, revision: 6, draftProjection: true },
    });

    expect(composer.readComposerDraftSnapshot(addr).draftId).toBe(projectedId);
  });
});
