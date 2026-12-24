import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useId, useState, type ReactNode } from "react";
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
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandNoMatch,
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
  resolveTargetSectionForEnvironmentSwitch,
  type ResolvedEnvironmentPick,
  resolveThisMacEnvironment,
} from "@/components/settings/environments/environments-page-model";
import { HostShortId } from "@/components/settings/host-scope/host-option-row";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import type {
  SettingsSidebarMode,
  SettingsSidebarVariant,
} from "@/components/settings/settings-sidebar";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  hostsNeedingFullName,
  shortMachineName,
} from "@/lib/host/short-machine-name";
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
    <div
      data-settings-environment-switcher
      className={cn(
        "flex flex-col gap-1",
        // Held at the sidebar's bottom edge while its own place is further
        // down the list: which environment the pages are about is never out of
        // reach. Its line is where the rows above it end.
        !mobile &&
          "sticky bottom-0 z-10 -mx-4 mt-3 border-t border-border/60 bg-background px-4 pt-3 pb-2 shadow-[0_-0.75rem_0.75rem_-0.25rem_var(--background)]",
      )}
    >
      <div className="mb-1 flex min-w-0 flex-wrap items-center justify-between gap-x-1 px-3">
        <h2 className="font-medium text-ui-xs text-muted-foreground">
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
          className="mx-3 inline-flex min-w-0 items-center gap-1 rounded py-1 text-ui-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-3 shrink-0" aria-hidden />
          <TruncatedTextWithTooltip
            text={`${returnTarget.envLabel} · This computer`}
            className="min-w-0 truncate"
          />
        </button>
      )}
      {status.moved === null ? null : (
        <MovedPickCarry key={status.moved.hostId} pick={status.moved} />
      )}
    </div>
  );
}

function useSwitcherDisplay(input: {
  readonly pick: EnvironmentPick;
  readonly environments: ReadonlyArray<SettingsEnvironment>;
  readonly localRows: readonly LocalPickerRow[];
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
    const id = buildShortHostIds(input.localRows).get(pick.hostId);
    return {
      tileKind: "local",
      titleNode: (
        <span className="flex min-w-0 items-center gap-1.5">
          <TruncatedTextWithTooltip
            text={pick.hostName}
            className="min-w-0 truncate"
          />
          <HostShortId
            shortId={id?.isDuplicateName === true ? id.shortId : null}
          />
        </span>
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
    return {
      tileKind: "team",
      titleNode:
        teamLabel === null ? (
          <InvitedTeamNameLabel environmentId={pick.environmentId} />
        ) : (
          <TruncatedTextWithTooltip
            text={teamLabel}
            className="min-w-0 truncate"
          />
        ),
      subtitle: viewOnly ? "Team · View only" : "Team",
    };
  }
  return {
    tileKind: "personal",
    titleNode: "Personal",
    subtitle: "Cloud",
  };
}

const CARD_CLASS =
  "mb-1 flex w-full min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-foreground/5 px-2 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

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
      : "rounded py-1 text-ui-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=page]:text-primary",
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

/** A shortened name is seen; its full one is heard, and is in the tooltip. */
function ChoiceName(props: {
  readonly name: string;
  readonly fullName: string;
}): ReactNode {
  if (props.name === props.fullName) return props.name;
  return (
    <>
      <TooltipWrapper
        label={props.fullName}
        side="right"
        sideOffset={undefined}
        align={undefined}
      >
        <span aria-hidden>{props.name}</span>
      </TooltipWrapper>
      <span className="sr-only">{props.fullName}</span>
    </>
  );
}

interface ChoiceDetail {
  readonly subtitle: string | null;
  /** Tells apart computers that share a name; `null` for a unique one. */
  readonly shortId: string | null;
  readonly disabled: boolean;
}

const NO_DETAIL: ChoiceDetail = {
  subtitle: null,
  shortId: null,
  disabled: false,
};

function EnvironmentChoices(props: Omit<SwitchProps, "children">): ReactNode {
  const teams = props.environments.filter(
    (env) => env.ownerKind === "organization",
  );
  const ids = buildShortHostIds(props.localRows);
  const fullyNamed = hostsNeedingFullName(props.localRows);
  const reachable = props.localRows.filter((row) => row.away !== true);
  const away = props.localRows.filter((row) => row.away === true);
  const selected = environmentPickValue(props.pick);
  const item = (
    target: ResolvedEnvironmentPick,
    name: string,
    detail: ChoiceDetail,
  ): ReactNode => {
    const { subtitle, shortId, disabled } = detail;
    const id = environmentPickValue(target);
    return (
      <CommandItem
        key={id}
        value={id}
        keywords={[
          target.kind === "local" ? target.hostName : name,
          target.kind,
          ...(shortId === null ? [] : [shortId]),
        ]}
        data-checked={selected === id}
        disabled={disabled}
        onSelect={() => props.onPick(target)}
      >
        <SwitcherTileIcon tileKind={target.kind} />
        <span className="flex min-w-0 flex-col">
          <span
            className={cn(
              "wrap-anywhere",
              selected === id && "font-medium text-primary",
            )}
          >
            <ChoiceName
              name={name}
              fullName={target.kind === "local" ? target.hostName : name}
            />
            <HostShortId shortId={shortId} />
          </span>
          {subtitle === null ? null : (
            <span className="text-ui-xs text-muted-foreground">{subtitle}</span>
          )}
        </span>
      </CommandItem>
    );
  };
  const localItem = (row: LocalPickerRow, subtitle: string | null) => {
    const info = ids.get(row.hostId);
    return item(
      { kind: "local", hostId: row.hostId, hostName: row.name },
      fullyNamed.has(row.hostId) ? row.name : shortMachineName(row.name),
      {
        subtitle,
        shortId: info?.isDuplicateName === true ? info.shortId : null,
        disabled: row.needsUpdate,
      },
    );
  };
  return (
    <Command
      variant="embedded"
      selection="flat"
      label="Switch environment"
      // Enter on opening keeps the environment the pages are about.
      defaultValue={selected}
      filter={(_value, search, keywords) =>
        keywords?.some((text) =>
          text.toLowerCase().includes(search.trim().toLowerCase()),
        ) === true
          ? 1
          : 0
      }
    >
      <CommandInput placeholder="Find an environment" />
      <CommandList className="max-h-[min(50vh,24rem)]">
        <CommandNoMatch things="environments" empty={null} />
        <CommandGroup>
          {item({ kind: "personal" }, "Personal", NO_DETAIL)}
        </CommandGroup>
        {teams.length === 0 ? null : (
          <CommandGroup heading="Teams">
            {teams.map((team) =>
              item(
                { kind: "team", environmentId: team.environmentId },
                team.label,
                mayChangeConfiguration(configurationRoleOf(team))
                  ? NO_DETAIL
                  : { ...NO_DETAIL, subtitle: "View only" },
              ),
            )}
          </CommandGroup>
        )}
        {reachable.length === 0 ? null : (
          <CommandGroup heading="Local">
            {reachable.map((row) => localItem(row, row.subtitle))}
          </CommandGroup>
        )}
        {away.length === 0 ? null : (
          <CommandGroup heading={`Can't reach (${away.length})`}>
            {away.map((row) => localItem(row, null))}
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
