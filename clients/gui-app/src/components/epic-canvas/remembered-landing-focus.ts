import { createStore, type StoreApi } from "zustand/vanilla";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

interface PinWatch {
  stop: () => void;
  release: (() => void) | null;
}

interface PinSelection {
  readonly session: ArtifactIndexSession;
  readonly epoch: string | null;
}

interface PinWatches extends PinSelection {
  readonly pins: Map<string, PinWatch>;
}

interface UncoveredPins extends PinSelection {
  readonly ids: ReadonlySet<string>;
}

interface RememberedFocusState {
  readonly passed: ReadonlySet<string>;
  readonly uncovered: UncoveredPins | null;
}

export interface RememberedLandingFocus {
  readonly store: StoreApi<RememberedFocusState>;
  keepSession(session: ArtifactIndexSession | null): void;
  holdPin(
    session: ArtifactIndexSession,
    epoch: string | null,
    id: string,
  ): (() => void) | undefined;
  isUncovered(session: ArtifactIndexSession, id: string): boolean;
  pass(id: string): void;
  stopWatching(): void;
}

function sameSelection(
  selection: PinSelection,
  session: ArtifactIndexSession,
  epoch: string | null,
): boolean {
  return selection.session === session && selection.epoch === epoch;
}

/** Decisions and pin coverage belong to the mounted surface, including when
 * its route effects or its active index context are absent. */
export function createRememberedLandingFocus(): RememberedLandingFocus {
  const store = createStore<RememberedFocusState>(() => ({
    passed: new Set(),
    uncovered: null,
  }));
  let watches: PinWatches | null = null;

  function stopWatching(): void {
    const previous = watches;
    watches = null;
    for (const watch of previous?.pins.values() ?? []) {
      watch.stop();
      watch.release?.();
    }
  }

  function keepSession(session: ArtifactIndexSession | null): void {
    const matches = (selection: PinSelection): boolean =>
      selection.session === session &&
      selection.epoch === session.store.getState().authorityEpoch;
    if (watches !== null && !matches(watches)) stopWatching();
    const { uncovered } = store.getState();
    if (uncovered !== null && !matches(uncovered))
      store.setState({ uncovered: null });
  }

  function isUncovered(session: ArtifactIndexSession, id: string): boolean {
    const { uncovered } = store.getState();
    return (
      uncovered?.session === session &&
      uncovered.epoch === session.store.getState().authorityEpoch &&
      uncovered.ids.has(id)
    );
  }

  function recordUncovered(selection: PinSelection, id: string): void {
    store.setState(({ uncovered }) => ({
      uncovered: {
        session: selection.session,
        epoch: selection.epoch,
        ids: new Set(
          uncovered !== null &&
            sameSelection(uncovered, selection.session, selection.epoch)
            ? [...uncovered.ids, id]
            : [id],
        ),
      },
    }));
  }

  function watchPin(selection: PinWatches, id: string): PinWatch {
    const existing = selection.pins.get(id);
    if (existing !== undefined) return existing;
    const watch: PinWatch = { stop: () => undefined, release: null };
    selection.pins.set(id, watch);
    watch.stop = selection.session.observePinCoverageLoss(id, () => {
      watch.release?.();
      watch.release = null;
      recordUncovered(selection, id);
    });
    return watch;
  }

  function holdPin(
    session: ArtifactIndexSession,
    epoch: string | null,
    id: string,
  ): (() => void) | undefined {
    if (epoch !== session.store.getState().authorityEpoch) return undefined;
    if (watches === null || !sameSelection(watches, session, epoch)) {
      keepSession(session);
      watches = { session, epoch, pins: new Map() };
    }
    if (store.getState().passed.has(id) || isUncovered(session, id))
      return undefined;
    const watch = watchPin(watches, id);
    if (isUncovered(session, id)) return undefined;
    const release = session.acquirePin(id, "row");
    watch.release = release;
    // Releasing this holder leaves the watch in place until the surface or
    // selection ends, so a refusal can survive the next holder's re-admission.
    return () => {
      release();
      if (watch.release === release) watch.release = null;
    };
  }

  function pass(id: string): void {
    store.setState((state) =>
      state.passed.has(id) ? state : { passed: new Set([...state.passed, id]) },
    );
  }

  return { store, keepSession, holdPin, isUncovered, pass, stopWatching };
}
