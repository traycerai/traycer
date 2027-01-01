import type { FoldExit } from "./activity-fold-reserve";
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
  onExit: (node: HTMLElement, carried: boolean, exit: FoldExit) => () => void;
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

function afterExit(grid: HTMLElement | null, finish: () => void) {
  const animations =
    grid && typeof grid.getAnimations === "function"
      ? grid.getAnimations()
      : [];
  const exit = animations.find(
    (animation) =>
      "transitionProperty" in animation &&
      animation.transitionProperty === "grid-template-rows",
  );
  // An instantaneous exit can precede the list's ResizeObserver delivery.
  // Give it a layout pass before the latch reads the space that is left.
  if (exit)
    void exit.finished.then(finish, () => requestAnimationFrame(finish));
  else requestAnimationFrame(finish);
}

interface GroupLocation {
  root: HTMLElement;
  key: string;
  turn: string;
  row: string;
  grid: HTMLElement | null;
}

function groupLocation(scope: Scope, node: HTMLElement): GroupLocation | null {
  const row = node.closest<HTMLElement>("[data-row-key]");
  const key = row?.dataset.messageId ?? row?.dataset.rowKey;
  const turn = scope.turnId;
  if (!row?.dataset.rowKey || !key || assistantRowTurnKey(key) !== turn)
    return null;
  const root = scope.scroller();
  if (!root || !root.contains(node)) return null;
  const grid = node.querySelector<HTMLElement>(
    '[data-testid="activity-live-window"]',
  );
  return { root, key, turn, row: row.dataset.rowKey, grid };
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

interface ShownWindow {
  id: string;
  open: number;
  carried: boolean;
}

function windowHeight(grid: HTMLElement | null) {
  return grid?.offsetHeight ?? 0;
}

function finishWindow(
  scope: Scope,
  { row, grid }: GroupLocation,
  steer: HTMLElement,
  last: ShownWindow,
) {
  afterExit(
    grid,
    scope.onExit(steer, last.carried, {
      row,
      group: last.id,
      grid,
      open: Math.max(last.open, windowHeight(grid)),
    }),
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
  const staged = useRef<(() => void) | null>(null);
  const shown = collapsed && (active || carried);
  const previous = useRef<ShownWindow | null>(null);
  useLayoutEffect(() => {
    const lastShown = previous.current;
    const node = ref.current;
    if (!scope || !node) return;
    const location = groupLocation(scope, node);
    if (!location) {
      previous.current = null;
      return;
    }
    const { root, key, turn, grid } = location;
    previous.current = shown
      ? { id: groupId, carried, open: windowHeight(grid) }
      : null;
    if (key === assistantRowId(turn)) {
      rememberWindow(scope, { node, id: groupId, scroller: root, turn }, shown);
      return;
    }
    const handleCarry = () => {
      if (!shown && staged.current) {
        afterExit(grid, staged.current);
        staged.current = null;
        return true;
      }
      if (!carried || !shown || !scope.holdArrival || staged.current)
        return false;
      const target = laterSteer(root, key);
      if (!target) return false;
      arrival.current?.();
      arrival.current = undefined;
      staged.current = scope.onExit(target, true, {
        row: location.row,
        grid,
        group: groupId,
        open: windowHeight(grid),
        reveal: () => setCarried(false),
      });
      return true;
    };
    if (handleCarry()) return;
    if (shown || !collapsed) return;
    const leaving = lastShown !== null && lastShown.id === groupId;
    const steer = laterSteer(root, key);
    if (!steer || !scope.canFollow()) return;
    if (leaving) {
      if (visible(node, root)) finishWindow(scope, location, steer, lastShown);
    } else if (shouldCarry(scope.read(), groupId, location)) {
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
      if (!staged.current) setCarried(false);
    });
    return () => {
      cancelAnimationFrame(id);
      arrival.current?.();
      arrival.current = undefined;
    };
  }, [carried]);
  useLayoutEffect(
    () => () => {
      staged.current?.();
      staged.current = null;
    },
    [],
  );
  const attach = useCallback((node: HTMLDivElement | null) => {
    ref.current = node;
  }, []);
  return { attach, shown };
}
