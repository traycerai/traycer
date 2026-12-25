import { type ReactNode } from "react";
import { create } from "zustand";

/**
 * Registry of surface-contributed actions for the right of the mobile header.
 * Desktop never renders the mobile header, so this is unused there.
 *
 * Registration means AVAILABILITY, not presentation. A surface registers its
 * controls while it can serve them (its own mount lifecycle) and unregisters on
 * teardown; it never has to know whether it is the surface on screen. Which
 * entry the header actually shows is resolved from the presented surface at
 * read time (`useMobileHeaderRightActions`), so presentation changes need no
 * cooperation from any writer.
 *
 * That split is load-bearing. Surfaces here deliberately outlive their own
 * presentation - the landing terminal panel stays mounted behind an epic tab,
 * History or Settings to keep its PTYs warm - so "mounted" and "on screen" are
 * different facts, and they change in different commits. A single cell written
 * at those edges has to re-derive the level from them: every writer must gate
 * its publish on presentation, re-assert it when its surface is presented
 * again, and order its release against the next writer's claim. Each of those
 * obligations is a bug when one writer misses it. A registry keyed by surface
 * makes the writes commutative - registering and unregistering different keys
 * cannot race, a stale entry is simply never resolved - and the header's
 * output a pure function of layout state, correct in the same commit the
 * presented surface changes.
 */
interface MobileHeaderState {
  readonly rightActionEntries: ReadonlyMap<string, ReactNode>;
  readonly registerRightActions: (key: string, node: ReactNode) => void;
  readonly unregisterRightActions: (key: string) => void;
  /**
   * The epic tabs whose one-tile view names its front tab in the header, in
   * place of the task's name and the tab's right actions, and draws the task's
   * menu there. Registered while the view can serve it, the same split as the
   * right actions: whether a tab's entry shows is the header's resolution from
   * the presented surface.
   */
  readonly frontTabTabIds: ReadonlySet<string>;
  readonly registerFrontTab: (tabId: string) => void;
  readonly unregisterFrontTab: (tabId: string) => void;
  /**
   * Where the presented view draws its front tab and its panel button. The view
   * renders them from inside its own task, so they read that task's state; the
   * header only places them.
   */
  readonly notificationSlot: HTMLElement | null;
  readonly setNotificationSlot: (node: HTMLElement | null) => void;
  /** First on the open Duo's rail, where the sidebar's bell is drawn. */
  readonly railNotificationSlot: HTMLElement | null;
  readonly setRailNotificationSlot: (node: HTMLElement | null) => void;
  readonly newTaskSlot: HTMLElement | null;
  readonly setNewTaskSlot: (node: HTMLElement | null) => void;
  readonly railSlot: HTMLElement | null;
  readonly setRailSlot: (node: HTMLElement | null) => void;
  readonly frontTabSlot: HTMLElement | null;
  readonly taskActionsSlot: HTMLElement | null;
  readonly setFrontTabSlot: (node: HTMLElement | null) => void;
  readonly setTaskActionsSlot: (node: HTMLElement | null) => void;
}

/**
 * Key for the landing terminal toggle as hosted by one start page. There is
 * exactly one window-wide panel, but its entry is keyed by the start page
 * HOSTING it: two mounted start pages are two presentation targets, and an
 * entry named only "the panel" would keep resolving - with the previous
 * page's toggle baked in - across the focus commit that moves the panel
 * between them.
 */
export function landingTerminalRightActionsKey(landingPageId: string): string {
  return `landing-terminal:${landingPageId}`;
}

/** Key for an epic tab's header actions (the tab switcher trigger). */
export function epicTabRightActionsKey(tabId: string): string {
  return `epic-tab:${tabId}`;
}

/** The page's header on a phone, or the modal's in a narrowed window. */
export type HistoryHeaderPlace = "page" | "modal";

/**
 * Key for History's header actions. The page can stay mounted under the
 * modal, so each registers for its own header.
 */
export function historyRightActionsKey(place: HistoryHeaderPlace): string {
  return `history:${place}`;
}

export const useMobileHeaderStore = create<MobileHeaderState>((set) => ({
  rightActionEntries: new Map<string, ReactNode>(),
  registerRightActions: (key, node) => {
    set((state) => {
      const next = new Map(state.rightActionEntries);
      next.set(key, node);
      return { rightActionEntries: next };
    });
  },
  unregisterRightActions: (key) => {
    set((state) => {
      if (!state.rightActionEntries.has(key)) return state;
      const next = new Map(state.rightActionEntries);
      next.delete(key);
      return { rightActionEntries: next };
    });
  },
  frontTabTabIds: new Set<string>(),
  registerFrontTab: (tabId) => {
    set((state) => {
      if (state.frontTabTabIds.has(tabId)) return state;
      return { frontTabTabIds: new Set(state.frontTabTabIds).add(tabId) };
    });
  },
  unregisterFrontTab: (tabId) => {
    set((state) => {
      if (!state.frontTabTabIds.has(tabId)) return state;
      const next = new Set(state.frontTabTabIds);
      next.delete(tabId);
      return { frontTabTabIds: next };
    });
  },
  notificationSlot: null,
  setNotificationSlot: (notificationSlot) => set({ notificationSlot }),
  railNotificationSlot: null,
  setRailNotificationSlot: (railNotificationSlot) =>
    set({ railNotificationSlot }),
  newTaskSlot: null,
  setNewTaskSlot: (newTaskSlot) => set({ newTaskSlot }),
  railSlot: null,
  setRailSlot: (railSlot) => set({ railSlot }),
  frontTabSlot: null,
  taskActionsSlot: null,
  setFrontTabSlot: (node) => {
    set({ frontTabSlot: node });
  },
  setTaskActionsSlot: (node) => {
    set({ taskActionsSlot: node });
  },
}));
