import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { CommGraphSelectionScopeContext } from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import {
  focusInGraph,
  graphTileOf,
} from "@/components/epic-canvas/comm-graph/comm-graph-focus";

/** What a canvas shows the messages of. */
export type CommGraphDetail =
  | { readonly kind: "agent"; readonly agentId: string }
  | { readonly kind: "pair"; readonly edgeId: string };

export interface CommGraphDetailSelection {
  readonly detail: CommGraphDetail | null;
  /** Opens `next` for a control of the canvas that was just pressed. */
  readonly pressDetail: (next: CommGraphDetail) => void;
  /** Opens `next` where nothing on the canvas was pressed for it. */
  readonly showDetail: (next: CommGraphDetail) => void;
  readonly closeDetail: () => void;
}

/**
 * The open detail of `canvas`, of which there is one at a time.
 *
 * Closing it returns the keyboard focus to the control it was opened from. That
 * is noted at the press, as the selection outlives its panel: the panel of an
 * agent goes at a position before the agent was there, and comes back while the
 * person is somewhere else.
 */
export function useCommGraphDetail(
  canvas: RefObject<HTMLElement | null>,
): CommGraphDetailSelection {
  const scope = use(CommGraphSelectionScopeContext);
  const [selection, setDetail] = useState<CommGraphDetail | null>(null);
  const [priorScope, setPriorScope] = useState(scope);
  const withdrawn = priorScope !== scope && selection?.kind === "pair";
  if (priorScope !== scope) setPriorScope(scope);
  if (withdrawn) setDetail(null);
  const detail = withdrawn ? null : selection;
  const openerRef = useRef<Element | null>(null);
  const isClosingRef = useRef(false);

  const open = useCallback((next: CommGraphDetail, opener: Element | null) => {
    openerRef.current = opener;
    // A press on an agent of the graph comes here twice, by its button and by
    // its node, and only the first of them is to change anything.
    setDetail((current) =>
      current !== null && isSameDetail(current, next) ? current : next,
    );
  }, []);
  const pressDetail = useCallback(
    (next: CommGraphDetail) => {
      const focused = document.activeElement;
      open(next, canvas.current?.contains(focused) === true ? focused : null);
    },
    [canvas, open],
  );
  const showDetail = useCallback(
    (next: CommGraphDetail) => open(next, null),
    [open],
  );
  const closeDetail = useCallback(() => {
    isClosingRef.current = true;
    setDetail(null);
  }, []);
  // A canvas the panel covered can take the focus only once the panel is gone.
  useLayoutEffect(() => {
    const isClosing = isClosingRef.current;
    isClosingRef.current = false;
    if (!isClosing || detail !== null || canvas.current === null) return;
    if (document.activeElement !== document.body) return;
    focusInGraph(graphTileOf(canvas.current), [openerRef.current]);
  }, [canvas, detail]);

  return { detail, pressDetail, showDetail, closeDetail };
}

function isSameDetail(a: CommGraphDetail, b: CommGraphDetail): boolean {
  if (a.kind === "agent") return b.kind === "agent" && a.agentId === b.agentId;
  return b.kind === "pair" && a.edgeId === b.edgeId;
}
