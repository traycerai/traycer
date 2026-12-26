import * as React from "react";
import {
  MOBILE_PHONE_PORTRAIT_WIDTH_LIMIT_PX,
  mobileSidebarFits,
  mobileSidebarStartsOpen,
  resolveMobileLayoutForm,
  type MobileLayoutForm,
  type MobileTileCount,
} from "@/lib/layout/mobile-layout-form";
import {
  readSafeAreaInsets,
  subscribeToSafeAreaInsets,
} from "@/lib/safe-area-insets";
import { getMobileAppPlatform, isPhoneLayoutOnly } from "@/lib/mobile-app";
import { useDockedSidebarStore } from "@/stores/layout/docked-sidebar-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";

// The prefixed form: range syntax needs WebKit 16.4, and on anything older the
// query never matches, which would silently lose phone portrait in the band
// only it decides.
const PHONE_WIDTH_QUERY = `(max-width: ${MOBILE_PHONE_PORTRAIT_WIDTH_LIMIT_PX - 1}px)`;

/** Absent on iOS before 16.4, whatever the DOM types say. */
function readScreenOrientation(): ScreenOrientation | null {
  return "orientation" in window.screen ? window.screen.orientation : null;
}

export function subscribeToPhonePortrait(onChange: () => void): () => void {
  const mql = window.matchMedia(PHONE_WIDTH_QUERY);
  mql.addEventListener("change", onChange);
  // The same self-heal as `use-narrow-window.ts`: a `change` WKWebView drops
  // cannot wedge the form, because the resize accompanying it re-asks.
  window.addEventListener("resize", onChange);
  const orientation = readScreenOrientation();
  orientation?.addEventListener("change", onChange);
  return () => {
    mql.removeEventListener("change", onChange);
    window.removeEventListener("resize", onChange);
    orientation?.removeEventListener("change", onChange);
  };
}

/**
 * The SCREEN, not the viewport's shape, wherever the viewport resizes for the
 * keyboard: Android does, and so does a browser tab under
 * `interactive-widget=resizes-content`, so `(orientation: portrait)` would
 * flip a portrait phone to landscape while the person types, moving the
 * navigation under them.
 *
 * On iOS the viewport's shape. iOS overlays its keyboard rather than resizing
 * the viewport, so the shape is the device's, and the shape is what moves WITH
 * the layout: measured in the installed app on an iPad, a turn to portrait
 * narrows `#root` about 400ms before `screen.orientation` turns, and a width
 * rule reading the screen drew two tiles squeezed into the portrait box for
 * that long before snapping to one. iOS before 16.4 has no
 * `screen.orientation` at all, and its `screen` keeps its portrait dimensions
 * in every orientation, so the shape was already the read there.
 */
function readScreenPortrait(): boolean {
  const orientation =
    getMobileAppPlatform() === "ios" ? null : readScreenOrientation();
  if (orientation !== null) return orientation.type.startsWith("portrait");
  return !window.matchMedia("(orientation: landscape)").matches;
}

/** The width reads the query for the reason `use-narrow-window.ts` records: `innerWidth` settles late. */
export function readPhonePortrait(): boolean {
  return readScreenPortrait() && window.matchMedia(PHONE_WIDTH_QUERY).matches;
}

function readPhonePortraitServerSnapshot(): boolean {
  return false;
}

/**
 * `#root`, not the element the tiles render into: `#root`'s padding is the
 * safe-area reservation, so its content box is the insets and any Split View
 * already taken off, and it does not move when level 1 mounts. The tiles'
 * element shrinks by the strip the answer draws, so measuring it would feed
 * each answer back into the next.
 */
function subscribeToShellContentWidth(onChange: () => void): () => void {
  const root = document.getElementById("root");
  if (root === null) return () => {};
  const observer = new ResizeObserver(onChange);
  observer.observe(root);
  // A rotation moves the insets as well as the box.
  const unsubscribeInsets = subscribeToSafeAreaInsets(onChange);
  return () => {
    observer.disconnect();
    unsubscribeInsets();
  };
}

function readShellContentWidth(): number {
  const root = document.getElementById("root");
  if (root === null) return 0;
  const insets = readSafeAreaInsets();
  return root.getBoundingClientRect().width - insets.left - insets.right;
}

function readShellContentWidthServerSnapshot(): number {
  return 0;
}

export interface MobileLayoutReading extends MobileLayoutForm {
  /** Whether the sidebar fits beside the open tiles, so its button docks it. */
  readonly sidebarFits: boolean;
  /** Whether this screen starts with the sidebar open and keeps the choice. */
  readonly sidebarStartsOpen: boolean;
  /** The shell's box after the safe-area insets, the width all of it is read from. */
  readonly contentWidth: number;
}

/**
 * The form the phone shell draws right now, with `openTiles` open. A surface
 * that needs to know whether a second tile would fit asks with 2.
 */
export function useMobileLayoutForm(
  openTiles: MobileTileCount,
): MobileLayoutReading {
  return useMobileLayoutFormWhen(openTiles, true);
}

function subscribeToNothing(_onChange: () => void): () => void {
  return () => {};
}

function readCollapsed(): boolean {
  const state = useSideTabStripStore.getState();
  return state.dragCollapsed ?? state.collapsed;
}

function readInitialCollapsed(): boolean {
  const state = useSideTabStripStore.getInitialState();
  return state.dragCollapsed ?? state.collapsed;
}

/** Disabled when a parent supplies this reading; enabled reads remain live. */
export function useMobileLayoutFormWhen(
  openTiles: MobileTileCount,
  enabled: boolean,
): MobileLayoutReading {
  const contentWidth = React.useSyncExternalStore(
    enabled ? subscribeToShellContentWidth : subscribeToNothing,
    enabled ? readShellContentWidth : readShellContentWidthServerSnapshot,
    readShellContentWidthServerSnapshot,
  );
  const phonePortrait = React.useSyncExternalStore(
    enabled ? subscribeToPhonePortrait : subscribeToNothing,
    enabled ? readPhonePortrait : readPhonePortraitServerSnapshot,
    readPhonePortraitServerSnapshot,
  );
  // The same subscription: it already follows the viewport and the screen.
  const portrait = React.useSyncExternalStore(
    enabled ? subscribeToPhonePortrait : subscribeToNothing,
    enabled ? readScreenPortrait : readPhonePortraitServerSnapshot,
    readPhonePortraitServerSnapshot,
  );
  const collapsed = React.useSyncExternalStore(
    enabled ? useSideTabStripStore.subscribe : subscribeToNothing,
    enabled ? readCollapsed : readPhonePortraitServerSnapshot,
    enabled ? readInitialCollapsed : readPhonePortraitServerSnapshot,
  );
  const docked = useDockedSidebarStore((state) => state.docked);
  const sidebarWidth = useSideTabStripStore((state) => state.mobileWidthPx);
  const sidebarStartsOpen = mobileSidebarStartsOpen({ contentWidth, portrait });
  const form = resolveMobileLayoutForm({
    contentWidth,
    phonePortrait,
    portrait,
    sidebarOpen: sidebarStartsOpen ? !collapsed : docked,
    openTiles,
    sidebarWidth,
  });
  return {
    ...form,
    sidebarFits: mobileSidebarFits({ contentWidth, portrait, openTiles }),
    sidebarStartsOpen,
    contentWidth,
  };
}

/**
 * Whether the installed app's shell has room for a second tile right now: the
 * command-time read an open decides by, which must not pin a call site to a
 * measurement of the shell.
 */
export function readMobileTwoTilesFit(): boolean {
  if (!isPhoneLayoutOnly()) return false;
  return (
    resolveMobileLayoutForm({
      contentWidth: readShellContentWidth(),
      phonePortrait: readPhonePortrait(),
      portrait: readScreenPortrait(),
      // An open sidebar that does not fit beside two tiles makes way for them.
      sidebarOpen: false,
      openTiles: 2,
      sidebarWidth: useSideTabStripStore.getState().mobileWidthPx,
    }).tiles === 2
  );
}
