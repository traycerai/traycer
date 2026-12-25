// Run after a change in this folder: bun src/ui/tools/browser/page/build.mjs
import { bundlePage } from "../../page/bundle.mjs";

/** What the app draws or answers itself, by the file that replaces it here. */
const replaced = {
  toolbar: ["components/epic-canvas/renderers/browser-tile-toolbar"],
  "focus-keeping-button": ["components/browser-tile/focus-keeping-button"],
  surfaces: [
    "components/browser-tile/browser-dialog-overlay",
    "components/browser-tile/browser-touch-menu",
    "components/browser-tile/browser-native-elsewhere-surface",
    "components/browser-tile/browser-start-page",
    "components/browser-tile/open-on-this-phone-button",
    "components/browser-tile/browser-viewport-toolbar",
    "components/browser-tile/browser-viewport-handles",
    "components/epic-canvas/renderers/browser-video-stats-overlay",
  ],
  app: [
    "lib/logger",
    "lib/native-clipboard",
    "lib/host-error-toast",
    "lib/browser-tab-identity",
    "lib/windows/desktop-window-id",
    "lib/host/stream-auth-revalidator",
    "lib/host/stream-wake-reconnect",
    "lib/browser-view/tiles/browser-address-shortcut",
    "lib/browser-view/guest/persistent-browser-guest-host",
    "lib/browser-view/sessions/browser-sessions-coordinator",
    "hooks/agent/use-host-reachability",
    "hooks/browser/use-remote-browser-computer-name",
    "hooks/host/use-host-directory-entry",
    "hooks/host/use-host-stream-client-for",
    "hooks/host/use-retry-on-host-update",
    "hooks/auth/use-registered-hosts-query",
    "providers/use-runner-host",
    "components/epic-canvas/renderers/browser-sessions-context",
    "components/epic-canvas/pane-activation",
    "stores/settings/settings-store",
  ],
};

await bundlePage({ here: import.meta.dir, replaced });
