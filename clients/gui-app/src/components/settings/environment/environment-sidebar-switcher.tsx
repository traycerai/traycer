import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useId, useMemo, useState, type ReactNode } from "react";
import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  ArrowLeft,
  ChevronRight,
  ChevronsUpDown,
  Cloud,
  Laptop,
  Users,
} from "lucide-react";
import type { LocalPickerRow } from "@/components/settings/environment/environment-picker-model";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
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
  buildShortHostIds,
  formatHostsCountWord,
  resolveTargetSectionForEnvironmentSwitch,
  type ResolvedEnvironmentPick,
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

interface SidebarGroupProps {
  readonly label: string;
  readonly globalScope: HostScope;
  readonly mode: SettingsSidebarMode;
  readonly variant: SettingsSidebarVariant;
}

export function EnvironmentSidebarGroupTop(
  props: SidebarGroupProps,
): ReactNode {
  return props.mode.kind === "modal" ? (
    <EnvironmentGroup {...props} section={props.mode.activeSection} />
  ) : (
    <RouteEnvironmentGroup {...props} />
  );
}

function RouteEnvironmentGroup(props: SidebarGroupProps): ReactNode {
  const section = useRouterState({
    select: (state) => resolveSectionFromPathname(state.location.pathname),
  });
  return <EnvironmentGroup {...props} section={section} />;
}

function EnvironmentGroup(
  props: SidebarGroupProps & { readonly section: SettingsSectionId | null },
): ReactNode {
  const envList = useEnvironmentListQuery(true);
  const environments = environmentReadData(envList)?.environments ?? [];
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

  const visibleTeamHostCount = useVisibleTeamHostCount(
    pick,
    environments,
    props.globalScope,
  );

  const thisMac = resolveThisMacEnvironment({
    scope: props.globalScope,
    status,
    personal: running,
    environments,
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

  const mobile = props.variant === "mobile-list";
  const card = (
    <>
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-md",
          switcherTileToneClass(display.tileKind),
        )}
        aria-hidden
      >
        <SwitcherTileIcon tileKind={display.tileKind} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="min-w-0 truncate text-ui-sm font-medium text-foreground">
          {display.titleNode}
        </span>
        {display.subtitle === null ? null : (
          <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
            {display.subtitle}
          </span>
        )}
      </span>
      {mobile ? (
        <ChevronRight
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
      ) : (
        <ChevronsUpDown
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
      )}
    </>
  );
  const directory = (
    <EnvironmentDirectoryAction
      mode={props.mode}
      section={props.section}
      mobile={mobile}
      unresolved={pick.kind === "unresolved"}
      onPrepareOpen={openFromSidebar}
    >
      {mobile ? card : "Manage"}
    </EnvironmentDirectoryAction>
  );
  return (
    <>
      <div className="mb-1 flex min-w-0 flex-wrap items-center justify-between gap-x-1 px-3">
        <h2 className="font-semibold text-ui-xs tracking-wide text-muted-foreground/70 uppercase">
          {props.label}
        </h2>
        {mobile ? null : directory}
      </div>
      {mobile ? (
        directory
      ) : (
        <SwitchMenu
          pick={pick}
          environments={environments}
          localRows={status.picker.localRows}
          onPick={(target) => {
            setPick(target);
            clearAfterSwitch();
            const next = resolveTargetSectionForEnvironmentSwitch(
              target,
              props.section,
            );
            if (next === props.section) return;
            if (props.mode.kind === "modal") props.mode.onSelect(next);
            else navigateToSettingsSection(next);
          }}
        >
          {card}
        </SwitchMenu>
      )}
      {returnTarget === null ? null : (
        <button
          type="button"
          data-testid="environment-return-this-mac"
          onClick={() => {
            setPick(returnTarget.pick);
            clearAfterSwitch();
          }}
          className="mx-3 inline-flex min-w-0 items-center gap-1 rounded py-1 text-ui-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <ArrowLeft className="size-3 shrink-0" aria-hidden />
          <StartTruncatedText className="min-w-0 truncate">
            {`${returnTarget.envLabel} · This Mac`}
          </StartTruncatedText>
        </button>
      )}
      {status.moved === null ? null : (
        <MovedPickCarry key={status.moved.hostId} pick={status.moved} />
      )}
    </>
  );
}

function useVisibleTeamHostCount(
  pick: EnvironmentPick,
  environments: readonly SettingsEnvironment[],
  scope: HostScope,
): number | undefined {
  const selectedTeam =
    pick.kind === "team" &&
    environments.some((entry) => entry.environmentId === pick.environmentId);
  const { hostsByEnvironmentId } = useEnvironmentHostLists(
    selectedTeam ? [pick.environmentId] : [],
    selectedTeam,
  );
  const teamRecords =
    pick.kind === "team"
      ? hostsByEnvironmentId.get(pick.environmentId)
      : undefined;
  const sandboxList = useSandboxList(false).data ?? null;
  return useMemo(() => {
    if (teamRecords === undefined) return undefined;
    return buildHostsPageRows({
      isTeamEnvironment: true,
      envRecords: teamRecords,
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts: scope.hosts,
      listedSandboxes:
        sandboxList === null ? null : listedSandboxRows(sandboxList),
      summaryByHostId: null,
    }).envHosts.length;
  }, [scope.hosts, sandboxList, teamRecords]);
}

function useSwitcherDisplay(input: {
  readonly pick: EnvironmentPick;
  readonly visibleTeamHostCount: number | undefined;
  readonly personalReady: boolean;
  readonly personalHostCount: number;
  readonly environments: ReadonlyArray<SettingsEnvironment>;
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
      typeof teamDescriptor?.memberCount === "number",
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

const CARD_CLASS =
  "mb-1 flex w-full min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-foreground/5 px-2 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

function EnvironmentDirectoryAction(props: {
  readonly mode: SettingsSidebarMode;
  readonly section: SettingsSectionId | null;
  readonly mobile: boolean;
  readonly unresolved: boolean;
  readonly onPrepareOpen: (fromSection: SettingsSectionId | null) => void;
  readonly children: ReactNode;
}): ReactNode {
  const { mode, mobile, section } = props;
  const mobileLabel = props.unresolved ? "Choose settings" : undefined;
  const common = {
    "data-testid": mobile ? "environment-picker-trigger" : undefined,
    "aria-label": mobile ? mobileLabel : "Manage environments",
    "aria-current": section === "environments" ? ("page" as const) : undefined,
    className: mobile
      ? cn(
          CARD_CLASS,
          "aria-[current=page]:border-primary/40 aria-[current=page]:bg-accent",
        )
      : "rounded py-1 text-ui-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 aria-[current=page]:text-primary",
  };
  function prepare(): void {
    props.onPrepareOpen(section);
    Analytics.getInstance().track(AnalyticsEvent.SettingsOpened, {
      source: "direct_ui",
      section: "environments",
    });
  }
  if (mode.kind === "modal") {
    return (
      <button
        {...common}
        type="button"
        onClick={() => {
          prepare();
          mode.onSelect("environments");
        }}
      >
        {props.children}
      </button>
    );
  }
  return (
    <Link
      {...common}
      to="/settings/environments"
      replace={!mobile}
      onClick={(event) => {
        if (
          event.button === 0 &&
          !event.defaultPrevented &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
        )
          prepare();
      }}
    >
      {props.children}
    </Link>
  );
}

interface SwitchProps {
  readonly pick: EnvironmentPick;
  readonly environments: readonly SettingsEnvironment[];
  readonly localRows: readonly LocalPickerRow[];
  readonly onPick: (target: ResolvedEnvironmentPick) => void;
  readonly children: ReactNode;
}

function SwitchMenu(props: SwitchProps): ReactNode {
  const labelId = useId();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            props.pick.kind === "unresolved"
              ? "Choose settings"
              : "Switch environment"
          }
          aria-describedby={labelId}
          data-testid="environment-picker-trigger"
          className={CARD_CLASS}
        >
          <span className="contents" id={labelId}>
            {props.children}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        layout="panel"
        align="start"
        className="w-[min(92vw,20rem)]"
        aria-label="Switch environment"
      >
        <EnvironmentChoices
          pick={props.pick}
          environments={props.environments}
          localRows={props.localRows}
          onPick={(target) => {
            setOpen(false);
            props.onPick(target);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function EnvironmentChoices(props: Omit<SwitchProps, "children">): ReactNode {
  const teams = props.environments.filter(
    (env) => env.ownerKind === "organization",
  );
  const ids = buildShortHostIds(props.localRows);
  const selected = environmentPickValue(props.pick);
  const item = (
    target: ResolvedEnvironmentPick,
    name: string,
    subtitle: string | null,
    disabled: boolean,
  ): ReactNode => {
    const id = environmentPickValue(target);
    return (
      <CommandItem
        key={id}
        value={id}
        keywords={[name, target.kind]}
        data-checked={selected === id}
        disabled={disabled}
        onSelect={() => props.onPick(target)}
      >
        <SwitcherTileIcon tileKind={target.kind} />
        <span className="flex min-w-0 flex-col">
          <span className="wrap-anywhere">{name}</span>
          {subtitle === null ? null : (
            <span className="text-ui-xs text-muted-foreground">{subtitle}</span>
          )}
        </span>
      </CommandItem>
    );
  };
  return (
    <Command
      variant="embedded"
      selection="flat"
      label="Switch environment"
      filter={(_value, search, keywords) =>
        keywords?.some((text) =>
          text.toLowerCase().includes(search.trim().toLowerCase()),
        ) === true
          ? 1
          : 0
      }
    >
      <CommandInput placeholder="Find an environment" />
      <CommandList>
        <CommandEmpty>No matching environments</CommandEmpty>
        <CommandGroup>
          {item({ kind: "personal" }, "Personal", null, false)}
        </CommandGroup>
        {teams.length === 0 ? null : (
          <CommandGroup heading="Teams">
            {teams.map((team) =>
              item(
                { kind: "team", environmentId: team.environmentId },
                team.label,
                mayChangeConfiguration(configurationRoleOf(team))
                  ? null
                  : "View only",
                false,
              ),
            )}
          </CommandGroup>
        )}
        {props.localRows.length === 0 ? null : (
          <CommandGroup heading="Local">
            {props.localRows.map((row) => {
              const info = ids.get(row.hostId);
              const label = info?.isDuplicateName
                ? `${row.name} · ${info.shortId}`
                : row.name;
              return item(
                { kind: "local", hostId: row.hostId, hostName: row.name },
                label,
                row.subtitle,
                row.needsUpdate,
              );
            })}
          </CommandGroup>
        )}
      </CommandList>
    </Command>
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
