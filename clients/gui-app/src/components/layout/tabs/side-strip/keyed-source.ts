import { useLayoutEffect, useState } from "react";

/**
 * A map a list computes once and its rows read one key each from, through
 * `useSyncExternalStore`, so a change to one key re-renders only the rows
 * that read it.
 */
export interface KeyedSource<V> {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly get: (key: string) => V | undefined;
}

interface WritableKeyedSource<V> extends KeyedSource<V> {
  readonly replace: (map: ReadonlyMap<string, V>) => void;
  readonly notify: () => void;
}

function keyedSourceOf<V>(
  initial: ReadonlyMap<string, V>,
): WritableKeyedSource<V> {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },
    get: (key) => current.get(key),
    replace: (map) => {
      current = map;
    },
    notify: () => {
      for (const listener of listeners) listener();
    },
  };
}

/**
 * The list's source for `map`. The map is in place before the rows below
 * render, so the first value a row shows is the right one; a row that did
 * not re-render with the list is told after the commit, and re-renders only
 * if its own key changed.
 */
export function useKeyedSource<V>(map: ReadonlyMap<string, V>): KeyedSource<V> {
  const [source] = useState(() => keyedSourceOf(map));
  source.replace(map);
  useLayoutEffect(() => {
    source.notify();
  }, [source, map]);
  return source;
}

/**
 * A function that returns each map it is given with every key's value
 * replaced by the previous map's where `same` says they match, so an
 * unchanged key keeps its identity and its readers stay put. It remembers
 * the last map it returned.
 */
export function stabilizerOf<V>(
  same: (a: V, b: V) => boolean,
): (next: ReadonlyMap<string, V>) => ReadonlyMap<string, V> {
  let previous: ReadonlyMap<string, V> = new Map();
  return (next) => {
    const stable = new Map<string, V>();
    for (const [key, value] of next) {
      const before = previous.get(key);
      stable.set(
        key,
        before !== undefined && same(before, value) ? before : value,
      );
    }
    previous = stable;
    return stable;
  };
}
