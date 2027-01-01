import {
  createElement,
  useEffect,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";

/**
 * How long a deferred component's code may take, in a built app, before the
 * render waiting for it fails. The code is a local file, so anything this slow
 * is broken, and a container must not wait on it without bound. The Vite dev
 * server can take longer to transform a cold module graph, so it has no limit.
 */
const LOAD_TIMEOUT_MS = 10_000;

/**
 * The limit is counted in steps, because a phone that puts the app to sleep, or
 * a computer that sleeps, stops the load but not the clock: on waking, one timer
 * for the whole limit would fire before the load could go on. A step that ends
 * this much late was slept through and does not count.
 */
const LOAD_TIMEOUT_STEP_MS = 1_000;

/**
 * A component whose code is not part of the app's first load.
 *
 * Unlike `React.lazy`, it never suspends. React holds a resolved Suspense
 * boundary's content back until 300 ms after the most recent fallback anywhere
 * in the window, and a fallback commit holds every other boundary with it, so
 * a lazy body that loads in a few milliseconds still appears about a third of
 * a second late. Instead:
 * - once the code is here, `Component` renders it in the same commit, as a
 *   static import would;
 * - before that, `Component` renders nothing, starts the load, and renders
 *   again when the code arrives;
 * - a load that fails, or in a built app takes longer than `LOAD_TIMEOUT_MS`
 *   while the app is awake,
 *   is thrown from the render waiting for it to the nearest error boundary, as
 *   a failed `React.lazy` import is. As with `React.lazy`, the failure stays
 *   for the window's life, unless the slow load later succeeds.
 */
export interface DeferredComponent<Props extends object> {
  readonly Component: (props: Props) => ReactNode;
  /**
   * Starts the load if it has not started. Every call returns the same
   * promise; it rejects when the load fails or times out.
   */
  readonly preload: () => Promise<void>;
  /** Whether the code is here, for a caller with something to show until then. */
  readonly useLoaded: () => boolean;
}

interface DeferredState<Props extends object> {
  readonly component: ComponentType<Props> | null;
  readonly failure: { readonly error: unknown } | null;
}

export function deferredComponent<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): DeferredComponent<Props> {
  // Replaced, never mutated: a new state is what re-renders a waiting render,
  // a failure included.
  let state: DeferredState<Props> = { component: null, failure: null };
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: DeferredState<Props>): void => {
    state = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const snapshot = (): DeferredState<Props> => state;

  const preload = (): Promise<void> => {
    loading ??= new Promise<void>((resolve, reject) => {
      const fail = (error: unknown): void => {
        if (state.component !== null) return;
        publish({ component: null, failure: { error } });
        reject(
          error instanceof Error
            ? error
            : new Error("This view's code failed to load", { cause: error }),
        );
      };
      let timer: number | null = null;
      const waitStep = (leftMs: number): void => {
        const startedAt = Date.now();
        timer = window.setTimeout(() => {
          const slept = Date.now() - startedAt >= 2 * LOAD_TIMEOUT_STEP_MS;
          const nextMs = slept ? leftMs : leftMs - LOAD_TIMEOUT_STEP_MS;
          if (nextMs > 0) {
            waitStep(nextMs);
            return;
          }
          fail(
            new Error(
              `This view's code did not load within ${LOAD_TIMEOUT_MS} ms`,
            ),
          );
        }, LOAD_TIMEOUT_STEP_MS);
      };
      if (!import.meta.env.DEV) waitStep(LOAD_TIMEOUT_MS);
      // A synchronous throw from `load` takes the same road as a rejection.
      new Promise<ComponentType<Props>>((settle) => {
        settle(load());
      }).then(
        (component) => {
          if (timer !== null) window.clearTimeout(timer);
          const timedOut = state.failure !== null;
          publish({ component, failure: null });
          // A load that succeeds after its timeout clears the failure, and
          // `preload` answers as for any loaded view from then on.
          if (timedOut) loading = Promise.resolve();
          resolve();
        },
        (error: unknown) => {
          if (timer !== null) window.clearTimeout(timer);
          fail(error);
        },
      );
    });
    return loading;
  };

  const useLoaded = (): boolean =>
    useSyncExternalStore(subscribe, snapshot).component !== null;

  const Component = (props: Props): ReactNode => {
    const current = useSyncExternalStore(subscribe, snapshot);
    useEffect(() => {
      if (current.component === null && current.failure === null) {
        // The render reports a failure; this effect only starts the load.
        preload().catch(() => undefined);
      }
    }, [current]);
    if (current.failure !== null) throw current.failure.error;
    return current.component === null
      ? null
      : createElement(current.component, props);
  };

  return { Component, preload, useLoaded };
}
