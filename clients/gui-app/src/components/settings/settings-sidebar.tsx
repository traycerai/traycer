import {
  useOnboardingStore,
  onboardingCompletedCount,
  onboardingGuideCount,
} from "@/stores/onboarding/onboarding-store";
import { SidebarArtwork } from "@/components/layout/sidebar-artwork";
import {
  Fragment,
  useEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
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
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { AddHostDialog } from "@/components/settings/host-scope/add-host-dialog";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import { SettingsSearch } from "@/components/settings/settings-search-box";
import { isSettingsSearchActive } from "@/lib/settings-search/settings-search";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { EnvironmentSidebarGroupTop } from "@/components/settings/environment/environment-sidebar-switcher";
import { HostsSidebarMeta } from "@/components/settings/hosts/hosts-sidebar-meta";
import { useGettingStartedGuideIsComplete } from "@/components/onboarding/getting-started-checklist";
import {
  environmentSectionShown,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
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
  const guideComplete = useGettingStartedGuideIsComplete();
  const groups = guideComplete
    ? SETTINGS_SECTION_GROUPS.filter((group) => group.id !== "guide")
    : SETTINGS_SECTION_GROUPS;
  // Keeps account-level host liveness fresh while Settings is open.
  useRegisteredHostsPollLiveness();
  return (
    <aside
      data-settings-sidebar
      className={cn(
        "flex shrink-0 flex-col gap-1 overflow-y-auto bg-background px-4 pt-4 [scrollbar-gutter:stable]",
        props.variant === "rail"
          ? // The search is held over the top edge and the environment switcher
            // over the bottom one, so a row that takes the keyboard stops
            // between them. The space under the last row is an element, not
            // padding: a held switcher stops at padding, and rows would show
            // in it.
            "w-[clamp(13rem,20vw,17rem)] scroll-pt-16 scroll-pb-36 border-r border-border/60 after:h-3 after:shrink-0 after:content-['']"
          : "w-full pb-4",
      )}
    >
      <SidebarArtwork />
      {/* Held at the rail's top while the sections scroll under it. */}
      <div
        data-settings-search-pin
        className={
          props.variant === "rail" && !searching
            ? "sticky -top-4 z-10 -mx-4 -mt-4 bg-background px-4 pt-4 shadow-[0_0.75rem_0.75rem_-0.25rem_var(--background)]"
            : "contents"
        }
      >
        <SettingsSearch
          canReviewMessages={canReviewMessages}
          query={query}
          onQueryChange={setQuery}
        />
      </div>
      {searching
        ? null
        : groups.map((group, groupIndex) => (
            <Fragment key={group.id}>
              {groupIndex === 0 ||
              // The rail's switcher draws its own, to keep it while held.
              (group.id === "personal" && props.variant === "rail") ? null : (
                <SettingsSidebarGroupRule />
              )}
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
 * Brings the open section's row into the sidebar's view: a link, a search
 * result or a shortcut can open a page whose row is far down the list. Moves
 * the sidebar alone, and only when the row is not already in view.
 */
function useActiveRowInView(
  rowRef: RefObject<HTMLElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    const row = rowRef.current;
    if (!active || row === null) return;
    const pane = row.closest("[data-settings-sidebar]");
    if (pane === null) return;
    const rowBox = row.getBoundingClientRect();
    const paneBox = pane.getBoundingClientRect();
    // The switcher held at the bottom edge covers the rows it is drawn over.
    const switcher = pane.querySelector("[data-settings-environment-switcher]");
    const covered =
      switcher !== null &&
      row.compareDocumentPosition(switcher) & Node.DOCUMENT_POSITION_FOLLOWING;
    // The rail's own scroll padding, not the switcher's box: with the list
    // scrolled past it, the switcher is above the pane until this scroll.
    const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(pane);
    const top = paneBox.top + pixels(scrollPaddingTop);
    const bottom = paneBox.bottom - (covered ? pixels(scrollPaddingBottom) : 0);
    if (rowBox.top >= top && rowBox.bottom <= bottom) return;
    // Centered in what is left uncovered.
    pane.scrollBy({ top: (rowBox.top + rowBox.bottom - top - bottom) / 2 });
  }, [rowRef, active]);
}

/** A computed length in px; `auto` is 0. */
function pixels(length: string): number {
  const value = Number.parseFloat(length);
  return Number.isNaN(value) ? 0 : value;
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
    <h2 className="mb-1 px-3 font-semibold text-ui-sm text-foreground/85">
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
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const active = mode.kind === "modal" && mode.activeSection === section.id;
  useActiveRowInView(rowRef, active);
  const Icon = section.icon;
  const digit = singleDigitLeaderDigitFor(index);
  const displayLabel =
    section.id === "host" && environmentPick.kind === "local"
      ? "Host"
      : section.label;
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
              displayLabel,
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
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          // In a narrow window the side note shortens before the page's name.
          section.id === "host" && "min-w-fit",
        )}
      >
        {displayLabel}
      </span>
      {section.id === "host" ? <HostsSidebarMeta /> : null}
      {section.id === "skills" ? <SkillsSidebarCount /> : null}
    </>
  );
  if (mode.kind === "modal") {
    return (
      <button
        ref={rowRef}
        type="button"
        aria-current={active ? "page" : undefined}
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
  const rowRef = useRef<HTMLAnchorElement | null>(null);
  useActiveRowInView(rowRef, active);
  return (
    <Link
      ref={rowRef}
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
