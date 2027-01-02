/**
 * Docs: see `src/components/settings/SETTINGS.md` § Search.
 *
 * Assembly only. Every entry is produced by a section's own collection — the
 * `*.definitions.ts` module beside its panel, which the panel renders from —
 * so there is nothing to write here but the list of collections, one per
 * `SETTINGS_SECTIONS` id (asserted by the index test).
 */
import { AGENT_SELECTION } from "@/components/settings/panels/agents-settings.definitions";
import { ALERTS } from "@/components/settings/panels/alerts-settings.definitions";
import { APP_DIAGNOSTICS } from "@/components/settings/panels/app-diagnostics-settings.definitions";
import { APP_NOTIFICATIONS } from "@/components/settings/panels/app-notifications-settings.definitions";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { DELETE_ACCOUNT } from "@/components/settings/panels/delete-account-settings.definitions";
import { DEVICES } from "@/components/settings/panels/devices-sessions.definitions";
import { HOST_DIAGNOSTICS } from "@/components/settings/panels/diagnostics-settings.definitions";
import { FALLBACK } from "@/components/settings/panels/fallback-settings.definitions";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import { BROWSER } from "@/components/settings/panels/browser-settings.definitions";
import { BROWSER_AGENT_ACCESS } from "@/components/settings/panels/browser-agent-access.definitions";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { INVITE_FRIEND } from "@/components/settings/panels/invite-friend-settings.definitions";
import { KEYBINDINGS } from "@/components/settings/panels/keybindings-settings.definitions";
import { LAYOUT } from "@/components/settings/panels/layout-settings.definitions";
import { LINK_PHONE } from "@/components/settings/panels/link-phone.definitions";
import { OPENING_BEHAVIOR } from "@/components/settings/panels/opening-behavior.definitions";
import { PERMISSIONS } from "@/components/settings/panels/permissions-settings.definitions";
import { PROFILE } from "@/components/settings/panels/profile-settings.definitions";
import { PROVIDERS } from "@/components/settings/panels/providers-settings.definitions";
import { SECRETS } from "@/components/settings/panels/secrets.definitions";
import { AGENT_DEFINITIONS } from "@/components/settings/panels/agent-definitions.definitions";
import { MACHINE_SETUP } from "@/components/settings/panels/machine-setup.definitions";
import { HOST_NOTIFICATIONS } from "@/components/settings/panels/notifications-settings.definitions";
import { MCP_SERVERS } from "@/components/settings/panels/mcp-servers.definitions";
import { SKILLS } from "@/components/settings/panels/skills.definitions";
import { SHELL } from "@/components/settings/panels/shell-settings.definitions";
import { USAGE } from "@/components/settings/panels/usage-settings.definitions";
import { CREDITS } from "@/components/settings/environment/credits-page.definitions";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import { STORAGE } from "@/components/settings/environment/storage-page.definitions";
import { MESSAGE_REVIEW } from "@/components/settings/environment/message-review.definitions";
import { MEMBERS } from "@/components/settings/environment/members-page.definitions";
import { ENVIRONMENTS } from "@/components/settings/environments/environments.definitions";
import { WORKTREES } from "@/components/settings/panels/worktrees-settings.definitions";
import { LAYOUT_REGION_ENTRIES } from "@/components/layout-editor/layout-search.definitions";
import {
  assembleSettingsSearchEntries,
  type AnySettingsSectionCollection,
  type SettingsSearchEntry,
} from "@/lib/settings-search/settings-definitions";

/** Every section's collection, in the order the index lists them. */
export const SETTINGS_SEARCH_COLLECTIONS: ReadonlyArray<AnySettingsSectionCollection> =
  [
    GENERAL,
    BROWSER,
    APPEARANCE,
    OPENING_BEHAVIOR,
    APP_NOTIFICATIONS,
    ALERTS,
    KEYBINDINGS,
    APP_DIAGNOSTICS,
    LAYOUT,
    GETTING_STARTED,
    ENVIRONMENTS,
    PROVIDERS,
    MCP_SERVERS,
    PERMISSIONS,
    MESSAGE_REVIEW,
    FALLBACK,
    SHELL,
    AGENT_SELECTION,
    BROWSER_AGENT_ACCESS,
    SECRETS,
    AGENT_DEFINITIONS,
    SANDBOXES,
    STORAGE,
    MEMBERS,
    MACHINE_SETUP,
    HOST_NOTIFICATIONS,
    PROFILE,
    DEVICES,
    LINK_PHONE,
    INVITE_FRIEND,
    USAGE,
    CREDITS,
    SKILLS,
    DELETE_ACCOUNT,
    HOST_OVERVIEW,
    WORKTREES,
    HOST_DIAGNOSTICS,
  ];

/**
 * Every settings surface a query can land on: each collection's page entry and
 * its entry-owning rows and groups, with every contributor's words folded in -
 * then one result per layout region (see `LAYOUT_REGION_ENTRIES`).
 */
export const SETTINGS_SEARCH_ENTRIES: ReadonlyArray<SettingsSearchEntry> = [
  ...assembleSettingsSearchEntries(SETTINGS_SEARCH_COLLECTIONS),
  ...LAYOUT_REGION_ENTRIES,
];
