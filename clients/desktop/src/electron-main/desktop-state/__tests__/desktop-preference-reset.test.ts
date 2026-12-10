import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_PREFERENCE_KEYS } from "@/lib/persist/routed-preference-keys";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import type {
  DesktopPreferenceBridge,
  PreferenceChange,
  PreferenceJson,
  PreferenceRecord,
  PreferenceRecordValue,
} from "@/lib/persist/preference-storage";
import type { DesktopStateChange } from "../../../ipc-contracts/desktop-state-types";
import type { DevicePreferenceOperation } from "@traycer-clients/shared/device-preference-operations";
import { parseJsonValue } from "../../../ipc-contracts/window-state-parsers";
import type { JsonValue } from "../../../ipc-contracts/window-types";
import { isRecord } from "../../browser-view/guards";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  type DesktopStateClock,
  type DesktopStateFs,
  type DesktopStateLogger,
  type DesktopStateTimer,
} from "../desktop-state-service";

const DIRECTORY = "/virtual/desktop-state";
const KEPT_THEME = "kept-theme";
const LATER_THEME = "later-theme";
const CUSTOM_CHORD = "mod+shift+k";
const SIDEBAR_ACTION = "app.sidebar.toggle";

function deviceKey(leaf: string): string {
  const key = `traycer-gui-app:${leaf}`;
  if (!DEVICE_PREFERENCE_KEYS.includes(key)) {
    throw new Error(`missing device preference key ${key}`);
  }
  return key;
}

const SETTINGS_KEY = deviceKey("settings");
const LEFT_PANEL_KEY = deviceKey("left-panel");
const LAYOUT_KEY = deviceKey("layout");
const THEME_KEY = deviceKey("theme-library");
const KEYBINDING_KEY = deviceKey("keybindings");

function enoent(path: string): Error {
  const error = new Error(`ENOENT: ${path}`);
  Object.defineProperty(error, "code", { value: "ENOENT" });
  return error;
}

class MemoryFs implements DesktopStateFs {
  private readonly files = new Map<string, string>();
  private readonly dirs = new Set<string>([DIRECTORY]);
  private readonly waiters = new Map<string, Array<() => void>>();

  async mkdir(path: string): Promise<string | undefined> {
    if (this.dirs.has(path)) return undefined;
    this.dirs.add(path);
    return path;
  }

  async readdir(path: string): Promise<readonly string[]> {
    if (!this.dirs.has(path)) throw enoent(path);
    const prefix = path.endsWith("/") ? path : `${path}/`;
    const names: string[] = [];
    for (const file of this.files.keys()) {
      if (!file.startsWith(prefix)) continue;
      const rest = file.slice(prefix.length);
      if (!rest.includes("/")) names.push(rest);
    }
    return names;
  }

  async readFile(path: string): Promise<string> {
    const data = this.files.get(path);
    if (data === undefined) throw enoent(path);
    return data;
  }

  async writeFile(path: string, data: string): Promise<void> {
    this.files.set(path, data);
  }

  async rename(from: string, to: string): Promise<void> {
    const data = this.files.get(from);
    if (data === undefined) throw enoent(from);
    this.files.delete(from);
    this.files.set(to, data);
    const waiting = this.waiters.get(to);
    if (waiting === undefined) return;
    this.waiters.delete(to);
    for (const resolve of waiting) resolve();
  }

  async syncDirectory(): Promise<void> {
    return undefined;
  }

  async unlink(path: string): Promise<void> {
    if (!this.files.delete(path)) throw enoent(path);
  }

  hasFile(name: string): boolean {
    return this.files.has(`${DIRECTORY}/${name}`);
  }

  /** Resolves on the next rename onto `name`, including one that replaces a file. */
  nextRename(name: string): Promise<void> {
    const target = `${DIRECTORY}/${name}`;
    return new Promise((resolve) => {
      const waiting = this.waiters.get(target) ?? [];
      waiting.push(resolve);
      this.waiters.set(target, waiting);
    });
  }
}

interface ScheduledTimer {
  readonly id: number;
  readonly at: number;
  readonly callback: () => void;
}

class FakeClock implements DesktopStateClock {
  private nowMs = 1_735_689_600_000;
  private nextId = 1;
  private readonly timers = new Map<number, ScheduledTimer>();

  now(): number {
    return this.nowMs;
  }

  schedule(delayMs: number, callback: () => void): DesktopStateTimer {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { id, at: this.nowMs + delayMs, callback });
    return {
      cancel: () => {
        this.timers.delete(id);
      },
    };
  }

  advance(ms: number): void {
    const target = this.nowMs + ms;
    let next = this.nextTimer(target);
    while (next !== null) {
      this.timers.delete(next.id);
      this.nowMs = next.at;
      next.callback();
      next = this.nextTimer(target);
    }
    this.nowMs = target;
  }

  private nextTimer(target: number): ScheduledTimer | null {
    let best: ScheduledTimer | null = null;
    for (const timer of this.timers.values()) {
      if (timer.at > target) continue;
      if (best === null || timer.at < best.at) best = timer;
    }
    return best;
  }
}

const SILENT_LOGGER: DesktopStateLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function createService(fs: MemoryFs, clock: FakeClock): DesktopStateService {
  return new DesktopStateService({
    directory: DIRECTORY,
    routes: DESKTOP_STATE_ROUTES,
    fs,
    clock,
    logger: SILENT_LOGGER,
  });
}

class LocalReads {
  blocked = false;
  private readonly restoreStorage: () => void;

  constructor() {
    const storage = window.localStorage;
    const real = storage.getItem.bind(storage);
    const readKey = (key: string): string | null => {
      if (this.blocked && DEVICE_PREFERENCE_KEYS.includes(key)) {
        throw new Error("local storage scan failed");
      }
      return real(key);
    };
    const wrapped = new Proxy(storage, {
      get(target, prop, receiver) {
        if (prop === "getItem") return readKey;
        const value = Reflect.get(target, prop, receiver);
        if (typeof value === "function") return value.bind(target);
        return value;
      },
    });
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: wrapped,
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: wrapped,
    });
    this.restoreStorage = () => {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        value: storage,
      });
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: storage,
      });
    };
  }

  stop(): void {
    this.restoreStorage();
  }
}

class HeldSave {
  value: DevicePreferenceOperation | null = null;
  private armed = false;
  private resume: (() => void) | null = null;

  arm(): void {
    this.armed = true;
    this.value = null;
    this.resume = null;
  }

  hold(value: DevicePreferenceOperation): Promise<void> {
    if (!this.armed) return Promise.resolve();
    this.value = value;
    return new Promise((resolve) => {
      this.resume = resolve;
    });
  }

  release(): void {
    const resume = this.resume;
    this.armed = false;
    this.resume = null;
    if (resume === null) throw new Error("no save is held");
    resume();
  }
}

function noHold(): Promise<void> {
  return Promise.resolve();
}

/** Holds every confirmed save until release, and keeps each operation. */
class SaveQueue {
  readonly bodies: DevicePreferenceOperation[] = [];
  armed = false;

  arm(): void {
    this.armed = true;
  }
  private held: DevicePreferenceOperation | null = null;
  private readonly waiting: Array<() => void> = [];
  private readonly arrived: Array<() => void> = [];

  hold(value: DevicePreferenceOperation): Promise<void> {
    if (!this.armed) return Promise.resolve();
    this.bodies.push(value);
    this.held = value;
    const arrived = this.arrived.splice(0);
    for (const resolve of arrived) resolve();
    return new Promise((resolve) => {
      this.waiting.push(resolve);
    });
  }

  release(): void {
    const resume = this.waiting.shift();
    if (resume === undefined) throw new Error("no save is held");
    this.held = null;
    resume();
  }

  releaseAll(): void {
    this.armed = false;
    this.held = null;
    const pending = this.waiting.splice(0);
    for (const resume of pending) resume();
  }

  async untilHeld(): Promise<DevicePreferenceOperation> {
    if (this.held !== null) return this.held;
    await new Promise<void>((resolve) => {
      this.arrived.push(resolve);
    });
    if (this.held === null) throw new Error("the save was not held");
    return this.held;
  }
}

function isJsonObject(
  value: JsonValue | undefined,
): value is { readonly [key: string]: JsonValue } {
  return (
    value !== undefined &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value)
  );
}

function recordBody(value: PreferenceRecordValue): {
  readonly [key: string]: JsonValue;
} {
  const parsed = parseJsonValue(value);
  if (!isJsonObject(parsed)) {
    throw new Error("preference record is not a JSON object");
  }
  return parsed;
}

function preferenceValue(value: unknown): PreferenceJson {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("preference value is not JSON");
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => preferenceValue(entry));
  }
  if (typeof value === "object") {
    const out: { [key: string]: PreferenceJson } = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = preferenceValue(entry);
    }
    return out;
  }
  throw new Error("preference value is not JSON");
}

function toPreferenceRecord(record: {
  readonly value: unknown;
  readonly revision: number;
}): PreferenceRecord {
  if (record.value === null) {
    return { value: null, revision: record.revision };
  }
  return { value: preferenceValue(record.value), revision: record.revision };
}

function forwardChange(
  change: DesktopStateChange,
  handler: (next: PreferenceChange) => void,
): void {
  if (change.kind === "record") {
    handler({
      kind: "record",
      requestId: change.requestId,
      id: { key: change.id.key, accountId: change.id.accountId },
      record: toPreferenceRecord(change.record),
    });
    return;
  }
  if (change.kind === "cleared") {
    handler({
      kind: "cleared",
      requestId: change.requestId,
      revision: change.revision,
    });
  }
}

class ServiceBridge implements DesktopPreferenceBridge {
  constructor(
    private readonly service: DesktopStateService,
    private readonly holdSave: (
      operation: DevicePreferenceOperation,
    ) => Promise<void>,
  ) {}

  get noticeFrom(): number {
    return this.service.publishedClearRevision();
  }

  open: DesktopPreferenceBridge["open"] = async (request) => {
    const snapshot = await this.service.open(request);
    const records: Record<string, PreferenceRecord> = {};
    for (const [key, entry] of Object.entries(snapshot.records)) {
      records[key] = toPreferenceRecord(entry);
    }
    return {
      requestId: snapshot.requestId,
      revision: snapshot.revision,
      clearRevision: snapshot.clearRevision ?? 0,
      records,
      localStorageKeys: snapshot.localStorageKeys,
      retiredKeys: snapshot.retiredKeys,
    };
  };

  setItem: DesktopPreferenceBridge["setItem"] = async (request) => {
    const { requestId, ...write } = request;
    this.writes.push(write);
    let settleWrite: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settleWrite = resolve;
    });
    this.writeSettled.push(settled);
    try {
      const result = await Promise.resolve(
        this.service.setItem({
          requestId,
          id: { key: request.id.key, accountId: request.id.accountId },
          ...(request.value === undefined
            ? {}
            : { value: recordBody(request.value) }),
          ...(request.edit === undefined ? {} : { edit: request.edit }),
          ...(request.clearRevision === undefined
            ? {}
            : { clearRevision: request.clearRevision }),
        }),
      );
      return {
        requestId: result.requestId,
        record: toPreferenceRecord(result.record),
      };
    } finally {
      settleWrite();
    }
  };

  removeItem: DesktopPreferenceBridge["removeItem"] = async (request) => {
    const result = await this.service.removeItem({
      requestId: request.requestId,
      clearRevision: request.clearRevision,
      id: { key: request.id.key, accountId: request.id.accountId },
    });
    return {
      requestId: result.requestId,
      record: toPreferenceRecord(result.record),
      removeLocalStorage: result.removeLocalStorage,
    };
  };

  saveConfirmed: DesktopPreferenceBridge["saveConfirmed"] = async (request) => {
    await this.holdSave(request.operation);
    const result = await this.service.saveConfirmed({
      requestId: request.requestId,
      id: { key: request.id.key, accountId: request.id.accountId },
      operation: request.operation,
      version: request.version,
      clearRevision: request.clearRevision,
    });
    return {
      requestId: result.requestId,
      saved: result.saved,
      ...(result.held === undefined ? {} : { held: result.held }),
      ...(result.refusal === undefined ? {} : { refusal: result.refusal }),
      record: toPreferenceRecord(result.record),
    };
  };

  setClearTime: DesktopPreferenceBridge["setClearTime"] = async (request) => {
    const result = await Promise.resolve(
      this.service.setClearTime({
        requestId: request.requestId,
        clearRevision: request.clearRevision,
        id: { key: request.id.key, accountId: request.id.accountId },
        version: request.version,
        scopeKey: request.scopeKey,
        clearedAt: request.clearedAt,
      }),
    );
    return {
      requestId: result.requestId,
      record: toPreferenceRecord(result.record),
    };
  };

  markSeen: DesktopPreferenceBridge["markSeen"] = async (request) => {
    const result = await Promise.resolve(
      this.service.markSeen({
        requestId: request.requestId,
        clearRevision: request.clearRevision,
        id: { key: request.id.key, accountId: request.id.accountId },
        version: request.version,
        markKey: request.markKey,
        seenAt: request.seenAt,
      }),
    );
    return {
      requestId: result.requestId,
      record: toPreferenceRecord(result.record),
    };
  };

  clear: DesktopPreferenceBridge["clear"] = async (request) => ({
    ...(await this.service.clear({ requestId: request.requestId })),
    admission: { admissionId: 2, accountId: null },
  });

  setPins: DesktopPreferenceBridge["setPins"] = async (request) => {
    const result = await this.service.setPins({
      requestId: request.requestId,
      clearRevision: request.clearRevision,
      id: { key: request.id.key, accountId: request.id.accountId },
      version: request.version,
      changes: request.changes,
    });
    return {
      requestId: result.requestId,
      record: toPreferenceRecord(result.record),
    };
  };

  // These windows stay signed out: no account is ever admitted.
  admission: DesktopPreferenceBridge["admission"] = () =>
    Promise.resolve({ admissionId: 1, accountId: null });

  loadAccount: DesktopPreferenceBridge["loadAccount"] = () =>
    Promise.reject(new Error("no account is admitted in this test"));

  onAdmission: DesktopPreferenceBridge["onAdmission"] = () => ({
    dispose: () => undefined,
  });

  onChange: DesktopPreferenceBridge["onChange"] = (handler) => {
    const unsubscribe = this.service.onChange((change) => {
      if (
        change.kind === "record" &&
        change.id.key === LAYOUT_KEY &&
        !this.deliverLayoutRecords
      ) {
        return;
      }
      forwardChange(change, handler);
    });
    return { dispose: unsubscribe };
  };

  /** When false, this window does not apply another window's layout record. */
  deliverLayoutRecords = true;
  readonly writes: Omit<
    Parameters<DesktopPreferenceBridge["setItem"]>[0],
    "requestId"
  >[] = [];
  /** Resolves once each `setItem` has been accepted by the service. */
  readonly writeSettled: Promise<void>[] = [];
}

function theme(id: string): ThemeDefinition {
  return {
    version: 1,
    id,
    name: id,
    appearance: "dark",
    base: "neutral",
    colors: { primary: "#123456ff" },
    syntax: null,
  };
}

function libraryHasTheme(value: unknown, id: string): boolean {
  return themeIds(value).includes(id);
}

function requireThemes(value: unknown): unknown[] {
  if (!isRecord(value) || !Array.isArray(value.themes)) {
    throw new Error("theme library record has no themes array");
  }
  return value.themes;
}

function themeIds(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.themes)) return [];
  const ids: string[] = [];
  for (const entry of value.themes) {
    if (!isRecord(entry) || typeof entry.id !== "string") continue;
    ids.push(entry.id);
  }
  return ids;
}

function jsonObject(value: unknown): { readonly [key: string]: JsonValue } {
  const decoded: unknown = JSON.parse(JSON.stringify(value));
  const parsed = parseJsonValue(decoded);
  if (!isJsonObject(parsed)) {
    throw new Error("preference record is not a JSON object");
  }
  return parsed;
}

function layoutInitializer(state: unknown, clearRevision: number) {
  return {
    id: { key: LAYOUT_KEY, accountId: null },
    admissionId: null,
    clearRevision,
    edit: { version: 10, fields: [], initialize: jsonObject(state) },
  };
}

async function fileBody(fs: MemoryFs, stem: string): Promise<unknown> {
  const raw = await fs.readFile(`${DIRECTORY}/${stem}.json`);
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !("body" in parsed)) {
    throw new Error(`${stem} envelope has no body`);
  }
  return parsed.body;
}

function persistedTabStrip(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.state)) return null;
  return textField(body.state.arrangement, "tabStripPlacement");
}

function textField(value: unknown, key: string): string | null {
  if (!isRecord(value)) return null;
  const field = value[key];
  return typeof field === "string" ? field : null;
}

function fileTreeShown(overrides: unknown): string | null {
  if (!isRecord(overrides)) return null;
  return textField(overrides.railFileTree, "shown");
}

function persistRecord(state: PreferenceRecordValue): string {
  return JSON.stringify({ state, version: 1 });
}

async function untilHydrated(hasHydrated: () => boolean): Promise<void> {
  for (let step = 0; step < 30; step += 1) {
    if (hasHydrated()) return;
    await Promise.resolve();
  }
  throw new Error("the store did not hydrate");
}

async function openWindow(
  service: DesktopStateService,
  holdSave: (operation: DevicePreferenceOperation) => Promise<void>,
): Promise<ServiceBridge> {
  const bridge = new ServiceBridge(service, holdSave);
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(bridge);
  return bridge;
}

async function awaitLayoutWrite(bridge: ServiceBridge): Promise<void> {
  const settled = bridge.writeSettled.at(-1);
  if (settled === undefined) throw new Error("the layout edit was not sent");
  await settled;
}

async function untilHeld(gate: HeldSave): Promise<void> {
  for (let step = 0; step < 30; step += 1) {
    if (gate.value !== null) return;
    await Promise.resolve();
  }
  throw new Error("the save was not held");
}

describe("desktop preference reset", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  it("drops a migrated layout on clear and hydrates the defaults after reload", async () => {
    window.localStorage.setItem(
      SETTINGS_KEY,
      persistRecord({ homeTabEnabled: false }),
    );
    window.localStorage.setItem(LEFT_PANEL_KEY, persistRecord({}));
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const bridge = await openWindow(service, noHold);
    const layout = await import("@/stores/layout/layout-store");
    await untilHydrated(() => layout.useLayoutStore.persist.hasHydrated());
    const migrated = layout.useLayoutStore.getState();
    expect(textField(migrated.arrangement, "tabStripPlacement")).toBe("top");
    expect(textField(migrated.arrangement, "sidebarSide")).toBe("left");
    expect(textField(migrated.arrangement, "sideStripView")).toBe("layered");
    expect(fileTreeShown(migrated.overrides)).toBe("shown");
    const beforeClear = layout.getLayoutSnapshot();
    expect(bridge.writes).toEqual([layoutInitializer(beforeClear, 0)]);
    await service.flush();
    expect(await fileBody(fs, "layout")).toEqual({
      version: 10,
      state: beforeClear,
    });

    const clear = await service.clear({ requestId: "clear" });
    const cleared = layout.useLayoutStore.getState();
    expect(textField(cleared.arrangement, "tabStripPlacement")).toBe("left");
    expect(textField(cleared.arrangement, "sidebarSide")).toBe("right");
    expect(textField(cleared.arrangement, "sideStripView")).toBe("activity");
    expect(fileTreeShown(cleared.overrides)).toBeNull();
    const defaults = layout.DEFAULT_LAYOUT_SNAPSHOT;
    expect(bridge.writes).toEqual([
      layoutInitializer(beforeClear, 0),
      layoutInitializer(defaults, clear.revision),
    ]);
    await service.flush();
    expect(await fileBody(fs, "layout")).toEqual({
      version: 10,
      state: defaults,
    });

    vi.resetModules();
    const reopened = await openWindow(service, noHold);
    const reloaded = await import("@/stores/layout/layout-store");
    await untilHydrated(() => reloaded.useLayoutStore.persist.hasHydrated());
    const again = reloaded.useLayoutStore.getState();
    expect(textField(again.arrangement, "tabStripPlacement")).toBe("left");
    expect(textField(again.arrangement, "sidebarSide")).toBe("right");
    expect(textField(again.arrangement, "sideStripView")).toBe("activity");
    expect(fileTreeShown(again.overrides)).toBeNull();
    expect(reopened.writes).toEqual([]);

    const restarted = createService(fs, clock);
    vi.resetModules();
    const launchedBridge = await openWindow(restarted, noHold);
    const launched = await import("@/stores/layout/layout-store");
    await untilHydrated(() => launched.useLayoutStore.persist.hasHydrated());
    expect(launchedBridge.writes).toEqual([]);
    expect(
      textField(
        launched.useLayoutStore.getState().arrangement,
        "tabStripPlacement",
      ),
    ).toBe("left");
    const written = fs.nextRename("layout.json");
    const arrangement = launched.useLayoutStore.getState().arrangement;
    launched.useLayoutStore.getState().setArrangement({
      ...arrangement,
      tabStripPlacement: "top",
    });
    await awaitLayoutWrite(launchedBridge);
    clock.advance(100);
    await written;
    expect(fs.hasFile("layout.json")).toBe(true);
    expect(persistedTabStrip(await fileBody(fs, "layout"))).toBe("top");

    vi.resetModules();
    const seen = createService(fs, clock);
    await openWindow(seen, noHold);
    const visible = await import("@/stores/layout/layout-store");
    await untilHydrated(() => visible.useLayoutStore.persist.hasHydrated());
    expect(
      textField(
        visible.useLayoutStore.getState().arrangement,
        "tabStripPlacement",
      ),
    ).toBe("top");
  });

  it("answers false for a theme save whose result arrives after a clear", async () => {
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const gate = new HeldSave();
    await openWindow(service, gate.hold.bind(gate));
    vi.resetModules();
    await openWindow(service, gate.hold.bind(gate));
    const themes = await import("@/stores/settings/theme-library-store");
    const kept = await themes.useThemeLibraryStore
      .getState()
      .saveTheme(theme(KEPT_THEME));
    expect(kept).toBe(true);
    expect(
      themes.useThemeLibraryStore.getState().themes.map((item) => item.id),
    ).toContain(KEPT_THEME);

    gate.arm();
    const pending = themes.useThemeLibraryStore
      .getState()
      .saveTheme(theme(LATER_THEME));
    await untilHeld(gate);
    const held = gate.value;
    if (held === null) throw new Error("no save is held");
    // The save names only the theme it adds; main applies it to the live library.
    expect(held.kind).toBe("theme-save");
    expect(libraryHasTheme(held, LATER_THEME)).toBe(true);

    await service.clear({ requestId: "clear" });
    expect(themes.useThemeLibraryStore.getState().themes).toEqual([]);
    gate.release();
    expect(await pending).toBe(false);
    expect(themes.useThemeLibraryStore.getState().themes).toEqual([]);
    expect(fs.hasFile("theme-library.json")).toBe(false);
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
  });

  it("resets keybindings served from local storage when a clear arrives", async () => {
    window.localStorage.setItem(
      KEYBINDING_KEY,
      JSON.stringify({
        state: { bindings: { [SIDEBAR_ACTION]: CUSTOM_CHORD } },
        version: 1,
      }),
    );
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const reads = new LocalReads();
    try {
      reads.blocked = true;
      await openWindow(service, noHold);
      reads.blocked = false;
      const keybindings = await import("@/stores/settings/keybinding-store");
      await untilHydrated(() =>
        keybindings.useKeybindingStore.persist.hasHydrated(),
      );
      expect(
        keybindings.useKeybindingStore.getState().bindings[SIDEBAR_ACTION],
      ).toBe(CUSTOM_CHORD);

      await service.clear({ requestId: "clear" });
      expect(
        keybindings.useKeybindingStore.getState().bindings[SIDEBAR_ACTION],
      ).toBe("mod+b");
      expect(fs.hasFile("keybindings.json")).toBe(false);
    } finally {
      reads.stop();
    }
  });

  it("drops a queued theme edit when another window clears, and writes no library", async () => {
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const queue = new SaveQueue();
    await openWindow(service, queue.hold.bind(queue));
    const themes = await import("@/stores/settings/theme-library-store");
    queue.arm();
    const first = themes.useThemeLibraryStore
      .getState()
      .saveTheme(theme(KEPT_THEME));
    const held = await queue.untilHeld();
    expect(libraryHasTheme(held, KEPT_THEME)).toBe(true);
    const second = themes.useThemeLibraryStore
      .getState()
      .saveTheme(theme(LATER_THEME));
    try {
      await service.clear({ requestId: "clear" });
      expect(fs.hasFile("theme-library.json")).toBe(false);
      queue.release();
      expect(await first).toBe(false);
      const secondResult = await Promise.race([
        second.then((saved) => ({ kind: "saved" as const, saved })),
        queue.untilHeld().then(() => ({ kind: "sent" as const })),
      ]);
      expect(secondResult).toEqual({ kind: "saved", saved: false });
      expect(queue.bodies).toHaveLength(1);
      expect(themes.useThemeLibraryStore.getState().themes).toEqual([]);
      expect(fs.hasFile("theme-library.json")).toBe(false);

      vi.resetModules();
      const restarted = createService(fs, clock);
      await openWindow(restarted, noHold);
      const reopened = await import("@/stores/settings/theme-library-store");
      expect(reopened.useThemeLibraryStore.getState().themes).toEqual([]);
      expect(fs.hasFile("theme-library.json")).toBe(false);
    } finally {
      queue.releaseAll();
    }
  });

  it("saves an import and a following library reset as two confirmed writes", async () => {
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const queue = new SaveQueue();
    await openWindow(service, queue.hold.bind(queue));
    const themes = await import("@/stores/settings/theme-library-store");
    queue.arm();
    const kept = themes.useThemeLibraryStore
      .getState()
      .saveTheme(theme(KEPT_THEME));
    const firstBody = await queue.untilHeld();
    expect(libraryHasTheme(firstBody, KEPT_THEME)).toBe(true);
    const imported = themes.useThemeLibraryStore
      .getState()
      .installThemes([theme(LATER_THEME)], [], null);
    const reset = themes.useThemeLibraryStore.getState().resetLibrary();
    try {
      queue.release();
      expect(await kept).toBe(true);
      const importBody = await queue.untilHeld();
      expect(importBody.kind).toBe("theme-install");
      expect(themeIds(importBody)).toEqual([LATER_THEME]);
      queue.release();
      expect(await imported).toBe(true);
      expect(themeIds(await fileBody(fs, "theme-library"))).toEqual([
        KEPT_THEME,
        LATER_THEME,
      ]);
      const resetBody = await queue.untilHeld();
      expect(resetBody).toEqual({ kind: "theme-reset" });
      queue.release();
      expect(await reset).toBe(true);
      expect(requireThemes(await fileBody(fs, "theme-library"))).toEqual([]);

      vi.resetModules();
      const restarted = createService(fs, clock);
      await openWindow(restarted, noHold);
      const reopened = await import("@/stores/settings/theme-library-store");
      expect(reopened.useThemeLibraryStore.getState().themes).toEqual([]);
    } finally {
      queue.releaseAll();
    }
  });

  it("does not let a window opening on a missing layout overwrite another window's edit", async () => {
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const bridge = await openWindow(service, noHold);
    bridge.deliverLayoutRecords = false;
    const arrangement = await import("@/lib/layout/layout-arrangement");
    const written = fs.nextRename("layout.json");
    await service.setItem({
      requestId: "other-window-layout",
      id: { key: LAYOUT_KEY, accountId: null },
      value: jsonObject({
        version: 10,
        state: {
          basePreset: "default",
          overrides: {},
          arrangement: {
            ...arrangement.DEFAULT_ARRANGEMENT,
            tabStripPlacement: "top",
          },
        },
      }),
    });
    clock.advance(100);
    await written;
    expect(persistedTabStrip(await fileBody(fs, "layout"))).toBe("top");

    const layout = await import("@/stores/layout/layout-store");
    await untilHydrated(() => layout.useLayoutStore.persist.hasHydrated());
    expect(bridge.writes).toEqual([
      layoutInitializer(layout.DEFAULT_LAYOUT_SNAPSHOT, 0),
    ]);
    await awaitLayoutWrite(bridge);
    await service.flush();
    expect(persistedTabStrip(await fileBody(fs, "layout"))).toBe("top");

    vi.resetModules();
    const restarted = createService(fs, clock);
    const reopened = await openWindow(restarted, noHold);
    const again = await import("@/stores/layout/layout-store");
    await untilHydrated(() => again.useLayoutStore.persist.hasHydrated());
    expect(
      textField(
        again.useLayoutStore.getState().arrangement,
        "tabStripPlacement",
      ),
    ).toBe("top");
    expect(reopened.writes).toEqual([]);
  });
});
