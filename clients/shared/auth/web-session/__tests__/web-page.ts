// The browser globals the stored sign-in needs, for a node test: storage, a
// window that hears `storage` events, and Web Locks.
import { AsyncLocalStorage } from "node:async_hooks";
import { IDBFactory } from "fake-indexeddb";
import { vi } from "vitest";

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  clear(): void {
    this.values.clear();
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
  get length(): number {
    return this.values.size;
  }
  entries(): Map<string, string> {
    return new Map(this.values);
  }
}

export function serializedSignIn(userId: string | null): string {
  return JSON.stringify({
    v: 1,
    session:
      userId === null
        ? null
        : {
            token: `token-of-${userId}`,
            refreshToken: "refresh",
            savedAt: "2026-01-01T00:00:00.000Z",
            user: { id: userId, email: "a@b.invalid", name: "A" },
            rotationCode: null,
          },
  });
}

/**
 * One tab with its own view of `localStorage`, as in a browser with a process
 * for each tab: its own writes show at once, those of other tabs only while it
 * is not `behind`. What it writes lands in the shared storage at once, on top of
 * whatever is there. Code belongs to the tab whose `run` started it.
 */
export class Tab {
  private seen: Map<string, string> | null = null;
  readonly window = Object.assign(new EventTarget(), { location: { reload } });
  /** Throws for a write that this browser refuses. */
  refuse: (key: string, value: string) => void = () => undefined;
  /** A closed tab is granted nothing it still waits for. */
  isClosed = false;

  run<T>(code: () => T): T {
    return runningTab.run(this, code);
  }

  /** From now on other tabs' writes do not show, until `catchUp`. */
  fallBehind(): void {
    this.seen = local.entries();
  }

  /** Other tabs' writes arrive, with their `storage` events. */
  catchUp(): void {
    const before = this.seen ?? local.entries();
    this.seen = null;
    const now = local.entries();
    this.run(() => {
      for (const key of new Set([...before.keys(), ...now.keys()])) {
        if (before.get(key) === now.get(key)) continue;
        this.window.dispatchEvent(Object.assign(new Event("storage"), { key }));
      }
    });
  }

  private get view(): Map<string, string> {
    return this.seen ?? local.entries();
  }
  getItem(key: string): string | null {
    return this.view.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.refuse(key, value);
    this.seen?.set(key, value);
    local.setItem(key, value);
  }
  removeItem(key: string): void {
    this.seen?.delete(key);
    local.removeItem(key);
  }
  key(index: number): string | null {
    return [...this.view.keys()][index] ?? null;
  }
  get length(): number {
    return this.view.size;
  }
}

const runningTab = new AsyncLocalStorage<Tab>();

export interface HeldDatabase {
  /** Lets later opens through; the held ones stay. */
  readonly resume: () => void;
  readonly release: () => void;
}

export interface BusyDatabase {
  readonly end: () => Promise<void>;
}

export interface SlowDatabase {
  readonly factory: { open(name: string, version: number): unknown };
  /** Holds every open from now on. */
  hold(): HeldDatabase;
  /** Keeps another transaction running, which every later one waits behind. */
  keepBusy(): Promise<BusyDatabase>;
}

/**
 * A database whose `open` can be made slow. While it is held, an open starts
 * only on `release`, as one does that waits behind another tab's.
 */
export function slowDatabase(): SlowDatabase {
  const real = new IDBFactory();
  let gate: Promise<void> | null = null;
  return {
    factory: {
      open(name: string, version: number) {
        if (gate === null) return real.open(name, version);
        const waiting: {
          result: IDBDatabase | null;
          error: DOMException | null;
          onupgradeneeded: (() => void) | null;
          onsuccess: (() => void) | null;
          onerror: (() => void) | null;
        } = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
        };
        void gate.then(() => {
          const open = real.open(name, version);
          open.onupgradeneeded = () => {
            waiting.result = open.result;
            waiting.onupgradeneeded?.();
          };
          open.onsuccess = () => {
            waiting.result = open.result;
            waiting.onsuccess?.();
          };
          open.onerror = () => {
            waiting.error = open.error;
            waiting.onerror?.();
          };
        });
        return waiting;
      },
    },
    async keepBusy() {
      const opened = Promise.withResolvers<IDBDatabase>();
      const open = real.open("traycer-browser-key", 1);
      open.onsuccess = () => opened.resolve(open.result);
      const database = await opened.promise;
      const transaction = database.transaction("keys", "readwrite");
      const done = Promise.withResolvers<void>();
      transaction.oncomplete = () => done.resolve();
      let isEnding = false;
      const goOn = (): void => {
        if (isEnding) return;
        transaction.objectStore("keys").get("busy").onsuccess = goOn;
      };
      goOn();
      return {
        end: async () => {
          isEnding = true;
          await done.promise;
          database.close();
        },
      };
    },
    hold() {
      const held = Promise.withResolvers<void>();
      gate = held.promise;
      return {
        resume: () => {
          gate = null;
        },
        release: () => {
          gate = null;
          held.resolve();
        },
      };
    },
  };
}

/** After `installWebPage`: gives each `Tab` its own storage view and window. */
export function installTabs(): void {
  const page = new Tab();
  const current = (): Tab => runningTab.getStore() ?? page;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => current().getItem(key),
    setItem: (key: string, value: string) => current().setItem(key, value),
    removeItem: (key: string) => current().removeItem(key),
    key: (index: number) => current().key(index),
    get length() {
      return current().length;
    },
  });
  vi.stubGlobal("window", {
    addEventListener: (type: string, heard: EventListener) =>
      current().window.addEventListener(type, heard),
    removeEventListener: (type: string, heard: EventListener) =>
      current().window.removeEventListener(type, heard),
    location: { reload },
  });
}

export const reload = vi.fn();
export const local = new MemoryStorage();
const session = new MemoryStorage();

/** Another tab's write reaching this one. */
export function storageEvent(key: string): void {
  window.dispatchEvent(Object.assign(new Event("storage"), { key }));
}

/** Grants a name to one holder at a time, in request order, as a browser does. */
export function installWebLocks(): void {
  const tails = new Map<string, Promise<unknown>>();
  const pending: { name: string }[] = [];
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request(name: string, callback: () => Promise<unknown>) {
        const tab = runningTab.getStore();
        const waiting = { name };
        pending.push(waiting);
        const held = (tails.get(name) ?? Promise.resolve()).then(() => {
          pending.splice(pending.indexOf(waiting), 1);
          return tab?.isClosed === true ? undefined : callback();
        });
        tails.set(
          name,
          held.catch(() => undefined),
        );
        return held;
      },
      query: () => Promise.resolve({ pending }),
    },
  });
}

/** A new browser profile: empty storage and no lock held. */
export function installWebPage(): void {
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", session);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: { reload } }),
  );
  vi.stubGlobal("navigator", {});
  installWebLocks();
  local.clear();
  session.clear();
  reload.mockClear();
}
