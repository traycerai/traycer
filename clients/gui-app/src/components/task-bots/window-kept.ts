import {
  createContext,
  use,
  useCallback,
  useState,
  useSyncExternalStore,
} from "react";

/**
 * Stands for one bot's window, whose contents are drawn anew after it has been
 * off the screen. Null outside such a window.
 */
export const WindowKeptContext = createContext<object | null>(null);

/**
 * State that belongs to the window and not to what draws it: an answer that
 * comes while nothing does is still there afterwards. Outside a window it lasts
 * as long as its drawer.
 */
export function createWindowKept<T>(
  initial: T,
): () => readonly [T, (update: (before: T) => T) => void] {
  const values = new WeakMap<object, T>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  return function useWindowKept() {
    const window = use(WindowKeptContext);
    const [own] = useState(() => ({}));
    const owner = window ?? own;
    const read = (): T => {
      const value = values.get(owner);
      return value === undefined ? initial : value;
    };
    const value = useSyncExternalStore(subscribe, read);
    const write = useCallback(
      (update: (before: T) => T): void => {
        const before = values.get(owner);
        values.set(owner, update(before === undefined ? initial : before));
        for (const listener of listeners) listener();
      },
      [owner],
    );
    return [value, write];
  };
}
