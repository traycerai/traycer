// The browser globals the stored sign-in needs, for a node test: storage, a
// window that hears `storage` events, and Web Locks.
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
