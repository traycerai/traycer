/**
 * What the shared `@/…` code imports and this app swaps for a file of its own.
 * Metro and Vitest read the same map.
 */
const fs = require("node:fs");
const path = require("node:path");
const chatEngine = require("../live/reference/map.cjs");

const app = path.join(__dirname, "../..");
const at = (file) => path.join(app, file);
const shared = path.join(app, "../gui-app/src");
const lowlight = path.join(shared, "../node_modules/lowlight/lib");
const sqlite = path.dirname(require.resolve("expo-sqlite/package.json"));

/** Packages, by the name an import gives. */
const packages = {
  "lucide-react": at("src/native/stubs/lucide-react.js"),
  "react-dom": at("src/native/stubs/react-dom.js"),
  "@sentry/browser": at("src/native/stubs/sentry-browser.js"),
  "idb-keyval": at("src/native/plugins/idb-keyval.ts"),
  "date-fns": at("src/native/stubs/date-fns.js"),
  // Today's phone shell signs in through these.
  "@capacitor/core": at("src/ui/auth/runner/plugins/core.ts"),
  "@capacitor/app": at("src/ui/auth/runner/plugins/app.ts"),
  "@capacitor/app-launcher": at("src/ui/auth/runner/plugins/app-launcher.ts"),
  "@capacitor/network": at("src/ui/auth/runner/plugins/network.ts"),
  "@capacitor/device": at("src/ui/auth/runner/plugins/device.ts"),
  "@capacitor/filesystem": at("src/native/plugins/filesystem.ts"),
  "@capacitor/share": at("src/native/plugins/share.ts"),
  "capacitor-secure-storage-plugin": at(
    "src/ui/auth/runner/plugins/secure-storage.ts",
  ),
  ...chatEngine.packages,
};

/** Shared files whose web side reaches most of the web app, by their path. */
const files = {
  ...chatEngine.modules,
  [fs.realpathSync(path.join(lowlight, "all.js"))]: at(
    "src/native/stubs/lowlight-all.js",
  ),
  [path.join(sqlite, "build/pathUtils.js")]: at(
    "src/native/stubs/sqlite-path.ts",
  ),
  [path.join(app, "../mobile/src/sentry.ts")]: at(
    "src/native/stubs/shell-sentry.js",
  ),
  ...Object.fromEntries(
    Object.entries({
      "components/chat/segments/use-request-session.ts":
        "src/ui/chat/segments/request-answer-id.ts",
      "lib/composer/mentions/mention-entry-display.tsx":
        "src/ui/chat/composer/mention-display.tsx",
      ...Object.fromEntries(
        [
          "components/epic-tabs/epic-surface.tsx",
          "components/epics/history-surface.tsx",
          "components/home-focus/home-focus-view.tsx",
          "components/home/landing-draft-surface.tsx",
          "components/sample-workspace/sample-workspace-surface.tsx",
          "components/settings/settings-surface.tsx",
          "providers/draft-surface-provider.tsx",
        ].map((surface) => [surface, "src/native/stubs/web-surfaces.ts"]),
      ),
      "lib/notifications/notification-presence.ts":
        "src/live/directory/notifications/presence.ts",
    }).map(([from, to]) => [path.join(shared, from), at(to)]),
  ),
};

module.exports = { packages, files, shared };
