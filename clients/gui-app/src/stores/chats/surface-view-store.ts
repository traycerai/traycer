import { startTransition, useEffect, useMemo, useState } from "react";
import type { StoreApi } from "zustand";
import { shallow } from "zustand/shallow";

/**
 * What a surface's view store says about the render that revealed it: whether
 * the selected slice it showed while hidden was behind the live store. One
 * object per reveal, so an effect keyed on it runs once for each.
 */
export interface SurfaceReveal {
  readonly behind: boolean;
}

export interface SurfaceView<T> {
  /** The store to render from: live while visible, a snapshot while hidden. */
  readonly store: StoreApi<T>;
  /** The latest reveal, or null before the surface was first revealed. */
  readonly reveal: SurfaceReveal | null;
}

/** Written only by render: what the surface is, and when it was hidden. */
interface ViewState<T> {
  readonly store: StoreApi<T>;
  readonly visible: boolean;
  /** Counts hides (and store swaps), so a catch-up names the hide it is for. */
  readonly hide: number;
  /** The session as it stood when the surface was hidden; null while visible. */
  readonly hiddenAt: T | null;
  readonly reveal: SurfaceReveal | null;
}

/** Written only by the idle catch-up, for one hide of one store. */
interface CatchUp<T> {
  readonly store: StoreApi<T>;
  readonly hide: number;
  readonly snapshot: T;
}

function viewStateFor<T>(
  store: StoreApi<T>,
  visible: boolean,
  hide: number,
  reveal: SurfaceReveal | null,
): ViewState<T> {
  return {
    store,
    visible,
    hide,
    hiddenAt: visible ? null : store.getState(),
    reveal,
  };
}

/** What a hidden surface shows: the latest catch-up of this hide, if any. */
function shownSnapshot<T>(
  view: ViewState<T>,
  catchUp: CatchUp<T> | null,
): T | null {
  if (view.hiddenAt === null) return null;
  return catchUp !== null &&
    catchUp.store === view.store &&
    catchUp.hide === view.hide
    ? catchUp.snapshot
    : view.hiddenAt;
}

/** How a surface's view store follows its session; keep it stable. */
export interface SurfaceViewPolicy<T, S> {
  /** Whether the session is at rest, so the snapshot may keep up with it. */
  readonly atRest: (state: T) => boolean;
  /**
   * Whether the surface already draws what `snapshot` holds, so catching up
   * from it can run in a transition. A catch-up that first mounts what the
   * surface draws commits as an ordinary update: mounted in a transition, a
   * hidden transcript list was seen to come up with no rows.
   */
  readonly drawsSnapshot: (snapshot: T) => boolean;
  /** What the surface draws from the store; compared shallowly. */
  readonly select: (state: T) => S;
}

/** A read-only view of `state`; writes still reach the live store. */
function snapshotStore<T>(store: StoreApi<T>, state: T): StoreApi<T> {
  return {
    getState: () => state,
    getInitialState: () => state,
    setState: store.setState,
    subscribe: () => () => {},
  };
}

function whenIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(run, { timeout: 2000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 0);
  return () => window.clearTimeout(id);
}

/**
 * The store a chat surface's transcript renders from.
 *
 * While the surface is visible it is the session store. While it is hidden it
 * is the session as it stood when the surface was hidden, so a hidden surface
 * does no render, layout or highlighting per streamed delta: with several
 * chats streaming behind the visible one, that work held the main thread and
 * starved the visible chat's frames. Whenever the session is `atRest` (for a
 * chat: no turn running, or one stopped to ask the person something) the
 * snapshot keeps up with it, at idle and (once the surface draws something)
 * in a transition so it yields to the visible chat; only a stream is skipped. A
 * return at rest finds nothing to catch up; a return mid-stream catches up in
 * the render that reveals the surface, and `reveal.behind` tells it so.
 *
 * Only what a hidden surface would merely draw may read this view. Anything
 * that has to act while the surface is hidden reads the session store.
 */
export function useSurfaceViewStore<T, S>(
  store: StoreApi<T>,
  visible: boolean,
  policy: SurfaceViewPolicy<T, S>,
): SurfaceView<T> {
  // Not compiled. The compiler caches each value a branch below builds until
  // that branch runs again, and those values hold whole session states: a
  // superseded snapshot, up to one transcript window, would stay reachable
  // from the tile after it stops being shown. The hook memoizes by hand.
  "use no memo";
  const { atRest, drawsSnapshot, select } = policy;
  // Two states on purpose. A catch-up commits in a transition; were it an
  // update of the state a reveal writes during render, a reveal rendered
  // while it is pending would be replayed under it, and the surface would
  // reveal twice.
  const [view, setView] = useState(() =>
    viewStateFor(store, visible, visible ? 0 : 1, null),
  );
  const [catchUp, setCatchUp] = useState<CatchUp<T> | null>(null);
  let current = view;
  if (store !== view.store) {
    current = viewStateFor(store, visible, view.hide + 1, null);
    setView(current);
  } else if (visible !== view.visible) {
    if (visible) {
      const shown = shownSnapshot(view, catchUp);
      const reveal =
        shown === null
          ? view.reveal
          : { behind: !shallow(select(shown), select(store.getState())) };
      current = viewStateFor(store, true, view.hide, reveal);
    } else {
      current = viewStateFor(store, false, view.hide + 1, view.reveal);
    }
    setView(current);
  }
  // A committed catch-up becomes what this hide shows, and is let go, so no
  // superseded session state stays reachable from here.
  if (catchUp !== null) {
    const counts = shownSnapshot(current, catchUp) === catchUp.snapshot;
    if (counts) {
      current = { ...current, hiddenAt: catchUp.snapshot };
      setView(current);
    }
    setCatchUp(null);
  }

  const snapshot = current.hiddenAt;
  const { hide } = current;
  useEffect(() => {
    if (snapshot === null) return;
    let cancel: (() => void) | null = null;
    const catchUpNow = (): void => {
      if (cancel !== null) return;
      cancel = whenIdle(() => {
        cancel = null;
        const live = store.getState();
        if (shallow(select(snapshot), select(live))) return;
        const update = (): void => {
          setCatchUp({ store, hide, snapshot: live });
        };
        if (drawsSnapshot(snapshot)) startTransition(update);
        else update();
      });
    };
    const follow = (state: T): void => {
      if (atRest(state)) catchUpNow();
    };
    follow(store.getState());
    const unsubscribe = store.subscribe(follow);
    return () => {
      unsubscribe();
      cancel?.();
    };
  }, [store, hide, snapshot, atRest, drawsSnapshot, select]);

  const viewStore = useMemo(
    () => (snapshot === null ? store : snapshotStore(store, snapshot)),
    [store, snapshot],
  );
  return { store: viewStore, reveal: current.reveal };
}
