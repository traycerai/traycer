import {
  refuseGuestTransport,
  CONNECTOR_GUEST_REFUSAL,
} from "@traycer/protocol/host/browser/connector-guest-policy";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { use, type SyntheticEvent } from "react";
import type {
  BrowserNavState,
  BrowserScreencastUnsupportedFeature,
  BrowserSessionProfileKind,
} from "@traycer/protocol/host/browser/contracts";
import type {
  TileChromeCapabilities,
  TileController,
} from "@/components/epic-canvas/renderers/tile-controller";
import { normalizeBrowserAddressInput } from "@/lib/browser-view/browser-tab-display";
import { useAddressDraft } from "@/components/epic-canvas/renderers/use-address-draft";
import { toast } from "sonner";

export const EMPTY_SCREENCAST_NAV_STATE: BrowserNavState = {
  url: "",
  canGoBack: false,
  canGoForward: false,
  loading: false,
};

const SCREENCAST_TILE_CHROME_CAPABILITIES: TileChromeCapabilities = {
  navigate: true,
  back: true,
  forward: true,
  reload: true,
  // The screencast nav wire has no stop; the spinner rides inside Reload.
  stop: false,
  zoom: false,
  devtools: false,
  find: false,
  siteInfo: false,
  annotate: false,
};

const SCREENCAST_UNSUPPORTED_INTERACTION_TOASTS = {
  fileUpload: "File upload not supported",
  download: "Download saved on the host",
} as const;

interface UseScreencastTileChromeArgs {
  readonly profile: BrowserSessionProfileKind;
  readonly navState: BrowserNavState;
  /** The stream's count of finished loads (see `useAddressDraft`). */
  readonly navigationsEnded: number;
  readonly initialUrl: string;
  readonly disabled: boolean;
  /** Sends the navigation, or refuses it with its own notice and returns false. */
  readonly onNavigateUrl: (url: string) => boolean;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly onReload: () => void;
  /** Apply the viewer's focus policy after a successful address submit. */
  readonly focusPage: () => void;
}

export interface ScreencastTileChrome {
  readonly controller: TileController;
  /** False when the tile refused the address. */
  readonly navigateToUrl: (url: string) => boolean;
  readonly onAddressFocusChange: (focused: boolean) => void;
}

export function toastScreencastUnsupportedInteraction(
  feature: BrowserScreencastUnsupportedFeature,
): void {
  toast(SCREENCAST_UNSUPPORTED_INTERACTION_TOASTS[feature]);
}

/**
 * Shared-toolbar controller for a headless screencast tile. Capabilities
 * are nav-only; the address field keeps or drops a draft on the policy both
 * tiles share (`use-address-draft.ts`).
 */
export function useScreencastTileChrome(
  args: UseScreencastTileChromeArgs,
): ScreencastTileChrome {
  const {
    navState,
    navigationsEnded,
    initialUrl,
    disabled,
    onNavigateUrl,
    onBack,
    onForward,
    onReload,
    focusPage,
  } = args;
  const liveUrl = navState.url.length > 0 ? navState.url : initialUrl;
  const draft = useAddressDraft(liveUrl, navigationsEnded);
  const runner = use(RunnerHostContext);
  const addressValue = draft.addressValue;
  const reload = (): void => {
    // The page reloads where it is, so the field shows that page rather than
    // text typed over it.
    draft.onAddressRevert?.();
    onReload();
  };
  /** False when the tile refused the address: the field keeps it as typed. */
  const navigateToUrl = (url: string): boolean => {
    if (refuseGuestTransport(url, runner)) {
      draft.onAddressRevert?.();
      toast(CONNECTOR_GUEST_REFUSAL);
      return false;
    }
    if (
      url ===
      normalizeBrowserAddressInput(
        liveUrl,
        useSettingsStore.getState().browserSearchEngine,
      )
    ) {
      reload();
      return true;
    }
    if (!onNavigateUrl(url)) return false;
    draft.onAddressSubmitted(url);
    return true;
  };

  const onAddressFocusChange = (focused: boolean): void => {
    draft.onAddressFocusChange(focused);
    if (focused) draft.focusAddress();
  };

  const controller: TileController = {
    viewport: null,
    capabilities: SCREENCAST_TILE_CHROME_CAPABILITIES,
    profile: args.profile,
    computerName: null,
    url: liveUrl,
    addressValue,
    selectAddressOnFocus: true,
    setAddressInput: draft.setAddressInput,
    focusAddress: draft.focusAddress,
    canGoBack: navState.canGoBack,
    canGoForward: navState.canGoForward,
    zoomPercent: 100,
    disabled,
    zoomLocked: false,
    annotation: null,
    onNavigate: (event: SyntheticEvent<HTMLFormElement, SubmitEvent>) => {
      event.preventDefault();
      const url = normalizeBrowserAddressInput(
        addressValue,
        useSettingsStore.getState().browserSearchEngine,
      );
      // A refused address keeps the caret available for correction.
      if (navigateToUrl(url)) focusPage();
    },
    onAddressChange: draft.onAddressChange,
    onAddressFocusChange,
    onAddressRevert: draft.onAddressRevert,
    onBack: () => {
      if (!navState.canGoBack) return;
      onBack();
    },
    onForward: () => {
      if (!navState.canGoForward) return;
      onForward();
    },
    onReload: reload,
    onStop: ignoreChromeAction,
    onZoomOut: ignoreChromeAction,
    onZoomIn: ignoreChromeAction,
    onResetZoom: ignoreChromeAction,
    onOpenDevTools: ignoreChromeAction,
    // A screencast tile watches a headless context on the host; there is no
    // local jar here to clear, and the host's own eviction is what reaches it.
    onClearSite: null,
  };

  return {
    controller,
    navigateToUrl,
    onAddressFocusChange,
  };
}

function ignoreChromeAction(): void {}
