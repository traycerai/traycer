/** What `src/native/web-globals.ts` gives the phone. Import it first. */
const kept = new Map<string, string>();

const storage: Storage = {
  get length() {
    return kept.size;
  },
  key: (index) => [...kept.keys()][index] ?? null,
  getItem: (key) => kept.get(key) ?? null,
  setItem: (key, value) => void kept.set(key, value),
  removeItem: (key) => void kept.delete(key),
  clear: () => kept.clear(),
};
Object.defineProperty(globalThis, "localStorage", { value: storage });
Object.defineProperty(globalThis, "window", { value: globalThis });
const events = new EventTarget();
Object.assign(globalThis, {
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
  requestAnimationFrame: (run: (at: number) => void) =>
    setTimeout(() => run(performance.now()), 16),
  cancelAnimationFrame: (frame: ReturnType<typeof setTimeout>) =>
    clearTimeout(frame),
});
