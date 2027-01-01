import {
  createContext,
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  assistantRowId,
  assistantRowTurnKey,
  assistantSliceRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";

export interface Scope {
  turnId: string;
  scroller: () => HTMLElement | null;
  canFollow: () => boolean;
  holdArrival?: (() => () => void) | undefined;
  onExit: (node: HTMLElement, carried: boolean) => () => void;
}

export interface DrawnGroup {
  node: HTMLElement;
  scroller: HTMLElement;
  id: string;
  turn: string;
}

export interface FoldScope extends Scope {
  read: () => DrawnGroup | null;
  remember: (group: DrawnGroup | null) => void;
}

export const FoldContext = createContext<FoldScope | null>(null);

function visible(node: HTMLElement, scroller: HTMLElement) {
  const box = node.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  return (
    box.bottom > view.top &&
    box.top < view.bottom &&
    getComputedStyle(node).visibility !== "hidden"
  );
}

// Virtual containers are reused in arbitrary DOM order. The transcript
// plan knows precisely which assistant slice the steer followed.
function laterSteer(scroller: HTMLElement, key: string) {
  for (const steer of scroller.querySelectorAll<HTMLElement>(
    "[data-steered-after]",
  )) {
    if (
      steer.dataset.steeredAfter === key &&
      getComputedStyle(steer).visibility !== "hidden"
    )
      return steer;
  }
  return null;
}

function afterExit(node: HTMLElement, finish: () => void) {
  // Read after the style change. With reduced motion there is no CSS
  // transition. Cancellation and unmount finish the same exit exactly once.
  const grid = node.querySelector<HTMLElement>(
    '[data-testid="activity-live-window"]',
  );
  const exit =
    grid && typeof grid.getAnimations === "function"
      ? grid
          .getAnimations()
          .find(
            (animation) =>
              "transitionProperty" in animation &&
              animation.transitionProperty === "grid-template-rows",
          )
      : undefined;
  // An instantaneous exit can precede the list's ResizeObserver delivery.
  // Give it a layout pass before the latch tests for a filled floor.
  if (exit)
    void exit.finished.then(finish, () => requestAnimationFrame(finish));
  else requestAnimationFrame(finish);
}

interface GroupLocation {
  root: HTMLElement;
  key: string;
  turn: string;
}

function groupLocation(scope: Scope, node: HTMLElement): GroupLocation | null {
  const row = node.closest<HTMLElement>("[data-row-key]");
  const key = row?.dataset.messageId ?? row?.dataset.rowKey;
  const turn = scope.turnId;
  if (!key || assistantRowTurnKey(key) !== turn) return null;
  const root = scope.scroller();
  if (!root || !root.contains(node)) return null;
  return { root, key, turn };
}

function rememberWindow(scope: FoldScope, group: DrawnGroup, shown: boolean) {
  if (shown) scope.remember(visible(group.node, group.scroller) ? group : null);
  else if (scope.read()?.node === group.node) scope.remember(null);
}

function shouldCarry(
  last: DrawnGroup | null,
  groupId: string,
  { root, key, turn }: GroupLocation,
) {
  return (
    last?.id === groupId &&
    last.turn === turn &&
    last.scroller === root &&
    key === assistantSliceRowId(turn, 0, true)
  );
}

export function useActivityFold(
  groupId: string,
  active: boolean,
  collapsed: boolean,
) {
  const scope = use(FoldContext);
  const ref = useRef<HTMLDivElement>(null);
  const [carried, setCarried] = useState(false);
  const arrival = useRef<(() => void) | undefined>(undefined);
  const shown = collapsed && (active || carried);
  const previous = useRef<{ id: string; carried: boolean } | null>(null);
  useLayoutEffect(() => {
    const lastShown = previous.current;
    previous.current = shown ? { id: groupId, carried } : null;
    const node = ref.current;
    if (!scope || !node) return;
    const location = groupLocation(scope, node);
    if (!location) return;
    const { root, key, turn } = location;
    if (key === assistantRowId(turn)) {
      rememberWindow(scope, { node, id: groupId, scroller: root, turn }, shown);
      return;
    }
    if (shown || !collapsed) return;
    const leaving = lastShown?.id === groupId;
    if (!leaving && !shouldCarry(scope.read(), groupId, location)) return;
    const steer = laterSteer(root, key);
    if (!steer || !scope.canFollow()) return;
    if (leaving) {
      if (visible(node, root))
        afterExit(node, scope.onExit(steer, lastShown.carried));
    } else {
      // The replacement container can still have its recycled position.
      // Use the previous window's visibility until the new one is laid out.
      scope.remember(null);
      arrival.current = scope.holdArrival?.();
      setCarried(true);
    }
  }, [scope, groupId, shown, collapsed, carried]);
  useLayoutEffect(() => {
    if (!carried) return;
    const id = requestAnimationFrame(() => {
      // Lay out the open window first, or its exit has no height to start from.
      ref.current?.getBoundingClientRect();
      setCarried(false);
    });
    return () => {
      cancelAnimationFrame(id);
      arrival.current?.();
      arrival.current = undefined;
    };
  }, [carried]);
  const attach = useCallback((node: HTMLDivElement | null) => {
    ref.current = node;
  }, []);
  return { attach, shown };
}
