import type { HistoryState } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Bell,
  Bot,
  Boxes,
  Cloud,
  Coins,
  FileText,
  GitBranch,
  HardDrive,
  LayoutGrid,
  ListChecks,
  Globe,
  Keyboard,
  KeyRound,
  LockKeyhole,
  MessageSquareDot,
  MousePointerClick,
  LineChart,
  Palette,
  Plug,
  PanelBottom,
  PanelsTopLeft,
  QrCode,
  Sparkles,
  Wrench,
  ShieldCheck,
  Settings as SettingsIcon,
  TerminalSquare,
  Users,
  UserX,
  Volume2,
  Waypoints,
} from "lucide-react";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { soundtrackOffered } from "@/lib/soundtrack/manifest";

export type SettingsSectionId =
  | "dev-artifact-proof"
  | "dev-canvas-proof"
  | "getting-started"
  | "general"
  | "browser"
  | "browser-agent-access"
  | "appearance"
  | "layout"
  | "opening-behavior"
  | "app-notifications"
  | "alerts"
  | "environments"
  | "providers"
  | "secrets"
  | "sandboxes"
  | "storage"
  | "members"
  | "mcp-servers"
  | "skills"
  | "agent-definitions"
  | "machine-setup"
  | "notifications"
  | "permissions"
  | "message-review"
  | "agents"
  | "fallback"
  | "keybindings"
  | "shell"
  | "worktrees"
  | "host"
  | "devices"
  | "link-phone"
  | "delete-account"
  // `app-diagnostics` is this window's own logging and heap; `diagnostics` was
  // the selected host's, now a tab of Hosts. The host one keeps the bare id
  // because ids are a compatibility surface (see below) and it is the one
  // already in remembered tab paths and `/settings/diagnostics` bookmarks.
  | "app-diagnostics"
  | "diagnostics"
  | "usage"
  | "credits";

/**
 * The Fallback section's id, as a value.
 *
 * Exported because the chat surfaces link INTO this section from six places -
 * the grace card, the waiting card, the destination menu's empty state, the
 * attribution details, the error card and the return banner - each doing
 * `openSettings({ section: FALLBACK_SETTINGS_SECTION_ID })`. A bare `"fallback"`
 * at each of those sites would make a rename a set of silently dead links
 * rather than a compile error, and they are on the failure path, where nobody
 * would find them.
 *
 * `as const satisfies` rather than a `SettingsSectionId` annotation: the
 * annotation would widen the value to the whole union, and `openSettings` and
 * `settingsRouteOptions` both build a literal route path from it.
 */
export const FALLBACK_SETTINGS_SECTION_ID =
  "fallback" as const satisfies SettingsSectionId;

/**
 * What a section BELONGS to — the organising idea of the whole surface.
 *
 * One rule, said beside the map:
 * if it is a configuration's (Personal's, a team's, or one computer's own
 * settings) it sits under Environment, Hosts included; if it is about your
 * account rather than your settings it sits under Account; the rest is the app
 * itself.
 *
 * The scopes are groups, not levels. Settings has already spent its nesting
 * budget inside Providers — that panel is a rail plus a per-provider tab bar,
 * so the sidebar itself gets exactly one level. One group carries a picker: the
 * Environment switcher opens the Environments page naming the configuration its
 * pages show (`environments-page.tsx`; Personal reads through the window's own
 * host, a Local row through that computer, via `usePersonalHostScope`). Hosts
 * lists the configuration's machines and picks one inside its own page. Account
 * pages read through the window's own host.
 */
export type SettingsSectionGroupId = "guide" | "app" | "account" | "personal";

export interface SettingsSectionGroup {
  readonly id: SettingsSectionGroupId;
  readonly label: string;
}

/**
 * Getting started leads in its own group, followed by Application, Account
 * and Environment.
 */
export const SETTINGS_SECTION_GROUPS: ReadonlyArray<SettingsSectionGroup> = [
  { id: "guide", label: "Guide" },
  { id: "app", label: "Application" },
  { id: "account", label: "Account" },
  // The id stays `personal` (ids are a compatibility surface); the group is
  // the Environment dropdown's: its picker names the configuration the pages
  // below it show, Personal, a team, or a computer that has not moved.
  { id: "personal", label: "Environment" },
];

export interface SettingsSection {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly group: SettingsSectionGroupId;
}

// No `requiresLocalHost` flag any more. It marked Shell and Diagnostics as
// reachable only while the selected host was the one running on this computer,
// because both were backed by the on-disk config store through the local CLI
// bridge. `config.*` / `diagnostics.*` retired that limit: every section here
// reads the selected host over its own RPC, so no row can be unreachable for a
// reason the sidebar would have to encode. (The one surviving local path —
// this computer's host with its process stopped — is a per-panel FALLBACK that
// keeps those pages working, not a restriction on reaching them.)

/** The `appearance` page's name, wherever the app says it. */
export const APPEARANCE_LABEL = "Appearance";

/**
 * Order is meaningful twice over: it drives the leader-digit shortcuts
 * (`dispatch.ts` indexes positionally, through `visibleSettingsSections()`
 * below, which preserves this order) and it groups the sidebar. Entries must
 * stay contiguous per group or the sidebar renders a group heading twice.
 *
 * Only the first ten entries can carry a digit
 * (`SINGLE_DIGIT_LEADER_INDEX_LIMIT`), and there are twenty-seven on desktop
 * (twenty-eight with a team's Members). Getting started and the Application
 * entries come first. In a build that offers Sounds they take 1 to 9, and
 * Sessions, the first Account entry, takes 0; without Sounds they take 1 to 8,
 * Sessions takes 9 and Link mobile app 0. Everything after goes without - the
 * rest of Account and all of Environment. The groups follow the design's
 * order, so shortcut order stays sidebar reading order and command-palette row
 * order.
 *
 * Section `id`s are a compatibility surface — routes (`/settings/<id>`), the
 * settings-modal panel table, the command palette and remembered tab paths key
 * off them — so ids never change even when labels do.
 *
 * The rail label names WHAT the page controls; the group heading names WHOSE
 * it is. Two pages that control the same thing at two scopes share word and
 * icon (Diagnostics). Two pages that control different things get different
 * words and icons (Sounds vs Alerts). Surfaces with no scope carrier
 * qualify the label themselves — report-issue route labels already do
 * ("App diagnostics" / "Host diagnostics"). The mobile header still shows
 * the bare section label; that case is unresolved, not an example of the rule.
 * Putting the group word into a row the heading already scopes is the
 * inconsistent move, not the consistent one.
 */
export const SETTINGS_SECTIONS: ReadonlyArray<SettingsSection> = [
  {
    id: "getting-started",
    label: "Getting started",
    icon: ListChecks,
    group: "guide",
  },

  {
    id: "general",
    label: "General",
    icon: SettingsIcon,
    group: "app",
  },
  {
    id: "appearance",
    label: APPEARANCE_LABEL,
    icon: Palette,
    group: "app",
  },
  {
    id: "browser",
    label: "Browser",
    icon: Globe,
    group: "app",
  },
  {
    id: "opening-behavior",
    label: "Opening behavior",
    icon: PanelsTopLeft,
    group: "app",
  },
  // A different word and icon than the retired Notifications page had (see the
  // rail-table rule above). The id `app-notifications` now names
  // the soundtrack's page - the chimes moved to Alerts below, as the OS and
  // push rows did before them - and it stays, because ids are a compatibility
  // surface (routes, remembered tab paths, analytics, the panel table). Only a
  // build with a soundtrack offers it (`visibleSettingsSections`).
  {
    id: "app-notifications",
    label: "Sounds",
    icon: Volume2,
    group: "app",
  },
  // Which kinds of notification interrupt you on this device and how each
  // sounds, then the OS's own notification settings on the desktop or the
  // phone's push permission in the mobile app. Not "Notifications" and not the
  // bell: the word was the host page's (retired below), and the bell is the
  // notification center, which this page does not change.
  {
    id: "alerts",
    label: "Alerts",
    icon: MessageSquareDot,
    group: "app",
  },
  {
    id: "keybindings",
    label: "Keybindings",
    icon: Keyboard,
    group: "app",
  },
  // Not offered in navigation (`RETIRED_SETTINGS_SECTION_IDS`): where the
  // app's own chrome sits is the Layout tab of Appearance, and its
  // route opens that tab.
  {
    id: "layout",
    label: "Layout",
    icon: PanelBottom,
    group: "app",
  },
  // Same kind of page as a host's Diagnostics tab, partitioned by scope, so
  // the same word and icon. The split exists because this half never varies by
  // host — the app's log verbosity, its log file and its heap describe one
  // window.
  {
    id: "app-diagnostics",
    label: "Diagnostics",
    icon: Activity,
    group: "app",
  },
  {
    id: "devices",
    label: "Sessions",
    icon: ShieldCheck,
    group: "account",
  },
  // Account, like Sessions: the code it mints signs the PHONE into the
  // account, regardless of which host this window looks at.
  {
    id: "link-phone",
    label: "Link mobile app",
    icon: QrCode,
    group: "account",
  },
  // Account, not Host: what this reports is the ACCOUNT's token and cost
  // spend, with the host as one filter INSIDE the page (defaulting to all of
  // them). Under the sidebar's host picker it would have put two competing
  // host scopes on one screen, with the outer one unable to describe the
  // number the inner one produced. It still reads through a host client -
  // every RPC does - but that is a transport fact, not a scope one.
  {
    id: "usage",
    label: "Usage",
    icon: LineChart,
    group: "account",
  },
  // Account, beside Usage: credits are the person's to add and spend. The
  // page is E8's (`panels/credits-settings-panel`).
  {
    id: "credits",
    label: "Credits",
    icon: Coins,
    group: "account",
  },
  // Retired with notification hooks, the last thing it held
  // (`RETIRED_SETTINGS_SECTION_IDS`). The id stays so a remembered section, a
  // link and a host-surface row resolve, and all of them open Alerts.
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
    group: "account",
  },
  // Offered ONLY by the installed mobile app (`MOBILE_APP_ONLY_SECTION_IDS`
  // below). Last in its group because it is the group's one irreversible
  // action, and because appending it keeps Account contiguous without moving
  // a single desktop row: the desktop list does not contain it at all, so no
  // existing leader digit shifts there.
  {
    id: "delete-account",
    label: "Delete account",
    icon: UserX,
    group: "account",
  },
  // The Environment group (id `personal`): the configuration the Environment
  // switcher picks. Personal's pages read through the window's own host and
  // what they save applies wherever the person signs in; a Local row's read
  // through that computer and hide what only a cloud configuration has
  // (`environmentSectionShown`).
  {
    id: "environments",
    label: "Environments",
    icon: Cloud,
    group: "personal",
  },
  // The configuration's machines, each with its own tabs. The id stays
  // `host` (ids are a compatibility surface: `/settings/host`,
  // `/settings/service`, tray commands and remembered tabs open it); a Local
  // row's sidebar calls it "Host", its one computer.
  {
    id: "host",
    label: "Hosts",
    icon: LayoutGrid,
    group: "personal",
  },
  // One host's worktrees at a time, picked on the page. Beside Hosts, whose
  // chosen host it shares.
  {
    id: "worktrees",
    label: "Worktrees",
    icon: GitBranch,
    group: "personal",
  },
  {
    id: "providers",
    label: "Providers",
    icon: Boxes,
    group: "personal",
  },
  // Connectors belong to the environment. Not on a Local row: a computer's own
  // MCP servers are in Providers, a tab of each provider.
  {
    id: "mcp-servers",
    label: "Connectors",
    icon: Plug,
    group: "personal",
  },
  // Skills belong to the active environment: the cloud skill store, and that
  // environment's tasks and bots. A Local computer is in none, and shows
  // Personal's.
  {
    id: "skills",
    label: "Skills",
    icon: Sparkles,
    group: "personal",
  },
  // What an agent may do on its own: the mode a conversation starts in, the
  // judge that reviews actions under the `auto` permission mode, the rules it
  // follows, and what it decided. Its own page rather than rows on Agent
  // selection - that page is about which agent gets CHOSEN for a task, and
  // permissions are a different question. Under Environment because the
  // approval policy is the configuration's, whichever computer the agent runs
  // on.
  {
    id: "permissions",
    label: "Permissions",
    // A key, the common permissions glyph; a gavel at sidebar size read as a
    // broom.
    icon: KeyRound,
    group: "personal",
  },
  {
    id: "message-review",
    label: "Message review",
    icon: MessageSquareDot,
    group: "personal",
  },
  // The selection guide agents read to pick a harness, model and effort.
  // The section `id` (and its `/settings/agents` route) is an internal
  // identifier on the compatibility boundary and stays put.
  {
    id: "agents",
    label: "Agents",
    icon: Bot,
    group: "personal",
  },
  {
    id: "fallback",
    label: "Model routing",
    icon: Waypoints,
    group: "personal",
  },
  // The section `id` stays `shell`; the page now also holds the variables
  // every agent starts with, so the label names both.
  {
    id: "shell",
    label: "Variables & shells",
    icon: TerminalSquare,
    group: "personal",
  },
  // Whether agents may drive the in-app browser. Not offered in navigation
  // (`RETIRED_SETTINGS_SECTION_IDS`): the switch is the Browser tab of
  // Permissions, and its route redirects there.
  {
    id: "browser-agent-access",
    label: "Browser agent access",
    icon: MousePointerClick,
    group: "personal",
  },
  // Where secrets and GitHub access are managed. The page itself lives on the
  // web dashboard; this entry is how Settings reaches it.
  {
    id: "secrets",
    label: "Secrets",
    icon: LockKeyhole,
    group: "personal",
  },
  // Every sandbox on the picked configuration's settings. The page itself is
  // the sandboxes plan's, mounted in the Environment page registry's
  // `sandboxes` slot.
  {
    id: "sandboxes",
    label: "Sandboxes",
    icon: Cloud,
    group: "personal",
  },
  // What the picked configuration's hosts keep on disk. Not on a Local row:
  // the switch is an environment item.
  {
    id: "storage",
    label: "Storage",
    icon: HardDrive,
    group: "personal",
  },
  // A team's members. Offered only while a team is picked
  // (`environmentSectionShown`).
  {
    id: "members",
    label: "Members",
    icon: Users,
    group: "personal",
  },
  // Agent definitions are no longer carried. Not offered in navigation
  // (`RETIRED_SETTINGS_SECTION_IDS`); the route redirects to the Agents page.
  {
    id: "agent-definitions",
    label: "Agent definitions",
    icon: FileText,
    group: "personal",
  },
  // The old per-OS setup script. Not offered in navigation
  // (`RETIRED_SETTINGS_SECTION_IDS`): a sandbox's setup is on Sandboxes, and
  // the route redirects there.
  {
    id: "machine-setup",
    label: "Machine setup",
    icon: Wrench,
    group: "personal",
  },
  // A host's logs are a tab of Hosts. Not offered in navigation
  // (`RETIRED_SETTINGS_SECTION_IDS`); the route opens Hosts on that tab.
  {
    id: "diagnostics",
    label: "Diagnostics",
    icon: Activity,
    group: "personal",
  },
  {
    id: "dev-artifact-proof",
    label: "Dev: artifact serving proof",
    icon: Activity,
    group: "app",
  },
  {
    id: "dev-canvas-proof",
    label: "Dev: canvas proof",
    icon: Activity,
    group: "app",
  },
];

/**
 * Sections the installed mobile app does not offer. Two different reasons sit
 * here, and the difference is worth keeping straight:
 *
 * - **Keybindings — the shell cannot drive it.** Every chord is captured from
 *   a `keydown` on `window` (`chord-capture-core.tsx`), a binding is cleared
 *   with Backspace and committed by the next full chord, so on a touch shell
 *   the chip arms to "Press chord…" and can never resolve, and an existing
 *   binding can never be removed. A section whose every control needs a
 *   hardware keyboard is a dead end on a phone, not a sparse page.
 * - **Link mobile app — the role is backwards.** The panel DISPLAYS a QR and a
 *   one-time code for another device to read, and in the mobile app that
 *   device is the one holding the panel: the phone is the SCANNER
 *   (`link-code-sign-in.tsx` redeems a code this panel mints, and its own copy
 *   says "On your desktop, open Settings → Link mobile app"). A phone could
 *   physically show the code to a second phone, so this is a product decision
 *   about which end of the pairing each build is, not an inability.
 * - **Application Diagnostics — every control needs a desktop bridge.** Log
 *   level, heap capture and this window's log file all read bridges the
 *   installed app does not have, so the rail, search and the palette would
 *   open a page with nothing to do. Unlike the two above, its route does NOT
 *   redirect: `/settings/app-diagnostics` still renders the panel, which says
 *   so in one sentence. A bridge that later exists still draws its own group
 *   there; this set stays a shell decision, resolved once with the rest of
 *   the offered list, rather than a live bridge check.
 * - **Sounds — nothing to set.** It holds only the soundtrack, which the phone
 *   does not play yet (`isSoundtrackRowAvailable`). Its route and a remembered
 *   section open Alerts, where its chimes went.
 */
const MOBILE_APP_OMITTED_SECTION_IDS: ReadonlySet<SettingsSectionId> = new Set([
  "keybindings",
  "link-phone",
  "app-diagnostics",
  "app-notifications",
]);

/**
 * The mirror image: sections ONLY the installed mobile app offers.
 *
 * - **Delete account — the requirement is the App Store's.** Guideline
 *   5.1.1(v) obliges an app that creates accounts to offer deletion from
 *   inside the app, and this section is how Traycer's iOS build satisfies it.
 *   Desktop and the web GUI are not under that rule and already reach account
 *   management on the web, so a second, slower route there would be a worse
 *   answer to a question they can already answer. It is a scope decision, not
 *   an inability: nothing in the panel needs a phone.
 *
 * Kept a separate set from `MOBILE_APP_OMITTED_SECTION_IDS` rather than a
 * per-entry flag on the table, because the two lists answer different
 * questions and a single `availableOn` column would have to be read in both
 * directions at every call site.
 */
const MOBILE_APP_ONLY_SECTION_IDS: ReadonlySet<SettingsSectionId> = new Set([
  "delete-account",
]);

/**
 * Proof pages for developers, offered in navigation by dev builds only. They
 * stay in `SETTINGS_SECTIONS` so a production deep link still resolves and
 * reaches its 404 panel, and they have no settings-search collection, since
 * search would otherwise point production users at pages they cannot open.
 */
export const DEV_ONLY_SETTINGS_SECTION_IDS: ReadonlySet<SettingsSectionId> =
  new Set(["dev-artifact-proof", "dev-canvas-proof"]);

/**
 * Sections no build offers in navigation any more, the way dev-only ones are
 * withheld from production: they stay in `SETTINGS_SECTIONS` so a remembered
 * path or a deep link still resolves, and they have no search collection.
 * Machine setup's script runs only where a sandbox has no newer setup, and a
 * sandbox's setup is on Sandboxes; agent definitions are no longer carried,
 * and Browser agent access became the Browser tab of Permissions.
 * Notifications went with notification
 * hooks, the last thing it held; which kinds interrupt is set on Alerts.
 * A host's Diagnostics is a tab of each host on Hosts, and Layout is a tab of
 * Appearance.
 */
const RETIRED_SETTINGS_SECTION_IDS: ReadonlySet<SettingsSectionId> = new Set([
  "machine-setup",
  "agent-definitions",
  "browser-agent-access",
  "notifications",
  "diagnostics",
  "layout",
]);

/**
 * The page that now holds what a section this build does not offer used to,
 * where one does: a remembered section or a link that names it opens that
 * page, as its route redirects there. Mostly retired sections (Notifications'
 * nearest heir is Alerts); Sounds is not retired, but a build without the
 * soundtrack does not offer it, and its chimes are on Alerts.
 */
export const RETIRED_SECTION_REPLACEMENTS: Readonly<
  Partial<Record<SettingsSectionId, SettingsSectionId>>
> = {
  "agent-definitions": "agents",
  "browser-agent-access": "permissions",
  "machine-setup": "sandboxes",
  "app-notifications": "alerts",
  notifications: "alerts",
  diagnostics: "host",
  layout: "appearance",
};

type RetiredHostTab = "diagnostics";

/**
 * The Hosts tab a retired host section's page became: a remembered section or
 * a link that names one opens Hosts on it.
 */
export const RETIRED_SECTION_HOST_TABS: Readonly<
  Partial<Record<SettingsSectionId, RetiredHostTab>>
> = {
  diagnostics: "diagnostics",
};

/** A redirect starts a fresh entry without the previous tab navigation envelope. */
export function retiredHostTabState(
  retiredHostTab: RetiredHostTab,
): HistoryState & { readonly retiredHostTab: RetiredHostTab } {
  return { retiredHostTab };
}

/** The same, for a link to the retired Layout page: it opens on that tab. */
export function retiredLayoutState(): HistoryState & {
  readonly retiredLayout: true;
} {
  return { retiredLayout: true };
}

/** The same for the retired Machine setup page, now the Setup tab of Sandboxes. */
export function retiredMachineSetupState(): HistoryState & {
  readonly retiredMachineSetup: true;
} {
  return { retiredMachineSetup: true };
}

/**
 * The offered lists, resolved once at module load.
 *
 * Precomputed rather than filtered per call so each build's list keeps ONE
 * identity for the process's life - consumers memoize on it and compare it by
 * reference. (This used to be `SETTINGS_SECTIONS` itself on every non-mobile
 * build, which gave the same guarantee for free; now that both builds drop
 * something, both need a constant of their own, and the desktop one a second
 * without Sounds.) The `isMobileApp()` and `isWebApp()` reads stay inside the
 * function below: each flag is written by its shell's entry before the first
 * render, which is not necessarily before this module is evaluated.
 */
const OFFERED_SECTIONS = SETTINGS_SECTIONS.filter(
  (section) =>
    !RETIRED_SETTINGS_SECTION_IDS.has(section.id) &&
    (import.meta.env.DEV || !DEV_ONLY_SETTINGS_SECTION_IDS.has(section.id)),
);

const DESKTOP_SECTIONS: ReadonlyArray<SettingsSection> =
  OFFERED_SECTIONS.filter(
    (section) => !MOBILE_APP_ONLY_SECTION_IDS.has(section.id),
  );

const DESKTOP_SECTIONS_WITHOUT_SOUNDS: ReadonlyArray<SettingsSection> =
  DESKTOP_SECTIONS.filter((section) => section.id !== "app-notifications");

const MOBILE_APP_SECTIONS: ReadonlyArray<SettingsSection> =
  OFFERED_SECTIONS.filter(
    (section) => !MOBILE_APP_OMITTED_SECTION_IDS.has(section.id),
  );

/**
 * The website's lists. Application Diagnostics is left out for the phone's
 * reason: every control on it needs a desktop bridge. Its route still renders
 * the panel, which says so in one sentence.
 */
const WEB_SECTIONS: ReadonlyArray<SettingsSection> = DESKTOP_SECTIONS.filter(
  (section) => section.id !== "app-diagnostics",
);

const WEB_SECTIONS_WITHOUT_SOUNDS: ReadonlyArray<SettingsSection> =
  WEB_SECTIONS.filter((section) => section.id !== "app-notifications");

/**
 * The sections a build OFFERS, as opposed to the ones it can resolve.
 *
 * `SETTINGS_SECTIONS` stays whole because it is the compatibility table:
 * routes, remembered tab paths and titles all resolve an id through it, and an
 * id that no longer resolves is a broken lookup rather than a hidden row. This
 * is the list anything that PRESENTS a choice reads instead — the sidebar, the
 * command palette's settings sub-page, and the leader digits, which index
 * positionally and so must walk the same list the sidebar badges do.
 */
export function visibleSettingsSections(): ReadonlyArray<SettingsSection> {
  if (isMobileApp()) return MOBILE_APP_SECTIONS;
  // Sounds holds only the soundtrack, so a build with nothing to play would
  // offer an empty page. Read here for the same reason as `isMobileApp()`:
  // the desktop bridge it reads is a window global, not a module constant.
  const sounds = soundtrackOffered();
  if (isWebApp()) return sounds ? WEB_SECTIONS : WEB_SECTIONS_WITHOUT_SOUNDS;
  return sounds ? DESKTOP_SECTIONS : DESKTOP_SECTIONS_WITHOUT_SOUNDS;
}

/**
 * Whether this build offers `sectionId` at all. A surface holding a REMEMBERED
 * id (a persisted modal section, a restored tab path) asks this before showing
 * the panel for it, so a build that dropped a section cannot present a panel
 * its own navigation has no row for.
 */
export function isSettingsSectionVisible(
  sectionId: SettingsSectionId,
): boolean {
  return visibleSettingsSections().some((section) => section.id === sectionId);
}

/**
 * The section a page shows for `requested`: itself while this build offers
 * it, else the page that replaced it (`RETIRED_SECTION_REPLACEMENTS`). One
 * with no replacement, such as a dev-only proof page, stays itself.
 */
export function shownSettingsSection(
  requested: SettingsSectionId,
): SettingsSectionId {
  if (isSettingsSectionVisible(requested)) return requested;
  return RETIRED_SECTION_REPLACEMENTS[requested] ?? requested;
}
