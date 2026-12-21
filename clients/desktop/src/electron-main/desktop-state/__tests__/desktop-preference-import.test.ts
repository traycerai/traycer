import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  ACCOUNT_PREFERENCE_KEYS,
  DEVICE_PREFERENCE_KEYS,
} from "@/lib/persist/routed-preference-keys";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import { useLeftPanelStore as useSeedLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useTeamHostDisclosureSeenStore } from "@/stores/hosts/team-host-disclosure-seen-store";
import { useLocalSnapshotClearStore } from "@/stores/settings/local-snapshot-clear-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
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
  nodeDesktopStateFs,
  type DesktopStateClock,
  type DesktopStateFs,
  type DesktopStateLogger,
  type DesktopStateTimer,
} from "../desktop-state-service";

const DIRECTORY = "/virtual/desktop-state";
const UNRELATED_KEY = "traycer-gui-app:tabs";
const THEME_ID = "kept-theme";
const CLEARED_AT = 1_700_000_000_000;

function deviceKey(leaf: string): string {
  const key = `traycer-gui-app:${leaf}`;
  if (!DEVICE_PREFERENCE_KEYS.includes(key)) {
    throw new Error(`missing device preference key ${key}`);
  }
  return key;
}

const SETTINGS_KEY = deviceKey("settings");
const LAYOUT_KEY = deviceKey("layout");
const LEFT_PANEL_KEY = deviceKey("left-panel");
const STAGING_KEY = "traycer-gui-app:worktree-intent-staging";
const THEME_KEY = deviceKey("theme-library");
const SEEN_KEY = deviceKey("team-host-disclosure-seen");
const CLEARS_KEY = deviceKey("local-snapshot-clears");
const SEEDED_KEYS: readonly string[] = [
  SETTINGS_KEY,
  THEME_KEY,
  LEFT_PANEL_KEY,
  SEEN_KEY,
  CLEARS_KEY,
];

interface SeededInstall {
  readonly theme: string;
  readonly themeIds: readonly string[];
  readonly sidebarWidthPx: number;
  readonly disclosureSeen: boolean;
  readonly clearedAt: number | null;
}

const SEEDED: SeededInstall = {
  theme: "dark",
  themeIds: [THEME_ID],
  sidebarWidthPx: 417,
  disclosureSeen: true,
  clearedAt: CLEARED_AT,
};

function eio(path: string): Error {
  return Object.assign(new Error(`EIO: i/o error, ${path}`), { code: "EIO" });
}

function enoent(path: string): Error {
  const error = new Error(`ENOENT: ${path}`);
  Object.defineProperty(error, "code", { value: "ENOENT" });
  return error;
}

function enospc(path: string): Error {
  return Object.assign(new Error(`ENOSPC: ${path}`), { code: "ENOSPC" });
}

/** A temp file of the import ledger, which is the only write `import.json` gets. */
function isImportTemp(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.startsWith("import.") && name.endsWith(".tmp");
}

class MemoryFs implements DesktopStateFs {
  private readonly files = new Map<string, string>();
  private readonly dirs = new Set<string>([DIRECTORY]);
  private readonly renameTargets: string[] = [];
  private readonly waiters = new Map<string, Array<() => void>>();

  async mkdir(path: string): Promise<string | undefined> {
    if (this.dirs.has(path)) return undefined;
    this.dirs.add(path);
    return path;
  }

  async readdir(path: string): Promise<readonly string[]> {
    if (this.listingFails) throw eio(path);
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
    if (
      this.unreadableFile !== null &&
      path.endsWith(`/${this.unreadableFile}`)
    ) {
      throw eio(path);
    }
    const data = this.files.get(path);
    if (data === undefined) throw enoent(path);
    return data;
  }

  async writeFile(path: string, data: string): Promise<void> {
    if (this.failImportWrites && isImportTemp(path)) throw enospc(path);
    const gate = this.writeGate;
    if (gate !== null) {
      this.writeGate = null;
      gate.started();
      await gate.release;
    }
    this.files.set(path, data);
  }

  async rename(from: string, to: string): Promise<void> {
    const data = this.files.get(from);
    if (data === undefined) throw enoent(from);
    this.files.delete(from);
    this.files.set(to, data);
    this.renameTargets.push(to);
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

  settingsImportCount(): number {
    return this.renameCount("settings");
  }

  /** Renames onto `<stem>.json`, counting an import and every later rewrite. */
  renameCount(stem: string): number {
    return this.renameTargets.filter((target) =>
      target.endsWith(`/${stem}.json`),
    ).length;
  }

  whenRenamed(target: string): Promise<void> {
    if (this.files.has(target)) return Promise.resolve();
    return new Promise((resolve) => {
      const waiting = this.waiters.get(target) ?? [];
      waiting.push(resolve);
      this.waiters.set(target, waiting);
    });
  }

  /** Resolves on the next rename onto `target`, even when that file already exists. */
  nextRename(target: string): Promise<void> {
    return new Promise((resolve) => {
      const waiting = this.waiters.get(target) ?? [];
      waiting.push(resolve);
      this.waiters.set(target, waiting);
    });
  }

  /**
   * The next `writeFile` pauses until `release`. `started` resolves once that
   * write has begun, which is after a scan has classified its keys.
   */
  holdNextWrite(): {
    readonly started: Promise<void>;
    readonly release: () => void;
  } {
    let started: () => void = () => undefined;
    let release: () => void = () => undefined;
    const startedPromise = new Promise<void>((resolve) => {
      started = resolve;
    });
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.writeGate = { started, release: releasePromise };
    return {
      started: startedPromise,
      release: () => {
        this.writeGate = null;
        release();
      },
    };
  }

  private writeGate: {
    readonly started: () => void;
    readonly release: Promise<void>;
  } | null = null;

  /** A file name every read of fails with EIO, or `null`. */
  unreadableFile: string | null = null;
  /** Every folder listing fails with EIO. */
  listingFails = false;
  /** Writes of the import ledger's temp file fail with ENOSPC. */
  failImportWrites = false;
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
    for (const waiter of [...this.scheduleWaiters]) waiter(delayMs);
    return {
      cancel: () => {
        this.timers.delete(id);
      },
    };
  }

  /** Resolves when a timer of exactly `delayMs` is scheduled. */
  whenScheduled(delayMs: number): Promise<void> {
    return this.whenScheduledCount(delayMs, 1);
  }

  /** Resolves when a timer of exactly `delayMs` has been scheduled `count` times. */
  whenScheduledCount(delayMs: number, count: number): Promise<void> {
    let seen = 0;
    return new Promise((resolve) => {
      const waiter = (delay: number): void => {
        if (delay !== delayMs) return;
        seen += 1;
        if (seen < count) return;
        this.scheduleWaiters.delete(waiter);
        resolve();
      };
      this.scheduleWaiters.add(waiter);
    });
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

  private readonly scheduleWaiters = new Set<(delayMs: number) => void>();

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
  return createServiceAt(DIRECTORY, fs, clock);
}

function createServiceAt(
  directory: string,
  fs: DesktopStateFs,
  clock: FakeClock,
): DesktopStateService {
  return new DesktopStateService({
    directory,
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
    // jsdom's Storage ignores defineProperty on getItem, so the window's
    // localStorage is replaced with a proxy that can throw for device keys.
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

interface HeldSave {
  readonly operation: DevicePreferenceOperation;
  readonly resume: () => void;
}

class SaveGate {
  private armed = false;
  private waiting: HeldSave[] = [];
  private opened: (() => void) | null = null;

  arm(): Promise<void> {
    this.armed = true;
    this.waiting = [];
    return new Promise((resolve) => {
      this.opened = () => {
        this.opened = null;
        resolve();
      };
    });
  }

  hold(operation: DevicePreferenceOperation): Promise<void> {
    if (!this.armed) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiting.push({ operation, resume: resolve });
      if (this.waiting.length < 2 || this.opened === null) return;
      const open = this.opened;
      this.opened = null;
      open();
    });
  }

  /** Let the held save of `kind` through. */
  release(kind: DevicePreferenceOperation["kind"]): void {
    const index = this.waiting.findIndex(
      (item) => item.operation.kind === kind,
    );
    if (index < 0) throw new Error("no held save matches");
    const removed = this.waiting.splice(index, 1);
    const item = removed[0];
    if (item === undefined) throw new Error("no held save matches");
    if (this.waiting.length === 0) this.armed = false;
    item.resume();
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
  if (change.kind === "ledger-ready") {
    handler(change);
    return;
  }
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
    return;
  }
  if (change.kind === "retired") {
    handler({ kind: "retired", keys: change.keys });
  }
}

/** Set around one `openWindow` when a test must see the report reach `service.open`. */
let nextOpenReport: ((report: { readonly kind: string }) => void) | null = null;

class ServiceBridge implements DesktopPreferenceBridge {
  constructor(
    private readonly service: DesktopStateService,
    private readonly gate: SaveGate,
    private readonly recordKeys: string[],
  ) {}

  get noticeFrom(): number {
    return this.service.publishedClearRevision();
  }

  open: DesktopPreferenceBridge["open"] = async (request) => {
    nextOpenReport?.(request.importReport);
    const snapshot = await this.service.open(request);
    const records: Record<string, PreferenceRecord> = {};
    for (const [key, record] of Object.entries(snapshot.records)) {
      records[key] = toPreferenceRecord(record);
    }
    return {
      ...snapshot,
      requestId: snapshot.requestId,
      revision: snapshot.revision,
      records,
      localStorageKeys: snapshot.localStorageKeys,
      retiredKeys: snapshot.retiredKeys,
    };
  };

  setItem: DesktopPreferenceBridge["setItem"] = async (request) => {
    this.sentKeys.push(request.id.key);
    let settleWrite: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      settleWrite = resolve;
    });
    this.writeSettled.push(settled);
    try {
      const result = await Promise.resolve(
        this.service.setItem({
          requestId: request.requestId,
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
    this.removedKeys.push(request.id.key);
    const result = await this.service.removeItem({
      requestId: request.requestId,
      clearRevision: 0,
      id: { key: request.id.key, accountId: request.id.accountId },
    });
    return {
      requestId: result.requestId,
      record: toPreferenceRecord(result.record),
      removeLocalStorage: result.removeLocalStorage,
    };
  };

  saveConfirmed: DesktopPreferenceBridge["saveConfirmed"] = async (request) => {
    await this.gate.hold(request.operation);
    const result = await this.service.saveConfirmed({
      requestId: request.requestId,
      id: { key: request.id.key, accountId: request.id.accountId },
      operation: request.operation,
      version: request.version,
      clearRevision: request.clearRevision,
    });
    return {
      ...result,
      record: toPreferenceRecord(result.record),
    };
  };

  setClearTime: DesktopPreferenceBridge["setClearTime"] = async (request) => {
    const result = await Promise.resolve(
      this.service.setClearTime({
        requestId: request.requestId,
        clearRevision: 0,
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
        clearRevision: 0,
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
      clearRevision: 0,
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
      if (change.kind === "record") this.recordKeys.push(change.id.key);
      if (change.kind === "cleared" && this.holdCleared) {
        this.queuedCleared.push(() => {
          forwardChange(change, handler);
        });
        const waiting = this.clearedWaiter;
        this.clearedWaiter = null;
        if (waiting !== null) waiting();
        return;
      }
      forwardChange(change, handler);
    });
    return { dispose: unsubscribe };
  };

  /** Resolves once each `setItem` has been accepted by the service. */
  readonly writeSettled: Promise<void>[] = [];
  /** When set, a `cleared` notice waits until `releaseCleared`. */
  holdCleared = false;
  readonly sentKeys: string[] = [];
  readonly removedKeys: string[] = [];
  private readonly queuedCleared: Array<() => void> = [];
  private clearedWaiter: (() => void) | null = null;

  whenClearedHeld(): Promise<void> {
    if (this.queuedCleared.length > 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.clearedWaiter = resolve;
    });
  }

  releaseCleared(): void {
    const queued = this.queuedCleared.splice(0);
    for (const deliver of queued) deliver();
  }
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

async function openWindow(
  service: DesktopStateService,
  gate: SaveGate,
): Promise<ServiceBridge> {
  const bridge = new ServiceBridge(service, gate, []);
  const preferences = await import("@/lib/persist/preference-storage");
  await preferences.openDesktopPreferences(bridge);
  return bridge;
}

async function readInstall(): Promise<SeededInstall> {
  const settings = await import("@/stores/settings/settings-store");
  const themes = await import("@/stores/settings/theme-library-store");
  const panel = await import("@/stores/epics/left-panel-store");
  const seen = await import("@/stores/hosts/team-host-disclosure-seen-store");
  const clears = await import("@/stores/settings/local-snapshot-clear-store");
  await settings.useSettingsStore.persist.rehydrate();
  await panel.useLeftPanelStore.persist.rehydrate();
  await seen.useTeamHostDisclosureSeenStore.persist.rehydrate();
  await clears.useLocalSnapshotClearStore.persist.rehydrate();
  return {
    theme: settings.useSettingsStore.getState().theme,
    themeIds: themes.useThemeLibraryStore
      .getState()
      .themes.map((item) => item.id),
    sidebarWidthPx: panel.useLeftPanelStore.getState().sidebarWidthPx,
    disclosureSeen: seen.teamHostDisclosureSeen(
      seen.useTeamHostDisclosureSeenStore.getState().seen,
      "alice",
      "host-1",
    ),
    clearedAt: clears.localSnapshotsClearedAt(
      clears.useLocalSnapshotClearStore.getState().clearedAtByScope,
      "user-1",
      "host-1",
    ),
  };
}

function seededLocalValues(): (string | null)[] {
  return SEEDED_KEYS.map((key) => window.localStorage.getItem(key));
}

async function fileBody(fs: MemoryFs, stem: string): Promise<unknown> {
  return envelopeBody(fs, join(DIRECTORY, `${stem}.json`));
}

async function envelopeBody(
  fs: DesktopStateFs,
  path: string,
): Promise<unknown> {
  const raw = await fs.readFile(path);
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || !("body" in parsed)) {
    throw new Error(`${path} envelope has no body`);
  }
  return parsed.body;
}

function settingsTheme(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.state)) return null;
  return typeof body.state.theme === "string" ? body.state.theme : null;
}

function bodyHasTheme(body: unknown, id: string): boolean {
  if (!isRecord(body) || !Array.isArray(body.themes)) return false;
  return body.themes.some((entry) => isRecord(entry) && entry.id === id);
}

function libraryVersion(body: unknown): number | null {
  if (!isRecord(body)) return null;
  return typeof body.version === "number" ? body.version : null;
}

function selectedDark(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.selected)) return null;
  const dark = body.selected.dark;
  return typeof dark === "string" ? dark : null;
}

function contrastOf(body: unknown): number | null {
  if (!isRecord(body)) return null;
  return typeof body.contrast === "number" ? body.contrast : null;
}

function recordState(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body) || !isRecord(body.state)) return null;
  return body.state;
}

function bodyHasMark(body: unknown, viewer: string, subject: string): boolean {
  const state = recordState(body);
  if (state === null || !isRecord(state.seen)) return false;
  return Object.hasOwn(state.seen, `${viewer}\u0000${subject}`);
}

function scopeTime(body: unknown, scope: string): number | null {
  const state = recordState(body);
  if (state === null || !isRecord(state.clearedAtByScope)) return null;
  const value = state.clearedAtByScope[scope];
  return typeof value === "number" ? value : null;
}

function poisonDeviceKeys(): void {
  for (const key of DEVICE_PREFERENCE_KEYS) {
    window.localStorage.setItem(key, JSON.stringify({ poison: true }));
  }
}

interface MemberWindow {
  markSeen: (viewer: string, host: string) => void;
  seen: (viewer: string, host: string) => boolean;
  whenSeen: (viewer: string, host: string) => Promise<void>;
  markCleared: (user: string, host: string, at: number) => void;
  clearedAt: (user: string, host: string) => number | null;
  whenCleared: (user: string, host: string, at: number) => Promise<void>;
}

function whenTrue(
  subscribe: (listener: () => void) => () => void,
  ready: () => boolean,
): Promise<void> {
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = subscribe(() => {
      if (!ready()) return;
      stop();
      resolve();
    });
    if (ready()) {
      stop();
      resolve();
    }
  });
}

async function loadMemberWindow(): Promise<MemberWindow> {
  const seen = await import("@/stores/hosts/team-host-disclosure-seen-store");
  const clears = await import("@/stores/settings/local-snapshot-clear-store");
  await seen.useTeamHostDisclosureSeenStore.persist.rehydrate();
  await clears.useLocalSnapshotClearStore.persist.rehydrate();
  const seenNow = (viewer: string, host: string): boolean =>
    seen.teamHostDisclosureSeen(
      seen.useTeamHostDisclosureSeenStore.getState().seen,
      viewer,
      host,
    );
  const clearedNow = (user: string, host: string): number | null =>
    clears.localSnapshotsClearedAt(
      clears.useLocalSnapshotClearStore.getState().clearedAtByScope,
      user,
      host,
    );
  return {
    markSeen: (viewer, host) => {
      seen.useTeamHostDisclosureSeenStore.getState().markSeen(viewer, host);
    },
    seen: seenNow,
    whenSeen: (viewer, host) =>
      whenTrue(
        (listener) => seen.useTeamHostDisclosureSeenStore.subscribe(listener),
        () => seenNow(viewer, host),
      ),
    markCleared: (user, host, at) => {
      clears.useLocalSnapshotClearStore
        .getState()
        .markCleared(user, host, at, 0);
    },
    clearedAt: clearedNow,
    whenCleared: (user, host, at) =>
      whenTrue(
        (listener) => clears.useLocalSnapshotClearStore.subscribe(listener),
        () => clearedNow(user, host) === at,
      ),
  };
}

/** The open deadline in `desktop-state-service.ts` (`OPEN_IMPORT_WAIT_MS`). */
const OPEN_IMPORT_WAIT_MS = 2_000;

function dispatchStorage(key: string): void {
  // `storageArea` has to be a real Storage. A scan stands in a proxy, and the
  // listener reads only the key.
  window.dispatchEvent(
    new StorageEvent("storage", {
      key,
      newValue: window.localStorage.getItem(key),
    }),
  );
}

async function servesLocal(key: string): Promise<boolean> {
  const preferences = await import("@/lib/persist/preference-storage");
  return preferences.preferenceStorage.servesFromLocalStorage(key);
}

async function rehydratedTheme(): Promise<string> {
  const settings = await import("@/stores/settings/settings-store");
  await settings.useSettingsStore.persist.rehydrate();
  return settings.useSettingsStore.getState().theme;
}

const USER_COMPLETED_AT = 1_711_111_111_111;
const ONBOARDING_KEY = deviceKey("onboarding");

function recordEnvelope(body: unknown, imported: boolean): string {
  const envelope = imported
    ? { formatVersion: 1, imported: true, body }
    : { formatVersion: 1, body };
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

function settingsRecord(theme: string): {
  readonly version: number;
  readonly state: { readonly theme: string };
} {
  return { version: 1, state: { theme } };
}

async function plant(fs: MemoryFs, name: string, text: string): Promise<void> {
  await fs.writeFile(`${DIRECTORY}/${name}`, text);
}

async function fileText(fs: MemoryFs, name: string): Promise<string> {
  return fs.readFile(`${DIRECTORY}/${name}`);
}

async function fileImported(fs: MemoryFs, stem: string): Promise<boolean> {
  const raw = await fs.readFile(`${DIRECTORY}/${stem}.json`);
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error(`${stem} envelope is not an object`);
  return parsed.imported === true;
}

async function ledgerKeys(fs: MemoryFs): Promise<readonly string[]> {
  if (!fs.hasFile("import.json")) return [];
  const body = await fileBody(fs, "import");
  if (!Array.isArray(body)) throw new Error("import.json body is not a list");
  const keys: string[] = [];
  for (const entry of body) {
    if (typeof entry !== "string") {
      throw new Error("import.json body is not a list of keys");
    }
    keys.push(entry);
  }
  return keys;
}

function completedAtOf(body: unknown): number | null {
  if (!isRecord(body) || !isRecord(body.state)) return null;
  const completedAt = body.state.completedAt;
  return typeof completedAt === "number" ? completedAt : null;
}

async function writeOnboardingDefault(
  service: DesktopStateService,
): Promise<void> {
  const store = await import("@/stores/onboarding/onboarding-store");
  store.useOnboardingStore.getState().restart();
  await service.flush();
}

async function readOnboardingCompletedAt(): Promise<number | null> {
  const store = await import("@/stores/onboarding/onboarding-store");
  await store.useOnboardingStore.persist.rehydrate();
  return store.useOnboardingStore.getState().completedAt;
}

async function finishedOnboardingRecord(): Promise<string> {
  const store = await import("@/stores/onboarding/onboarding-store");
  return JSON.stringify({
    state: { completedAt: USER_COMPLETED_AT },
    version: store.ONBOARDING_PERSIST_VERSION,
  });
}

/**
 * Open while the ledger write cannot finish. The open waits out its deadline
 * once the import's records are on disk; a fresh clock is required because
 * that wait also arms the ledger's retry.
 */
async function openWithUncommittedLedger(
  fs: MemoryFs,
  clock: FakeClock,
): Promise<DesktopStateService> {
  const service = createService(fs, clock);
  const deadline = clock.whenScheduledCount(OPEN_IMPORT_WAIT_MS, 2);
  const opening = openWindow(service, new SaveGate());
  await deadline;
  clock.advance(OPEN_IMPORT_WAIT_MS);
  await opening;
  return service;
}

describe("desktop preference import", () => {
  const legacyInstall = new Map<string, string>();

  beforeAll(async () => {
    // The collection-time stores write the fixture once. Each test opens
    // separate renderer stores over its own copy of these legacy records.
    window.localStorage.clear();
    useSettingsStore.getState().setTheme("dark");
    const saved = await useThemeLibraryStore
      .getState()
      .saveTheme(theme(THEME_ID));
    if (!saved) throw new Error("the theme was not saved");
    useSeedLeftPanelStore.getState().setSidebarWidthPx(SEEDED.sidebarWidthPx);
    useTeamHostDisclosureSeenStore.getState().markSeen("alice", "host-1");
    useLocalSnapshotClearStore
      .getState()
      .markCleared("user-1", "host-1", CLEARED_AT, 0);
    for (const key of SEEDED_KEYS) {
      const value = window.localStorage.getItem(key);
      if (value === null) throw new Error(`missing legacy fixture for ${key}`);
      legacyInstall.set(key, value);
    }
  });

  beforeEach(() => {
    window.localStorage.clear();
    vi.resetModules();
  });

  function seedInstall(): void {
    for (const [key, value] of legacyInstall) {
      window.localStorage.setItem(key, value);
    }
  }

  it("opens today's local records from files and drops the retired keys", async () => {
    window.localStorage.setItem(UNRELATED_KEY, "leave-me");
    seedInstall();
    const fs = new MemoryFs();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await readInstall()).toEqual(SEEDED);
    expect(seededLocalValues()).toEqual([null, null, null, null, null]);
    expect(window.localStorage.getItem(UNRELATED_KEY)).toBe("leave-me");
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(bodyHasTheme(await fileBody(fs, "theme-library"), THEME_ID)).toBe(
      true,
    );
  });

  it("imports a 1.5.x profile that used terminal agents without what only they kept", async () => {
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        version: 1,
        state: { theme: "dark", composerMode: "terminal" },
      }),
    );
    window.localStorage.setItem(
      LEFT_PANEL_KEY,
      JSON.stringify({
        version: 3,
        state: {
          chatFilterByEpicId: {
            terminals: { origin: "tui", ownership: "all" },
            mine: { origin: "tui", ownership: "mine" },
          },
        },
      }),
    );
    const fs = new MemoryFs();
    const service = createService(fs, new FakeClock());
    await openWindow(service, new SaveGate());

    const { useSettingsStore } =
      await import("@/stores/settings/settings-store");
    const { useLeftPanelStore } =
      await import("@/stores/epics/left-panel-store");
    await useSettingsStore.persist.rehydrate();
    await useLeftPanelStore.persist.rehydrate();
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(useLeftPanelStore.getState().chatFilterByEpicId).toEqual({
      mine: { ownership: "mine" },
    });
    expect(recordState(await fileBody(fs, "settings"))).toEqual({
      theme: "dark",
    });
    expect(recordState(await fileBody(fs, "left-panel"))).toEqual({
      chatFilterByEpicId: { mine: { ownership: "mine" } },
    });

    const intent = {
      entries: [
        {
          kind: "local",
          workspacePath: "/repo",
          repoIdentifier: null,
          isPrimary: true,
        },
      ],
    };
    const account = await service.loadAccount({
      requestId: "load",
      accountId: "alice",
      importReport: {
        kind: "complete",
        values: {
          [STAGING_KEY]: JSON.stringify({
            version: 2,
            state: {
              intentByKey: {
                "owner:host:epic:chat:chat-1": intent,
                "owner:host:0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90:chat:0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation":
                  intent,
                "owner:host:epic:terminal-agent:agent-1": intent,
              },
            },
          }),
        },
      },
      emailImport: null,
      admit: () => true,
      stillAdmitted: () => true,
    });
    expect(recordState(account?.records[STAGING_KEY]?.value)).toEqual({
      intentByKey: {
        "owner:host:epic:chat:chat-1": intent,
        "owner:host:0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90:chat:c8f38387-e5f8-5019-8f4f-a609a3f4f27e":
          intent,
      },
    });
  });

  it.each(["held", "refused", "collision"])(
    "publishes an imported phase pick only after its %s account write commits",
    async (mode) => {
      const fs = new MemoryFs();
      const clock = new FakeClock();
      const service = createService(fs, clock);
      await service.load();
      const task = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90";
      const old =
        "owner:host:" + task + ":chat:" + task + "-phase-conversation";
      const target =
        "owner:host:" + task + ":chat:c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
      const pick = {
        entries: [
          {
            kind: "local",
            workspacePath: "/repo",
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      };
      const bucket = JSON.stringify({
        version: 2,
        state: {
          intentByKey: {
            [old]: pick,
            ...(mode === "collision" && {
              [target]: {
                entries: [{ ...pick.entries[0], workspacePath: "/chosen" }],
              },
            }),
          },
          consumeIdBySlot: { [old]: "guard" },
        },
      });
      const request = {
        requestId: "phase",
        accountId: "alice",
        importReport: {
          kind: "complete" as const,
          values: { [STAGING_KEY]: bucket },
        },
        emailImport: null,
        admit: () => true,
        stillAdmitted: () => true,
      };
      const notices: unknown[] = [];
      service.onChange((change) => {
        if (change.kind === "record" && change.id.key === STAGING_KEY)
          notices.push(change.record.value);
      });
      const held = mode !== "refused" ? fs.holdNextWrite() : null;
      const write = fs.writeFile.bind(fs);
      let refusing = mode === "refused";
      const spy = vi
        .spyOn(fs, "writeFile")
        .mockImplementation(async (path, body) => {
          if (refusing && path.includes("worktree-intent-staging"))
            throw enospc(path);
          return write(path, body);
        });
      const deadline = clock.whenScheduledCount(
        OPEN_IMPORT_WAIT_MS,
        held ? 1 : 2,
      );
      const opening = service.loadAccount(request);
      try {
        await deadline;
        if (held) await held.started;
        clock.advance(OPEN_IMPORT_WAIT_MS);
        const before = await opening;
        expect(before?.records[STAGING_KEY]?.value).toBeNull();
        expect(notices).toEqual([]);
        expect(
          (await fs.readdir(DIRECTORY)).some(
            (file) =>
              file.startsWith("worktree-intent-staging.") &&
              file.endsWith(".json"),
          ),
        ).toBe(false);
      } finally {
        refusing = false;
        held?.release();
        spy.mockRestore();
      }
      await service.flush();
      const file = (await fs.readdir(DIRECTORY)).find(
        (file) =>
          file.startsWith("worktree-intent-staging.") && file.endsWith(".json"),
      );
      if (!file) throw new Error("Missing committed staging record");
      const saved = await envelopeBody(fs, join(DIRECTORY, file));
      expect(recordState(saved)).toEqual({
        intentByKey: {
          [target]:
            mode === "collision"
              ? { entries: [{ ...pick.entries[0], workspacePath: "/chosen" }] }
              : pick,
        },
        consumeIdBySlot: mode === "collision" ? {} : { [target]: "guard" },
      });
      expect(notices).toEqual([saved]);
      const reopened = createService(fs, new FakeClock());
      await reopened.load();
      const loaded = await reopened.loadAccount({
        ...request,
        requestId: "reopen",
        importReport: { kind: "complete", values: {} },
      });
      expect(loaded?.records[STAGING_KEY]?.value).toEqual(saved);
    },
  );

  it("serves the same records from files when local storage is cleared", async () => {
    seedInstall();
    const fs = new MemoryFs();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    window.localStorage.clear();
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await readInstall()).toEqual(SEEDED);
  });

  it("stays on local storage when the scan fails, then imports on the next launch", async () => {
    seedInstall();
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const reads = new LocalReads();
    try {
      reads.blocked = true;
      await openWindow(createService(fs, clock), new SaveGate());
      reads.blocked = false;
      expect(await readInstall()).toEqual(SEEDED);
      expect(fs.hasFile("settings.json")).toBe(false);
      vi.resetModules();
      await openWindow(createService(fs, clock), new SaveGate());
      expect(await readInstall()).toEqual(SEEDED);
      expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
      expect(fs.hasFile("settings.json")).toBe(true);
    } finally {
      reads.stop();
    }
  });

  it("keeps a failed scan's keys in local storage when another window's scan completes", async () => {
    seedInstall();
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const reads = new LocalReads();
    try {
      reads.blocked = true;
      await openWindow(service, new SaveGate());
      reads.blocked = false;
      const preferencesA = await import("@/lib/persist/preference-storage");
      const settingsA = await import("@/stores/settings/settings-store");
      await settingsA.useSettingsStore.persist.rehydrate();
      expect(settingsA.useSettingsStore.getState().theme).toBe("dark");
      expect(
        preferencesA.preferenceStorage.servesFromLocalStorage(SETTINGS_KEY),
      ).toBe(true);

      vi.resetModules();
      await openWindow(service, new SaveGate());
      const settingsB = await import("@/stores/settings/settings-store");
      await settingsB.useSettingsStore.persist.rehydrate();
      expect(await servesLocal(SETTINGS_KEY)).toBe(true);
      expect(
        preferencesA.preferenceStorage.servesFromLocalStorage(SETTINGS_KEY),
      ).toBe(true);
      expect(settingsB.useSettingsStore.getState().theme).toBe("dark");
      expect(fs.hasFile("settings.json")).toBe(false);

      settingsA.useSettingsStore.getState().setTheme("light");
      expect(settingsA.useSettingsStore.getState().theme).toBe("light");
      dispatchStorage(SETTINGS_KEY);
      await whenTrue(
        (listener) => settingsB.useSettingsStore.subscribe(listener),
        () => settingsB.useSettingsStore.getState().theme === "light",
      );
      expect(settingsB.useSettingsStore.getState().theme).toBe("light");

      vi.resetModules();
      await openWindow(createService(fs, clock), new SaveGate());
      expect(await rehydratedTheme()).toBe("light");
    } finally {
      reads.stop();
    }
  });

  it("finishes an import already in flight when a failed scan arrives", async () => {
    seedInstall();
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const held = fs.holdNextWrite();
    const importing = openWindow(service, new SaveGate());
    const reads = new LocalReads();
    try {
      await held.started;
      reads.blocked = true;
      vi.resetModules();
      let markFailed: () => void = () => undefined;
      const failedScan = new Promise<void>((resolve) => {
        markFailed = resolve;
      });
      nextOpenReport = (report) => {
        if (report.kind === "failed") markFailed();
      };
      const openingA = openWindow(service, new SaveGate());
      await failedScan;
      nextOpenReport = null;
      held.release();
      await importing;
      await openingA;
      reads.blocked = false;
      expect(await servesLocal(SETTINGS_KEY)).toBe(false);
      expect(await rehydratedTheme()).toBe("dark");

      vi.resetModules();
      await openWindow(service, new SaveGate());
      expect(await servesLocal(SETTINGS_KEY)).toBe(false);
      expect(await rehydratedTheme()).toBe("dark");

      vi.resetModules();
      await openWindow(createService(fs, clock), new SaveGate());
      expect(await rehydratedTheme()).toBe("dark");
      expect(fs.hasFile("settings.json")).toBe(true);
    } finally {
      nextOpenReport = null;
      held.release();
      reads.stop();
    }
  });

  it("freezes an undecided key when a complete open hits its deadline", async () => {
    seedInstall();
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    await service.load();
    const held = fs.holdNextWrite();
    const removal = service.removeItem({
      requestId: "preceding-turn",
      clearRevision: 0,
      id: { key: LAYOUT_KEY, accountId: null },
    });
    await held.started;
    const deadline = clock.whenScheduled(OPEN_IMPORT_WAIT_MS);
    const openingB = openWindow(service, new SaveGate());
    await deadline;
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await openingB;
    const settingsB = await import("@/stores/settings/settings-store");
    await settingsB.useSettingsStore.persist.rehydrate();
    expect(await servesLocal(SETTINGS_KEY)).toBe(true);
    expect(await servesLocal(LAYOUT_KEY)).toBe(false);
    expect(settingsB.useSettingsStore.getState().theme).toBe("dark");

    const drained = service.flush();
    held.release();
    await removal;
    await drained;

    vi.resetModules();
    await openWindow(service, new SaveGate());
    expect(await servesLocal(SETTINGS_KEY)).toBe(true);
    expect(await servesLocal(LAYOUT_KEY)).toBe(false);

    settingsB.useSettingsStore.getState().setTheme("light");
    expect(window.localStorage.getItem(SETTINGS_KEY)).toContain("light");
    vi.resetModules();
    await openWindow(createService(fs, clock), new SaveGate());
    expect(await rehydratedTheme()).toBe("light");
  });

  it("serves an unmarked file when a complete open hits its deadline, and keeps that window's edit", async () => {
    const fs = new MemoryFs();
    const writing = createService(fs, new FakeClock());
    await openWindow(writing, new SaveGate());
    const settings = await import("@/stores/settings/settings-store");
    await settings.useSettingsStore.persist.rehydrate();
    settings.useSettingsStore.getState().setTheme("dark");
    await writing.flush();
    expect(await fileImported(fs, "settings")).toBe(false);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();

    vi.resetModules();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    await service.load();
    const held = fs.holdNextWrite();
    const removal = service.removeItem({
      requestId: "preceding-turn",
      clearRevision: 0,
      id: { key: LAYOUT_KEY, accountId: null },
    });
    await held.started;
    const deadline = clock.whenScheduled(OPEN_IMPORT_WAIT_MS);
    const opening = openWindow(service, new SaveGate());
    await deadline;
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await opening;
    expect(await servesLocal(LEFT_PANEL_KEY)).toBe(true);
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    const opened = await import("@/stores/settings/settings-store");
    await opened.useSettingsStore.persist.rehydrate();
    expect(opened.useSettingsStore.getState().theme).toBe("dark");
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await fileImported(fs, "settings")).toBe(false);

    opened.useSettingsStore.getState().setTheme("light");
    const drained = service.flush();
    held.release();
    await removal;
    await drained;
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("light");
    expect(await fileImported(fs, "settings")).toBe(false);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
    const writes = fs.renameCount("settings");

    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await rehydratedTheme()).toBe("light");
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("light");
    expect(fs.renameCount("settings")).toBe(writes);
  });

  it("a clear in a failed-scan launch drops the edit made before the notice", async () => {
    seedInstall();
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    const reads = new LocalReads();
    try {
      reads.blocked = true;
      const bridgeA = await openWindow(service, new SaveGate());
      reads.blocked = false;
      const settingsA = await import("@/stores/settings/settings-store");
      await settingsA.useSettingsStore.persist.rehydrate();
      expect(settingsA.useSettingsStore.getState().theme).toBe("dark");

      vi.resetModules();
      const bridgeB = await openWindow(service, new SaveGate());
      const settingsB = await import("@/stores/settings/settings-store");
      await settingsB.useSettingsStore.persist.rehydrate();
      expect(settingsB.useSettingsStore.getState().theme).toBe("dark");

      bridgeA.holdCleared = true;
      bridgeB.holdCleared = true;
      const heardA = bridgeA.whenClearedHeld();
      const heardB = bridgeB.whenClearedHeld();
      const clearing = service.clear({ requestId: "clear-launch" });
      await heardA;
      await heardB;
      settingsA.useSettingsStore.getState().setTheme("light");
      expect(settingsA.useSettingsStore.getState().theme).toBe("light");
      bridgeA.releaseCleared();
      bridgeB.releaseCleared();
      await clearing;
      expect(settingsA.useSettingsStore.getState().theme).toBe("system");
      expect(settingsB.useSettingsStore.getState().theme).toBe("system");
      expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();

      vi.resetModules();
      await openWindow(createService(fs, clock), new SaveGate());
      expect(await rehydratedTheme()).toBe("system");

      const written = fs.nextRename(`${DIRECTORY}/settings.json`);
      settingsA.useSettingsStore.getState().setTheme("light");
      window.localStorage.clear();
      if (bridgeA.sentKeys.includes(SETTINGS_KEY)) {
        const settled = bridgeA.writeSettled.at(-1);
        if (settled === undefined) {
          throw new Error("the settings edit was not sent");
        }
        await settled;
        clock.advance(100);
        await written;
      }
      vi.resetModules();
      await openWindow(createService(fs, clock), new SaveGate());
      expect(await rehydratedTheme()).toBe("light");
    } finally {
      reads.stop();
    }
  });

  it("saves a confirmed theme from a failed-scan window into local storage", async () => {
    const fs = new MemoryFs();
    const reads = new LocalReads();
    try {
      reads.blocked = true;
      await openWindow(createService(fs, new FakeClock()), new SaveGate());
      reads.blocked = false;
      expect(await servesLocal(THEME_KEY)).toBe(true);
      const themes = await import("@/stores/settings/theme-library-store");
      const saved = await themes.useThemeLibraryStore
        .getState()
        .saveTheme(theme(THEME_ID));
      expect(saved).toBe(true);
      expect(
        themes.useThemeLibraryStore.getState().themes.map((item) => item.id),
      ).toEqual([THEME_ID]);
      const stored: unknown = JSON.parse(
        window.localStorage.getItem(THEME_KEY) ?? "null",
      );
      expect(bodyHasTheme(stored, THEME_ID)).toBe(true);
      expect(fs.hasFile("theme-library.json")).toBe(false);
    } finally {
      reads.stop();
    }
  });

  it("a local-storage remove stays in the browser and the next edit is imported", async () => {
    seedInstall();
    const fs = new MemoryFs();
    const service = createService(fs, new FakeClock());
    const reads = new LocalReads();
    try {
      reads.blocked = true;
      const bridgeA = await openWindow(service, new SaveGate());
      reads.blocked = false;
      const preferencesA = await import("@/lib/persist/preference-storage");
      const settingsA = await import("@/stores/settings/settings-store");
      await settingsA.useSettingsStore.persist.rehydrate();
      expect(settingsA.useSettingsStore.getState().theme).toBe("dark");

      vi.resetModules();
      const bridgeB = await openWindow(service, new SaveGate());

      preferencesA.preferenceStorage.removeItem(SETTINGS_KEY);
      // The key stays in Local Storage: nothing is sent or retired, and the
      // browser copy is gone at once, for other windows' storage events.
      expect(
        preferencesA.preferenceStorage.servesFromLocalStorage(SETTINGS_KEY),
      ).toBe(true);
      expect(bridgeA.removedKeys).toEqual([]);
      expect(bridgeB.removedKeys).toEqual([]);
      expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();

      settingsA.useSettingsStore.getState().setTheme("light");
      expect(window.localStorage.getItem(SETTINGS_KEY)).toContain("light");
      expect(fs.hasFile("settings.json")).toBe(false);

      // Not retired, so a fresh launch imports what Local Storage holds now.
      vi.resetModules();
      await openWindow(createService(fs, new FakeClock()), new SaveGate());
      expect(await rehydratedTheme()).toBe("light");
    } finally {
      reads.stop();
    }
  });

  it("holds both windows off a retired legacy bucket when a clear is refused", async () => {
    const panel = JSON.stringify({
      state: { sidebarWidthPx: 403 },
      version: 0,
    });
    const fs = new MemoryFs();
    const clock = new FakeClock();
    window.localStorage.setItem(LEFT_PANEL_KEY, panel);
    const earlier = createService(fs, clock);
    await openWindow(earlier, new SaveGate());
    await earlier.removeItem({
      requestId: "earlier-delete",
      clearRevision: 0,
      id: { key: LEFT_PANEL_KEY, accountId: null },
    });
    // A window which was closed for the delete can still report the old bucket.
    window.localStorage.setItem(LEFT_PANEL_KEY, panel);

    vi.resetModules();
    fs.unreadableFile = "import.json";
    const service = createService(fs, clock);
    await openWindow(service, new SaveGate());
    const preferencesA = await import("@/lib/persist/preference-storage");
    expect(preferencesA.preferenceStorage.getItem(LEFT_PANEL_KEY)).toBeNull();

    fs.unreadableFile = null;
    fs.listingFails = true;
    const changes: DesktopStateChange[] = [];
    service.onChange((change) => changes.push(change));
    await expect(service.clear({ requestId: "refused-clear" })).rejects.toThrow(
      /not cleared/,
    );
    expect(changes).toEqual([]);

    vi.resetModules();
    await openWindow(service, new SaveGate());
    const preferencesB = await import("@/lib/persist/preference-storage");
    expect(window.localStorage.getItem(LEFT_PANEL_KEY)).toBe(panel);
    expect(preferencesB.preferenceStorage.getItem(LEFT_PANEL_KEY)).toBeNull();

    fs.listingFails = false;
    await service.flush();
    vi.resetModules();
    await openWindow(createService(fs, clock), new SaveGate());
    const fresh = await import("@/lib/persist/preference-storage");
    expect(fresh.preferenceStorage.getItem(LEFT_PANEL_KEY)).toBeNull();
    expect(window.localStorage.getItem(LEFT_PANEL_KEY)).toBeNull();
  });

  it("serves filed records when a later scan fails", async () => {
    seedInstall();
    const fs = new MemoryFs();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    poisonDeviceKeys();
    vi.resetModules();
    const reads = new LocalReads();
    try {
      reads.blocked = true;
      await openWindow(createService(fs, new FakeClock()), new SaveGate());
      expect(await readInstall()).toEqual(SEEDED);
      expect(() => window.localStorage.getItem(SETTINGS_KEY)).toThrow(
        /local storage scan failed/,
      );
    } finally {
      reads.stop();
    }
  });

  it("keeps a theme deleted in one window while another changes appearance", async () => {
    const fs = new MemoryFs();
    const service = createService(fs, new FakeClock());
    const gate = new SaveGate();
    await openWindow(service, gate);
    const themesA = await import("@/stores/settings/theme-library-store");
    const saved = await themesA.useThemeLibraryStore
      .getState()
      .saveTheme(theme(THEME_ID));
    if (!saved) throw new Error("the theme was not saved");
    vi.resetModules();
    await openWindow(service, gate);
    const themesB = await import("@/stores/settings/theme-library-store");
    expect(
      themesB.useThemeLibraryStore.getState().themes.map((item) => item.id),
    ).toContain(THEME_ID);
    const bothHeld = gate.arm();
    const deleted = themesA.useThemeLibraryStore
      .getState()
      .deleteTheme(THEME_ID);
    const appearance = themesB.useThemeLibraryStore
      .getState()
      .setAppearancePreference({ contrast: 80 });
    await bothHeld;
    gate.release("theme-delete");
    expect(await deleted).toBe(true);
    gate.release("theme-appearance");
    // Main applies the appearance to the live library: the delete stays.
    expect(await appearance).toBe(true);
    expect(contrastOf(await fileBody(fs, "theme-library"))).toBe(80);
    expect(
      themesA.useThemeLibraryStore.getState().themes.map((item) => item.id),
    ).not.toContain(THEME_ID);
    expect(
      themesB.useThemeLibraryStore.getState().themes.map((item) => item.id),
    ).not.toContain(THEME_ID);
    expect(bodyHasTheme(await fileBody(fs, "theme-library"), THEME_ID)).toBe(
      false,
    );
  });

  it("imports once when two windows open together", async () => {
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ state: { theme: "dark" }, version: 1 }),
    );
    const first = await import("@/lib/persist/preference-storage");
    vi.resetModules();
    const second = await import("@/lib/persist/preference-storage");
    const fs = new MemoryFs();
    const service = createService(fs, new FakeClock());
    const gate = new SaveGate();
    const imported: string[] = [];
    await Promise.all([
      first.openDesktopPreferences(new ServiceBridge(service, gate, imported)),
      second.openDesktopPreferences(new ServiceBridge(service, gate, [])),
    ]);
    expect(fs.settingsImportCount()).toBe(1);
    expect(imported.filter((key) => key === SETTINGS_KEY)).toEqual([
      SETTINGS_KEY,
    ]);
  });

  it("merges member marks from two windows without a whole-record overwrite", async () => {
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const service = createService(fs, clock);
    await openWindow(service, new SaveGate());
    const first = await loadMemberWindow();
    vi.resetModules();
    await openWindow(service, new SaveGate());
    const second = await loadMemberWindow();
    first.markSeen("alice", "host-1");
    second.markSeen("bob", "host-2");
    await first.whenSeen("bob", "host-2");
    await second.whenSeen("alice", "host-1");
    expect(first.seen("alice", "host-1")).toBe(true);
    expect(first.seen("bob", "host-2")).toBe(true);
    expect(second.seen("alice", "host-1")).toBe(true);
    expect(second.seen("bob", "host-2")).toBe(true);
    first.markCleared("user-1", "host-1", 111);
    second.markCleared("user-2", "host-2", 222);
    await first.whenCleared("user-2", "host-2", 222);
    await second.whenCleared("user-1", "host-1", 111);
    expect(first.clearedAt("user-1", "host-1")).toBe(111);
    expect(first.clearedAt("user-2", "host-2")).toBe(222);
    const seenFile = fs.nextRename(
      `${DIRECTORY}/team-host-disclosure-seen.json`,
    );
    const clearFile = fs.nextRename(`${DIRECTORY}/local-snapshot-clears.json`);
    clock.advance(100);
    await seenFile;
    await clearFile;
    const seenBody = await fileBody(fs, "team-host-disclosure-seen");
    expect(bodyHasMark(seenBody, "alice", "host-1")).toBe(true);
    expect(bodyHasMark(seenBody, "bob", "host-2")).toBe(true);
    const clears = await import("@/stores/settings/local-snapshot-clear-store");
    const clearBody = await fileBody(fs, "local-snapshot-clears");
    expect(
      scopeTime(
        clearBody,
        clears.localSnapshotClearScopeKey("user-1", "host-1"),
      ),
    ).toBe(111);
    expect(
      scopeTime(
        clearBody,
        clears.localSnapshotClearScopeKey("user-2", "host-2"),
      ),
    ).toBe(222);

    vi.resetModules();
    const restarted = createService(fs, clock);
    await openWindow(restarted, new SaveGate());
    const relaunched = await loadMemberWindow();
    expect(relaunched.clearedAt("user-1", "host-1")).toBe(111);
    expect(relaunched.clearedAt("user-2", "host-2")).toBe(222);
  });

  it("imports the theme library object and writes a confirmed save back", async () => {
    const themes = await import("@/stores/settings/theme-library-store");
    const saved = await themes.useThemeLibraryStore
      .getState()
      .saveTheme(theme(THEME_ID));
    expect(saved).toBe(true);
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(THEME_KEY) ?? "null",
    );
    expect(libraryVersion(stored)).toBe(2);
    expect(bodyHasTheme(stored, THEME_ID)).toBe(true);
    expect(selectedDark(stored)).toBe(THEME_ID);
    expect(recordState(stored)).toBeNull();

    const fs = new MemoryFs();
    const service = createService(fs, new FakeClock());
    await openWindow(service, new SaveGate());
    const imported = await fileBody(fs, "theme-library");
    expect(libraryVersion(imported)).toBe(2);
    expect(bodyHasTheme(imported, THEME_ID)).toBe(true);
    expect(selectedDark(imported)).toBe(THEME_ID);
    expect(recordState(imported)).toBeNull();

    window.localStorage.clear();
    vi.resetModules();
    await openWindow(service, new SaveGate());
    const reopened = await import("@/stores/settings/theme-library-store");
    expect(
      reopened.useThemeLibraryStore.getState().themes.map((item) => item.id),
    ).toEqual([THEME_ID]);
    const writtenBack = await reopened.useThemeLibraryStore
      .getState()
      .setAppearancePreference({ contrast: 80 });
    expect(writtenBack).toBe(true);
    const written = await fileBody(fs, "theme-library");
    expect(libraryVersion(written)).toBe(2);
    expect(bodyHasTheme(written, THEME_ID)).toBe(true);
    expect(selectedDark(written)).toBe(THEME_ID);
    expect(contrastOf(written)).toBe(80);
    expect(recordState(written)).toBeNull();
  });

  it.each(["saved", "missing", "cleared"] as const)(
    "holds a theme edit across an unreadable ledger with a %s library",
    async (scenario) => {
      const fs = new MemoryFs();
      if (scenario !== "missing") {
        const themes = await import("@/stores/settings/theme-library-store");
        await themes.useThemeLibraryStore.getState().saveTheme(theme(THEME_ID));
        await openWindow(createService(fs, new FakeClock()), new SaveGate());
        vi.resetModules();
      }
      fs.unreadableFile = "import.json";
      const clock = new FakeClock();
      const service = createService(fs, clock);
      await openWindow(service, new SaveGate());
      const { useThemeLibraryStore } =
        await import("@/stores/settings/theme-library-store");
      expect(useThemeLibraryStore.getState().contrast).toBe(100);
      const change = useThemeLibraryStore
        .getState()
        .setAppearancePreference({ contrast: 114 });
      fs.unreadableFile = null;
      if (scenario === "cleared") {
        await service.clear({ requestId: "clear-held-theme-edit" });
      } else {
        clock.advance(1_000);
      }
      expect(await change).toBe(scenario !== "cleared");
      expect(useThemeLibraryStore.getState()).toMatchObject({
        error: null,
        contrast: scenario === "cleared" ? 100 : 114,
      });
      vi.resetModules();
      await openWindow(createService(fs, new FakeClock()), new SaveGate());
      const reopened = await import("@/stores/settings/theme-library-store");
      expect(reopened.useThemeLibraryStore.getState()).toMatchObject({
        contrast: scenario === "cleared" ? 100 : 114,
        selected: { dark: scenario === "saved" ? THEME_ID : null },
      });
    },
  );

  it.each(["a sibling's theme save", "an accepted clear"] as const)(
    "resolves held contrast in both mounted windows after %s",
    async (scenario) => {
      const directory = await mkdtemp(join(tmpdir(), "traycer-held-contrast-"));
      onTestFinished(() => rm(directory, { recursive: true, force: true }));
      const ledgerPath = join(directory, "import.json");
      const themePath = join(directory, "theme-library.json");
      let ledgerUnreadable = false;
      const fs: DesktopStateFs = {
        ...nodeDesktopStateFs,
        readFile: (path) => {
          if (ledgerUnreadable && path === ledgerPath)
            return Promise.reject(eio(path));
          return nodeDesktopStateFs.readFile(path);
        },
      };
      const initial = createServiceAt(directory, fs, new FakeClock());
      await openWindow(initial, new SaveGate());
      const seed = await import("@/stores/settings/theme-library-store");
      const originalSettings = await import("@/stores/settings/settings-store");
      expect(
        await seed.useThemeLibraryStore
          .getState()
          .setAppearancePreference({ contrast: 124, fontLigatures: false }),
      ).toBe(true);
      originalSettings.useSettingsStore.getState().setTheme("dark");
      await initial.flush();

      ledgerUnreadable = true;
      const clock = new FakeClock();
      const service = createServiceAt(directory, fs, clock);
      const gate = new SaveGate();
      vi.resetModules();
      await openWindow(service, gate);
      const first = await import("@/stores/settings/theme-library-store");
      const settingsA = await import("@/stores/settings/settings-store");
      vi.resetModules();
      await openWindow(service, gate);
      const second = await import("@/stores/settings/theme-library-store");
      const settingsB = await import("@/stores/settings/settings-store");

      expect(second.useThemeLibraryStore.getState().contrast).toBe(100);
      const themeSave = first.useThemeLibraryStore
        .getState()
        .saveTheme(theme(THEME_ID));
      const contrast = second.useThemeLibraryStore
        .getState()
        .setAppearancePreference({ contrast: 105 });
      settingsB.useSettingsStore.getState().setQuoteReplyEnabled(false);
      expect(contrastOf(await envelopeBody(fs, themePath))).toBe(124);

      const bothSaving = gate.arm();
      ledgerUnreadable = false;
      clock.advance(1_000);
      await bothSaving;
      gate.release("theme-save");
      expect(await themeSave).toBe(true);
      if (scenario === "an accepted clear") {
        await service.clear({ requestId: "clear-during-contrast-recovery" });
      }
      gate.release("theme-appearance");
      expect(await contrast).toBe(scenario !== "an accepted clear");
      if (scenario === "an accepted clear") {
        for (const { useThemeLibraryStore } of [first, second]) {
          expect(useThemeLibraryStore.getState()).toMatchObject({
            contrast: 100,
            themes: [],
            error: null,
          });
        }
        await expect(fs.readFile(themePath)).rejects.toMatchObject({
          code: "ENOENT",
        });
        return;
      }

      for (const { useThemeLibraryStore } of [first, second]) {
        expect(useThemeLibraryStore.getState()).toMatchObject({
          contrast: 105,
          fontLigatures: false,
          selected: { dark: THEME_ID },
          error: null,
        });
      }
      for (const { useSettingsStore } of [settingsA, settingsB]) {
        expect(useSettingsStore.getState()).toMatchObject({
          theme: "dark",
          quoteReplyEnabled: false,
        });
      }
      expect(await envelopeBody(fs, themePath)).toMatchObject({
        contrast: 105,
        fontLigatures: false,
        selected: { dark: THEME_ID },
      });
      expect(
        await envelopeBody(fs, join(directory, "settings.json")),
      ).toMatchObject({
        state: { theme: "dark", quoteReplyEnabled: false },
      });
    },
  );

  it("serves an announcement consumed during a held read in both mounted windows and on reopen", async () => {
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const key = deviceKey("feature-announcements");
    await plant(fs, "import.json", recordEnvelope([key], false));
    await plant(
      fs,
      "feature-announcements.json",
      recordEnvelope(
        {
          version: 0,
          state: { consumed: { "login-import": 123 } },
        },
        true,
      ),
    );
    fs.unreadableFile = "import.json";
    const service = createService(fs, clock);
    await openWindow(service, new SaveGate());
    const first = await import("@/stores/settings/feature-announcements-store");
    vi.resetModules();
    await openWindow(service, new SaveGate());
    const second =
      await import("@/stores/settings/feature-announcements-store");
    // Main decides the claim, so it is answered once the record is readable.
    const claimed = first.useFeatureAnnouncementsStore
      .getState()
      .claim("session-import");
    expect(second.useFeatureAnnouncementsStore.getState().consumed).toEqual({});
    fs.unreadableFile = null;
    clock.advance(1_000);
    await service.flush();
    expect(await claimed).toBe(true);
    const expectConsumed = (
      consumed: Readonly<
        Partial<Record<"login-import" | "session-import", number>>
      >,
    ): void => {
      expect(consumed).toMatchObject({
        "login-import": 123,
        "session-import": expect.any(Number),
      });
    };
    await vi.waitFor(() => {
      expectConsumed(first.useFeatureAnnouncementsStore.getState().consumed);
      expectConsumed(second.useFeatureAnnouncementsStore.getState().consumed);
    });
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    const reopened =
      await import("@/stores/settings/feature-announcements-store");
    expectConsumed(reopened.useFeatureAnnouncementsStore.getState().consumed);
  });

  it.each(["already held", "delivered late"] as const)(
    "discards an announcement dismissal %s across an accepted clear",
    async (scenario) => {
      const fs = new MemoryFs();
      const clock = new FakeClock();
      const key = deviceKey("feature-announcements");
      await plant(fs, "import.json", recordEnvelope([key], false));
      fs.unreadableFile = "import.json";
      const service = createService(fs, clock);
      const bridge = await openWindow(service, new SaveGate());
      const announcements =
        await import("@/stores/settings/feature-announcements-store");
      const started = Promise.withResolvers<void>();
      const deliver = Promise.withResolvers<void>();
      const sent = Promise.withResolvers<void>();
      const setItem = bridge.setItem;
      vi.spyOn(bridge, "setItem").mockImplementationOnce(async (request) => {
        started.resolve();
        if (scenario === "delivered late") await deliver.promise;
        const result = await setItem(request);
        sent.resolve();
        return result;
      });
      announcements.useFeatureAnnouncementsStore
        .getState()
        .consume("session-import");
      await started.promise;
      if (scenario === "already held") await sent.promise;
      fs.unreadableFile = null;
      await service.clear({ requestId: "clear-announcement-dismissal" });
      deliver.resolve();
      await sent.promise;
      await service.flush();
      expect(
        announcements.useFeatureAnnouncementsStore.getState().consumed,
      ).toEqual({});
      vi.resetModules();
      await openWindow(createService(fs, new FakeClock()), new SaveGate());
      const reopened =
        await import("@/stores/settings/feature-announcements-store");
      expect(reopened.useFeatureAnnouncementsStore.getState().consumed).toEqual(
        {},
      );
    },
  );

  it("lists the same device and account keys as the renderer", () => {
    const keysOf = (scope: "device" | "account"): string[] =>
      DESKTOP_STATE_ROUTES.filter((route) => route.scope === scope)
        .map((route) => route.key)
        .sort();
    expect(keysOf("device")).toEqual([...DEVICE_PREFERENCE_KEYS].sort());
    expect(keysOf("account")).toEqual([...ACCOUNT_PREFERENCE_KEYS].sort());
    expect(keysOf("account")).toContain("traycer-gui-app:history-search");
    expect(keysOf("device")).not.toContain("traycer-gui-app:history-search");
  });

  it("an empty scan's onboarding default stays unmarked, and the next launch imports the user's value over it", async () => {
    const fs = new MemoryFs();
    const first = createService(fs, new FakeClock());
    await openWindow(first, new SaveGate());
    await writeOnboardingDefault(first);

    expect(fs.hasFile("onboarding.json")).toBe(true);
    expect(await fileImported(fs, "onboarding")).toBe(false);
    expect(completedAtOf(await fileBody(fs, "onboarding"))).toBeNull();
    expect(await ledgerKeys(fs)).not.toContain(ONBOARDING_KEY);

    window.localStorage.setItem(
      ONBOARDING_KEY,
      await finishedOnboardingRecord(),
    );
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await readOnboardingCompletedAt()).toBe(USER_COMPLETED_AT);
    expect(await fileImported(fs, "onboarding")).toBe(true);
    expect(completedAtOf(await fileBody(fs, "onboarding"))).toBe(
      USER_COMPLETED_AT,
    );
    expect(await ledgerKeys(fs)).toContain(ONBOARDING_KEY);
  });

  it("holds settings and theme edits until the same launch can read the ledger", async () => {
    seedInstall();
    const fs = new MemoryFs();
    fs.failImportWrites = true;
    await openWithUncommittedLedger(fs, new FakeClock());
    expect(fs.hasFile("import.json")).toBe(false);
    expect(await fileImported(fs, "settings")).toBe(true);
    expect(await fileImported(fs, "theme-library")).toBe(true);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toContain("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toContain(THEME_ID);

    fs.failImportWrites = false;
    fs.unreadableFile = "import.json";
    vi.resetModules();
    const degraded = createService(fs, new FakeClock());
    await openWindow(degraded, new SaveGate());
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(await servesLocal(THEME_KEY)).toBe(false);

    const settings = await import("@/stores/settings/settings-store");
    await settings.useSettingsStore.persist.rehydrate();
    settings.useSettingsStore.getState().setTheme("light");
    await degraded.flush();
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await fileImported(fs, "settings")).toBe(true);

    const themes = await import("@/stores/settings/theme-library-store");
    const pending = themes.useThemeLibraryStore
      .getState()
      .setAppearancePreference({ contrast: 80 });
    expect(themes.useThemeLibraryStore.getState().error).toBeNull();
    expect(contrastOf(await fileBody(fs, "theme-library"))).not.toBe(80);

    fs.unreadableFile = null;
    await degraded.flush();
    expect(await pending).toBe(true);
    const settingsRenames = fs.renameCount("settings");
    const themeRenames = fs.renameCount("theme-library");
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await rehydratedTheme()).toBe("light");
    const reopened = await import("@/stores/settings/theme-library-store");
    expect(reopened.useThemeLibraryStore.getState().contrast).toBe(80);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("light");
    expect(contrastOf(await fileBody(fs, "theme-library"))).toBe(80);
    expect(fs.renameCount("settings")).toBe(settingsRenames);
    expect(fs.renameCount("theme-library")).toBe(themeRenames);
  });

  it("serves an imported record when the ledger write fails, and a later launch retires it", async () => {
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify(settingsRecord("dark")),
    );
    const fs = new MemoryFs();
    fs.failImportWrites = true;
    await openWithUncommittedLedger(fs, new FakeClock());
    expect(await fileImported(fs, "settings")).toBe(true);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(fs.hasFile("import.json")).toBe(false);
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(await rehydratedTheme()).toBe("dark");
    expect(window.localStorage.getItem(SETTINGS_KEY)).toContain("dark");

    fs.failImportWrites = false;
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await rehydratedTheme()).toBe("dark");
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(await fileImported(fs, "settings")).toBe(true);
    expect(await ledgerKeys(fs)).toContain(SETTINGS_KEY);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it("keeps an unmarked file for a key Local Storage never had", async () => {
    const fs = new MemoryFs();
    const first = createService(fs, new FakeClock());
    await openWindow(first, new SaveGate());
    const settings = await import("@/stores/settings/settings-store");
    await settings.useSettingsStore.persist.rehydrate();
    settings.useSettingsStore.getState().setTheme("dark");
    await first.flush();

    expect(await fileImported(fs, "settings")).toBe(false);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await ledgerKeys(fs)).not.toContain(SETTINGS_KEY);
    const writes = fs.renameCount("settings");

    window.localStorage.clear();
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await rehydratedTheme()).toBe("dark");
    expect(await fileImported(fs, "settings")).toBe(false);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await ledgerKeys(fs)).not.toContain(SETTINGS_KEY);
    expect(fs.renameCount("settings")).toBe(writes);
  });

  it("keeps onboarding files across an empty scan on a fresh install and after Local Storage is wiped", async () => {
    const fresh = new MemoryFs();
    const first = createService(fresh, new FakeClock());
    await openWindow(first, new SaveGate());
    await writeOnboardingDefault(first);
    expect(await fileImported(fresh, "onboarding")).toBe(false);
    expect(completedAtOf(await fileBody(fresh, "onboarding"))).toBeNull();

    window.localStorage.clear();
    vi.resetModules();
    await openWindow(createService(fresh, new FakeClock()), new SaveGate());
    expect(await readOnboardingCompletedAt()).toBeNull();
    expect(await fileImported(fresh, "onboarding")).toBe(false);
    expect(completedAtOf(await fileBody(fresh, "onboarding"))).toBeNull();
    expect(await ledgerKeys(fresh)).not.toContain(ONBOARDING_KEY);

    const wiped = new MemoryFs();
    window.localStorage.setItem(
      ONBOARDING_KEY,
      await finishedOnboardingRecord(),
    );
    vi.resetModules();
    await openWindow(createService(wiped, new FakeClock()), new SaveGate());
    expect(await readOnboardingCompletedAt()).toBe(USER_COMPLETED_AT);
    expect(await fileImported(wiped, "onboarding")).toBe(true);

    window.localStorage.clear();
    vi.resetModules();
    const afterWipe = createService(wiped, new FakeClock());
    await openWindow(afterWipe, new SaveGate());
    expect(await readOnboardingCompletedAt()).toBe(USER_COMPLETED_AT);
    await writeOnboardingDefault(afterWipe);
    expect(await readOnboardingCompletedAt()).toBe(USER_COMPLETED_AT);
    expect(await fileImported(wiped, "onboarding")).toBe(true);
    expect(completedAtOf(await fileBody(wiped, "onboarding"))).toBe(
      USER_COMPLETED_AT,
    );
    expect(await ledgerKeys(wiped)).toContain(ONBOARDING_KEY);
  });

  it("imports nothing over a clear's tombstone while the ledger is unreadable, then serves defaults", async () => {
    const kept = JSON.stringify(settingsRecord("dark"));
    window.localStorage.setItem(SETTINGS_KEY, kept);
    const fs = new MemoryFs();
    const service = createService(fs, new FakeClock());
    await service.open({
      requestId: "import-before-clear",
      importReport: {
        kind: "complete",
        values: { [SETTINGS_KEY]: kept },
      },
    });
    await service.clear({ requestId: "clear-before-sweep" });
    expect(fs.hasFile("settings.json")).toBe(false);
    expect(await ledgerKeys(fs)).toContain(SETTINGS_KEY);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe(kept);
    const writesAfterClear = fs.renameCount("settings");

    fs.unreadableFile = "import.json";
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(await rehydratedTheme()).toBe("system");
    expect(fs.hasFile("settings.json")).toBe(false);
    expect(fs.renameCount("settings")).toBe(writesAfterClear);

    fs.unreadableFile = null;
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(await rehydratedTheme()).toBe("system");
    expect(fs.hasFile("settings.json")).toBe(false);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it("imports over an unmarked file that was set aside, and keeps a ledger key retired when a marked file is set aside", async () => {
    const unmarked = new MemoryFs();
    const unmarkedClock = new FakeClock();
    await plant(unmarked, "settings.json", "<<not json>>");
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify(settingsRecord("light")),
    );
    vi.resetModules();
    await openWindow(createService(unmarked, unmarkedClock), new SaveGate());
    const unmarkedAside = `settings.unreadable-${unmarkedClock.now()}.json`;
    expect(await fileText(unmarked, unmarkedAside)).toBe("<<not json>>");
    expect(unmarked.hasFile("settings.json")).toBe(true);
    expect(await fileImported(unmarked, "settings")).toBe(true);
    expect(settingsTheme(await fileBody(unmarked, "settings"))).toBe("light");
    expect(await rehydratedTheme()).toBe("light");
    expect(await ledgerKeys(unmarked)).toContain(SETTINGS_KEY);

    const marked = new MemoryFs();
    const markedClock = new FakeClock();
    await plant(marked, "settings.json", recordEnvelope(null, true));
    await plant(marked, "import.json", recordEnvelope([SETTINGS_KEY], false));
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify(settingsRecord("light")),
    );
    vi.resetModules();
    await openWindow(createService(marked, markedClock), new SaveGate());
    const markedAside = `settings.unreadable-${markedClock.now()}.json`;
    expect(await fileText(marked, markedAside)).toContain('"imported": true');
    expect(marked.hasFile("settings.json")).toBe(false);
    expect(await ledgerKeys(marked)).toContain(SETTINGS_KEY);
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(await rehydratedTheme()).toBe("system");
  });

  it("imports a present key while the ledger is already failing, and a later launch retires both", async () => {
    const layoutKey = deviceKey("layout");
    const markedLayout = { version: 1, state: { kept: "marked-file" } };
    const userSettings = JSON.stringify(settingsRecord("dark"));
    const fs = new MemoryFs();
    await plant(fs, "layout.json", recordEnvelope(markedLayout, true));
    window.localStorage.setItem(SETTINGS_KEY, userSettings);
    fs.failImportWrites = true;

    const clock = new FakeClock();
    const failing = createService(fs, clock);
    const deadline = clock.whenScheduledCount(OPEN_IMPORT_WAIT_MS, 2);
    const opening = failing.open({
      requestId: "ledger-already-failing",
      importReport: {
        kind: "complete",
        values: { [SETTINGS_KEY]: userSettings },
      },
    });
    await deadline;
    clock.advance(OPEN_IMPORT_WAIT_MS);
    const first = await opening;

    expect(fs.hasFile("import.json")).toBe(false);
    expect(await fileImported(fs, "layout")).toBe(true);
    expect(await fileImported(fs, "settings")).toBe(true);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(first.records[layoutKey]?.value).toEqual(markedLayout);
    expect(first.records[SETTINGS_KEY]?.value).toEqual(settingsRecord("dark"));
    expect(first.localStorageKeys).not.toContain(SETTINGS_KEY);
    expect(first.retiredKeys).toEqual([]);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe(userSettings);

    const settingsRenames = fs.renameCount("settings");
    const layoutRenames = fs.renameCount("layout");
    fs.failImportWrites = false;
    window.localStorage.clear();
    vi.resetModules();
    const recovered = createService(fs, new FakeClock());
    const second = await recovered.open({
      requestId: "ledger-writable",
      importReport: { kind: "complete", values: {} },
    });
    expect(second.retiredKeys).toEqual([layoutKey, SETTINGS_KEY]);
    expect(second.records[SETTINGS_KEY]?.value).toEqual(settingsRecord("dark"));
    expect(second.records[layoutKey]?.value).toEqual(markedLayout);
    expect(second.localStorageKeys).not.toContain(SETTINGS_KEY);
    expect(second.localStorageKeys).not.toContain(layoutKey);
    expect(await ledgerKeys(fs)).toEqual([layoutKey, SETTINGS_KEY].toSorted());

    await openWindow(recovered, new SaveGate());
    expect(await rehydratedTheme()).toBe("dark");
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await fileImported(fs, "settings")).toBe(true);
    expect(await fileImported(fs, "layout")).toBe(true);
    expect(fs.renameCount("settings")).toBe(settingsRenames);
    expect(fs.renameCount("layout")).toBe(layoutRenames);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it("deletes an open window's legacy copy only after the ledger retirement commits", async () => {
    seedInstall();
    const fs = new MemoryFs();
    const clock = new FakeClock();
    fs.failImportWrites = true;
    const service = createService(fs, clock);
    const deadline = clock.whenScheduled(OPEN_IMPORT_WAIT_MS);
    const opening = openWindow(service, new SaveGate());
    await deadline;
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await opening;
    expect(window.localStorage.getItem(SETTINGS_KEY)).not.toBeNull();
    expect(fs.hasFile("import.json")).toBe(false);

    fs.failImportWrites = false;
    clock.advance(1_000);
    await service.flush();
    expect(fs.hasFile("import.json")).toBe(true);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it("keeps a deadline-served unmarked file when every key is main's and Local Storage holds another value", async () => {
    const fs = new MemoryFs();
    const tombstones = DESKTOP_STATE_ROUTES.map((route) => route.key).filter(
      (key) => key !== SETTINGS_KEY,
    );
    await plant(fs, "import.json", recordEnvelope(tombstones, false));
    await plant(
      fs,
      "settings.json",
      recordEnvelope(settingsRecord("dark"), false),
    );
    const light = JSON.stringify(settingsRecord("light"));
    window.localStorage.setItem(SETTINGS_KEY, light);

    const clock = new FakeClock();
    const service = createService(fs, clock);
    await service.load();
    const held = fs.holdNextWrite();
    const saving = service.saveConfirmed({
      requestId: "preceding-turn",
      id: { key: deviceKey("command-palette"), accountId: null },
      operation: { kind: "list-add", list: "palette-pins", item: "preceding" },
      version: 1,
      clearRevision: 0,
    });
    await held.started;
    const deadline = clock.whenScheduled(OPEN_IMPORT_WAIT_MS);
    const opening = openWindow(service, new SaveGate());
    await deadline;
    clock.advance(OPEN_IMPORT_WAIT_MS);
    await opening;

    for (const key of DEVICE_PREFERENCE_KEYS) {
      expect(await servesLocal(key)).toBe(false);
    }
    const opened = await import("@/stores/settings/settings-store");
    await opened.useSettingsStore.persist.rehydrate();
    expect(opened.useSettingsStore.getState().theme).toBe("dark");
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await fileImported(fs, "settings")).toBe(false);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe(light);

    const drained = service.flush();
    held.release();
    await saving;
    await drained;
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await fileImported(fs, "settings")).toBe(false);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe(light);

    vi.resetModules();
    await openWindow(service, new SaveGate());
    expect(await rehydratedTheme()).toBe("dark");
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await fileImported(fs, "settings")).toBe(false);
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe(light);

    // A later launch's first complete scan still imports a present value over
    // an unmarked file. The light this deadline refused is removed first, so
    // the fresh service is serving the file the deadline kept.
    window.localStorage.removeItem(SETTINGS_KEY);
    vi.resetModules();
    await openWindow(createService(fs, new FakeClock()), new SaveGate());
    expect(await rehydratedTheme()).toBe("dark");
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await fileImported(fs, "settings")).toBe(false);
  });

  it("a newer ledger holds the file and Local Storage out of a fresh window", async () => {
    const fs = new MemoryFs();
    await plant(
      fs,
      "settings.json",
      recordEnvelope(settingsRecord("dark"), true),
    );
    await plant(
      fs,
      "import.json",
      `${JSON.stringify({ formatVersion: 2, body: [] }, null, 2)}\n`,
    );
    const service = createService(fs, new FakeClock());
    await service.load();
    await expect(
      service.removeItem({
        requestId: "remove-newer-settings",
        clearRevision: 0,
        id: { key: SETTINGS_KEY, accountId: null },
      }),
    ).rejects.toThrow(/cannot save retired keys/);
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    const served = await service.open({
      requestId: "served-newer-settings",
      importReport: { kind: "failed" },
    });
    expect(served.records[SETTINGS_KEY]).toMatchObject({ value: null });
    expect(served.localStorageKeys).not.toContain(SETTINGS_KEY);

    const light = JSON.stringify(settingsRecord("light"));
    window.localStorage.setItem(SETTINGS_KEY, light);
    vi.resetModules();
    const fresh = createService(fs, new FakeClock());
    const snapshot = await fresh.open({
      requestId: "fresh-newer-ledger",
      importReport: {
        kind: "complete",
        values: { [SETTINGS_KEY]: light },
      },
    });
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await fileText(fs, "import.json")).toContain('"formatVersion": 2');
    expect(snapshot.records[SETTINGS_KEY].value).toBeNull();
    expect(snapshot.localStorageKeys).toEqual([]);
    expect(JSON.stringify(snapshot.records)).not.toContain("light");
    expect(JSON.stringify(snapshot.records)).not.toContain("dark");

    await openWindow(fresh, new SaveGate());
    expect(settingsTheme(await fileBody(fs, "settings"))).toBe("dark");
    expect(await servesLocal(SETTINGS_KEY)).toBe(false);
    expect(await rehydratedTheme()).toBe("system");
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBe(light);
  });

  it("migrates the saved run settings before applying edits held by the ledger", async () => {
    const fs = new MemoryFs();
    const clock = new FakeClock();
    const key = "traycer-gui-app:composer-run-settings";
    const accountId = "account-with-v1-settings";
    const saved: ChatRunSettings = {
      harnessId: "codex",
      model: "old-model",
      reasoningEffort: null,
      serviceTier: null,
      profileId: null,
      permissionMode: "supervised",
      agentMode: "regular",
      ultracode: false,
    };
    const oldEpic = { settings: saved, updatedAt: 10 };
    const first = createService(fs, clock);
    await first.load();
    await first.setItem({
      requestId: "seed-v1-run-settings",
      id: { key, accountId },
      value: {
        version: 1,
        state: {
          globalLastRunSettings: saved,
          epicRunSettingsByEpicId: { kept: oldEpic, removed: oldEpic },
        },
      },
    });
    await first.flush();
    await plant(fs, "import.json", recordEnvelope([], false));
    fs.unreadableFile = "import.json";
    const service = createService(fs, clock);
    const bridge = new ServiceBridge(service, new SaveGate(), []);
    bridge.admission = () => Promise.resolve({ admissionId: 1, accountId });
    bridge.loadAccount = async (request) => {
      const value = await service.loadAccount({
        ...request,
        admit: () => true,
        stillAdmitted: () => true,
      });
      if (value === null) throw new Error("test account was not admitted");
      return { kind: "loaded", ...request, ...value };
    };
    const preferences = await import("@/lib/persist/preference-storage");
    await preferences.openDesktopPreferences(bridge);
    preferences.bindAccountPreferences({ accountId, legacyEmail: null });
    await vi.waitFor(() =>
      expect(preferences.installedAccountPreferences()).toBe(accountId),
    );
    const { useComposerRunSettingsStore } =
      await import("@/stores/composer/composer-run-settings-store");
    const { composerRunSettingsKey } = await import("@/lib/persist/keys");
    useComposerRunSettingsStore.persist.setOptions({
      name: composerRunSettingsKey(accountId),
    });
    await useComposerRunSettingsStore.persist.rehydrate();
    const edits = useComposerRunSettingsStore.getState();
    expect(edits.legacyGlobalLastRunSettings).toBeNull();
    const picked = { ...saved, model: "new-host-model" };
    edits.setGlobalRunSettings("recovered-host", picked, 20);
    edits.clearEpicRunSettings(["removed"]);
    await Promise.all(bridge.writeSettled);
    fs.unreadableFile = null;
    await service.flush();
    const reopened = createService(fs, new FakeClock());
    await reopened.load();
    const record = await reopened.loadAccount({
      requestId: "reopen-migrated-run-settings",
      accountId,
      emailImport: null,
      importReport: { kind: "failed" },
      admit: () => true,
      stillAdmitted: () => true,
    });
    expect(record?.records[key]?.value).toMatchObject({
      version: 2,
      state: {
        globalLastRunSettingsByHostId: { "recovered-host": picked },
        legacyGlobalLastRunSettings: saved,
        legacyEpicRunSettingsByEpicId: { kept: oldEpic },
      },
    });
    expect(record?.records[key]?.value).not.toHaveProperty(
      "state.legacyEpicRunSettingsByEpicId.removed",
    );
  });

  it("serves a held edit to both windows after the ledger recovers", async () => {
    const fs = new MemoryFs();
    const clock = new FakeClock();
    await plant(
      fs,
      "layout.json",
      recordEnvelope({ version: 1, state: { kept: "marked-layout" } }, true),
    );
    await plant(fs, "import.json", recordEnvelope([SETTINGS_KEY], false));
    await plant(
      fs,
      "settings.json",
      recordEnvelope(
        {
          version: 1,
          state: { theme: "dark", quoteReplyEnabled: false, uiFontSize: 19 },
        },
        true,
      ),
    );
    fs.unreadableFile = "import.json";
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify(settingsRecord("dark")),
    );
    const service = createService(fs, clock);
    await openWindow(service, new SaveGate());
    const preferencesA = await import("@/lib/persist/preference-storage");
    const settingsA = await import("@/stores/settings/settings-store");
    await settingsA.useSettingsStore.persist.rehydrate();
    expect(
      preferencesA.preferenceStorage.servesFromLocalStorage(SETTINGS_KEY),
    ).toBe(false);
    expect(settingsA.useSettingsStore.getState()).toMatchObject({
      theme: "system",
      quoteReplyEnabled: true,
    });
    settingsA.useSettingsStore.getState().setTheme("light");
    expect(window.localStorage.getItem(SETTINGS_KEY)).toContain("dark");
    expect(
      preferencesA.preferenceStorage.servesFromLocalStorage(LAYOUT_KEY),
    ).toBe(false);

    await expect(
      service.removeItem({
        requestId: "delete-marked-layout",
        clearRevision: 0,
        id: { key: LAYOUT_KEY, accountId: null },
      }),
    ).rejects.toThrow(/cannot save retired keys/);
    expect(await fileImported(fs, "layout")).toBe(true);

    fs.unreadableFile = null;
    const rewritten = fs.nextRename(`${DIRECTORY}/import.json`);
    clock.advance(1_000);
    await rewritten;
    await service.flush();
    expect(service.isDrained()).toBe(true);
    expect(fs.hasFile("layout.json")).toBe(false);
    expect(await ledgerKeys(fs)).toContain(SETTINGS_KEY);
    expect(await ledgerKeys(fs)).toContain(LAYOUT_KEY);

    vi.resetModules();
    const reopened = createService(fs, new FakeClock());
    await openWindow(reopened, new SaveGate());
    const preferencesB = await import("@/lib/persist/preference-storage");
    const settingsB = await import("@/stores/settings/settings-store");
    await settingsB.useSettingsStore.persist.rehydrate();
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(preferencesA.preferenceStorage.getItem(SETTINGS_KEY)).toContain(
      "light",
    );
    expect(preferencesB.preferenceStorage.getItem(SETTINGS_KEY)).toContain(
      "light",
    );
    expect(
      preferencesA.preferenceStorage.servesFromLocalStorage(SETTINGS_KEY),
    ).toBe(false);
    expect(
      preferencesB.preferenceStorage.servesFromLocalStorage(SETTINGS_KEY),
    ).toBe(false);
    expect(settingsA.useSettingsStore.getState().theme).toBe("light");
    expect(settingsB.useSettingsStore.getState()).toMatchObject({
      theme: "light",
      quoteReplyEnabled: false,
      uiFontSize: 19,
    });

    preferencesA.applyDesktopClear(await preferencesA.requestDesktopClear());
    expect(window.localStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(preferencesA.preferenceStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(settingsA.useSettingsStore.getState().theme).toBe("system");
  });
});
