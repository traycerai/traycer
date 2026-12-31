import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { useStatusColumn } from "@/lib/layout/status-column";
import { registerDynamicActionHandler } from "@/lib/keybindings/dispatch";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * Share the popover's open state with the mobile triggers. Use the sheet
 * only in the phone shell without a visible anchored bell. A narrow desktop
 * window or a docked phone bell still opens the anchored center.
 * Leave the page visible above the drag-dismissable sheet as a return cue,
 * so the popover header needs no extra header or close button.
 */
export function NotificationsMobileSheet(): ReactNode {
  const phoneShell = useMobileHeaderActive();
  const form = useMobileStripForm();
  const column = useStatusColumn();
  const shown =
    phoneShell && (form === null || (form === "hidden" && column === null));
  const open = useNotificationsPopoverStore((state) => state.open);
  const setOpen = useNotificationsPopoverStore((state) => state.setOpen);
  // Without an anchored Radix popover, pass plain refs and override the
  // desktop width to fill the sheet.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  // No ancestor popover to keep open here, so the filter menu's open state is
  // irrelevant - the sheet owns its own dismissal.
  const handleFilterMenuOpenChange = useCallback(() => undefined, []);
  // The anchored center brings its own.
  useEffect(() => {
    if (!shown) return undefined;
    return registerDynamicActionHandler("app.notifications.open", () => {
      useNotificationsPopoverStore.getState().setOpen(true);
    });
  }, [shown]);
  if (!shown) return null;
  return (
    <Drawer direction="bottom" open={open} onOpenChange={setOpen}>
      <DrawerContent
        data-testid="notifications-mobile-sheet"
        data-mobile-shell-touch-scope=""
        aria-describedby={undefined}
        // The primitive imposes no height (see drawer.tsx), so the composing
        // surface caps it. 85dvh leaves the strip of the underlying page that
        // makes this read as dismissable; the bottom inset keeps the popover's
        // "Load older activity" footer clear of the home indicator.
        className="h-[85dvh] pb-safe-bottom"
      >
        {/* The visible "Notifications" heading comes from the reused popover,
            so the dialog title here is screen-reader only to avoid duplication
            - Radix still requires one. */}
        <DrawerTitle className="sr-only">Notifications</DrawerTitle>
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <NotificationsPopover
            variant="center"
            onNavigate={() => setOpen(false)}
            headingRef={headingRef}
            shellRef={shellRef}
            shellStyle={{ width: "100%", height: "100%" }}
            onFilterMenuOpenChange={handleFilterMenuOpenChange}
          />
        </div>
      </DrawerContent>
    </Drawer>
  );
}
