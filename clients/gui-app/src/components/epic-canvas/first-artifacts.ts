import { useLayoutEffect, useState } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  type TileSurfaceHolds,
  createTileSurfaceHolds,
} from "./surface-host/tile-surface-holds";

// The sidebar, first pane and hosted tile are siblings. A retained task or
// another tab of the same task cannot hold this tab's first chat.
function createWaits() {
  return { pages: createTileSurfaceHolds(), panes: createTileSurfaceHolds() };
}
const byTask = new WeakMap<
  OpenEpicStoreHandle,
  {
    readonly pages: TileSurfaceHolds;
    readonly panes: TileSurfaceHolds;
  }
>();

function waitsFor(task: OpenEpicStoreHandle) {
  let waits = byTask.get(task);
  if (!waits) {
    waits = createWaits();
    byTask.set(task, waits);
  }
  return waits;
}

export function useFirstArtifactPage(tabId: string, waiting: boolean) {
  const task = useMaybeOpenEpicHandle();
  useLayoutEffect(() => {
    if (task && waiting) return waitsFor(task).pages.hold(tabId);
  }, [task, tabId, waiting]);
}

export function useEngagedFirstChat(tabId: string, instance: string | null) {
  const task = useMaybeOpenEpicHandle();
  useLayoutEffect(() => {
    if (task && instance !== null)
      return waitsFor(task).panes.hold(JSON.stringify([tabId, instance]));
  }, [task, tabId, instance]);
}

export function useAwaitingArtifacts(
  tabId: string,
  instance: string,
  candidate: boolean,
): boolean {
  const task = useMaybeOpenEpicHandle();
  // A prewarmed frame may be here before either sibling mounts. Subscribe
  // and sample in layout so registrations in either order settle before paint.
  const [waiting, setWaiting] = useState(true);
  useLayoutEffect(() => {
    if (!task || !candidate) return;
    const pane = JSON.stringify([tabId, instance]);
    const { pages, panes } = waitsFor(task);
    function update() {
      setWaiting(pages.isHeld(tabId) && panes.isHeld(pane));
    }
    const release = pages.subscribe(tabId, update);
    const remove = panes.subscribe(pane, update);
    update();
    return () => {
      release();
      remove();
    };
  }, [task, tabId, instance, candidate]);
  return candidate && waiting;
}
