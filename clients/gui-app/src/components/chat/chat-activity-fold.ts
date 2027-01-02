import { driveWindowClose, type WindowClose } from "./activity-fold-motion";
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
  canWait: WindowClose["canWait"];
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

interface GroupLocation {
  node: HTMLElement;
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
  return { node, root, key, turn, row: row.dataset.rowKey, grid };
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

export function useActivityFold(
  groupId: string,
  active: boolean,
  collapsed: boolean,
) {
  const scope = use(FoldContext);
  const ref = useRef<HTMLDivElement>(null);
  const [carried, setCarried] = useState(false);
  const arrival = useRef<(() => void) | undefined>(undefined);
  const closing = useRef<WindowClose | null>(null);
  const staged = useRef<{
    close: WindowClose;
    grid: HTMLElement | null;
    finish: () => void;
  } | null>(null);
  const shown = collapsed && (active || carried);
  const previous = useRef<ShownWindow | null>(null);
  useLayoutEffect(() => {
    // Reveal can commit after the old scope or the row identity is gone.
    // Only the original grid can complete the exit it started.
    const finishStaged = () => {
      if (!staged.current) {
        if (shown) {
          closing.current?.controller.abort();
          closing.current = null;
        }
        return false;
      }
      if (carried) return false;
      const { grid, finish, close } = staged.current;
      staged.current = null;
      previous.current = null;
      if (shown) close.controller.abort();
      driveWindowClose(grid, close, finish);
      return !shown;
    };
    if (finishStaged()) return;
    const newClose = (steer: HTMLElement, canWait: Scope["canWait"]) => {
      closing.current?.controller.abort();
      const close = { controller: new AbortController(), steer, canWait };
      closing.current = close;
      return close;
    };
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
      if (!carried || !shown || !scope.holdArrival || staged.current)
        return false;
      const target = laterSteer(root, key);
      if (!target) return false;
      arrival.current?.();
      arrival.current = undefined;
      const close = newClose(target, scope.canWait);
      staged.current = {
        close,
        grid,
        finish: scope.onExit(target, true, {
          controller: close.controller,
          row: location.row,
          grid,
          group: groupId,
          open: windowHeight(grid),
          reveal: () => setCarried(false),
        }),
      };
      return true;
    };
    if (handleCarry()) return;
    const startExit = () => {
      if (shown || !collapsed) return;
      const steer = laterSteer(root, key);
      if (!steer || !scope.canFollow()) return;
      if (lastShown?.id === groupId) {
        if (!visible(node, root)) return;
        const close = newClose(steer, scope.canWait);
        const finish = scope.onExit(steer, lastShown.carried, {
          controller: close.controller,
          row: location.row,
          group: lastShown.id,
          grid,
          open: Math.max(lastShown.open, windowHeight(grid)),
        });
        driveWindowClose(grid, close, finish);
      } else if (shouldCarry(scope.read(), groupId, location)) {
        // The replacement container can still have its recycled position.
        // Use the previous window's visibility until the new one is laid out.
        scope.remember(null);
        arrival.current = scope.holdArrival?.();
        setCarried(true);
      }
    };
    startExit();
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
      // The parent can remove this row in the same layout pass that
      // acquired the hold, before the carried render installs its cleanup.
      arrival.current?.();
      arrival.current = undefined;
      const pending = staged.current;
      staged.current = null;
      closing.current?.controller.abort();
      pending?.finish();
    },
    [],
  );
  const attach = useCallback((node: HTMLDivElement | null) => {
    ref.current = node;
  }, []);
  return { attach, shown, closing };
}
