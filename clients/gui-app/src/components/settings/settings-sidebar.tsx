import {
  useOnboardingStore,
  onboardingCompletedCount,
  onboardingGuideCount,
} from "@/stores/onboarding/onboarding-store";
import { SidebarArtwork } from "@/components/layout/sidebar-artwork";
import { Fragment, useEffect, type ReactNode } from "react";
import { pendingReview } from "@/lib/settings-leave";
import { Link, useNavigate } from "@tanstack/react-router";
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
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { AddHostDialog } from "@/components/settings/host-scope/add-host-dialog";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { useConnectorSearchEntries } from "./environment/use-connector-search-entries";
import { SettingsSearch } from "@/components/settings/settings-search-box";
import { isSettingsSearchActive } from "@/lib/settings-search/settings-search";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import { HostsSidebarMeta } from "@/components/settings/hosts/hosts-sidebar-meta";
import {
  environmentSectionShown,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { SkillsSidebarCount } from "@/components/settings/skill-store/skills-sidebar-count";

export type SettingsSidebarMode =
  | {
      readonly kind: "route";
      /** The section beside the rail, or `null` where the list is all there is. */
      readonly activeSection: SettingsSectionId | null;
    }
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

function useCanReviewMessages(pick: EnvironmentPick): boolean {
  const list = useEnvironmentListQuery(pick.kind === "team");
  if (pick.kind !== "team" || !list.isEnabled || !list.isSuccess) return false;
  return list.data.environments.some(
    (row) =>
      row.environmentId === pick.environmentId &&
      row.ownerKind === "organization" &&
      row.effectiveRole === "admin",
  );
}

/**
 * The sidebar carries the scope model.
 *
 * Getting started leads, followed by Application, Account and Environment.
 * Environment is headed by the Environment switcher, with Hosts (`Host` on a
 * Local computer) and the configuration's pages beneath it. See
 * `settings-sections.ts` for the grouping itself.
 */
export function SettingsSidebar(props: SettingsSidebarProps) {
  const globalScope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const query = useSettingsSearchStore((state) => state.query);
  const setQuery = useSettingsSearchStore((state) => state.setQuery);
  useEffect(() => () => setQuery(""), [setQuery]);
  const searching = isSettingsSearchActive(query);
  const sections = visibleSettingsSections();
  const environmentPick = useEnvironmentPick();
  const canReviewMessages = useCanReviewMessages(environmentPick);
  const connectorEntries = useConnectorSearchEntries(
    searching ? environmentPick : null,
  );
  // Keeps account-level host liveness fresh while Settings is open.
  useRegisteredHostsPollLiveness();
  return (
    <aside
      data-settings-sidebar
      className={cn(
        "flex shrink-0 flex-col gap-1 overflow-y-auto bg-background p-4",
        props.variant === "rail"
          ? "w-[clamp(13rem,20vw,17rem)] border-r border-border/60"
          : "@container/sections w-full",
      )}
    >
      <SidebarArtwork />
      <SettingsSearch
        connectorEntries={connectorEntries}
        canReviewMessages={canReviewMessages}
        query={query}
        onQueryChange={setQuery}
      />
      {searching
        ? null
        : SETTINGS_SECTION_GROUPS.map((group, groupIndex) => (
            <Fragment key={group.id}>
              {groupIndex === 0 ? null : <SettingsSidebarGroupRule />}
              {renderSidebarGroupHeader(
                group,
                globalScope,
                props.mode,
                props.variant,
              )}
              <div className="flex flex-col gap-0.5">
                {sections.map((section, index) =>
                  section.group === group.id &&
                  section.id !== "environments" &&
                  (section.id !== "message-review" || canReviewMessages) &&
                  (group.id !== "personal" ||
                    environmentSectionShown(environmentPick, section.id)) ? (
                    <SettingsSidebarItem
                      key={section.id}
                      section={section}
                      environmentPick={environmentPick}
                      index={index}
                      mode={props.mode}
                      variant={props.variant}
                    />
                  ) : null,
                )}
              </div>
            </Fragment>
          ))}
      {/* Mounted once, and OUTSIDE the search branch: `AddHostDialog` reads a
          shared store opened from Hosts and Environments. */}
      <AddHostDialog />
    </aside>
  );
}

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
  return <SettingsSidebarGroupHeader label={group.label} />;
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
  readonly section: SettingsSection;
  readonly environmentPick: EnvironmentPick;
  readonly index: number;
  readonly mode: SettingsSidebarMode;
  readonly variant: SettingsSidebarVariant;
}

function SettingsSidebarItem(props: SettingsSidebarItemProps) {
  const { section, environmentPick, index, mode, variant } = props;
  const badgeModifier = useSettingsLeaderModifierForIndex(index);
  const Icon = section.icon;
  const digit = singleDigitLeaderDigitFor(index);
  const displayLabel =
    section.id === "host" && environmentPick.kind === "local"
      ? "Host"
      : section.label;
  const baseClass = cn(
    "inline-flex items-center gap-3 rounded-md px-3 text-ui-sm transition-colors",
    variant === "mobile-list"
      ? "py-3 @max-xs/sections:gap-2 @max-xs/sections:px-1"
      : "py-2",
  );
  const badge = (
    <span className="flex min-w-5 justify-end @max-xs/sections:empty:hidden">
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
              displayLabel,
            )}
            testId={`settings-section-digit-${digit}`}
            className={undefined}
          />
        )}
      </AnimatePresence>
    </span>
  );
  const label =
    section.id === "host" && environmentPick.kind === "local" ? (
      <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-1">
        <span>{displayLabel}</span>
        <HostsSidebarMeta />
      </span>
    ) : (
      <>
        <span className="min-w-0 flex-1 truncate @max-xs/sections:whitespace-normal @max-xs/sections:wrap-anywhere">
          {displayLabel}
        </span>
        {section.id === "host" ? <HostsSidebarMeta /> : null}
        {section.id === "skills" ? <SkillsSidebarCount /> : null}
      </>
    );
  const active = mode.activeSection === section.id;
  if (mode.kind === "modal") {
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
      active={active}
      label={label}
      badge={badge}
      baseClass={baseClass}
      variant={variant}
    />
  );
}

function SettingsSidebarRouteItem(props: {
  readonly section: SettingsSection;
  readonly active: boolean;
  readonly label: ReactNode;
  readonly badge: ReactNode;
  readonly baseClass: string;
  readonly variant: SettingsSidebarVariant;
}) {
  const { section, active, label, badge, baseClass, variant } = props;
  const Icon = section.icon;
  const navigate = useNavigate();
  const destination = {
    to: `/settings/${section.id}`,
    replace: variant !== "mobile-list",
  } as const;
  return (
    <Link
      {...destination}
      data-testid={`settings-sidebar-item-${section.id}`}
      onClick={(event) => {
        const ask = pendingReview();
        if (
          ask &&
          !active &&
          !(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
        ) {
          event.preventDefault();
          ask(() => {
            void navigate(destination);
          });
        }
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
