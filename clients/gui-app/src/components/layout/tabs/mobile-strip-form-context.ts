import { createContext, useCallback, useContext } from "react";
import type {
  MobileLevel1Form,
  MobileTileCount,
} from "@/lib/layout/mobile-layout-form";
import { useDockedSidebarStore } from "@/stores/layout/docked-sidebar-store";
import {
  useSideStripCollapsed,
  useSideTabStripStore,
} from "@/stores/layout/side-tab-strip-store";

/** The phone shell's level 1 where it is the sidebar, beside the content or off screen. */
export type MobileStripForm = Exclude<MobileLevel1Form, "drawer">;

/**
 * The form the phone shell's strip draws in, or `null` with no strip in the
 * phone shell: the drawer's form, and every window that is not the phone shell.
 * Provided once, by `MobileStripFormScope`, so the strip's many readers share
 * one measurement.
 */
export const MobileStripFormContext = createContext<MobileStripForm | null>(
  null,
);

export function useMobileStripForm(): MobileStripForm | null {
  return useContext(MobileStripFormContext);
}

/** The phone shell's sidebar where it shows, and the room a resize has. */
export interface MobileSidebarRoom {
  /** The width the sidebar draws at. */
  readonly widthPx: number;
  /** The shell's box after the safe-area insets. */
  readonly contentWidth: number;
  /** How many tiles show beside the sidebar. */
  readonly tiles: MobileTileCount;
}

/** `null` with no strip in the phone shell, as {@link MobileStripFormContext}. */
export const MobileSidebarRoomContext = createContext<MobileSidebarRoom | null>(
  null,
);

/**
 * What the phone shell's sidebar button does, `null` where the shell has none:
 * `"dock"` the sidebar beside the content, or slide it `"over"` content that
 * leaves it no room.
 */
export type MobileSidebarButton = "dock" | "over";

export const MobileSidebarButtonContext =
  createContext<MobileSidebarButton | null>(null);

export function useMobileSidebarButton(): MobileSidebarButton | null {
  return useContext(MobileSidebarButtonContext);
}

/** Whether this screen starts with the sidebar open and keeps the person's choice. */
export const MobileSidebarStartsOpenContext = createContext(false);

/**
 * Opens the phone shell's sidebar beside the content, or puts it away. Where it
 * starts open the choice is the strip's own stored collapse; elsewhere it lasts
 * until the app closes.
 */
export function useSetMobileSidebarDocked(): (docked: boolean) => void {
  const startsOpen = useContext(MobileSidebarStartsOpenContext);
  return useCallback(
    (docked) => {
      if (startsOpen) useSideTabStripStore.getState().setCollapsed(!docked);
      else useDockedSidebarStore.getState().setDocked(docked);
    },
    [startsOpen],
  );
}

/**
 * Whether the strip's collapse can do anything in this window. In the phone
 * shell it does only where the sidebar starts open, since no other screen
 * reads the stored choice, and fits beside the tiles on screen, since it draws
 * nowhere else. Everything that offers the collapse asks this: the toggle, the chord, the palette row, the Settings row.
 */
export function useSideStripCollapseOffered(): boolean {
  const mobileForm = useMobileStripForm();
  const startsOpen = useContext(MobileSidebarStartsOpenContext);
  const docks = useMobileSidebarButton() === "dock";
  return mobileForm === null || (startsOpen && docks);
}

/**
 * Whether the strip draws collapsed, as a rail of icons: the person's choice on
 * desktop, never in the phone shell, which hides the sidebar instead. Everything
 * that draws the strip reads this; the choice itself stays
 * `useSideStripCollapsed`.
 */
export function useSideStripDrawnCollapsed(): boolean {
  const mobileForm = useMobileStripForm();
  const collapsed = useSideStripCollapsed();
  return mobileForm === null && collapsed;
}
