import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
} from "react";
import { registerOverlayAnchor } from "@/components/ui/overlay-anchor-hold";
import {
  artifactIndexTreeIndexOf,
  type ArtifactIndexTreeLayout,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import type {
  ArtifactIndexSession,
  IndexLevelHold,
  IndexLevelWindow,
} from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";

export function useArtifactIndexViewportRows(
  tree: ArtifactIndexTree,
  window: IndexLevelWindow,
) {
  const [heldRows, setHeldRows] = useState<ReadonlyMap<symbol, string>>(
    () => new Map(),
  );
  const pinMount = useCallback((rowKey: string) => {
    const id = Symbol();
    setHeldRows((previous) => new Map(previous).set(id, rowKey));
    return () =>
      setHeldRows((previous) => {
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
  }, []);

  const { count, layout, setWindow } = tree;
  const { start, end } = window;
  useEffect(() => {
    const last = Math.min(count, end);
    setWindow(last > start ? { start, end: last } : null);
  }, [count, end, setWindow, start]);
  useEffect(() => () => setWindow(null), [setWindow]);

  const offsets = new Set<number>();
  for (let index = start; index < Math.min(end, count); index += 1) {
    offsets.add(index);
  }
  for (const key of heldRows.values()) {
    const held = layout.loadedByKey.get(key);
    if (held === undefined) continue;
    const index = artifactIndexTreeIndexOf(layout, held.level, held.offset);
    if (index !== null) offsets.add(index);
  }
  return { offsets: [...offsets].sort((a, b) => a - b), pinMount };
}

interface RowAnchor {
  readonly session: ArtifactIndexSession;
  readonly hold: IndexLevelHold;
  readonly offset: number;
}

function servingPlacement(layout: ArtifactIndexTreeLayout, rowKey: string) {
  const place = layout.loadedByKey.get(rowKey);
  if (place === undefined) return null;
  const level = layout.levels.get(place.level)?.level;
  if (level === undefined) return null;
  // A row drawn by a pending move comes from its pin. It has no serving
  // offset to anchor at its optimistic destination.
  const offset =
    level.drawn === null ? place.offset : level.drawn.levelOffset(place.offset);
  return offset === null ? null : { level, offset };
}

/**
 * Lets a row's anchor go once the index stands: releasing it plans the
 * session's reads again, which can send a watch.
 */
function releaseOnceStanding({ session, hold }: RowAnchor): void {
  if (session.store.getState().indexConfirmed) {
    hold.release();
    return;
  }
  const stop = session.store.subscribe((state) => {
    if (!state.indexConfirmed) return;
    stop();
    hold.release();
  });
}

/**
 * A drawn row, held while it has focus or anything leases it: kept mounted,
 * and its rows kept read. Under a `null` session, the index withheld, it takes
 * no hold on the lane and lets none go until the index stands again.
 */
export function useArtifactIndexViewportRow({
  session,
  layout,
  rowKey,
  pinMount,
}: {
  readonly session: ArtifactIndexSession | null;
  readonly layout: ArtifactIndexTreeLayout;
  readonly rowKey: string;
  readonly pinMount: (rowKey: string) => () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const leases = useRef(0);
  const anchor = useRef<RowAnchor | null>(null);
  const focusHold = useRef<(() => void) | null>(null);
  const placement = useRef({ session, layout });
  const syncAnchor = useCallback(() => {
    const previous = anchor.current;
    const { session, layout } = placement.current;
    const leased = leases.current > 0;
    if (session === null) {
      if (leased || previous === null) return;
      anchor.current = null;
      releaseOnceStanding(previous);
      return;
    }
    const picked = leased ? servingPlacement(layout, rowKey) : null;
    if (picked === null) {
      previous?.hold.release();
      anchor.current = null;
      return;
    }
    if (
      previous?.session === session &&
      previous.hold.canonicalKey === picked.level.canonicalKey
    ) {
      if (previous.offset === picked.offset) return;
      previous.hold.setAnchors([picked.offset]);
      anchor.current = { ...previous, offset: picked.offset };
      return;
    }
    const hold = session.holdLevel(picked.level.key);
    hold.setAnchors([picked.offset]);
    previous?.hold.release();
    anchor.current = { session, hold, offset: picked.offset };
  }, [rowKey]);
  useLayoutEffect(() => {
    placement.current = { session, layout };
    syncAnchor();
  }, [layout, session, syncAnchor]);

  const hold = useCallback(() => {
    leases.current += 1;
    syncAnchor();
    const releaseMount = pinMount(rowKey);
    return () => {
      leases.current -= 1;
      syncAnchor();
      releaseMount();
    };
  }, [rowKey, pinMount, syncAnchor]);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    return registerOverlayAnchor(element, hold);
  }, [hold]);
  useEffect(
    () => () => {
      focusHold.current?.();
      focusHold.current = null;
    },
    [],
  );

  return {
    hold,
    ref,
    onFocus: (event: FocusEvent<HTMLDivElement>) => {
      if (
        event.currentTarget.contains(event.target) &&
        focusHold.current === null
      ) {
        focusHold.current = hold();
      }
    },
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      )
        return;
      focusHold.current?.();
      focusHold.current = null;
    },
  };
}
