// The stores persist to `localStorage`, which the app installs at start.
// Import this before anything that creates a store.
const kept = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
  clear: () => kept.clear(),
};
const window = Object.assign(new EventTarget(), { localStorage });
Object.assign(globalThis, { localStorage, window });
