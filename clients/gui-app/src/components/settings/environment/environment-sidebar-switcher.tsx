import { useMemo, type ReactNode } from "react";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { Link, useRouterState } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight, Cloud, Laptop, Users } from "lucide-react";
import { MovedPickCarry } from "@/components/settings/environment/environment-pick-upkeep";
import {
  configurationRoleOf,
  mayChangeConfiguration,
} from "@/components/settings/environment/configuration-source";
import {
  useInvitedTeamName,
  usePickedTeamLabel,
} from "@/components/settings/environment/team-pick-label";
import { useEnvironmentPickerModel } from "@/components/settings/environment/use-environment-picker-model";
import { useHostsRunningPersonal } from "@/components/settings/environment/use-hosts-running-configuration";
import {
  formatHostsCountWord,
  resolveThisMacEnvironment,
  teamHostCount,
} from "@/components/settings/environments/environments-page-model";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import { buildHostsPageRows } from "@/components/settings/hosts/hosts-page-model";
import type {
  SettingsSidebarMode,
  SettingsSidebarVariant,
} from "@/components/settings/settings-sidebar";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { listedSandboxRows } from "@/lib/sandboxes/listed-sandbox-rows";
import {
  environmentPickValue,
  type EnvironmentPick,
} from "@/lib/settings-environment-pages";
import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/lib/settings-sections";
import { cn } from "@/lib/utils";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

type SwitcherTileKind = "personal" | "team" | "local";

function SwitcherTileIcon(props: {
  readonly tileKind: SwitcherTileKind;
}): ReactNode {
  if (props.tileKind === "local") {
    return <Laptop className="size-4 shrink-0" />;
  }
  if (props.tileKind === "team") {
    return <Users className="size-4 shrink-0" />;
  }
  return <Cloud className="size-4 shrink-0" />;
}

function switcherTileToneClass(tileKind: SwitcherTileKind): string {
  if (tileKind === "local") return "bg-foreground/8 text-foreground";
  if (tileKind === "team") return "bg-info/15 text-info-foreground";
  return "bg-primary/12 text-primary";
}

/**
 * The `ENVIRONMENT` group header with the `← <thisMacEnv> · This Mac` quick
 * return button whenever the active pick differs from this machine's own
 * environment, followed by the Environment switcher row opening `Environments`.
 */
export function EnvironmentSidebarGroupTop(props: {
  readonly label: string;
  readonly globalScope: HostScope;
  readonly mode: SettingsSidebarMode;
  readonly variant: SettingsSidebarVariant;
}): ReactNode {
  const envList = useEnvironmentListQuery(true);
  const environments = envList.data?.environments ?? [];
  // Keep all placement sources mounted, even when only one team is shown.
  const { hostsByEnvironmentId } = useEnvironmentHostLists(
    environments.map((entry) => entry.environmentId),
    true,
  );
  const status = useEnvironmentPickerModel(props.globalScope);
  const running = useHostsRunningPersonal(true);
  const heldDefault = status.moved;
  const pick = useSettingsEnvironmentPickStore(
    (state) => state.pick ?? heldDefault ?? status.picker.defaultPick,
  );
  const setPick = useSettingsEnvironmentPickStore((state) => state.setPick);
  const openFromSidebar = useEnvironmentsPageStore(
    (state) => state.openFromSidebar,
  );
  const clearAfterSwitch = useEnvironmentsPageStore(
    (state) => state.clearAfterSwitch,
  );

  const teamRecords =
    pick.kind === "team"
      ? hostsByEnvironmentId.get(pick.environmentId)
      : undefined;
  const sandboxList = useSandboxList(false).data ?? null;
  const visibleTeamHostCount = useMemo(() => {
    if (teamRecords === undefined) return undefined;
    return buildHostsPageRows({
      isTeamEnvironment: true,
      envRecords: teamRecords,
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts: props.globalScope.hosts,
      listedSandboxes:
        sandboxList === null ? null : listedSandboxRows(sandboxList),
      summaryByHostId: null,
    }).envHosts.length;
  }, [props.globalScope.hosts, sandboxList, teamRecords]);
  const teamLabelById = new Map<string, string>();
  for (const entry of environments) {
    if (entry.ownerKind === "organization") {
      teamLabelById.set(entry.environmentId, entry.label);
    }
  }

  const thisMac = resolveThisMacEnvironment({
    scope: props.globalScope,
    status,
    personal: running,
    teamLabelById,
  });
  const returnTarget =
    thisMac !== null &&
    pick.kind !== "unresolved" &&
    environmentPickValue(pick) !== environmentPickValue(thisMac.pick)
      ? thisMac
      : null;

  const display = useSwitcherDisplay({
    pick,
    visibleTeamHostCount,
    personalReady: running.state === "ready" && !running.thisComputerUnread,
    personalHostCount: running.hosts.length,
    environments,
    localRows: status.picker.localRows,
  });

  return (
    <>
      <div className="mb-1 flex min-w-0 items-center justify-between gap-2 px-3">
        <h2 className="shrink-0 font-semibold text-ui-xs tracking-wide text-muted-foreground/70 uppercase">
          {props.label}
        </h2>
        {returnTarget === null ? null : (
          <button
            type="button"
            data-testid="environment-return-this-mac"
            onClick={() => {
              setPick(returnTarget.pick);
              clearAfterSwitch();
            }}
            className="inline-flex min-w-0 items-center gap-1 rounded text-ui-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <ArrowLeft className="size-3 shrink-0" aria-hidden />
            <StartTruncatedText className="min-w-0 truncate">
              {`${returnTarget.envLabel} · This Mac`}
            </StartTruncatedText>
          </button>
        )}
      </div>
      <div className="mb-1 px-1">
        <EnvironmentSwitcherButton
          mode={props.mode}
          variant={props.variant}
          pick={pick}
          tileKind={display.tileKind}
          titleNode={display.titleNode}
          subtitle={display.subtitle}
          onPrepareOpen={openFromSidebar}
        />
      </div>
      {status.moved === null ? null : (
        <MovedPickCarry key={status.moved.hostId} pick={status.moved} />
      )}
    </>
  );
}

function useSwitcherDisplay(input: {
  readonly pick: EnvironmentPick;
  readonly visibleTeamHostCount: number | undefined;
  readonly personalReady: boolean;
  readonly personalHostCount: number;
  readonly environments: ReadonlyArray<EnvironmentDescriptorV11>;
  readonly localRows: ReadonlyArray<{
    readonly hostId: string;
    readonly kind: "local" | "setup";
    readonly subtitle: string;
  }>;
}): {
  readonly tileKind: SwitcherTileKind;
  readonly titleNode: ReactNode;
  readonly subtitle: string | null;
} {
  const { pick } = input;
  const teamLabel = usePickedTeamLabel(
    pick.kind === "team" ? pick.environmentId : "",
  );
  if (pick.kind === "unresolved") {
    return {
      tileKind: "personal",
      titleNode: (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ),
      subtitle: null,
    };
  }
  if (pick.kind === "local") {
    const localRow = input.localRows.find((row) => row.hostId === pick.hostId);
    return {
      tileKind: "local",
      titleNode: (
        <StartTruncatedText className="min-w-0 truncate">
          {pick.hostName}
        </StartTruncatedText>
      ),
      subtitle: localRow?.kind === "setup" ? localRow.subtitle : "Local",
    };
  }
  if (pick.kind === "team") {
    const teamDescriptor = input.environments.find(
      (entry) =>
        entry.ownerKind === "organization" &&
        entry.environmentId === pick.environmentId,
    );
    const viewOnly =
      teamDescriptor !== undefined &&
      !mayChangeConfiguration(configurationRoleOf(teamDescriptor));
    const count = teamHostCount(
      input.visibleTeamHostCount,
      teamDescriptor?.hostCount ?? null,
    );
    const countPart = count === null ? "" : ` · ${formatHostsCountWord(count)}`;
    return {
      tileKind: "team",
      titleNode:
        teamLabel === null ? (
          <InvitedTeamNameLabel environmentId={pick.environmentId} />
        ) : (
          <StartTruncatedText className="min-w-0 truncate">
            {teamLabel}
          </StartTruncatedText>
        ),
      subtitle: `Team${countPart}${viewOnly ? " · View only" : ""}`,
    };
  }
  return {
    tileKind: "personal",
    titleNode: "Personal",
    subtitle: input.personalReady
      ? `Cloud · ${formatHostsCountWord(input.personalHostCount)}`
      : "Cloud",
  };
}

function EnvironmentSwitcherButton(props: {
  readonly mode: SettingsSidebarMode;
  readonly variant: SettingsSidebarVariant;
  readonly pick: EnvironmentPick;
  readonly tileKind: SwitcherTileKind;
  readonly titleNode: ReactNode;
  readonly subtitle: string | null;
  readonly onPrepareOpen: (fromSection: SettingsSectionId | null) => void;
}): ReactNode {
  const { mode, variant, pick, tileKind, titleNode, subtitle, onPrepareOpen } =
    props;
  const tileClass = cn(
    "flex size-7 shrink-0 items-center justify-center rounded-md",
    switcherTileToneClass(tileKind),
  );
  const body = (
    <>
      <span className={tileClass} aria-hidden>
        <SwitcherTileIcon tileKind={tileKind} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="min-w-0 truncate text-ui-sm font-medium text-foreground">
          {titleNode}
        </span>
        {subtitle === null ? null : (
          <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
            {subtitle}
          </span>
        )}
      </span>
      <ChevronRight
        className="size-4 shrink-0 text-muted-foreground/70"
        aria-hidden
      />
    </>
  );

  const baseClass =
    "flex w-full min-w-0 items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

  if (mode.kind === "modal") {
    const active = mode.activeSection === "environments";
    return (
      <button
        type="button"
        data-testid="environment-picker-trigger"
        aria-label={pick.kind === "unresolved" ? "Choose settings" : undefined}
        aria-current={active ? "page" : undefined}
        onClick={() => {
          onPrepareOpen(mode.activeSection);
          Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
            source: "direct_ui",
            section: "environments",
          });
          mode.onSelect("environments");
        }}
        className={cn(
          baseClass,
          active
            ? "border-primary/40 bg-accent text-accent-foreground"
            : "border-border/60 bg-foreground/5 hover:bg-accent/60",
        )}
      >
        {body}
      </button>
    );
  }

  return (
    <EnvironmentSwitcherRouteLink
      variant={variant}
      pick={pick}
      baseClass={baseClass}
      onPrepareOpen={onPrepareOpen}
    >
      {body}
    </EnvironmentSwitcherRouteLink>
  );
}

function EnvironmentSwitcherRouteLink(props: {
  readonly variant: SettingsSidebarVariant;
  readonly pick: EnvironmentPick;
  readonly baseClass: string;
  readonly onPrepareOpen: (fromSection: SettingsSectionId | null) => void;
  readonly children: ReactNode;
}): ReactNode {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const active =
    pathname === "/settings/environments" ||
    pathname.startsWith("/settings/environments/");
  const currentSection = resolveSectionFromPathname(pathname);
  return (
    <Link
      to="/settings/environments"
      replace={props.variant !== "mobile-list"}
      data-testid="environment-picker-trigger"
      aria-label={
        props.pick.kind === "unresolved" ? "Choose settings" : undefined
      }
      aria-current={active ? "page" : undefined}
      onClick={(event) => {
        if (
          event.button === 0 &&
          !event.defaultPrevented &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          props.onPrepareOpen(currentSection);
        }
        Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
          source: "direct_ui",
          section: "environments",
        });
      }}
      className={cn(
        props.baseClass,
        active
          ? "border-primary/40 bg-accent text-accent-foreground"
          : "border-border/60 bg-foreground/5 hover:bg-accent/60",
      )}
    >
      {props.children}
    </Link>
  );
}

function resolveSectionFromPathname(
  pathname: string,
): SettingsSectionId | null {
  const prefix = "/settings/";
  if (!pathname.startsWith(prefix)) return null;
  const segment = pathname.slice(prefix.length).split("/")[0] ?? "";
  const match = SETTINGS_SECTIONS.find((section) => section.id === segment);
  return match === undefined ? null : match.id;
}

function InvitedTeamNameLabel(props: {
  readonly environmentId: string;
}): ReactNode {
  const invited = useInvitedTeamName(props.environmentId);
  return (
    invited ?? (
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
        tone="muted"
      />
    )
  );
}
