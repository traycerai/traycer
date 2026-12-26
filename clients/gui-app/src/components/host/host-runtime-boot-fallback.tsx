import type { ReactNode } from "react";
import { BootDesktopMenus } from "@/components/host/boot-desktop-menus";
import { HostBootSurface } from "@/components/host/host-boot-surface";
import { DesktopMenuHeader } from "@/components/layout/header/desktop-menu-header";
import { cn } from "@/lib/utils";
import {
  BRAND_DARK_GROUND_CLASS,
  BRAND_DARK_TOKENS_CLASS,
} from "@/components/auth/brand-surface";
import { isMobileApp } from "@/lib/mobile-app";

/**
 * THE FIRST of a launch's boot surfaces: what `HostRuntimeProvider`
 * draws before the runtime binding exists and app tabs can mount.
 *
 * Deliberately the same component as the gate's covers after it (`HostBootSurface`), so
 * the hand-offs between them are invisible.
 *
 * It owns the whole window. The menu header occupies the app header's slot
 * even before host startup, instead of centring against the full viewport.
 * The covers after it sit under the gate frame's header, and a mark that
 * centres once against the viewport and then against the area under a 40px
 * header moves 20px at the hand-off. Same column, same header height, same
 * `p-6` box: tabs later join the menu row, and the mark does not move.
 */
export function HostRuntimeBootFallback(props: {
  /**
   * The desktop's "Settings…" (menu, tray, jump list) while this surface is
   * up.
   */
  readonly onMenuOpenSettings: () => void;
}): ReactNode {
  const mobile = isMobileApp();
  return (
    <div
      // Paint the safe-area padding on #root to match the native launch image.
      data-boot-ground={mobile ? "" : undefined}
      className={cn(
        "flex min-h-safe-svh w-full flex-col text-foreground",
        mobile
          ? [BRAND_DARK_GROUND_CLASS, BRAND_DARK_TOKENS_CLASS]
          : "bg-background",
      )}
      data-testid="host-runtime-boot-fallback"
    >
      {mobile ? null : (
        <BootDesktopMenus onMenuOpenSettings={props.onMenuOpenSettings} />
      )}
      <DesktopMenuHeader variant="boot" />
      <div className="flex flex-1 items-center justify-center p-6">
        <HostBootSurface startup testId="host-runtime-boot-surface" />
      </div>
    </div>
  );
}
