import { useEffect, type ReactNode } from "react";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { useCloseOnSurfaceChange } from "@/components/layout/shell/use-close-on-surface-change";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";

/**
 * The open Duo's hidden sidebar: the strip itself, slid over the content by the
 * edge swipe. It stays mounted while it is off screen, because the right rail's
 * Notifications and New Task are the strip's own.
 */
export function PhoneSidebarDrawer(): ReactNode {
  useCloseOnSurfaceChange();
  const open = useMobileNavStore((state) => state.open);
  const setOpen = useMobileNavStore((state) => state.setOpen);
  // A turn upright, or the button docking it, unmounts an open drawer.
  useEffect(() => () => setOpen(false), [setOpen]);
  return (
    <MobileNavDrawerSurface
      open={open}
      onOpenChange={setOpen}
      widthClassName="w-max"
      label="Tasks"
      followsOpenDrag
    >
      <SideTabStrip edge="left" ownsTitleBar={false} />
    </MobileNavDrawerSurface>
  );
}
