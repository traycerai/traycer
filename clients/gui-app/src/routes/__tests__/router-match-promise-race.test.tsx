/**
 * Two patches, `patches/@tanstack%2Frouter-core@1.171.15.patch` and
 * `patches/@tanstack%2Freact-router@1.170.18.patch`, carry TanStack/router#7051
 * onto the pinned builds. Unpatched, when an aborted load ends, router-core
 * resolves the match's current `_nonReactive.loadPromise` (after an invalidate,
 * the newer load's) and sets it to `undefined`. The match is still `pending`,
 * so react-router's `MatchInnerImpl` throws `undefined`, the route's
 * `CatchBoundary` passes it through (it renders only `if (error)`), and the
 * app's whole window is replaced by its error screen. Keeping the promise alone
 * is not enough: the pending match then throws a settled promise and React
 * retries it without pause. So react-router throws a render-only
 * `pendingRenderPromise` that stays pending while the match is pending, and
 * router-core resolves it when the match leaves `pending`.
 *
 * `patchedDependencies` is keyed by the exact package version, and bun
 * silently ignores an entry whose version is not installed, so a version bump
 * drops the patches with no error. This file runs the installed build through
 * a real router and real React rendering, so what it certifies is the code the
 * renderer loads. The patches go when the pins reach router-core 1.171.16 and
 * react-router 1.170.19 (TanStack/router#7805), the first pair on which the
 * race is gone without them. Removing them also retires the last case, which
 * reads `router.getMatch` and `_nonReactive.loadPromise`, and moves the
 * other cases' load milestones (`onScreenLoadPromise`) to public behaviour:
 * both are gone from that pair.
 */
import {
  Activity,
  Component,
  Profiler,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRoute,
  type AnyRouter,
} from "@tanstack/react-router";

class CatchRecorder extends Component<
  {
    readonly onCaught: (error: unknown) => void;
    readonly children: ReactNode;
  },
  { readonly failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError(): { readonly failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: unknown): void {
    this.props.onCaught(error);
  }

  render(): ReactNode {
    return this.state.failed ? (
      <div data-testid="outer-boundary" />
    ) : (
      this.props.children
    );
  }
}

interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * The screens a test renders, each reporting from its mount effect: a test
 * waits on `reached(name)` instead of polling the DOM.
 */
interface Screens {
  readonly reached: (name: string) => Promise<void>;
  readonly mark: (name: string) => void;
}

function createScreens(): Screens {
  const marks = new Map<string, Deferred>();
  const markFor = (name: string): Deferred => {
    const existing = marks.get(name);
    if (existing) {
      return existing;
    }
    const created = deferred();
    marks.set(name, created);
    return created;
  };
  return {
    reached: (name) => markFor(name).promise,
    mark: (name) => {
      markFor(name).resolve();
    },
  };
}

function Screen({
  name,
  screens,
}: {
  readonly name: string;
  readonly screens: Screens;
}): ReactNode {
  useEffect(() => {
    screens.mark(name);
  }, [name, screens]);
  return <div data-testid={name} />;
}

const PENDING_MS = 10;

/**
 * The router arms its pending delay with the global `setTimeout`; a test
 * advances it instead of waiting. React keeps the timers it loaded with, so
 * this does not reach React, and Testing Library's own `findBy*`/`waitFor`
 * (whose drain needs the real `setTimeout`) are not used.
 */
function fakeRouterTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

/**
 * A loader that never settles on its own: it rejects with an `AbortError` once
 * the match's `abortController` aborts, which is what `fetch` does.
 */
function loaderAbortedBySignal(
  abortController: AbortController,
): Promise<void> {
  return new Promise<void>((_resolve, reject) => {
    abortController.signal.addEventListener("abort", () => {
      reject(new DOMException("aborted", "AbortError"));
    });
  });
}

function buildRouter(routeTree: AnyRoute, screens: Screens): AnyRouter {
  return createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/"] }),
    defaultPendingMs: PENDING_MS,
    defaultPendingMinMs: 0,
    defaultPendingComponent: () => <Screen name="pending" screens={screens} />,
    defaultErrorComponent: () => <div data-testid="route-error" />,
  });
}

/**
 * The load promise React threw when it suspended on the on-screen match of
 * `routeId`. The router resolves it at the end of the aborted load, which is
 * the milestone a test waits on before it lets React's clock run.
 */
function onScreenLoadPromise(
  router: AnyRouter,
  routeId: string,
): Promise<void> {
  const match = router.stores.matches
    .get()
    .find((candidate) => candidate.routeId === routeId);
  const promise = match && router.getMatch(match.id)?._nonReactive.loadPromise;
  if (!promise) {
    throw new Error(`no load promise on the pending match of ${routeId}`);
  }
  return promise;
}

/**
 * React holds the commit of a retry until its fallback has been on screen this
 * long, timed by the clock it reads from `performance.now`.
 */
const SUSPENSE_RETRY_THROTTLE_MS = 300;

/**
 * The most commits React makes for the router after a pending match's load has
 * ended while a newer load of it is still pending. With the fix React makes at
 * most 3, the newer load's own state updates; the bound leaves room for the
 * router to add one. A match that throws an already-settled promise is retried
 * the moment React sees it, and nothing slows the retry once the throttle is
 * spent: the loop passes the bound within the window, and the wait ends on the
 * first commit past it.
 */
const MAX_COMMITS_AFTER_LOAD_ENDS = 10;

/**
 * The clock React reads, moved on by the test: `performance.now` plus what the
 * test has advanced it by.
 */
function controlReactClock(): { readonly advance: (ms: number) => void } {
  const realNow = performance.now.bind(performance);
  let advanced = 0;
  vi.spyOn(performance, "now").mockImplementation(() => realNow() + advanced);
  return {
    advance: (ms) => {
      advanced += ms;
    },
  };
}

function createTickStore(): {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => number;
  readonly bump: () => number;
} {
  let tick = 0;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => tick,
    bump: () => {
      tick += 1;
      listeners.forEach((listener) => {
        listener();
      });
      return tick;
    },
  };
}

function IdleMarker({
  request,
  onRender,
}: {
  readonly request: number;
  readonly onRender: (request: number) => void;
}): ReactNode {
  onRender(request);
  return <span>{request}</span>;
}

interface RouterProbe {
  readonly caught: unknown[];
  readonly commits: number[];
  readonly renderedRequests: number[];
  readonly clock: { readonly advance: (ms: number) => void };
  /** Asks for an idle render and returns the request's token. */
  readonly requestIdleRender: () => number;
  /** Resolves the first time `condition` holds when a probe event fires. */
  readonly until: (condition: () => boolean) => Promise<void>;
}

/**
 * The router under a boundary that records what it catches, with probes on
 * React's own work. `commits` counts the router subtree's commits. The idle
 * marker is a hidden `Activity`: an update inside it renders at the offscreen
 * lane, which React takes up only when nothing else is pending, so its render
 * says React has no retry of the router's boundaries left. Nothing in a hidden
 * tree commits an effect or reports to a `Profiler`, so the render is the
 * event. Each probe callback wakes the `until` waiters.
 */
function mountRouter(router: AnyRouter): RouterProbe {
  const caught: unknown[] = [];
  const commits: number[] = [];
  const renderedRequests: number[] = [];
  const clock = controlReactClock();
  const idleRequests = createTickStore();
  const waiters = new Set<() => void>();
  const notify = (): void => {
    waiters.forEach((wake) => {
      wake();
    });
  };

  function Probed(): ReactNode {
    const request = useSyncExternalStore(
      idleRequests.subscribe,
      idleRequests.getSnapshot,
    );
    return (
      <>
        <Profiler
          id="router"
          onRender={() => {
            commits.push(commits.length);
            notify();
          }}
        >
          <RouterProvider router={router} />
        </Profiler>
        <Activity mode="hidden">
          <IdleMarker
            request={request}
            onRender={(rendered) => {
              renderedRequests.push(rendered);
              notify();
            }}
          />
        </Activity>
      </>
    );
  }

  render(
    <CatchRecorder
      onCaught={(error) => {
        caught.push(error);
        notify();
      }}
    >
      <Probed />
    </CatchRecorder>,
  );
  return {
    caught,
    commits,
    renderedRequests,
    clock,
    requestIdleRender: idleRequests.bump,
    until: (condition) =>
      new Promise<void>((resolve) => {
        const wake = (): void => {
          if (condition()) {
            waiters.delete(wake);
            resolve();
          }
        };
        waiters.add(wake);
        wake();
      }),
  };
}

interface LoadEndMilestones {
  /** The newer load's loader has been called. */
  readonly newerLoaderEntered: Promise<void>;
  /** The aborted load's end has reached the match the screen shows. */
  readonly abortedLoadEnded: Promise<void>;
}

/**
 * Once both load milestones hold, moves React's clock past its retry throttle
 * and waits for React to finish what the aborted load's end set going: the
 * idle marker renders the token requested here, an error reaches the outer
 * boundary, or the commits pass the cap (a loop never lets the offscreen lane
 * render). Returns the router commits made meanwhile.
 */
async function settleAfterLoadEnds(
  probe: RouterProbe,
  milestones: LoadEndMilestones,
): Promise<number> {
  await Promise.all([
    milestones.newerLoaderEntered,
    milestones.abortedLoadEnded,
  ]);
  const commitsBefore = probe.commits.length;
  probe.clock.advance(SUSPENSE_RETRY_THROTTLE_MS);
  const token = probe.requestIdleRender();
  await probe.until(
    () =>
      probe.renderedRequests.includes(token) ||
      probe.caught.length > 0 ||
      probe.commits.length - commitsBefore > MAX_COMMITS_AFTER_LOAD_ENDS,
  );
  return probe.commits.length - commitsBefore;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a match whose load promise the router cleared", () => {
  it("renders the route, in a bounded number of commits, when a load on screen is aborted by an invalidate", async () => {
    fakeRouterTimers();
    const screens = createScreens();
    const firstLoaderEntered = deferred();
    const newerLoaderEntered = deferred();
    const secondLoad = deferred();
    let loads = 0;
    const rootRoute = createRootRoute();
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      loader: ({ abortController }) => {
        loads += 1;
        if (loads === 1) {
          firstLoaderEntered.resolve();
          return loaderAbortedBySignal(abortController);
        }
        newerLoaderEntered.resolve();
        return secondLoad.promise;
      },
      component: () => <Screen name="index" screens={screens} />,
    });
    const router = buildRouter(rootRoute.addChildren([indexRoute]), screens);
    const probe = mountRouter(router);
    await firstLoaderEntered.promise;
    await vi.advanceTimersByTimeAsync(PENDING_MS);
    await screens.reached("pending");
    const abortedLoadEnded = onScreenLoadPromise(router, "/");

    // An async `act` would not return while the router's suspended transition
    // waits on the held second load, so the invalidate starts in a sync act.
    act(() => {
      void router.invalidate();
    });
    const commitsAfterLoadEnds = await settleAfterLoadEnds(probe, {
      newerLoaderEntered: newerLoaderEntered.promise,
      abortedLoadEnded,
    });

    expect(probe.caught).toEqual([]);
    expect(commitsAfterLoadEnds).toBeLessThanOrEqual(
      MAX_COMMITS_AFTER_LOAD_ENDS,
    );
    secondLoad.resolve();
    await screens.reached("index");
  });

  it("renders the superseding route when a pending navigation on screen is aborted", async () => {
    fakeRouterTimers();
    const screens = createScreens();
    const slowLoaderEntered = deferred();
    const nextLoaderEntered = deferred();
    const gate = deferred();
    const rootRoute = createRootRoute();
    const homeRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <Screen name="home" screens={screens} />,
    });
    const slowRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/slow",
      loader: ({ abortController }) => {
        slowLoaderEntered.resolve();
        return loaderAbortedBySignal(abortController);
      },
      component: () => <Screen name="slow" screens={screens} />,
    });
    const nextRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/next",
      pendingMs: Infinity,
      loader: () => {
        nextLoaderEntered.resolve();
        return gate.promise;
      },
      component: () => <Screen name="next" screens={screens} />,
    });
    const router = buildRouter(
      rootRoute.addChildren([homeRoute, slowRoute, nextRoute]),
      screens,
    );
    const probe = mountRouter(router);
    await screens.reached("home");

    act(() => {
      void router.navigate({ href: "/slow" });
    });
    await slowLoaderEntered.promise;
    await vi.advanceTimersByTimeAsync(PENDING_MS);
    await screens.reached("pending");
    const abortedLoadEnded = onScreenLoadPromise(router, "/slow");

    act(() => {
      void router.navigate({ href: "/next" });
    });
    await settleAfterLoadEnds(probe, {
      newerLoaderEntered: nextLoaderEntered.promise,
      abortedLoadEnded,
    });

    expect(probe.caught).toEqual([]);
    gate.resolve();
    await screens.reached("next");
  });

  it("keeps every finished match's load promise, already resolved", async () => {
    const rootRoute = createRootRoute();
    const firstRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      loader: () => "first",
    });
    const secondRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/second",
      loader: () => "second",
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([firstRoute, secondRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });

    const settledPromises = (): (string | undefined)[] =>
      router.stores.matches
        .get()
        .map((match) => router.getMatch(match.id)?._nonReactive.loadPromise)
        .map((promise) => promise?.status);

    await router.load();
    expect(settledPromises()).toEqual(["resolved", "resolved"]);

    await router.navigate({ href: "/second" });
    expect(settledPromises()).toEqual(["resolved", "resolved"]);
  });
});
