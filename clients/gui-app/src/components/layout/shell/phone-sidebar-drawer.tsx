import { useEffect, type MouseEvent, type ReactNode } from "react";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";
import { useCloseOnSurfaceChange } from "@/components/layout/shell/use-close-on-surface-change";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";

/**
 * The phone shell's hidden sidebar: the strip itself, slid over the content by
 * the edge swipe. It stays mounted while it is off screen, because the header's
 * bell and the open Duo's New Task are the strip's own.
 */
export function PhoneSidebarDrawer(): ReactNode {
  useCloseOnSurfaceChange();
  const open = useMobileNavStore((state) => state.open);
  const setOpen = useMobileNavStore((state) => state.setOpen);
  // A turn upright, or the button docking it, unmounts an open drawer.
  useEffect(() => () => setOpen(false), [setOpen]);
  // Picking what is already on screen changes no surface, and History can open
  // over the one there is, so the tap itself closes the drawer. A row's own
  // controls stop their clicks, and a menu's reach here through React alone.
  const closeOnPick = (event: MouseEvent<HTMLDivElement>): void => {
    const { target, currentTarget } = event;
    if (!(target instanceof Element) || !currentTarget.contains(target)) return;
    if (target.closest('[role="tab"], [data-sidebar-pick]') !== null) {
      setOpen(false);
    }
  };
  return (
    <MobileNavDrawerSurface
      open={open}
      onOpenChange={setOpen}
      widthClassName="w-max"
      label="Tasks"
      followsOpenDrag
    >
      <div role="presentation" className="contents" onClick={closeOnPick}>
        <SideTabStrip edge="left" ownsTitleBar={false} />
      </div>
    </MobileNavDrawerSurface>
  );
}
