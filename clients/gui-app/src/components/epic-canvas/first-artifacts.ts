import { useLayoutEffect, useState } from "react";
import { isWebApp } from "@/lib/mobile-app";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  type TileSurfaceHolds,
  createTileSurfaceHolds,
} from "./surface-host/tile-surface-holds";

// On the website the Artifacts page is a trip or more behind the chat, so the
// chat shows as soon as it is ready. The apps show both together.
const chatWaitsForArtifacts = (): boolean => !isWebApp();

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

// The loading layout precedes the task handle. Keep its expectation until
// the live section replaces it. Each mounted section owns its own release.
const sections = createTileSurfaceHolds();

export type ArtifactPageAnswer = "waiting" | "ready" | "bypass";

export function useFirstArtifactPage(
  epicId: string,
  tabId: string,
  answer: ArtifactPageAnswer,
) {
  const task = useMaybeOpenEpicHandle();
  useLayoutEffect(() => {
    if (answer !== "waiting") return;
    const release = sections.hold(JSON.stringify([epicId, tabId]));
    const page = task && waitsFor(task).pages.hold(tabId);
    return () => {
      page?.();
      release();
    };
  }, [task, epicId, tabId, answer]);
}

// Start covered even if the chat was buffered before the layout mounted.
// Sibling layout effects can register in either order before the first paint.
export function useSectionPending(
  epicId: string,
  tabId: string,
  engaged: boolean,
) {
  const [waiting, setWaiting] = useState(true);
  useLayoutEffect(() => {
    if (!engaged) return;
    const key = JSON.stringify([epicId, tabId]);
    const update = () => setWaiting(sections.isHeld(key));
    const release = sections.subscribe(key, update);
    update();
    return release;
  }, [epicId, tabId, engaged]);
  return engaged && waiting && chatWaitsForArtifacts();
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
  return candidate && waiting && chatWaitsForArtifacts();
}
