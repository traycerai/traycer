import { useSettingsVisit } from "@/stores/settings/settings-scope-store";
import {
  SettingsDefaultHost,
  useOpenSettingsHost,
} from "@/components/settings/settings-default-host";
import { use, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArtifactProofRoute } from "@/routes/settings-dev-artifact-proof-route-components";
import { CanvasProofRoute } from "@/routes/settings-dev-canvas-proof-route-components";
import { GettingStartedSettingsPanel } from "./panels/getting-started-settings-panel";
import { SettingsDensityContext } from "@/providers/settings-density-context";
import { SettingsPaneContext } from "@/components/settings/settings-pane-context";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import {
  isSettingsSectionVisible,
  RETIRED_SECTION_HOST_TABS,
  shownSettingsSection,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { BrowserSettingsPanel } from "@/components/settings/panels/browser-settings-panel";
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import { GeneralSettingsPanel } from "@/components/settings/panels/general-settings-panel";
import { AppearanceSettingsPanel } from "@/components/settings/panels/appearance-settings-panel";
import { OpeningBehaviorPanel } from "@/components/settings/panels/opening-behavior-panel";
import { KeybindingsSettingsPanel } from "@/components/settings/panels/keybindings-settings-panel";
import { ShellSettingsPanel } from "@/components/settings/panels/shell-settings-panel";
import { WorktreesSettingsPanel } from "@/components/settings/panels/worktrees-settings-panel";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import { DevicesSessionsPanel } from "@/components/settings/panels/devices-sessions-panel";
import { LinkPhonePanel } from "@/components/settings/panels/link-phone-panel";
import { DeleteAccountSettingsPanel } from "@/components/settings/panels/delete-account-settings-panel";
import { AppDiagnosticsSettingsPanel } from "@/components/settings/panels/app-diagnostics-settings-panel";
import { AppNotificationsSettingsPanel } from "@/components/settings/panels/app-notifications-settings-panel";
import { AlertsSettingsPanel } from "@/components/settings/panels/alerts-settings-panel";
import { DiagnosticsSettingsPanel } from "@/components/settings/panels/diagnostics-settings-panel";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { McpServersSettingsPanel } from "@/components/settings/environment/environment-mcp-servers";
import { SkillsSettingsPage } from "@/components/settings/skill-store/skills-settings-page";
import { AgentsSettingsPanel } from "@/components/settings/panels/agents-settings-panel";
import { PermissionsSettingsPanel } from "@/components/settings/panels/permissions-settings-panel";
import { FallbackSettingsPanel } from "@/components/settings/panels/fallback-settings-panel";
import { UsageSettingsPanel } from "@/components/settings/panels/usage-settings-panel";
import { CreditsSettingsPanel } from "@/components/settings/panels/credits-settings-panel";
import { SandboxesSettingsPanel } from "@/components/settings/environment/sandboxes-page-slot";
import { EnvironmentPickUpkeep } from "@/components/settings/environment/environment-pick-upkeep";
import { EnvironmentsPage } from "@/components/settings/environments/environments-page";
import { LocalMovePageOr } from "@/components/settings/environment/local-move-page";
import { StorageSettingsPanel } from "@/components/settings/environment/storage-settings-panel";
import { TeamMessageReview } from "@/components/settings/environment/team-message-review";
import { MembersSettingsPanel } from "@/components/settings/environment/members-settings-panel";
import { useConnectorsPageStore } from "@/stores/settings/connectors-page-store";
import { useSandboxesPageStore } from "@/stores/sandboxes/sandboxes-page-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { useApplyRequestedConnectorsPage } from "@/hooks/settings/use-apply-requested-connectors-page";
import { useApplyRequestedSandboxesConfiguration } from "@/hooks/sandboxes/use-apply-requested-sandboxes-configuration";
import { useAdoptRetiredLayout } from "@/components/settings/appearance/use-adopt-retired-layout";
import { useSettingsAnchorReveal } from "@/components/settings/use-settings-anchor-reveal";
import { revealSandboxesSetup } from "@/lib/settings-search/reveal-sandboxes-setup";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { SettingsRetiredHostTabContext } from "@/components/settings/panels/host-overview-tab-state";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { useSkillReviewEndsWithSkills } from "@/stores/tabs/settings-open-intent-store";
import { ChevronLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { useIsNarrowWindow } from "@/hooks/ui/use-narrow-window";
import {
  type SettingsRevealRequest,
  useSettingsSearchStore,
} from "@/stores/settings/settings-search-store";
import "./settings-search.css";

export interface SettingsModalContentProps {
  readonly section: SettingsSectionId | null;
}

/**
 * Renders the settings UI inside the modal: sidebar (modal mode) +
 * the panel for the active section. Falls back to the General panel
 * when `section` is null (e.g., on the very first open).
 *
 * The section is REMEMBERED across launches, so it can also name a section
 * this build does not offer - and the rail beside it would then have no row
 * for the panel on screen. That falls back to General too, keyed off the
 * offered list rather than off the reason a section is missing from it.
 */
export function SettingsModalContent(
  props: SettingsModalContentProps,
): ReactNode {
  const { setSection } = useSystemTabModalActions();
  const requested = props.section ?? "general";
  const shown = shownSettingsSection(requested);
  const section: SettingsSectionId = isSettingsSectionVisible(shown)
    ? shown
    : "general";
  useSkillReviewEndsWithSkills(section);
  useAdoptRetiredLayout(props.section, setSection);
  useSettingsVisit();
  const held = useOpenSettingsHost();
  const paneRef = useRef<HTMLDivElement | null>(null);
  // A modal opened wide stays open when the window narrows. Use the same
  // drill-down as SettingsSurface, keeping navigation inside the modal.
  const narrow = useIsNarrowWindow();
  const [listFrom, setListFrom] = useState<{
    section: SettingsSectionId;
    reveal: SettingsRevealRequest | null;
  } | null>(null);
  const reveal = useSettingsSearchStore((state) =>
    narrow ? state.pendingReveal : null,
  );
  // Search can land in the section we just left, without changing its id.
  if (
    listFrom !== null &&
    (!narrow ||
      listFrom.section !== section ||
      (reveal !== null && listFrom.reveal !== reveal))
  )
    setListFrom(null);
  const showBack = narrow && listFrom === null;
  const backRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    // Let a pending row landing take focus first. Page results have no
    // control to focus, and hiding the menu can leave focus on the body.
    if (!showBack || reveal?.anchor || reveal?.place) return;
    const active = document.activeElement;
    if (active === document.body || active?.closest("[data-settings-sidebar]"))
      backRef.current?.focus({ preventScroll: true });
  }, [showBack, reveal]);
  const content = (
    <SettingsDensityContext.Provider value="compact">
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1",
          showBack && "flex-col [&>[data-settings-sidebar]]:hidden",
        )}
      >
        {showBack ? (
          <button
            ref={backRef}
            type="button"
            className="flex min-h-11 shrink-0 items-center gap-1 self-start px-4 text-ui-sm font-medium text-muted-foreground hover:text-foreground"
            onClick={() => setListFrom({ section, reveal })}
          >
            <ChevronLeft aria-hidden className="size-4" />
            Settings
          </button>
        ) : null}
        {/* The sidebar owns the AddHostDialog portal, the search query and
            host polling. Hide its column without ending their lifetime. */}
        <SettingsSidebar
          mode={{
            kind: "modal",
            activeSection: section,
            onSelect: (next) => {
              setListFrom(null);
              setSection(next);
            },
          }}
          variant={narrow ? "mobile-list" : "rail"}
        />
        {/* The pane a page result scrolls to the top: see
              `useSettingsAnchorReveal`. Marked here, by the surface, rather
              than by each panel, so a bespoke panel cannot opt out of it. */}
        {listFrom === null ? (
          <div
            ref={paneRef}
            data-settings-panel-pane
            className="relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
          >
            <SettingsPaneContext value={paneRef}>
              {/* The id asked for, not the page it resolves to: a retired one
                also names the tab to open there. */}
              <SettingsPanelForSection
                section={section === shown ? requested : section}
              />
            </SettingsPaneContext>
          </div>
        ) : null}
      </div>
    </SettingsDensityContext.Provider>
  );
  return <SettingsDefaultHost value={held}>{content}</SettingsDefaultHost>;
}

/**
 * The panel each section renders. A `Record` keyed by the union rather than a
 * `switch`: `satisfies` keeps it exhaustive (a new section id is a compile
 * error here) without a `case` per entry.
 */
const SETTINGS_PANELS = {
  "dev-artifact-proof": ArtifactProofRoute,
  "dev-canvas-proof": CanvasProofRoute,
  "getting-started": GettingStartedSettingsPanel,
  general: GeneralSettingsPanel,
  browser: BrowserSettingsPanel,
  // Retired: `SettingsPanelForSection` shows their replacement instead
  // (`shownSettingsSection`), as their routes redirect there.
  "browser-agent-access": PermissionsSettingsPanel,
  appearance: AppearanceSettingsPanel,
  // Retired: a tab of Appearance, opened by its route.
  layout: AppearanceSettingsPanel,
  "opening-behavior": OpeningBehaviorPanel,
  "app-notifications": AppNotificationsSettingsPanel,
  alerts: AlertsSettingsPanel,
  environments: EnvironmentsPage,
  providers: ProvidersSettingsPanel,
  secrets: SecretsSettingsPanel,
  "mcp-servers": McpServersSettingsPanel,
  skills: SkillsSettingsPage,
  "agent-definitions": AgentsSettingsPanel,
  "machine-setup": SandboxesSettingsPanel,
  // Retired with notification hooks; opens Alerts like its route.
  notifications: AlertsSettingsPanel,
  permissions: PermissionsSettingsPanel,
  "message-review": TeamMessageReview,
  agents: AgentsSettingsPanel,
  fallback: FallbackSettingsPanel,
  keybindings: KeybindingsSettingsPanel,
  shell: ShellSettingsPanel,
  worktrees: WorktreesSettingsPanel,
  host: HostsPage,
  devices: DevicesSessionsPanel,
  "link-phone": LinkPhonePanel,
  "delete-account": DeleteAccountSettingsPanel,
  "app-diagnostics": AppDiagnosticsSettingsPanel,
  diagnostics: DiagnosticsSettingsPanel,
  usage: UsageSettingsPanel,
  credits: CreditsSettingsPanel,
  sandboxes: SandboxesSettingsPanel,
  storage: StorageSettingsPanel,
  members: MembersSettingsPanel,
} satisfies Record<SettingsSectionId, () => ReactNode>;

export function SettingsPanelForSection(props: {
  readonly section: SettingsSectionId;
}): ReactNode {
  const retiredHostTab = RETIRED_SECTION_HOST_TABS[props.section] ?? null;
  // Resolved before anything reads it: a tab can remember a retired section's
  // path without its route's redirect ever running.
  const section = shownSettingsSection(props.section);
  // The one mount point for the settings-search reveal watcher, and the reason
  // it sits here rather than in either surface: both the modal and the routed
  // tab render their panel THROUGH this function, so one watcher covers both
  // and there is no arrangement of surfaces that gets two of them.
  useSettingsAnchorReveal(section, use(SettingsPaneContext));
  const retiredSetup = props.section === "machine-setup";
  // Before paint, so the page never shows its list first.
  useLayoutEffect(() => {
    if (retiredSetup) revealSandboxesSetup();
  }, [retiredSetup]);
  const Panel = SETTINGS_PANELS[section];
  const pendingSandboxRequest = useSandboxesPageStore(
    (state) => section === "sandboxes" && state.requestedConfiguration !== null,
  );
  const pendingConnectorsRequest = useConnectorsPageStore(
    (state) => section === "mcp-servers" && state.requested !== null,
  );
  return (
    <SettingsSectionContext value={section}>
      <SettingsRetiredHostTabContext value={retiredHostTab}>
        <EnvironmentPickUpkeep />
        {pendingSandboxRequest ? <ApplySandboxesPageRequest /> : null}
        {pendingConnectorsRequest ? <ApplyConnectorsPageRequest /> : null}
        {/* Outside the frame: a Local pick's offer page reads no configuration. */}
        <LocalMovePageOr section={section}>
          <PersonalPageFrame section={section}>
            <Panel />
          </PersonalPageFrame>
        </LocalMovePageOr>
      </SettingsRetiredHostTabContext>
    </SettingsSectionContext>
  );
}

// Resolve the destination even when the current Local pick has no Sandboxes page.
function ApplySandboxesPageRequest(): null {
  useApplyRequestedSandboxesConfiguration();
  return null;
}

function ApplyConnectorsPageRequest(): null {
  useApplyRequestedConnectorsPage();
  return null;
}
