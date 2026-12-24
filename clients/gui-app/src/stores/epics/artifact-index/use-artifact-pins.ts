import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { EpicIndexPinGrade } from "@traycer/protocol/host/epic/index-subscribe";
import type { ArtifactIndexSession } from "./artifact-index-session";
import { indexPinOf, type IndexPin } from "./artifact-index-store";
import { artifactPinView, type ArtifactPinView } from "./use-artifact-pin";

/** Joins ids into one dependency; no artifact id holds a NUL. */
const ID_SEPARATOR = "\u0000";
const NO_VIEWS: ReadonlyMap<string, ArtifactPinView> = new Map();
const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * The views last read for one caller's id list, so an unrelated store change
 * hands back the same map and the caller does not re-render.
 */
const viewsCache = new WeakMap<
  readonly string[],
  {
    readonly grade: EpicIndexPinGrade;
    readonly pins: readonly (IndexPin | null)[];
    readonly views: ReadonlyMap<string, ArtifactPinView>;
  }
>();

/**
 * {@link useArtifactPin} for a list of ids: each is pinned at `grade` while
 * the caller is mounted and lists it, and the answer is read per id. For a
 * reader that shows or acts on a set it does not render one component per id
 * for (the open tabs a sweep checks, the hits a read filter classifies).
 * Empty while `session` is `null`.
 */
export function useArtifactPins(
  session: ArtifactIndexSession | null,
  artifactIds: readonly string[],
  grade: EpicIndexPinGrade,
): ReadonlyMap<string, ArtifactPinView> {
  const idsKey = artifactIds.join(ID_SEPARATOR);
  const ids = useMemo(
    (): readonly string[] =>
      idsKey.length === 0 ? [] : [...new Set(idsKey.split(ID_SEPARATOR))],
    [idsKey],
  );

  useEffect(() => {
    if (session === null) return undefined;
    const releases = ids.map((id) => session.acquirePin(id, grade));
    return () => {
      for (const release of releases) release();
    };
  }, [session, ids, grade]);

  const read = useCallback((): ReadonlyMap<string, ArtifactPinView> => {
    if (session === null || ids.length === 0) return NO_VIEWS;
    const state = session.store.getState();
    const pins = ids.map((id) => indexPinOf(state, id));
    const previous = viewsCache.get(ids);
    if (
      previous !== undefined &&
      previous.grade === grade &&
      previous.pins.every((pin, index) => pin === pins[index])
    ) {
      return previous.views;
    }
    const views = new Map(
      ids.map((id, index) => [id, artifactPinView(pins[index], grade)]),
    );
    viewsCache.set(ids, { grade, pins, views });
    return views;
  }, [session, ids, grade]);

  return useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    read,
  );
}
