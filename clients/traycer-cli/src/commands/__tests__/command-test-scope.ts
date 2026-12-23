import { AsyncLocalStorage } from "node:async_hooks";

/** Keep module mock state tied to the case that started the async work. */
export function createCommandTestScope() {
  const cases = new AsyncLocalStorage<object>();

  function fixture<State extends object>(create: () => State): State {
    const states = new WeakMap<object, State>();
    const outsideCase = create();
    const current = (): State => {
      const key = cases.getStore();
      if (key === undefined) return outsideCase;
      const existing = states.get(key);
      if (existing !== undefined) return existing;
      const created = create();
      states.set(key, created);
      return created;
    };

    return new Proxy(outsideCase, {
      get: (_target, key) => Reflect.get(current(), key),
      set: (_target, key, value) => Reflect.set(current(), key, value),
    });
  }

  return {
    fixture,
    run: (runTest: () => Promise<void>) => cases.run({}, runTest),
  };
}
