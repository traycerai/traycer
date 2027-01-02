import { holdChatNotificationPresence } from "@/lib/notifications/notification-presence";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  createContext,
  useState,
  use,
  useCallback,
  useSyncExternalStore,
  useLayoutEffect,
} from "react";
import { createTileSurfaceHolds } from "./surface-host/tile-surface-holds";

// The shell and the portal are siblings. Their layout effects can run in
// either order. Read the current answer as well as subscribing to changes.
const panels = createTileSurfaceHolds();
const covers = createTileSurfaceHolds();
const mounted = createTileSurfaceHolds();
const calm = createTileSurfaceHolds();
const inline = createTileSurfaceHolds();
const transcripts = createTileSurfaceHolds();
export const FirstChatInstance = createContext<string | null>(null);

function panelKey(epicId: string, tabId: string): string {
  return JSON.stringify([epicId, tabId]);
}

export function useFirstChatPending(epicId: string, tabId: string): boolean {
  const id = panelKey(epicId, tabId);
  const subscribe = useCallback(
    (f: () => void) => panels.subscribe(id, f),
    [id],
  );
  return useSyncExternalStore(
    subscribe,
    () => panels.isHeld(id),
    () => false,
  );
}

export function isFirstChatHidden(id: string): boolean {
  return covers.isHeld(id);
}

export function useFirstChatHidden(id: string): boolean {
  const subscribe = useCallback(
    (f: () => void) => covers.subscribe(id, f),
    [id],
  );
  return useSyncExternalStore(
    subscribe,
    () => isFirstChatHidden(id),
    () => false,
  );
}

export function usePanelWait(
  epicId: string,
  tabId: string,
  pending: boolean,
): void {
  useLayoutEffect(() => {
    if (pending) return panels.hold(panelKey(epicId, tabId));
  }, [epicId, tabId, pending]);
}

export function useFirstChatCover(id: string | null): void {
  useLayoutEffect(() => {
    if (id !== null) return covers.hold(id);
  }, [id]);
}

/** Nobody has read a chat whose messages are still on their way. */
export function useUnreadWhileWaiting(id: string | null): void {
  useLayoutEffect(() => {
    if (id !== null) return holdChatNotificationPresence(id);
  }, [id]);
}

export function useChatSurface(id: string): void {
  useLayoutEffect(() => mounted.hold(id), [id]);
}

export function useCalmWait(id: string | null): void {
  useLayoutEffect(() => {
    if (id !== null) return calm.hold(id);
  }, [id]);
}

export function useInlineAnswer(id: string | null): void {
  useLayoutEffect(() => {
    if (id !== null) return inline.hold(id);
  }, [id]);
}

// Only a real transcript waits for Artifacts. Unmarked surfaces include
// a fatal refusal, an error boundary and recovery actions.
export function useFirstTranscript(loaded: boolean, blocked: boolean) {
  const waitingForPanel = loaded && !blocked;
  const instance = use(FirstChatInstance);
  useLayoutEffect(() => {
    if (waitingForPanel && instance !== null) return transcripts.hold(instance);
  }, [waitingForPanel, instance]);
}

export function useFirstChatAnswered(
  id: string | null,
  sectionPending: boolean,
): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (id === null) return () => {};
      const unsubscribers = [mounted, calm, inline, transcripts].map((store) =>
        store.subscribe(id, notify),
      );
      return () => {
        for (const remove of unsubscribers) remove();
      };
    },
    [id],
  );
  return useSyncExternalStore(
    subscribe,
    () =>
      id === null ||
      inline.isHeld(id) ||
      (mounted.isHeld(id) &&
        !calm.isHeld(id) &&
        (!sectionPending || !transcripts.isHeld(id))),
    () => true,
  );
}

export interface StripPosition {
  readonly offset: number;
  readonly focused: string | null;
  readonly close: boolean;
  readonly active: string | null;
}
export interface Scope {
  readonly strips: Map<string, StripPosition>;
  readonly epicId: string;
  readonly tabId: string;
  readonly initial: boolean;
  readonly selections: Map<string, string | null>;
  readonly mounted: () => void;
}
export const ScopeContext = createContext<Scope | null>(null);

function identity(
  tile: EpicCanvasTileRef | null,
  paneId: string,
): string | null {
  return tile?.type === "chat"
    ? JSON.stringify([paneId, tile.instanceId, tile.id, tile.hostId])
    : null;
}

// The saved pane and the live pane mount at different times. Retain the
// original choice across the handover. Once changed, even switching back
// to the same chat cannot bring its initial cover back.
export function useFirstSelection(
  tile: EpicCanvasTileRef | null,
  paneId: string,
  slot: MobileTileSlot | undefined,
  done: boolean,
): string | null {
  const scope = use(ScopeContext);
  // Two mobile slots can display different tabs of the same saved pane.
  const selectionId = slot === undefined ? "pane:" + paneId : "mobile:" + slot;
  const key = identity(tile, paneId);
  const [original] = useState(() => {
    if (!scope?.initial) return null;
    if (!scope.selections.has(selectionId)) return key;
    return scope.selections.get(selectionId) ?? null;
  });
  const [cancelled, cancel] = useState(false);
  if (!cancelled && key !== original) cancel(true);
  const candidate = scope && !cancelled && key === original ? original : null;
  useLayoutEffect(() => {
    if (scope?.initial)
      scope.selections.set(selectionId, done ? null : candidate);
  }, [scope, selectionId, candidate, done]);
  return candidate;
}

// The saved and live headers are consecutive mounts of the same shell.
// Retain which side owns the shared rail, including across the handle gate.
export function useMobileEngagement(paired: boolean) {
  const scope = use(ScopeContext);
  const [slot, setSlot] = useState<MobileTileSlot>(() =>
    paired && scope?.selections.get("engaged") === "secondary"
      ? "secondary"
      : "primary",
  );
  if (!paired && slot !== "primary") setSlot("primary");
  useLayoutEffect(() => {
    scope?.selections.set("engaged", slot);
  }, [scope, slot]);
  return { engagedSlot: slot, setEngagedSlot: setSlot };
}
