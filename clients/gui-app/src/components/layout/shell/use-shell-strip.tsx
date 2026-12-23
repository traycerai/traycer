import type { ReactNode } from "react";
import {
  appColumnChrome,
  PHONE_SHELL_HIDDEN_STRIP_CHROME,
  PHONE_SHELL_STRIP_CHROME,
  sideStripOwnsTitleBar,
  type AppColumnChrome,
} from "@/components/layout/header/app-title-band-kind";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";
import { PhoneNavDrawer } from "@/components/layout/shell/phone-shell";
import { PhoneSidebarDrawer } from "@/components/layout/shell/phone-sidebar-drawer";
import {
  useMobileSidebarButton,
  useMobileStripForm,
} from "@/components/layout/tabs/mobile-strip-form-context";
import { SideTabStrip } from "@/components/layout/tabs/side-strip/side-tab-strip";
import { useAppColumnChromeInput } from "@/components/layout/use-app-column-chrome-input";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { sideTabStripEdge } from "@/lib/layout/layout-arrangement";
import { isMobileApp } from "@/lib/mobile-app";

export interface ShellStrip {
  readonly chrome: AppColumnChrome;
  /** The strip in the column, or `null` where the tabs are elsewhere. */
  readonly strip: ReactNode;
  /** The drawer the tabs are in or reached from, or `null` with none. */
  readonly drawer: ReactNode;
}

/** Where the app column's task tabs are: beside the content, or in a drawer. */
export function useShellStrip(): ShellStrip {
  const chromeInput = useAppColumnChromeInput();
  const form = useMobileStripForm();
  const mobileHeaderActive = useMobileHeaderActive();
  const isMobile = useIsMobileViewport();
  const duo = useMobileSidebarButton() !== null;
  const edge = sideTabStripEdge(chromeInput.placement);
  // Hidden, the drawer holds the strip and the column draws as it does upright.
  if (form === "hidden") {
    return {
      chrome: PHONE_SHELL_HIDDEN_STRIP_CHROME,
      strip: null,
      drawer: <PhoneSidebarDrawer />,
    };
  }
  // The phone's drawer: where the header has the menu button that opens it, and
  // in the app's strip forms for the edge swipe. The open Duo's docked sidebar
  // is already what that swipe would bring.
  const phoneDrawer =
    form === null ? mobileHeaderActive : isMobile && isMobileApp() && !duo;
  return {
    chrome:
      form === null ? appColumnChrome(chromeInput) : PHONE_SHELL_STRIP_CHROME,
    strip:
      edge === null ? null : (
        <SideTabStrip
          edge={edge}
          ownsTitleBar={form === null && sideStripOwnsTitleBar(chromeInput)}
        />
      ),
    drawer: phoneDrawer ? <PhoneNavDrawer /> : null,
  };
}
