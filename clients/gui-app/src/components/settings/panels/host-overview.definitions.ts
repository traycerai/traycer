import { alwaysAvailable } from "@/lib/settings/settings-availability";
import { defineSettingsSection } from "@/lib/settings-search/settings-definitions";

// Only tabs present on every host have search anchors (SETTINGS.md § Search).
// The anchor sits on the trigger, or on the Section select on a phone.
// Secrets and Costs depend on the host, so their results open Overview.
// Header actions also open the page because the header stays on every tab.
//
// Everything INSIDE a tab body still folds into the page: its cards come and go
// with the host's state, so none of them is a stable destination. In the two
// page states that draw no header and no tabs (a host removed from the account
// while you look at it, an account with no host), a tab result opens the page
// and its reveal lapses at the deadline.
export const HOST_OVERVIEW = defineSettingsSection("host", {
  page: {
    availableWhen: alwaysAvailable,
    label: "Hosts",
    description: "Hosts, their settings, updates, and maintenance.",
    // The header's words: it is drawn over every tab, so a result for any of
    // them opens the page on whichever tab it is already showing.
    keywords: [
      "hosts",
      "host",
      "overview",
      "status",
      "restart",
      "rename",
      "computer",
      "sandbox",
      "server",
      "connection",
      "differs",
      "override",
      "remote access",
    ],
  },
  overviewTab: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Overview",
    description: "Status, updates, and installation for this host.",
    breadcrumb: "Hosts",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  providersTab: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Providers",
    description: "Provider settings that differ on this host.",
    breadcrumb: "Hosts",
    availableWhen: alwaysAvailable,
    keywords: ["cli path", "provider override"],
  },
  variablesTab: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Variables & shell",
    description: "Variables and shell overrides on this host.",
    breadcrumb: "Hosts",
    availableWhen: alwaysAvailable,
    keywords: ["host variables", "host shell"],
  },
  worktreesTab: {
    kind: "group",
    search: { anchor: "host-overview-tab-worktrees" },
    label: "Worktrees",
    description: "Traycer-created worktrees on this host.",
    breadcrumb: "Hosts",
    availableWhen: alwaysAvailable,
    keywords: [
      "worktree",
      "worktrees",
      "git",
      "branch",
      "checkout",
      "clone",
      "repo",
      "repository",
      "prune",
      "delete",
      "setup script",
      "teardown",
      "disk space",
    ],
  },
  diagnosticsTab: {
    kind: "group",
    search: { anchor: "host-overview-tab-diagnostics" },
    label: "Diagnostics",
    description: "Log verbosity and recent log output for this host.",
    breadcrumb: "Hosts",
    availableWhen: alwaysAvailable,
    keywords: [
      "diagnostics",
      "host logs",
      "logs",
      "debug",
      "verbose",
      "troubleshoot",
      "host",
      "cli",
      "support",
      "log file",
      "log detail",
      "log level",
      "cli log level",
      "host log level",
      "verbosity",
      "trace",
      "logging",
    ],
  },
  settingsRow: {
    kind: "row",
    group: null,
    search: { contributesTo: "page" },
    label: "Environment",
    description: "Which environment this host runs.",
    availableWhen: alwaysAvailable,
    keywords: [
      "Personal",
      "Local",
      "Runs Personal",
      "own settings",
      "move",
      "stop sharing",
    ],
  },
  secretsTab: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Secrets",
    description:
      "Secret and variable names on computers. Grants, readiness, and network events on sandboxes.",
    breadcrumb: "Overview",
    availableWhen: alwaysAvailable,
    keywords: ["sandbox", "secrets", "variables", "grants", "network"],
  },
  costsTab: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Costs",
    description: "The rate, today's charge, the ledger, and the balance.",
    breadcrumb: "Overview",
    availableWhen: alwaysAvailable,
    keywords: ["sandbox", "cost", "rate", "balance", "credits"],
  },
  sandboxFacts: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Sandbox",
    description:
      "Size, region, storage rate, idle policy, and when this sandbox was last active.",
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: ["sandbox", "size", "region", "idle", "last active"],
  },
  updatesTab: {
    kind: "group",
    search: { anchor: "host-overview-tab-updates" },
    label: "Updates",
    description:
      "The running version, checking for updates, auto-update, and installing a specific version.",
    breadcrumb: "Overview",
    availableWhen: alwaysAvailable,
    keywords: [
      "version",
      "update",
      "upgrade",
      "check for updates",
      "auto-update",
      "release candidate",
      "pre-release",
      "downgrade",
      "install version",
      "pick version",
    ],
  },
  portsTab: {
    kind: "group",
    search: { anchor: "host-overview-tab-ports" },
    label: "Ports",
    description:
      "The ports forwarded through this host, and the ones other hosts hold here.",
    breadcrumb: "Overview",
    availableWhen: alwaysAvailable,
    keywords: [
      "port forward",
      "port forwards",
      "forwarded port",
      "localhost",
      "tunnel",
      "cut",
    ],
  },
  // Mobile simulators: one switch for iOS Simulators and Android Emulators on
  // this host, what the machine can run, and the simulator tools' install
  // there. The rows below fold their words into this trigger, since the card
  // and its rows come and go with the switch and the host's state.
  simulatorsTab: {
    kind: "group",
    search: { anchor: "host-overview-tab-simulators" },
    label: "Simulators",
    description:
      "The mobile simulators this host can run, for you and for agents, and the simulator tools.",
    breadcrumb: "Hosts",
    availableWhen: alwaysAvailable,
    keywords: [
      "mobile simulators",
      "simulator",
      "emulator",
      "iOS",
      "Android",
      "iPhone",
      "Xcode",
      "Android Studio",
      "mobile",
      "device",
      "phone",
    ],
  },
  dataTab: {
    kind: "group",
    search: { anchor: "host-overview-tab-data" },
    label: "Data",
    description:
      "Importing work, migration, and the history this host keeps on its disk.",
    breadcrumb: "Overview",
    availableWhen: alwaysAvailable,
    keywords: [
      "import your work",
      "import",
      "data & migration",
      "migration",
      "migrate",
      "transfer",
      "cloud",
      "version history",
      "artifact history",
      "retention",
      "file edit snapshots",
      "snapshots",
      "undo",
      "disk space",
      "cache",
    ],
  },
  installationTab: {
    kind: "group",
    search: { anchor: "host-overview-tab-installation" },
    label: "Installation",
    description: "How this host is installed and started, and removing it.",
    breadcrumb: "Overview",
    availableWhen: alwaysAvailable,
    keywords: [
      "about this host",
      "host id",
      "installation",
      "install",
      "path",
      "binary",
      "service",
      "register",
      "deregister",
      "danger zone",
      "remove",
      "uninstall",
      "remove traycer",
      "delete",
      "remove from account",
      "unlink",
    ],
  },
  versionHistory: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Version history",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  captureVersions: {
    kind: "row",
    group: "versionHistory",
    search: { contributesTo: "page" },
    label: "Capture versions",
    description: "Save restorable observations of artifact edits on this host.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  retention: {
    kind: "row",
    group: "versionHistory",
    search: { contributesTo: "page" },
    label: "Retention",
    description: "History is pruned when any per-artifact limit is reached.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  clearVersionHistory: {
    kind: "row",
    group: "versionHistory",
    search: { contributesTo: "page" },
    label: "Clear version history",
    description:
      "Remove every saved artifact version from this host. Undo for agent turns is unaffected.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  dataAndMigration: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Import & migration",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  importYourWork: {
    kind: "row",
    group: "dataAndMigration",
    search: { contributesTo: "page" },
    label: "Import your work",
    // Switches to live progress while an import runs, so it is a status.
    description: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  dataMigration: {
    kind: "row",
    group: "dataAndMigration",
    search: { contributesTo: "page" },
    label: "Data migration",
    // Switches to live progress while a migration runs, so it is a status.
    description: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  // The Installation tab's groups, top to bottom (the Danger zone is below).
  // Sandbox facts sit above About on a sandbox host; they are `sandboxFacts`.
  aboutThisHost: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "About this host",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  installRecord: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Install record",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  osService: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "OS service",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  commandLineTools: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Command-line tools",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  // Ports' two groups. Each is drawn only while it has a row, so like every
  // card inside a tab body they fold into the page; the tab trigger is the
  // destination.
  portForwardsOwned: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Forwards on this host",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  portForwardsHeld: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Ports other hosts hold here",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  // The Mobile simulators tab's one card. The switch row is always drawn (the
  // host's methods permitting); Platforms only while the switch is on; the
  // tools row while on, and while off only when the tools are still
  // downloaded, so Remove stays reachable.
  mobileSimulators: {
    kind: "group",
    search: { contributesTo: "simulatorsTab" },
    label: "Mobile simulators",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  mobileSimulatorsEnabled: {
    kind: "row",
    group: "mobileSimulators",
    search: { contributesTo: "simulatorsTab" },
    label: "Use mobile simulators",
    description:
      "Run this host's mobile simulators in a tile and let agents drive them. Turning this on downloads the simulator tools once, under 60 MB.",
    availableWhen: alwaysAvailable,
    keywords: ["simulator", "emulator", "device", "agent", "mcp"],
  },
  simulatorPlatforms: {
    kind: "row",
    group: "mobileSimulators",
    search: { contributesTo: "simulatorsTab" },
    label: "Platforms",
    description: "Which simulators this host can run.",
    availableWhen: alwaysAvailable,
    keywords: ["Xcode", "Android SDK", "ANDROID_HOME"],
  },
  simulatorRunningNow: {
    kind: "row",
    group: "mobileSimulators",
    search: { contributesTo: "simulatorsTab" },
    label: "Running now",
    description:
      "Power off ends every task's session on it. A copy is deleted when it powers off.",
    availableWhen: alwaysAvailable,
    keywords: ["instance", "clone", "power off", "keep running", "idle"],
  },
  simulatorIdleWindow: {
    kind: "row",
    group: "mobileSimulators",
    search: { contributesTo: "simulatorsTab" },
    label: "Power off when idle",
    description:
      "Minutes a simulator Traycer started stays on with nothing using it.",
    availableWhen: alwaysAvailable,
    keywords: ["idle", "timeout", "minutes", "battery", "memory"],
  },
  simulatorTools: {
    kind: "row",
    group: "mobileSimulators",
    search: { contributesTo: "simulatorsTab" },
    label: "Simulator tools",
    description: "Downloaded to this host when mobile simulators are on.",
    availableWhen: alwaysAvailable,
    keywords: ["install", "download", "version", "remove"],
  },
  dangerZone: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "Danger zone",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  fileEditSnapshotsGroup: {
    kind: "group",
    search: { contributesTo: "page" },
    label: "File edit snapshots",
    description: null,
    breadcrumb: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  fileEditSnapshots: {
    kind: "row",
    group: "fileEditSnapshotsGroup",
    search: { contributesTo: "page" },
    label: "File edit snapshots",
    // Names the host it is about, so it is a status.
    description: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  destroySandbox: {
    kind: "row",
    group: "dangerZone",
    search: { contributesTo: "page" },
    label: "Destroy sandbox",
    description: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  removeFromAccount: {
    kind: "row",
    group: "dangerZone",
    search: { contributesTo: "page" },
    label: "Remove from account",
    // Names the host it is about, so it is a status.
    description: null,
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  removeTraycer: {
    kind: "row",
    group: "dangerZone",
    search: { contributesTo: "page" },
    label: "Remove Traycer from this computer",
    description:
      "Stops the background host and services and removes the installed components. Your agents and history are preserved, and the host won't reinstall itself.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  removalIncomplete: {
    kind: "row",
    group: "dangerZone",
    search: { contributesTo: "page" },
    label: "Traycer removal incomplete",
    description:
      "The background service is still registered. Traycer has not been fully removed; try again before quitting the app.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  removalUnverified: {
    kind: "row",
    group: "dangerZone",
    search: { contributesTo: "page" },
    label: "Traycer removal unverified",
    description:
      "The removal commands finished, but Traycer could not verify whether the background service remains registered. Run traycer host service status in a terminal and resolve any remaining service before quitting the app.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
  removed: {
    kind: "row",
    group: "dangerZone",
    search: { contributesTo: "page" },
    label: "Traycer removed",
    description:
      "Background components were removed. Your agents, history and credentials are preserved on this computer. To finish, quit Traycer and drag it from Applications to the Trash.",
    availableWhen: alwaysAvailable,
    keywords: [],
  },
});

/**
 * The host's eight permanent tabs, in order. The page opens on Overview.
 * An open intent can also name a retired tab with a replacement below.
 */
export const HOST_OVERVIEW_TABS = [
  "overview",
  "providers",
  "variables",
  "worktrees",
  "ports",
  "simulators",
  "data",
  "diagnostics",
] as const;

export type HostOverviewTab = (typeof HOST_OVERVIEW_TABS)[number];

/** The tab the page opens on. */
export const DEFAULT_HOST_OVERVIEW_TAB: HostOverviewTab = "overview";

export function isHostOverviewTab(
  value: string | null,
): value is HostOverviewTab {
  return HOST_OVERVIEW_TABS.some((tab) => tab === value);
}

/**
 * Tab names the page no longer has as separate tabs, and the tab that now
 * answers each. Installation, Updates, Secrets, Costs, Status, Sandbox and
 * Access all live on the host's Overview tab.
 */
const RETIRED_HOST_OVERVIEW_TABS: ReadonlyMap<string, HostOverviewTab> =
  new Map([
    ["installation", "overview"],
    ["updates", "overview"],
    ["secrets", "overview"],
    ["costs", "overview"],
    ["status", "overview"],
    ["sandbox", "overview"],
    ["access", "overview"],
  ]);

/**
 * The tab an open intent's `tab` selects: one of the page's tabs, a retired
 * name's replacement, or `null` for any other name, which moves nothing.
 */
export function hostOverviewTabForIntent(
  value: string | null,
): HostOverviewTab | null {
  if (value === null) return null;
  if (isHostOverviewTab(value)) return value;
  return RETIRED_HOST_OVERVIEW_TABS.get(value) ?? null;
}

/** The tab-trigger group each tab draws and anchors on. */
export const HOST_OVERVIEW_TAB_GROUPS = {
  overview: HOST_OVERVIEW.definitions.overviewTab,
  providers: HOST_OVERVIEW.definitions.providersTab,
  variables: HOST_OVERVIEW.definitions.variablesTab,
  worktrees: HOST_OVERVIEW.definitions.worktreesTab,
  ports: HOST_OVERVIEW.definitions.portsTab,
  simulators: HOST_OVERVIEW.definitions.simulatorsTab,
  data: HOST_OVERVIEW.definitions.dataTab,
  diagnostics: HOST_OVERVIEW.definitions.diagnosticsTab,
} as const;

/**
 * The tab a settings-search landing opens: a tab trigger's anchor names its
 * tab, and the Updates and Installation anchors inside Overview open Overview.
 * `null` for any other anchor, and for a page result, which opens the page on
 * whichever tab it is already showing.
 */
export function hostOverviewTabForAnchor(
  anchor: string | null,
): HostOverviewTab | null {
  if (anchor === null) return null;
  if (
    anchor === HOST_OVERVIEW.definitions.updatesTab.anchor ||
    anchor === HOST_OVERVIEW.definitions.installationTab.anchor
  ) {
    return "overview";
  }
  return (
    HOST_OVERVIEW_TABS.find(
      (tab) => HOST_OVERVIEW_TAB_GROUPS[tab].anchor === anchor,
    ) ?? null
  );
}
