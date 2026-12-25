import {
  createElement,
  useLayoutEffect,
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

/** What a deferred component's code has come to. */
export interface DeferredCodeState<Props extends object> {
  readonly component: ComponentType<Props> | null;
  readonly failure: { readonly error: unknown } | null;
}

/** One view's code, loaded once for the window. */
export interface DeferredCode<Props extends object> {
  /** The code as it stands. Starts the load if nothing has yet. */
  readonly useCode: () => DeferredCodeState<Props>;
  /**
   * Starts the load if it has not started. Every call returns the same
   * promise; it rejects when the load fails or times out.
   */
  readonly preload: () => Promise<void>;
  /** Whether the code is here, so that a render draws the view at once. */
  readonly isLoaded: () => boolean;
  /** Loads again after a failure. For a person's own press, never a render. */
  readonly retry: () => void;
}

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
 * - a load that fails, or in a built app takes longer than `LOAD_TIMEOUT_MS`,
 *   is thrown from the render waiting for it to the nearest error boundary, as
 *   a failed `React.lazy` import is. As with `React.lazy`, the failure stays
 *   for the window's life, unless the slow load later succeeds.
 *
 * A view inside a page that must outlive the failure is a `deferredView`.
 */
export interface DeferredComponent<Props extends object> {
  readonly Component: (props: Props) => ReactNode;
  /** As `DeferredCode.preload`. */
  readonly preload: () => Promise<void>;
}

export function deferredCode<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): DeferredCode<Props> {
  // Replaced, never mutated: a new state is what re-renders a waiting render,
  // a failure included.
  let state: DeferredCodeState<Props> = { component: null, failure: null };
  let loading: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: DeferredCodeState<Props>): void => {
    state = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const snapshot = (): DeferredCodeState<Props> => state;

  const preload = (): Promise<void> => {
    if (loading !== null) return loading;
    const attempt = new Promise<void>((resolve, reject) => {
      const fail = (error: unknown): void => {
        if (state.component !== null) {
          // The attempt a retry replaced got here first.
          resolve();
          return;
        }
        // That attempt has failed already, and the retry is still loading.
        if (loading !== attempt) return;
        publish({ component: null, failure: { error } });
        reject(
          error instanceof Error
            ? error
            : new Error("This view's code failed to load", { cause: error }),
        );
      };
      const timer = import.meta.env.DEV
        ? null
        : window.setTimeout(() => {
            fail(
              new Error(
                `This view's code did not load within ${LOAD_TIMEOUT_MS} ms`,
              ),
            );
          }, LOAD_TIMEOUT_MS);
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
    loading = attempt;
    return attempt;
  };

  const useCode = (): DeferredCodeState<Props> => {
    const current = useSyncExternalStore(subscribe, snapshot);
    // Before the paint: the load should not wait for a blank frame.
    useLayoutEffect(() => {
      if (current.component === null && current.failure === null) {
        // The render reports a failure; this effect only starts the load.
        preload().catch(() => undefined);
      }
    }, [current]);
    return current;
  };

  return {
    useCode,
    preload,
    isLoaded: () => state.component !== null,
    retry: () => {
      if (state.failure === null) return;
      loading = null;
      publish({ component: null, failure: null });
      preload().catch(() => undefined);
    },
  };
}

export function deferredComponent<Props extends object>(
  load: () => Promise<ComponentType<Props>>,
): DeferredComponent<Props> {
  const { useCode, preload } = deferredCode(load);
  const Component = (props: Props): ReactNode => {
    const { component, failure } = useCode();
    if (failure !== null) throw failure.error;
    return component === null ? null : createElement(component, props);
  };
  return { Component, preload };
}
