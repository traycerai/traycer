import type { ComponentType } from "react";
import { deferredView, type DeferredView } from "@/components/deferred-view";
import {
  shownSettingsSection,
  type SettingsSectionId,
} from "@/lib/settings-sections";

/**
 * Settings, loaded when a person opens it: the modal's body, the tab's (and
 * the phone's) body, each page by itself, and the larger parts of a page.
 * Nothing outside Settings may import any of them directly, or the window
 * starts with it again. The desktop build fails on such an import
 * (`clients/desktop/scripts/settings-chunks.ts`).
 */

type NoProps = Record<never, never>;
type SettingsPage = DeferredView<NoProps>;

function settingsPage(
  load: () => Promise<ComponentType<NoProps>>,
): SettingsPage {
  return deferredView("This page", load);
}

export const settingsModalContent = deferredView("Settings", () =>
  import("@/components/settings/settings-modal-content").then(
    (module) => module.SettingsModalContent,
  ),
);

export const settingsSurface = deferredView("Settings", () =>
  import("@/components/settings/settings-surface").then(
    (module) => module.SettingsSurface,
  ),
);

const appearancePage = settingsPage(() =>
  import("@/components/settings/panels/appearance-settings-panel").then(
    (module) => module.AppearanceSettingsPanel,
  ),
);
const alertsPage = settingsPage(() =>
  import("@/components/settings/panels/alerts-settings-panel").then(
    (module) => module.AlertsSettingsPanel,
  ),
);
const permissionsPage = settingsPage(() =>
  import("@/components/settings/panels/permissions-settings-panel").then(
    (module) => module.PermissionsSettingsPanel,
  ),
);
const agentsPage = settingsPage(() =>
  import("@/components/settings/panels/agents-settings-panel").then(
    (module) => module.AgentsSettingsPanel,
  ),
);
const sandboxesPage = settingsPage(() =>
  import("@/components/settings/environment/sandboxes-page-slot").then(
    (module) => module.SandboxesSettingsPanel,
  ),
);

/**
 * The page each section shows. A `Record` keyed by the union rather than a
 * `switch`: `satisfies` keeps it exhaustive (a new section id is a compile
 * error here) without a `case` per entry.
 */
export const SETTINGS_PAGES = {
  "dev-artifact-proof": settingsPage(() =>
    import("@/routes/settings-dev-artifact-proof-route-components").then(
      (module) => module.ArtifactProofRoute,
    ),
  ),
  "dev-canvas-proof": settingsPage(() =>
    import("@/routes/settings-dev-canvas-proof-route-components").then(
      (module) => module.CanvasProofRoute,
    ),
  ),
  "getting-started": settingsPage(() =>
    import("@/components/settings/panels/getting-started-settings-panel").then(
      (module) => module.GettingStartedSettingsPanel,
    ),
  ),
  general: settingsPage(() =>
    import("@/components/settings/panels/general-settings-panel").then(
      (module) => module.GeneralSettingsPanel,
    ),
  ),
  browser: settingsPage(() =>
    import("@/components/settings/panels/browser-settings-panel").then(
      (module) => module.BrowserSettingsPanel,
    ),
  ),
  // Retired: `SettingsPanelForSection` shows their replacement instead
  // (`shownSettingsSection`), as their routes redirect there.
  "browser-agent-access": permissionsPage,
  appearance: appearancePage,
  // Retired: a tab of Customization, opened by its route.
  layout: appearancePage,
  "opening-behavior": settingsPage(() =>
    import("@/components/settings/panels/opening-behavior-panel").then(
      (module) => module.OpeningBehaviorPanel,
    ),
  ),
  "app-notifications": settingsPage(() =>
    import("@/components/settings/panels/app-notifications-settings-panel").then(
      (module) => module.AppNotificationsSettingsPanel,
    ),
  ),
  alerts: alertsPage,
  environments: settingsPage(() =>
    import("@/components/settings/environments/environments-page").then(
      (module) => module.EnvironmentsPage,
    ),
  ),
  providers: settingsPage(() =>
    import("@/components/settings/panels/providers-settings-panel").then(
      (module) => module.ProvidersSettingsPanel,
    ),
  ),
  secrets: settingsPage(() =>
    import("@/components/settings/panels/secrets-settings-panel").then(
      (module) => module.SecretsSettingsPanel,
    ),
  ),
  "mcp-servers": settingsPage(() =>
    import("@/components/settings/environment/environment-mcp-servers").then(
      (module) => module.McpServersSettingsPanel,
    ),
  ),
  skills: settingsPage(() =>
    import("@/components/settings/skill-store/skills-settings-page").then(
      (module) => module.SkillsSettingsPage,
    ),
  ),
  "agent-definitions": agentsPage,
  "machine-setup": sandboxesPage,
  // Retired with notification hooks; opens Alerts like its route.
  notifications: alertsPage,
  permissions: permissionsPage,
  "message-review": settingsPage(() =>
    import("@/components/settings/environment/team-message-review").then(
      (module) => module.TeamMessageReview,
    ),
  ),
  agents: agentsPage,
  fallback: settingsPage(() =>
    import("@/components/settings/panels/fallback-settings-panel").then(
      (module) => module.FallbackSettingsPanel,
    ),
  ),
  keybindings: settingsPage(() =>
    import("@/components/settings/panels/keybindings-settings-panel").then(
      (module) => module.KeybindingsSettingsPanel,
    ),
  ),
  shell: settingsPage(() =>
    import("@/components/settings/panels/shell-settings-panel").then(
      (module) => module.ShellSettingsPanel,
    ),
  ),
  worktrees: settingsPage(() =>
    import("@/components/settings/panels/worktrees-settings-panel").then(
      (module) => module.WorktreesSettingsPanel,
    ),
  ),
  host: settingsPage(() =>
    import("@/components/settings/hosts/hosts-page").then(
      (module) => module.HostsPage,
    ),
  ),
  devices: settingsPage(() =>
    import("@/components/settings/panels/devices-sessions-panel").then(
      (module) => module.DevicesSessionsPanel,
    ),
  ),
  "link-phone": settingsPage(() =>
    import("@/components/settings/panels/link-phone-panel").then(
      (module) => module.LinkPhonePanel,
    ),
  ),
  "delete-account": settingsPage(() =>
    import("@/components/settings/panels/delete-account-settings-panel").then(
      (module) => module.DeleteAccountSettingsPanel,
    ),
  ),
  "app-diagnostics": settingsPage(() =>
    import("@/components/settings/panels/app-diagnostics-settings-panel").then(
      (module) => module.AppDiagnosticsSettingsPanel,
    ),
  ),
  diagnostics: settingsPage(() =>
    import("@/components/settings/panels/diagnostics-settings-panel").then(
      (module) => module.DiagnosticsSettingsPanel,
    ),
  ),
  usage: settingsPage(() =>
    import("@/components/settings/panels/usage-settings-panel").then(
      (module) => module.UsageSettingsPanel,
    ),
  ),
  credits: settingsPage(() =>
    import("@/components/settings/panels/credits-settings-panel").then(
      (module) => module.CreditsSettingsPanel,
    ),
  ),
  sandboxes: sandboxesPage,
  storage: settingsPage(() =>
    import("@/components/settings/environment/storage-settings-panel").then(
      (module) => module.StorageSettingsPanel,
    ),
  ),
  members: settingsPage(() =>
    import("@/components/settings/environment/members-settings-panel").then(
      (module) => module.MembersSettingsPanel,
    ),
  ),
} satisfies Record<SettingsSectionId, SettingsPage>;

// Parts of a page that open with a press of their own and bring lists and
// dialogs the page itself does not need.
export const providerModelProvidersTab = deferredView("Model providers", () =>
  import("@/components/settings/panels/provider-model-providers-tab").then(
    (module) => module.ProviderModelProvidersTab,
  ),
);
export const providerPluginsTab = deferredView("Plugins", () =>
  import("@/components/settings/panels/provider-plugins-tab").then(
    (module) => module.ProviderPluginsTab,
  ),
);
export const providerSkillsTab = deferredView("Skills", () =>
  import("@/components/settings/panels/provider-skills-tab").then(
    (module) => module.ProviderSkillsTab,
  ),
);
export const providerMcpTab = deferredView("MCP servers", () =>
  import("@/components/settings/panels/provider-mcp-tab").then(
    (module) => module.ProviderMcpTab,
  ),
);
export const addSkillDialog = deferredView("Add skill", () =>
  import("@/components/settings/skill-store/add-skill-dialog").then(
    (module) => module.AddSkillDialog,
  ),
);

/**
 * Starts loading the page `section` shows. For the press that opens it, so
 * that the page and the surface around it load side by side.
 */
export function preloadSettingsPage(section: SettingsSectionId): void {
  startLoading(SETTINGS_PAGES[shownSettingsSection(section)]);
}

/** Starts loading the Settings modal on `section`. */
export function preloadSettingsModal(section: SettingsSectionId): void {
  startLoading(settingsModalContent);
  preloadSettingsPage(section);
}

/** Starts loading Settings as a tab, or as the phone's page, on `section`. */
export function preloadSettingsSurface(
  section: SettingsSectionId | null,
): void {
  startLoading(settingsSurface);
  // The phone's list of sections, which shows no page yet.
  if (section !== null) preloadSettingsPage(section);
}

/** Starts loading the Add skill dialog, for the press on its button. */
export function preloadAddSkillDialog(): void {
  startLoading(addSkillDialog);
}

/** A person's press is a reason to try a failed load again. */
function startLoading(view: {
  readonly preload: () => Promise<void>;
  readonly retry: () => void;
}): void {
  view.retry();
  // The view itself shows a failed load.
  view.preload().catch(() => undefined);
}
