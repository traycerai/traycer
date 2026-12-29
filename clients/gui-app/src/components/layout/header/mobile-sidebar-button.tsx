import type { ReactNode } from "react";
import { MobileMenuButton } from "@/components/layout/header/mobile-menu-button";
import {
  useMobileSidebarButton,
  useSetMobileSidebarDocked,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";

/**
 * Shows the phone shell's hidden sidebar: docked beside the content, or over it
 * where the content leaves no room.
 */
export function MobileSidebarButton(): ReactNode {
  const opens = useMobileSidebarButton();
  const setDocked = useSetMobileSidebarDocked();
  const setOver = useMobileNavStore((state) => state.setOpen);
  return (
    <MobileMenuButton
      label="Show sidebar"
      testId="mobile-sidebar-button"
      onClick={() => {
        if (opens === "over") setOver(true);
        else setDocked(true);
      }}
    />
  );
}
