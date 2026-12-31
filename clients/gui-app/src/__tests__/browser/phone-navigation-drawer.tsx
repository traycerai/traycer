import { useState, type ReactNode } from "react";
import { domMax, LazyMotion } from "motion/react";
import { MobileNavDrawerSurface } from "@/components/layout/shell/mobile-nav-drawer-surface";

/**
 * The phone's navigation drawer over a fixture, for the cases that ask for it
 * before the page loads (`browser-tests/support/phone-navigation-drawer.ts`).
 * Its button takes a key and no room, so that opening it is not a press beside
 * a comment box.
 */
export function PhoneNavigationDrawer(): ReactNode {
  const [open, setOpen] = useState(false);
  if (!Reflect.has(window, "withNavigationDrawer")) return null;
  return (
    <LazyMotion features={domMax}>
      <button type="button" className="sr-only" onClick={() => setOpen(true)}>
        Open the menu
      </button>
      <MobileNavDrawerSurface
        open={open}
        onOpenChange={setOpen}
        widthClassName="w-3/4"
        groundClassName="bg-popover"
        label="Menu"
        followsOpenDrag={false}
      >
        <button type="button">Settings</button>
        <input aria-label="Search tasks" />
      </MobileNavDrawerSurface>
    </LazyMotion>
  );
}
