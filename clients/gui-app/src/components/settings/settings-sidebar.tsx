import {
  useOnboardingStore,
  onboardingCompletedCount,
  onboardingGuideCount,
} from "@/stores/onboarding/onboarding-store";
import { SidebarArtwork } from "@/components/layout/sidebar-artwork";
import { Fragment, useEffect, useMemo, type ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { cn } from "@/lib/utils";
import {
  SETTINGS_SECTION_GROUPS,
  visibleSettingsSections,
  type SettingsSection,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import {
  singleDigitLeaderDigitFor,
  useSettingsLeaderModifierForIndex,
} from "@/providers/keybinding-context";
import { LeaderDigitBadge } from "@/components/ui/leader-digit-badge";
import { leaderHint } from "@/components/ui/leader-digit-shortcuts";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { useHostChoiceRecents } from "@/components/settings/host-scope/host-choice-recents";
import { viewPickerHosts } from "@/components/settings/host-scope/view-host-choices";
import { usePickedTeamLabel } from "@/components/settings/environment/team-pick-label";
import { HostSwitcher } from "@/components/settings/host-scope/host-switcher";
import {
  useHostScope,
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
  type HostScope,
  type SettingsHostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";
import { AddHostDialog } from "@/components/settings/host-scope/add-host-dialog";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import { useFleetUpdateViews } from "@/hooks/host/use-fleet-update-views";
import { useHostEnvironmentLabelResolver } from "@/hooks/environment/use-host-environment-labels";
import { SettingsSearch } from "@/components/settings/settings-search-box";
import { isSettingsSearchActive } from "@/lib/settings-search/settings-search";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import { useGettingStartedGuideIsComplete } from "@/components/onboarding/getting-started-checklist";
import {
  environmentPickValue,
  environmentSectionShown,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { SkillsSidebarCount } from "@/components/settings/skill-store/skills-sidebar-count";

export type SettingsSidebarMode =
  | { readonly kind: "route" }
  | {
      readonly kind: "modal";
      readonly activeSection: SettingsSectionId;
      readonly onSelect: (section: SettingsSectionId) => void;
    };

/**
 * "rail" is the desktop two-pane nav column; "mobile-list" is the same
 * sections rendered as a full-width drill-down list (the `/settings` index on
 * phones).
 */
export type SettingsSidebarVariant = "rail" | "mobile-list";

export interface SettingsSidebarProps {
  readonly mode: SettingsSidebarMode;
  readonly variant: SettingsSidebarVariant;
}

/**
 * The sidebar carries the scope model.
 *
 * Getting started leads, followed by Application, Account and Environment,
 * and the host group goes last, headed by ONE picker with its scoped sections beneath.
 * The picker is deliberately NOT a level of navigation: Providers already
 * spends the app's nesting budget on a rail plus a tab bar, so a host tier
 * here would have made the deepest page four levels down. See
 * `settings-sections.ts` for the grouping itself.
 */
export function SettingsSidebar(props: SettingsSidebarProps) {
  const scope = useHostScope();
  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  // Read here, not in the search component, because a running search REPLACES
  // this list — the rail cannot ask a child whether to render its own body.
  // Held in the store so the modal frame around the rail can see a search is
  // running (Escape clears it before it closes anything), but scoped to this
  // mount: two rails are never on screen at once, and a remembered query would
  // greet the next visit with a filtered rail and no memory of why.
  const query = useSettingsSearchStore((state) => state.query);
  const setQuery = useSettingsSearchStore((state) => state.setQuery);
  useEffect(() => () => setQuery(""), [setQuery]);
  const searching = isSettingsSearchActive(query);
  // The OFFERED list, and the same one the leader digits index: a row's `index`
  // below is what `singleDigitLeaderDigitFor` badges it with, and
  // `switchToSettingsSection` walks this list to resolve that digit back to a
  // section.
  const sections = visibleSettingsSections();
  // A Local row hides the pages only a cloud configuration has.
  const environmentPick = useEnvironmentPick();
  // The Guide group leaves the rail once every Getting started step is done.
  const guideComplete = useGettingStartedGuideIsComplete();
  const groups = guideComplete
    ? SETTINGS_SECTION_GROUPS.filter((group) => group.id !== "guide")
    : SETTINGS_SECTION_GROUPS;
  // The host picker below shows a live dot and a health word per row, so this
  // is a liveness surface and opts into the registry poll. It is also the ONE
  // place in Settings that has to: the picker is mounted for as long as any
  // settings panel is, so a per-panel opt-in would poll on exactly the same
  // schedule while being fifteen times easier to get wrong. Panels that merely
  // read a host scope for names — Worktrees, and the Personal pages — do not, which
  // is the point: reading the list no longer implies polling it.
  useRegisteredHostsPollLiveness();
  // No row is dimmed by host kind any more. Shell and Diagnostics used to be,
  // because both read the on-disk config store through the local CLI bridge and
  // could only ever describe this computer; `config.*` / `diagnostics.*` made
  // them work for whichever host the picker names, so a dimmed row would now be
  // discouraging a click that lands on a working page.
  return (
    <aside
      data-settings-sidebar
      className={cn(
        "flex shrink-0 flex-col gap-1 overflow-y-auto bg-background p-4",
        props.variant === "rail"
          ? "w-[clamp(13rem,20vw,17rem)] border-r border-border/60"
          : "w-full",
      )}
    >
      <SidebarArtwork />
      <SettingsSearch query={query} onQueryChange={setQuery} />
      {/* The results took this space. Keeping the section list under them
          would put two competing lists in one column, and the top one already
          names the section every row belongs to. */}
      {searching
        ? null
        : groups.map((group, groupIndex) => (
            <Fragment key={group.id}>
              {groupIndex === 0 || group.id === "host" ? null : (
                <SettingsSidebarGroupRule />
              )}
              {renderSidebarGroupHeader(
                group,
                globalScope,
                props.mode,
                props.variant,
              )}
              {group.id === "host" ? (
                <SettingsSidebarHostPicker
                  scope={scope}
                  allHosts={globalScope.hosts}
                  configuration={environmentPick}
                />
              ) : null}
              <div
                className={cn(
                  "flex flex-col gap-0.5",
                  // Indent alone: these sections are not siblings of the host row,
                  // they are its contents, and stepping them in says so without
                  // drawing anything. A guide line said the same thing louder and
                  // put a second vertical edge next to the rail's own border.
                  group.id === "host" && "ml-4",
                )}
              >
                {sections.map((section, index) =>
                  section.group === group.id &&
                  section.id !== "environments" &&
                  (group.id !== "personal" ||
                    environmentSectionShown(environmentPick, section.id)) ? (
                    <SettingsSidebarItem
                      key={section.id}
                      section={section}
                      index={index}
                      mode={props.mode}
                      variant={props.variant}
                    />
                  ) : null,
                )}
              </div>
            </Fragment>
          ))}
      {/* Mounted once, and OUTSIDE the search branch: the picker footer is the
          only opener, but the dialog reads a shared store — two copies would
          race its open state, and unmounting it while a search runs would tear
          down a dialog that is open. */}
      <AddHostDialog />
    </aside>
  );
}

const NO_HOST_IDS: readonly string[] = [];

/**
 * The scope control, between the "Host" heading and the sections it governs —
 * the one position that reads as "everything below belongs to this".
 */
function SettingsSidebarHostPicker(props: {
  // Resolved once by the sidebar above — the composition behind `useHostScope`
  // is six hooks deep, and this component would run all of it a second time
  // in the same render pass.
  readonly scope: SettingsHostScope;
  readonly allHosts: HostScope["hosts"];
  readonly configuration: EnvironmentPick;
}): ReactNode {
  const { scope, configuration } = props;
  const configurationKey = environmentPickValue(configuration);
  const hosts = useMemo(
    () => viewPickerHosts(scope.hosts, scope.hostId, true),
    [scope.hosts, scope.hostId],
  );
  const { recentIds, recordAccepted } = useHostChoiceRecents(
    configuration.kind === "unresolved" ? null : `settings:${configurationKey}`,
    hosts,
  );
  const teamName = usePickedTeamLabel(
    configuration.kind === "team" ? configuration.environmentId : "",
  );
  let configurationName: string | null = null;
  if (configuration.kind === "personal") configurationName = "Personal";
  if (configuration.kind === "local")
    configurationName = configuration.hostName;
  if (configuration.kind === "team") configurationName = teamName;
  const heading =
    configurationName === null || scope.shownFromRow
      ? "Choose a host"
      : `Hosts in ${configurationName}`;
  const openAddHost = useAddHostDialogStore((s) => s.openDialog);
  // THE one surface that badges update state (settled product decision: fleet
  // update state lives in Settings). The resolver reads only hosts that already
  // have a borrowable session, so opening this list causes no connection and
  // improves no badge by dialling — every other host simply projects `unknown`
  // and shows nothing.
  // While Settings still waits to place a host and shows it from its account
  // row, no row is read: the rows exist only to show that host and offer a
  // way out, and a new read here would re-read the host whose read failed.
  const hostIds = useMemo(
    () => (scope.shownFromRow ? NO_HOST_IDS : hosts.map((host) => host.hostId)),
    [scope.shownFromRow, hosts],
  );
  const updateViewForHost = useFleetUpdateViews(hostIds);
  // The environment label (Tracy Bots) causes no connection either: every
  // row is read from the pool, or, in a build without one, only a row whose
  // session this client already holds; every other row says nothing.
  const environmentLabelForHost = useHostEnvironmentLabelResolver(
    hostIds,
    scope.shownFromRow ? null : scope.hostId,
  );
  return (
    <HostSwitcher
      key={configurationKey}
      hosts={hosts}
      selected={scope.host}
      readHostAtDispatch={scope.readHostAtDispatch}
      onSelect={scope.setHostId}
      onAccepted={recordAccepted}
      recentIds={recentIds}
      refusalByHostId={NO_HOST_OPTION_REFUSALS}
      inertExceptHostId={null}
      // Settings is where the add-host dialog lives, so here the list ends in
      // the verb itself rather than in a link to this very page.
      action={{
        kind: "add-host",
        onSelect: () => openAddHost(props.allHosts.map((host) => host.hostId)),
      }}
      surface="rail"
      intent="view"
      consequence={{ heading, hint: "" }}
      disabled={false}
      isLoading={scope.isLoading}
      listsFailed={scope.listsFailed}
      accountHasHost={scope.accountHasRegisteredHost}
      onRetryLists={scope.retryLists}
      updateViewForHost={updateViewForHost}
      composer={null}
      environmentLabelForHost={environmentLabelForHost}
    />
  );
}

/**
 * Whether `pathname` is this section's route, matching on whole path segments
 * rather than by prefix, so no section id can ever light up another's row.
 */
function isSectionPathname(
  pathname: string,
  sectionId: SettingsSectionId,
): boolean {
  const base = `/settings/${sectionId}`;
  return pathname === base || pathname.startsWith(`${base}/`);
}

/**
 * The tier boundary, drawn edge to edge.
 *
 * It bleeds past the rail's padding (`-mx-4`) so it reads as a division OF the
 * rail rather than a box drawn inside it — which is also why the host picker
 * below carries no border of its own: one of them has to be the boundary, and
 * a rule costs nothing to scan past.
 */
function SettingsSidebarGroupRule(): ReactNode {
  return <div aria-hidden className="-mx-4 my-3 border-t border-border/60" />;
}

function renderSidebarGroupHeader(
  group: { readonly id: string; readonly label: string },
  globalScope: HostScope,
  mode: SettingsSidebarMode,
  variant: SettingsSidebarVariant,
): ReactNode {
  if (group.id === "personal") {
    return (
      <EnvironmentSidebarGroupTop
        label={group.label}
        globalScope={globalScope}
        mode={mode}
        variant={variant}
      />
    );
  }
  if (group.id === "guide") return null;
  return (
    <SettingsSidebarGroupHeader
      label={group.id === "host" ? "Hosts" : group.label}
    />
  );
}

function SettingsSidebarGroupHeader(props: {
  readonly label: string;
}): ReactNode {
  return (
    <h2 className="mb-1 px-3 font-semibold text-ui-xs tracking-wide text-muted-foreground/70 uppercase">
      {props.label}
    </h2>
  );
}

interface SettingsSidebarItemProps {
  section: SettingsSection;
  index: number;
  mode: SettingsSidebarMode;
  variant: SettingsSidebarVariant;
}

function SettingsSidebarItem(props: SettingsSidebarItemProps) {
  const { section, index, mode, variant } = props;
  const badgeModifier = useSettingsLeaderModifierForIndex(index);
  const Icon = section.icon;
  const digit = singleDigitLeaderDigitFor(index);
  const baseClass = cn(
    "inline-flex items-center gap-3 rounded-md px-3 text-ui-sm transition-colors",
    variant === "mobile-list" ? "py-3" : "py-2",
  );
  const badge = (
    <span className="flex min-w-5 justify-end">
      <AnimatePresence initial={false}>
        {badgeModifier === null ? null : (
          <LeaderDigitBadge
            key={`${badgeModifier}:${section.id}`}
            digit={digit}
            modifier={badgeModifier}
            ariaLabel={leaderHint(
              digit,
              badgeModifier,
              "to open",
              section.label,
            )}
            testId={`settings-section-digit-${digit}`}
            className={undefined}
          />
        )}
      </AnimatePresence>
    </span>
  );
  const label = (
    <>
      <span className="min-w-0 flex-1 truncate">{section.label}</span>
      {section.id === "skills" ? <SkillsSidebarCount /> : null}
    </>
  );
  if (mode.kind === "modal") {
    const active = mode.activeSection === section.id;
    return (
      <button
        type="button"
        data-testid={`settings-sidebar-item-${section.id}`}
        onClick={() => {
          Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
            source: "direct_ui",
            section: section.id,
          });
          mode.onSelect(section.id);
        }}
        className={cn(
          baseClass,
          "text-left",
          active
            ? "bg-accent text-accent-foreground"
            : "text-foreground/70 hover:bg-accent/60 hover:text-accent-foreground",
        )}
      >
        {section.id === "getting-started" ? (
          <GettingStartedProgress />
        ) : (
          <Icon className="size-4 shrink-0" />
        )}
        {label}
        {badge}
      </button>
    );
  }
  return (
    <SettingsSidebarRouteItem
      section={section}
      label={label}
      badge={badge}
      baseClass={baseClass}
      variant={variant}
    />
  );
}

function SettingsSidebarRouteItem(props: {
  readonly section: SettingsSection;
  readonly label: ReactNode;
  readonly badge: ReactNode;
  readonly baseClass: string;
  readonly variant: SettingsSidebarVariant;
}) {
  const { section, label, badge, baseClass, variant } = props;
  const Icon = section.icon;
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = isSectionPathname(pathname, section.id);
  // The rail replaces: its sections are peers on one screen, and back should
  // leave settings, not replay every section clicked. The mobile list pushes:
  // there a section is a full-screen drill-down BELOW the list, and a replace
  // would make back-swipe skip the list and land on whatever preceded
  // settings entirely.
  return (
    <Link
      to={`/settings/${section.id}`}
      replace={variant !== "mobile-list"}
      data-testid={`settings-sidebar-item-${section.id}`}
      onClick={() => {
        Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
          source: "direct_ui",
          section: section.id,
        });
      }}
      className={cn(
        baseClass,
        active
          ? "bg-accent text-accent-foreground"
          : "text-foreground/70 hover:bg-accent/60 hover:text-accent-foreground",
      )}
    >
      {section.id === "getting-started" ? (
        <GettingStartedProgress />
      ) : (
        <Icon className="size-4 shrink-0" />
      )}
      {label}
      {badge}
      {variant === "mobile-list" ? (
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" />
      ) : null}
    </Link>
  );
}

function GettingStartedProgress() {
  // The same shell the checklist itself counts by: a guide this build cannot
  // offer is no part of the ring's total either.
  const browserView = useRunnerHostOrNull()?.browserView ?? null;
  const shell = { browserView: browserView !== null };
  const complete = useOnboardingStore((state) =>
    onboardingCompletedCount(state, shell),
  );
  const total = onboardingGuideCount(shell);
  return (
    <svg
      role="progressbar"
      aria-label="Getting started"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={complete}
      aria-valuetext={`${complete} of ${total} guides complete`}
      viewBox="0 0 20 20"
      className="size-4 shrink-0 -rotate-90"
    >
      <circle
        cx="10"
        cy="10"
        r="8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        opacity="0.2"
      />
      <circle
        cx="10"
        cy="10"
        r="8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        pathLength="100"
        strokeDasharray={`${(complete / total) * 100} 100`}
        strokeLinecap={complete === 0 ? "butt" : "round"}
        className="transition-[stroke-dasharray] duration-200 motion-reduce:transition-none"
      />
    </svg>
  );
}
