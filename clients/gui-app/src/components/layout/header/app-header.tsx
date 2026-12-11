import type { ReactNode } from "react";
import { MobileAppHeader } from "@/components/layout/header/mobile-app-header";
import { AppUpdateHeaderButton } from "@/components/layout/header/app-update-button";
import { HistoryButton } from "@/components/layout/header/history-button";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";
import { DesktopMenuBar } from "@/components/layout/header/desktop-menu-bar";
import { APP_HEADER_HEIGHT_CLASS } from "@/components/layout/header/app-header-height";
import {
  HeaderBarCluster,
  HeaderIdentity,
} from "@/components/layout/header/header-actions";
import {
  isFramelessDesktop,
  NO_DRAG_STYLE,
  titleBarSpacerStyle,
  WINDOW_LEADING_INSET_CLASS,
  WINDOW_TRAILING_INSET_CLASS,
} from "@/components/layout/header/title-bar-drag";
import { cn } from "@/lib/utils";
import { useTitleBarDraggingSuppressed } from "@/stores/layout/title-bar-drag-store";

export type AppHeaderVariant = "app" | "host-loading";

export interface AppHeaderProps {
  readonly variant: AppHeaderVariant;
}

/**
 * App navigation chrome. Browser/mobile viewports below 768px use the
 * hamburger header. Installed Windows/Linux shells keep the desktop menu
 * at every zoom level. The task list is the left column, so this row has
 * no tab strip and no notifications bell.
 */
export function AppHeader(props: AppHeaderProps): ReactNode {
  // A zoomed desktop window still needs its menu row and native control insets;
  // the same predicate forces the effective tab strip placement to the top.
  const mobileHeaderActive = useMobileHeaderActive();
  if (props.variant === "app" && mobileHeaderActive) {
    return <MobileAppHeader />;
  }
  return <DesktopAppHeader variant={props.variant} />;
}

/**
 * Desktop navigation chrome. Frameless desktop shells use this row as the
 * native title bar when it is the window's top band. The task list owns the
 * tabs, the bell and the back/forward arrows, so the empty spacers here stay
 * available for window dragging.
 */
function DesktopAppHeader(props: AppHeaderProps): ReactNode {
  const { variant } = props;
  // Host-loading renders above the router and above the
  // notifications provider: nav links would crash.
  const navDisabled = variant === "host-loading";
  const framelessDesktop = isFramelessDesktop();
  // A header-anchored overlay (e.g. the resource monitor) needs the title bar to
  // stop swallowing clicks so a click there dismisses it. Drop drag while any
  // such overlay is open; restore it once they all close.
  const dragSuppressed = useTitleBarDraggingSuppressed();
  const draggable = framelessDesktop && !dragSuppressed;
  const spacerDragStyle = titleBarSpacerStyle(framelessDesktop, dragSuppressed);

  return (
    <header
      data-testid="app-header"
      data-app-title-band-surface
      data-variant={variant}
      className={cn(
        // The height is a shared token: the boot surfaces reserve this exact
        // slot so their card does not move when the header appears under it.
        APP_HEADER_HEIGHT_CLASS,
        "relative z-20 flex shrink-0 items-center bg-canvas text-canvas-foreground after:absolute after:inset-x-0 after:bottom-0 after:z-1 after:h-px after:bg-border/90 after:content-['']",
        framelessDesktop
          ? cn(
              "pl-3 pr-3",
              WINDOW_LEADING_INSET_CLASS,
              WINDOW_TRAILING_INSET_CLASS,
            )
          : "px-3",
      )}
    >
      <DesktopMenuBar />
      {/* Direct children of the header: Electron honours a drag region
          reliably only on top-level title-bar elements. */}
      <div className={headerDragSpacerClass(draggable)} />
      <div
        aria-hidden
        className="relative z-10 h-full min-w-0 flex-1"
        style={spacerDragStyle}
      />
      {/* Shrinkable for the readings in it alone: the controls after them
          never give way. */}
      <div
        className="relative z-10 flex min-w-0 items-center gap-2"
        style={framelessDesktop ? NO_DRAG_STYLE : undefined}
      >
        {!navDisabled ? <AppUpdateHeaderButton layout="icon" /> : null}
        {!navDisabled ? <HeaderBarCluster /> : null}
        <div className="flex shrink-0 items-center gap-2">
          {!navDisabled ? <HistoryButton /> : null}
          <HeaderIdentity
            showAppSettings={!navDisabled}
            hostsSignOutConfirm={navDisabled}
          />
        </div>
      </div>
    </header>
  );
}

/** The header's spare width, which is the window's drag region when frameless. */
function headerDragSpacerClass(draggable: boolean): string {
  return cn(
    "relative z-10 flex min-w-0 flex-1 items-center",
    draggable && "[-webkit-app-region:drag]",
  );
}
