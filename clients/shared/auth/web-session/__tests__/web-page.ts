// The browser globals the stored sign-in needs, for a node test: storage, a
// window that hears `storage` events, and Web Locks.
import { AsyncLocalStorage } from "node:async_hooks";
import { vi } from "vitest";

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  clear(): void {
    this.values.clear();
  }
  copy(): Map<string, string> {
    return new Map(this.values);
  }
}

/**
 * One tab with its own view of `localStorage`: a browser brings a tab the other
 * tabs' writes a little late, and by another road than its Web Locks. What the
 * tab writes lands on top of whatever is stored. Code belongs to the tab whose
 * `run` started it.
 */
export class Tab {
  private seen: Map<string, string> | null = null;

  run<T>(code: () => T): T {
    return runningTab.run(this, code);
  }
  /** From now on other tabs' writes do not show. */
  fallBehind(): void {
    this.seen = local.copy();
  }
  getItem(key: string): string | null {
    return this.seen === null
      ? local.getItem(key)
      : (this.seen.get(key) ?? null);
  }
  setItem(key: string, value: string): void {
    this.seen?.set(key, value);
    local.setItem(key, value);
  }
}

const runningTab = new AsyncLocalStorage<Tab>();

/** After `installWebPage`: code run in a `Tab` gets that tab's storage. */
export function installTabs(): void {
  const page = new Tab();
  const current = (): Tab => runningTab.getStore() ?? page;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => current().getItem(key),
    setItem: (key: string, value: string) => current().setItem(key, value),
  });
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

export const reload = vi.fn();
export const local = new MemoryStorage();
const session = new MemoryStorage();

/** Another tab's write reaching this one. */
export function storageEvent(): void {
  window.dispatchEvent(
    Object.assign(new Event("storage"), { key: "traycer-web-session" }),
  );
}

/** Grants a name to one holder at a time, in request order, as a browser does. */
export function installWebLocks(): void {
  const tails = new Map<string, Promise<unknown>>();
  const pending: { name: string }[] = [];
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request(name: string, callback: () => Promise<unknown>) {
        const waiting = { name };
        pending.push(waiting);
        const held = (tails.get(name) ?? Promise.resolve()).then(() => {
          pending.splice(pending.indexOf(waiting), 1);
          return callback();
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
