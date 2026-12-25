import type { ComputerClient } from "../../client";
import { homeOf, linkOf, type Remote } from "./rpc";

/** A value many screens read. `get` returns the same object until it changes. */
export interface Readable<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
}

export interface Plane<T> extends Readable<T> {
  set(next: T): void;
}

/**
 * A value kept current by one subscription however many readers it has.
 * `start` runs for the first reader and its cleanup after the last one, and
 * the last value stays readable in between.
 */
export function createPlane<T>(
  initial: T,
  start: (plane: Plane<T>) => () => void,
): Plane<T> {
  let value = initial;
  let stop: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const plane: Plane<T> = {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      const entry = () => listener();
      listeners.add(entry);
      if (listeners.size === 1) stop = start(plane);
      return () => {
        if (!listeners.delete(entry) || listeners.size > 0) return;
        const end = stop;
        stop = null;
        end?.();
      };
    },
  };
  return plane;
}

/** One `build` result for each connected computer, collected with it. */
export function perComputer<T>(
  build: (remote: Remote, computer: ComputerClient) => T,
): (computer: ComputerClient) => T {
  const held = new WeakMap<Remote, T>();
  return (computer) => {
    const remote = linkOf(computer);
    const existing = held.get(remote);
    if (existing !== undefined) return existing;
    const built = build(remote, computer);
    held.set(remote, built);
    return built;
  };
}

/** As `perComputer`, one for the app: a chat's own computer finds the same. */
export function perHome<T>(
  build: (remote: Remote, home: ComputerClient) => T,
): (computer: ComputerClient) => T {
  const of = perComputer(build);
  return (computer) => of(homeOf(computer));
}
