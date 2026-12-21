import { useContext, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Laptop,
  Layers,
  Monitor,
  Search,
} from "lucide-react";
import type { HostOverrideSummaryEntryRead } from "@traycer-clients/shared/environment/host-overrides";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
import { hostMatchesSearch } from "@/components/settings/environments/environments-page-model";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useHostOverridesSummaryReadQuery } from "@/hooks/environment/use-host-overrides-summary-query";
import type { ConfigurationPick } from "@/lib/settings-environment-pages";
import { isCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { cn } from "@/lib/utils";
import {
  openHostPage,
  type HostPageReturn,
  type HostPageTab,
  type HostProviderSegment,
} from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
  useConfigurationSource,
  type ConfigurationSource,
} from "./configuration-source";
import {
  EnvironmentConnectorOverridesContext,
  OS_LABEL,
  entryMatchesScopedRules,
  firstByHostId,
  hostsReachedByRow,
  EnvironmentHostsCompleteContext,
  type OsRow,
  formatDiffersLabel,
  formatHostOverrideFieldSummary,
  formatUsedByLabel,
  resolveOverrideLandingTarget,
  useEnvironmentOverrideHosts,
  type EnvironmentOverrideHost,
  type OverrideScopeMatch,
  type ResolvedOverrideLandingTarget,
} from "./environment-host-controls-model";
import "./host-overrides.css";

const HOST_SEARCH_THRESHOLD = 8;
const HOST_MENU_PREVIEW_LIMIT = 5;
const HOST_MENU_SEARCH_LIMIT = 8;

function confirmedPlacementForHost(
  source: ConfigurationSource,
  match: EnvironmentOverrideHost | undefined,
): {
  readonly configuration: ConfigurationPick;
  readonly hostName: string;
} | null {
  if (source.kind !== "pool" || match === undefined) return null;
  const configuration: ConfigurationPick =
    source.configuration === "team"
      ? { kind: "team", environmentId: source.environmentId }
      : { kind: "personal" };
  return {
    configuration,
    hostName: match.name,
  };
}

function HostKindIcon(props: {
  readonly kind: "computer" | "sandbox";
  readonly isThisComputer: boolean;
}): ReactNode {
  if (props.kind === "sandbox") {
    return (
      <Box className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    );
  }
  if (props.isThisComputer) {
    return (
      <Laptop className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
    );
  }
  return (
    <Monitor className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
  );
}

/** Inline `Differs on … ›` link on a row that one or more hosts override. */
export function DiffersOnLink(props: {
  readonly hosts:
    | readonly EnvironmentOverrideHost[]
    | ReadonlyMap<string, EnvironmentOverrideHost>;
  readonly diffingHostIds: readonly string[];
  readonly filteredProviderTargets?: ReadonlyMap<
    string,
    ResolvedOverrideLandingTarget
  >;
  readonly tab: HostPageTab;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
  readonly focusKey: string | null;
  readonly returnTo: HostPageReturn;
  /** Shown as the heading of the narrowed Hosts list, e.g. "Codex · CLI path". */
  readonly hostFilterLabel: string;
  readonly className: string | undefined;
}): ReactNode {
  const source = useConfigurationSource();
  const members =
    "get" in props.hosts ? props.hosts : firstByHostId(props.hosts);
  const activeDiffingIds =
    source.kind === "pool"
      ? props.diffingHostIds.filter((id) => members.has(id))
      : props.diffingHostIds;
  if (activeDiffingIds.length === 0) return null;
  const firstHostId = activeDiffingIds[0];
  const label = formatDiffersLabel(members, activeDiffingIds);
  return (
    <button
      type="button"
      data-testid="differs-on-link"
      data-host-override-diff-link=""
      data-host-override-focus-ring=""
      onClick={() => {
        const confirmedPlacement = confirmedPlacementForHost(
          source,
          members.get(firstHostId),
        );
        if (source.kind === "pool" && confirmedPlacement === null) return;
        if (confirmedPlacement !== null) {
          useSettingsEnvironmentPickStore.getState().endFollows();
        }
        openHostPage({
          hostId: firstHostId,
          tab: props.tab,
          providerId:
            props.filteredProviderTargets?.get(firstHostId)?.providerId ??
            props.providerId,
          segment: props.segment,
          focusKey: props.focusKey,
          returnTo: props.returnTo,
          hostFilter: activeDiffingIds,
          ...(props.filteredProviderTargets === undefined
            ? {}
            : { filteredProviderTargets: props.filteredProviderTargets }),
          hostFilterLabel: props.hostFilterLabel,
          ...(confirmedPlacement === null ? {} : { confirmedPlacement }),
        });
      }}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-sm text-ui-xs",
        props.className,
      )}
    >
      <span>{label}</span>
      <ChevronRight className="size-3 shrink-0" aria-hidden />
    </button>
  );
}

/** How many of the environment's hosts use a shared value, on a row hosts can override. */
export function UsedByHostsLabel(props: {
  readonly hosts: readonly EnvironmentOverrideHost[];
  /** Null until the override read answers: the count is not known yet. */
  readonly diffingHostIds: readonly string[] | null;
  /** The row's OS when the setting is set per OS; null when it is not. */
  readonly row: OsRow | null;
  readonly className: string | undefined;
}): ReactNode {
  const source = useConfigurationSource();
  const complete = useContext(EnvironmentHostsCompleteContext);
  if (source.kind !== "pool" || !complete || props.diffingHostIds === null)
    return null;
  const reached = hostsReachedByRow(props.hosts, props.row);
  if (reached.length === 0) return null;
  const reachedIds = new Set(reached.map((host) => host.hostId));
  const differing = new Set(
    props.diffingHostIds.filter((id) => reachedIds.has(id)),
  );
  return (
    <span
      data-testid="used-by-hosts-label"
      className={cn(
        "inline-flex items-center gap-1 text-ui-xs text-muted-foreground",
        props.className,
      )}
    >
      <Layers className="size-3 shrink-0" aria-hidden />
      {formatUsedByLabel(reachedIds.size, differing.size)}
    </span>
  );
}

export interface SetForOneHostProps {
  readonly tab: HostPageTab;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
  readonly focusKey: string | null;
  readonly returnTo: HostPageReturn;
  readonly scope: OverrideScopeMatch;
  /** Heading for "See all N" when more than 5 hosts differ. */
  readonly hostFilterLabel: string;
}

function HostPickerMenuItem(props: {
  readonly host: EnvironmentOverrideHost;
  readonly osFilter: HostOs | null;
  readonly fieldSummary: string;
  readonly selected: boolean;
  readonly onPick: (hostId: string) => void;
}): ReactNode {
  const { host, osFilter, fieldSummary } = props;
  const hasSummary = fieldSummary.length > 0;
  const osSuffix =
    osFilter !== null && host.os !== null ? OS_LABEL[host.os] : null;
  const trailing = hasSummary
    ? ""
    : [osSuffix, host.statusLabel]
        .filter((part): part is string => part !== null && part.length > 0)
        .join(" · ");
  return (
    <DropdownMenuItem
      onSelect={() => props.onPick(host.hostId)}
      aria-current={props.selected ? "true" : undefined}
      className="flex items-center justify-between gap-2"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <HostKindIcon kind={host.kind} isThisComputer={host.isThisComputer} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="min-w-0 truncate">{host.name}</span>
            {host.duplicateName ? (
              <span className="shrink-0 font-mono text-ui-xs font-normal text-muted-foreground">
                {host.shortId}
              </span>
            ) : null}
          </span>
          {hasSummary ? (
            <span className="truncate text-ui-xs text-muted-foreground">
              {fieldSummary}
            </span>
          ) : null}
        </span>
      </span>
      {trailing.length > 0 ? (
        <span className="shrink-0 text-ui-xs text-muted-foreground">
          {trailing}
        </span>
      ) : null}
      {props.selected ? (
        <Check className="size-3.5 shrink-0" aria-hidden />
      ) : null}
    </DropdownMenuItem>
  );
}

function otherHostsHeading(
  hasDiffering: boolean,
  osFilter: HostOs | null,
): string | null {
  if (hasDiffering) {
    return osFilter === null
      ? "Other hosts"
      : `Other ${OS_LABEL[osFilter]} hosts`;
  }
  if (osFilter !== null) {
    return `${OS_LABEL[osFilter]} hosts`;
  }
  return null;
}

function HostPickerSearchedRows(props: {
  readonly filteredHosts: readonly EnvironmentOverrideHost[];
  readonly osFilter: HostOs | null;
  readonly selectedHostId: string | null;
  readonly fieldSummariesByHostId: ReadonlyMap<string, string>;
  readonly onPick: (hostId: string) => void;
}): ReactNode {
  const { filteredHosts, osFilter, fieldSummariesByHostId, onPick } = props;
  const { selectedHostId } = props;
  if (filteredHosts.length === 0) {
    return (
      <p className="px-2.5 py-2 text-ui-xs text-muted-foreground">
        No host matches
      </p>
    );
  }
  return (
    <>
      {filteredHosts.slice(0, HOST_MENU_SEARCH_LIMIT).map((host) => (
        <HostPickerMenuItem
          key={host.hostId}
          host={host}
          osFilter={osFilter}
          fieldSummary={fieldSummariesByHostId.get(host.hostId) ?? ""}
          selected={host.hostId === selectedHostId}
          onPick={onPick}
        />
      ))}
      {filteredHosts.length > HOST_MENU_SEARCH_LIMIT ? (
        <p className="px-2.5 py-1.5 text-ui-xs text-muted-foreground">
          {filteredHosts.length - HOST_MENU_SEARCH_LIMIT} more · keep typing
        </p>
      ) : null}
    </>
  );
}

function HostPickerGroupedRows(props: {
  readonly differingHosts: readonly EnvironmentOverrideHost[];
  readonly otherHosts: readonly EnvironmentOverrideHost[];
  readonly searchable: boolean;
  readonly osFilter: HostOs | null;
  readonly selectedHostId: string | null;
  readonly fieldSummariesByHostId: ReadonlyMap<string, string>;
  readonly onOpenForHost: (
    hostId: string,
    hostFilter: readonly string[] | null,
  ) => void;
}): ReactNode {
  const {
    differingHosts,
    otherHosts,
    searchable,
    osFilter,
    selectedHostId,
    fieldSummariesByHostId,
    onOpenForHost,
  } = props;
  const visibleOthers = searchable
    ? otherHosts.slice(0, HOST_MENU_PREVIEW_LIMIT)
    : otherHosts;
  const otherLabel = otherHostsHeading(differingHosts.length > 0, osFilter);

  return (
    <>
      {differingHosts.length > 0 ? (
        <>
          <DropdownMenuLabel>
            Differs on {differingHosts.length}
          </DropdownMenuLabel>
          {differingHosts.slice(0, HOST_MENU_PREVIEW_LIMIT).map((host) => (
            <HostPickerMenuItem
              key={host.hostId}
              host={host}
              osFilter={osFilter}
              fieldSummary={fieldSummariesByHostId.get(host.hostId) ?? ""}
              selected={host.hostId === selectedHostId}
              onPick={(id) => onOpenForHost(id, null)}
            />
          ))}
          {differingHosts.length > HOST_MENU_PREVIEW_LIMIT ? (
            <DropdownMenuItem
              onSelect={() => {
                onOpenForHost(
                  differingHosts[0].hostId,
                  differingHosts.map((host) => host.hostId),
                );
              }}
            >
              <span data-host-override-diff-link="" className="text-ui-xs">
                See all {differingHosts.length}
              </span>
            </DropdownMenuItem>
          ) : null}
          {otherHosts.length > 0 ? <DropdownMenuSeparator /> : null}
        </>
      ) : null}
      {otherHosts.length > 0 ? (
        <>
          {otherLabel !== null ? (
            <DropdownMenuLabel>{otherLabel}</DropdownMenuLabel>
          ) : null}
          {visibleOthers.map((host) => (
            <HostPickerMenuItem
              key={host.hostId}
              host={host}
              osFilter={osFilter}
              fieldSummary=""
              selected={host.hostId === selectedHostId}
              onPick={(id) => onOpenForHost(id, null)}
            />
          ))}
          {searchable && otherHosts.length > HOST_MENU_PREVIEW_LIMIT ? (
            <p className="px-2.5 py-1.5 text-ui-xs text-muted-foreground">
              {otherHosts.length - HOST_MENU_PREVIEW_LIMIT} more · keep typing
            </p>
          ) : null}
        </>
      ) : null}
    </>
  );
}

export function HostOverrideDropdown(props: {
  readonly label: string;
  readonly active?: boolean;
  readonly testId: string;
  readonly candidateHosts: readonly EnvironmentOverrideHost[];
  /** The host a host view edits, marked in the menu. */
  readonly selectedHostId: string | null;
  readonly diffIds: ReadonlySet<string>;
  readonly fieldSummariesByHostId: ReadonlyMap<string, string>;
  readonly osFilter: HostOs | null;
  readonly onOpenForHost: (
    hostId: string,
    hostFilter: readonly string[] | null,
  ) => void;
}): ReactNode {
  const {
    label,
    candidateHosts,
    diffIds,
    fieldSummariesByHostId,
    osFilter,
    onOpenForHost,
  } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const pendingNavigation = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);

  const searchable = candidateHosts.length > HOST_SEARCH_THRESHOLD;
  const normalizedQuery = searchable ? query.trim().toLowerCase() : "";
  const filteredHosts =
    normalizedQuery.length === 0
      ? candidateHosts
      : candidateHosts.filter((host) =>
          hostMatchesSearch(host, normalizedQuery),
        );

  const differingHosts = candidateHosts.filter((host) =>
    diffIds.has(host.hostId),
  );
  const otherHosts = candidateHosts.filter((host) => !diffIds.has(host.hostId));

  const choose = (hostId: string, hostFilter: readonly string[] | null) => {
    pendingNavigation.current = true;
    setOpen(false);
    setQuery("");
    onOpenForHost(hostId, hostFilter);
  };

  return (
    <span
      className="inline-flex min-w-0 items-center"
      data-host-override-set-host=""
    >
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setQuery("");
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={props.active === true ? "default" : "outline"}
            aria-pressed={props.active}
            disabled={candidateHosts.length === 0}
            className="min-w-0 max-w-full"
            size="sm"
            data-testid={props.testId}
          >
            <Monitor className="size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">{label}</span>
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-[min(var(--radix-dropdown-menu-content-available-width),20rem)] min-w-0"
          onFocusCapture={(event) => {
            if (
              event.target !== event.currentTarget ||
              searchInput.current === null ||
              isCoarsePointer()
            ) {
              return;
            }
            // Give search the first keystroke before the menu selects a row.
            event.stopPropagation();
            searchInput.current.focus();
          }}
          onKeyDownCapture={(event) => {
            if (event.key !== "ArrowUp" || searchInput.current === null) return;
            const first =
              event.currentTarget.querySelector('[role="menuitem"]');
            if (event.target !== first) return;
            event.preventDefault();
            event.stopPropagation();
            searchInput.current.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (pendingNavigation.current) {
              pendingNavigation.current = false;
              event.preventDefault();
            }
          }}
        >
          {searchable ? (
            <div className="p-1.5">
              <div
                data-host-override-focus-within=""
                className="relative flex items-center rounded-md"
              >
                <Search
                  className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  type="text"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  ref={searchInput}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" || event.key === "Tab") return;
                    event.stopPropagation();
                    if (event.nativeEvent.isComposing) return;
                    if (event.key !== "ArrowDown" && event.key !== "Enter")
                      return;
                    event.preventDefault();
                    const first = event.currentTarget
                      .closest('[role="menu"]')
                      ?.querySelector<HTMLElement>('[role="menuitem"]');
                    if (event.key === "Enter") first?.click();
                    else first?.focus();
                  }}
                  placeholder="Find a host"
                  aria-label="Find a host"
                  autoComplete="off"
                  spellCheck={false}
                  size="xs"
                  className="h-8 pl-8"
                />
              </div>
            </div>
          ) : null}
          {normalizedQuery.length > 0 ? (
            <HostPickerSearchedRows
              filteredHosts={filteredHosts}
              osFilter={osFilter}
              selectedHostId={props.selectedHostId}
              fieldSummariesByHostId={fieldSummariesByHostId}
              onPick={(id) => choose(id, null)}
            />
          ) : (
            <HostPickerGroupedRows
              differingHosts={differingHosts}
              otherHosts={otherHosts}
              searchable={searchable}
              osFilter={osFilter}
              selectedHostId={props.selectedHostId}
              fieldSummariesByHostId={fieldSummariesByHostId}
              onOpenForHost={choose}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

/**
 * `Set for one host` / `Set for <host>` / `View one host` control placed on
 * cloud/team environment pages. Never shown on Local or 0-host environments.
 * Uses `onCloseAutoFocus` prevention when transferring focus after picking.
 */
export function SetForOneHostButton(props: SetForOneHostProps): ReactNode {
  const source = useConfigurationSource();
  const environmentId = useConfigurationEnvironmentId();
  const canEdit = useCanEditConfiguration();
  const hosts = useEnvironmentOverrideHosts();
  const toolBackedConnectors = useContext(EnvironmentConnectorOverridesContext);
  const summary = useHostOverridesSummaryReadQuery({
    environmentId,
    enabled: source.kind === "pool" && environmentId !== null,
  });

  const { matchedEntriesByHostId, fieldSummariesByHostId, diffIds } =
    useMemo(() => {
      const scopes = [props.scope];
      const entriesMap = new Map<
        string,
        readonly HostOverrideSummaryEntryRead[]
      >();
      const summaryMap = new Map<string, string>();
      for (const host of summary.data ?? []) {
        const matched = host.entries.filter((entry) =>
          entryMatchesScopedRules({
            entry,
            scopes,
            toolBackedConnectors,
          }),
        );
        if (matched.length === 0) continue;
        entriesMap.set(host.hostId, matched);
        const text = formatHostOverrideFieldSummary({
          entries: matched,
          groupByProvider:
            props.providerId === null && props.tab === "providers",
          toolBackedConnectors,
        });
        if (text.length > 0) summaryMap.set(host.hostId, text);
      }
      return {
        matchedEntriesByHostId: entriesMap,
        fieldSummariesByHostId: summaryMap,
        diffIds: new Set(entriesMap.keys()),
      };
    }, [
      props.providerId,
      props.scope,
      props.tab,
      summary.data,
      toolBackedConnectors,
    ]);

  if (source.kind !== "pool" || hosts.length === 0) return null;

  const verb = canEdit ? "Set for" : "View";

  const openForHost = (
    hostId: string,
    hostFilter: readonly string[] | null,
  ): void => {
    const matched = matchedEntriesByHostId.get(hostId) ?? [];
    const landing = resolveOverrideLandingTarget(matched);
    const resolvedProviderId =
      props.providerId ??
      (props.tab === "providers" ? landing.providerId : null);
    const crossProvider =
      props.segment === "connectors" || props.segment === "skills";
    const resolvedFocusKey =
      props.focusKey ?? (crossProvider ? landing.focusKey : null);
    const confirmedPlacement = confirmedPlacementForHost(
      source,
      hosts.find((host) => host.hostId === hostId),
    );
    if (confirmedPlacement === null) return;
    useSettingsEnvironmentPickStore.getState().endFollows();
    openHostPage({
      hostId,
      tab: props.tab,
      providerId: resolvedProviderId,
      segment: props.segment,
      focusKey: resolvedFocusKey,
      returnTo: props.returnTo,
      hostFilter,
      ...(hostFilter !== null && crossProvider
        ? {
            filteredProviderTargets: new Map(
              hostFilter.map((id) => [
                id,
                resolveOverrideLandingTarget(
                  matchedEntriesByHostId.get(id) ?? [],
                ),
              ]),
            ),
          }
        : {}),
      hostFilterLabel: hostFilter === null ? null : props.hostFilterLabel,
      confirmedPlacement,
    });
  };

  if (hosts.length === 1) {
    const sole = hosts[0];
    return (
      <span className="inline-flex items-center" data-host-override-set-host="">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="set-for-one-host-button"
          onClick={() => openForHost(sole.hostId, null)}
        >
          <HostKindIcon kind={sole.kind} isThisComputer={sole.isThisComputer} />
          <span>
            {verb} {sole.name}
          </span>
        </Button>
      </span>
    );
  }

  return (
    <HostOverrideDropdown
      label={`${verb} one host`}
      testId="set-for-one-host-button"
      candidateHosts={hosts}
      selectedHostId={null}
      diffIds={diffIds}
      fieldSummariesByHostId={fieldSummariesByHostId}
      osFilter={null}
      onOpenForHost={openForHost}
    />
  );
}
