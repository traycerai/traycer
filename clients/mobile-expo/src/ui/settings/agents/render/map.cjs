/**
 * What the reference app's settings pages import and this app draws itself.
 * Metro and Vitest read this one map. It applies to imports made from
 * `clients/gui-app/src` and by the brand marks its pages show.
 */
const path = require("node:path");
const routing = require("../routing/map.cjs");
const secrets = require("../secrets/map.cjs");
const signIn = require("../signin/map.cjs");

const gui = path.join(__dirname, "../../../../../../gui-app/src");
const own = (name) => path.join(__dirname, name);

const ui = {
  "agent-spinning-dots": "quiet",
  avatar: "quiet",
  badge: "quiet",
  button: "button",
  "button-group": "button",
  checkbox: "toggles",
  "choice-tile": "tile",
  collapsible: "disclosure",
  command: "command",
  "confirm-destructive-dialog": "confirm",
  "context-menu": "menus",
  dialog: "overlays",
  drawer: "overlays",
  "dropdown-menu": "menus",
  "hover-card": "quiet",
  input: "fields",
  "input-group": "fields",
  kbd: "quiet",
  label: "label",
  "leader-digit-shortcuts": "quiet",
  "menu-row-control-keys": "quiet",
  popover: "overlays",
  "portal-concealment-context": "quiet",
  "radio-group": "toggles",
  "revert-button": "quiet",
  "safe-area-collision-padding": "quiet",
  select: "menus",
  separator: "quiet",
  sheet: "overlays",
  "shortcut-hint": "quiet",
  skeleton: "quiet",
  slider: "slider",
  "start-truncated-text": "quiet",
  switch: "toggles",
  tabs: "tabs",
  textarea: "fields",
  tooltip: "quiet",
  "tooltip-wrapper": "quiet",
};

const files = {
  "components/a2a-review/a2a-review-queue-dialog":
    "../../../review/InlineQueue.tsx",
  "components/file-path-tooltip": "ui/path.tsx",
  "components/home/pickers/harness-model-picker-leader-badge": "ui/quiet.tsx",
  "components/layout-editor/inspector/segmented-control": "ui/tabs.tsx",
  "components/markdown-edit-preview": "ui/editor.tsx",
  "components/providers/profile-usage-sidecar": "ui/quiet.tsx",
  "components/settings/controls/settings-segmented-control": "ui/tabs.tsx",
  "components/settings/settings-master-detail": "ui/master.tsx",
  "components/settings/settings-group": "ui/settings.tsx",
  "components/settings/settings-row": "ui/settings.tsx",
  "components/settings/settings-panel-shell": "ui/settings.tsx",
  "components/settings/settings-page-loading": "ui/settings.tsx",
  "lib/chat-search/open-chat-search-result": "open-chat.ts",
  "components/settings/model-routing/routing-sortable": "sortable.tsx",
  "components/settings/model-routing/routing-sort-row": "sortable.tsx",
  ...Object.fromEntries(
    Object.entries(ui).map(([from, to]) => [
      `components/ui/${from}`,
      `ui/${to}.tsx`,
    ]),
  ),
};

/** Shared files, by their path without an extension. */
const modules = Object.fromEntries([
  ...Object.entries(files).map(([from, to]) => [path.join(gui, from), own(to)]),
  ...Object.entries({
    ...signIn.modules,
    ...routing.modules,
    ...secrets.modules,
  }).map(([from, to]) => [path.join(gui, from), to]),
]);

/** Packages, by the name an import gives. */
const packages = {
  "react/jsx-runtime": own("jsx-runtime.tsx"),
  "react/jsx-dev-runtime": own("jsx-runtime.tsx"),
  "lucide-react": own("lucide.cjs"),
  "react-virtuoso": own("ui/virtual.tsx"),
};

/** The runtime makes a sign-in service of its own, which must be the app's. */
const runtime = path.join(gui, "providers/host-runtime-provider.tsx");
const authService = path.join(gui, "lib/auth/auth-service.ts");

/**
 * Files that only draw or read for a page see the sample's person while the
 * sample's Settings is open. Every other file must see the real sign-in.
 */
const authStore = path.join(gui, "stores/auth/auth-store.ts");
const readsForPages =
  /^(?:components|hooks)\/|^lib\/auth\/sign-in-lifetime\.ts$|^stores\/auth\/viewer-generation\.ts$/;

/** Brand marks are drawn from `svg` tags, as the pages are. */
const marks = /[\\/]@lobehub[\\/]icons[\\/]/;

/** The folders whose files go places; the rest build the web app's router. */
const travels =
  /^(?:components|hooks|markdown|stores|lib\/history-navigation)\//;

module.exports = {
  packages,
  modules,
  /** The file that answers `name`, or `found` (its resolved path), or null. */
  replacement(importer, name, found) {
    if (marks.test(importer))
      return name.startsWith("react/jsx-") ? packages[name] : null;
    if (!importer.startsWith(gui)) return null;
    if (Object.hasOwn(packages, name)) return packages[name];
    if (name === "@tanstack/react-router")
      return travels.test(
        path.relative(gui, importer).split(path.sep).join("/"),
      )
        ? own("router.tsx")
        : null;
    if (found === null) return null;
    if (importer === runtime && found === authService)
      return own("../runtime/auth-service.ts");
    if (
      found === authStore &&
      readsForPages.test(path.relative(gui, importer).split(path.sep).join("/"))
    )
      return own("../sample/auth-store.ts");
    return modules[found.replace(/\.tsx?$/, "")] ?? null;
  },
};
