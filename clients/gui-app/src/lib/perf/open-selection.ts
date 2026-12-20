import {
  selectMobileTile,
  tileChatId,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { isMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  makeSelectActiveTileRef,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { selectHostFocusedRef } from "@/stores/tabs/selectors";
import { useEngagedMobileTileStore } from "@/stores/engaged-mobile-tile-store";
import { useTileFindStore } from "@/stores/tile-find/tile-find-store";
import { useTabsStore } from "@/stores/tabs/store";
import { firstPaneId } from "@/stores/epics/canvas/tile-tree";
import type { TabRef } from "@/stores/tabs/types";
import {
  beginPendingOpen,
  emptyPaneKey,
  selectOpen,
  settlePendingOpen,
  type OpenDestination,
} from "./open-timing";

function focusedDestination(ref: TabRef | null): OpenDestination | null {
  if (ref?.kind !== "epic") return null;
  const state = useEpicCanvasStore.getState();
  const tab = state.tabsById[ref.id];
  if (!tab) return null;
  const canvas = state.canvasByTabId[ref.id];
  const mobile = isMobileViewport();
  const tile =
    canvas && mobile
      ? (useEngagedMobileTileStore.getState().byTabId.get(ref.id) ??
        selectMobileTile(canvas)?.ref)
      : makeSelectActiveTileRef(ref.id)(state);
  if (tile)
    return {
      tabId: ref.id,
      epicId: tab.epicId,
      instanceId: tile.instanceId,
      chatId: tileChatId(tile),
      kind: tile.type,
    };
  if (canvas?.root) {
    const paneId = mobile ? firstPaneId(canvas.root) : canvas.activePaneId;
    if (paneId !== null)
      return {
        tabId: ref.id,
        epicId: tab.epicId,
        instanceId: emptyPaneKey(ref.id, paneId),
        chatId: null,
        kind: "empty-pane",
      };
  }
  return {
    tabId: ref.id,
    epicId: tab.epicId,
    instanceId: null,
    chatId: null,
    kind: "task",
  };
}

function sameDestination(
  a: OpenDestination | null,
  b: OpenDestination | null,
): boolean {
  if (!a || !b) return a === b;
  return (
    a.tabId === b.tabId &&
    a.epicId === b.epicId &&
    a.instanceId === b.instanceId &&
    a.kind === b.kind &&
    a.chatId === b.chatId
  );
}

// Header activation and nested placement publish separately. Read the
// committed pair together, including focus-only switches in either split.
export function installOpenSelection(): () => void {
  let focused = selectHostFocusedRef(useTabsStore.getState());
  let previous = focusedDestination(focused);
  let pending = false;
  let disposed = false;
  let lastInputAt: number | null = null;
  const capture = (event: Event): void => {
    if (event.isTrusted) lastInputAt = performance.now();
  };
  const events = [
    "click",
    "keydown",
    "pointerdown",
    "pointerup",
    "wheel",
    "input",
  ];
  for (const type of events)
    window.addEventListener(type, capture, { capture: true, passive: true });
  const changed = (): void => {
    if (pending) return;
    const at = performance.now();
    const inputAtSelection = lastInputAt;
    pending = true;
    // React can commit the new reader in an earlier queued microtask.
    // Capture now and attribute the streams once the destination settles.
    beginPendingOpen();
    queueMicrotask(() => {
      pending = false;
      if (disposed) return;
      const next = focusedDestination(focused);
      if (sameDestination(previous, next)) {
        settlePendingOpen();
        return;
      }
      previous = next;
      const open = selectOpen(next, at, inputAtSelection);
      const instanceId = next?.instanceId;
      if (!open || !next || !instanceId || next.kind === "empty-pane") return;
      // TileFindScope registers every mounted tile with its actual eligibility
      // (active canvas pane AND focused task). Listen only during this open.
      const read = () =>
        useTileFindStore.getState().targetsByTileInstanceId[instanceId];
      let frame: number | undefined;
      const check = (): void => {
        const tile = read();
        if (
          tile?.viewTabId !== next.tabId ||
          tile.epicId !== next.epicId ||
          !tile.isEligible
        ) {
          if (frame !== undefined) cancelAnimationFrame(frame);
          frame = undefined;
          return;
        }
        open.mark("tileMountedMs", performance.now());
        if (next.chatId !== null || frame !== undefined) return;
        frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            if (read()?.isEligible) open.finish("shown");
          });
        });
      };
      const stop = useTileFindStore.subscribe((state, before) => {
        if (
          state.targetsByTileInstanceId[instanceId] !==
          before.targetsByTileInstanceId[instanceId]
        )
          check();
      });
      open.stopMount = () => {
        stop();
        if (frame !== undefined) cancelAnimationFrame(frame);
      };
      check();
    });
  };
  const tabs = useTabsStore.subscribe((state, prev) => {
    if (state.activeItemId === prev.activeItemId && state.items === prev.items)
      return;
    focused = selectHostFocusedRef(state);
    changed();
  });
  const canvas = useEpicCanvasStore.subscribe((state, prev) => {
    if (focused?.kind !== "epic") return;
    const id = focused.id;
    const current = state.canvasByTabId[id];
    const before = prev.canvasByTabId[id];
    if (
      current?.activePaneId !== before?.activePaneId ||
      current?.root !== before?.root ||
      current?.tilesByInstanceId !== before?.tilesByInstanceId ||
      state.tabsById[id]?.epicId !== prev.tabsById[id]?.epicId
    )
      changed();
  });
  const mobile = useEngagedMobileTileStore.subscribe(changed);
  return () => {
    disposed = true;
    mobile();
    tabs();
    canvas();
    for (const type of events) window.removeEventListener(type, capture, true);
    selectOpen(null, performance.now(), null);
  };
}
