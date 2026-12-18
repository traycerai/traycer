import { useRef, useState, type ReactNode } from "react";
import {
  Box,
  ChevronDown,
  ChevronRight,
  Laptop,
  Monitor,
  Search,
} from "lucide-react";
import type { EnvironmentOs } from "@traycer/protocol/host/environment-schemas";
import type { HostOs } from "@traycer/protocol/host/environment/host-os";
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
import { cn } from "@/lib/utils";
import {
  openHostPage,
  type HostPageReturn,
  type HostPageTab,
  type HostProviderSegment,
} from "@/stores/settings/hosts-page-store";
import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
  useConfigurationSource,
} from "./configuration-source";
import {
  OS_LABEL,
  diffingHostIdsFor,
  formatDiffersLabel,
  useEnvironmentOverrideHosts,
  type EnvironmentOverrideHost,
  type OverrideScopeMatch,
} from "./environment-host-controls-model";
import "./host-overrides.css";

const HOST_SEARCH_THRESHOLD = 8;
const HOST_MENU_PREVIEW_LIMIT = 5;
const HOST_MENU_SEARCH_LIMIT = 8;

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
  readonly hosts: readonly EnvironmentOverrideHost[];
  readonly diffingHostIds: readonly string[];
  readonly tab: HostPageTab;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
  readonly focusKey: string | null;
  readonly returnTo: HostPageReturn;
  /** Shown as the heading of the narrowed Hosts list, e.g. "Codex · CLI path". */
  readonly hostFilterLabel: string;
  readonly className: string | undefined;
}): ReactNode {
  if (props.diffingHostIds.length === 0) return null;
  const firstHostId = props.diffingHostIds[0];
  const label = formatDiffersLabel(props.hosts, props.diffingHostIds);
  return (
    <button
      type="button"
      data-testid="differs-on-link"
      data-host-override-diff-link=""
      data-host-override-focus-ring=""
      onClick={() =>
        openHostPage({
          hostId: firstHostId,
          tab: props.tab,
          providerId: props.providerId,
          segment: props.segment,
          focusKey: props.focusKey,
          returnTo: props.returnTo,
          hostFilter: props.diffingHostIds,
          hostFilterLabel: props.hostFilterLabel,
        })
      }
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

export interface SetForOneHostProps {
  readonly tab: HostPageTab;
  readonly providerId: string | null;
  readonly segment: HostProviderSegment | null;
  readonly focusKey: string | null;
  readonly returnTo: HostPageReturn;
  readonly scope: OverrideScopeMatch;
  /** Heading for "See all N" when more than 5 hosts differ. */
  readonly hostFilterLabel: string;
  /** When on a Providers page and the selected provider is off. */
  readonly providerOff: boolean;
  readonly providerDisplayName: string | null;
  /**
   * When on an OS-scoped tab (`ConfigurationOsPicker`), annotate and prioritize
   * hosts matching this OS (`"any"` shows all without OS grouping).
   */
  readonly selectedOs: EnvironmentOs;
}

function SetForOneHostOffState(props: {
  readonly providerDisplayName: string;
  readonly verb: string;
  readonly soleHost: EnvironmentOverrideHost | null;
}): ReactNode {
  const { soleHost, verb } = props;
  return (
    <span
      className="inline-flex items-center gap-3"
      data-host-override-set-host=""
      data-testid="set-for-one-host-off"
    >
      <span className="text-ui-xs text-muted-foreground">
        {props.providerDisplayName} is off
      </span>
      <Button type="button" variant="outline" size="sm" disabled>
        {soleHost !== null ? (
          <>
            <HostKindIcon
              kind={soleHost.kind}
              isThisComputer={soleHost.isThisComputer}
            />
            <span>
              {verb} {soleHost.name}
            </span>
          </>
        ) : (
          <>
            <Monitor className="size-3.5 shrink-0" aria-hidden />
            <span>{verb} one host</span>
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          </>
        )}
      </Button>
    </span>
  );
}

function HostPickerMenuItem(props: {
  readonly host: EnvironmentOverrideHost;
  readonly osFilter: HostOs | null;
  readonly onPick: (hostId: string) => void;
}): ReactNode {
  const { host, osFilter } = props;
  const osSuffix =
    osFilter !== null && host.os !== null ? OS_LABEL[host.os] : null;
  const trailing = [osSuffix, host.statusLabel]
    .filter((part): part is string => part !== null && part.length > 0)
    .join(" · ");
  return (
    <DropdownMenuItem
      onSelect={() => props.onPick(host.hostId)}
      className="flex items-center justify-between gap-2"
    >
      <span className="flex min-w-0 items-center gap-2">
        <HostKindIcon kind={host.kind} isThisComputer={host.isThisComputer} />
        <span className="truncate">{host.displayName}</span>
      </span>
      {trailing.length > 0 ? (
        <span className="shrink-0 text-ui-xs text-muted-foreground">
          {trailing}
        </span>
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
  readonly onPick: (hostId: string) => void;
}): ReactNode {
  const { filteredHosts, osFilter, onPick } = props;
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
  readonly onOpenForHost: (
    hostId: string,
    hostFilter: readonly string[] | null,
  ) => void;
}): ReactNode {
  const { differingHosts, otherHosts, searchable, osFilter, onOpenForHost } =
    props;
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

function SetForOneHostDropdown(props: {
  readonly verb: string;
  readonly candidateHosts: readonly EnvironmentOverrideHost[];
  readonly diffIds: ReadonlySet<string>;
  readonly osFilter: HostOs | null;
  readonly onOpenForHost: (
    hostId: string,
    hostFilter: readonly string[] | null,
  ) => void;
}): ReactNode {
  const { verb, candidateHosts, diffIds, osFilter, onOpenForHost } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const pendingNavigation = useRef(false);

  const searchable = candidateHosts.length > HOST_SEARCH_THRESHOLD;
  const normalizedQuery = query.trim().toLowerCase();
  const filteredHosts =
    normalizedQuery.length === 0
      ? candidateHosts
      : candidateHosts.filter(
          (host) =>
            host.name.toLowerCase().includes(normalizedQuery) ||
            host.shortId.toLowerCase().includes(normalizedQuery),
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
    <span className="inline-flex items-center" data-host-override-set-host="">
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
            variant="outline"
            size="sm"
            data-testid="set-for-one-host-button"
          >
            <Monitor className="size-3.5 shrink-0" aria-hidden />
            <span>{verb} one host</span>
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-80 max-w-[min(22rem,calc(100vw-2rem))]"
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
                  onKeyDown={(event) => event.stopPropagation()}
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
              onPick={(id) => choose(id, null)}
            />
          ) : (
            <HostPickerGroupedRows
              differingHosts={differingHosts}
              otherHosts={otherHosts}
              searchable={searchable}
              osFilter={osFilter}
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
  const summary = useHostOverridesSummaryReadQuery({
    environmentId,
    enabled: source.kind === "pool" && environmentId !== null,
  });

  if (source.kind !== "pool" || hosts.length === 0) return null;

  const verb = canEdit ? "Set for" : "View";

  if (props.providerOff && props.providerDisplayName !== null) {
    return (
      <SetForOneHostOffState
        providerDisplayName={props.providerDisplayName}
        verb={verb}
        soleHost={hosts.length === 1 ? hosts[0] : null}
      />
    );
  }

  const openForHost = (
    hostId: string,
    hostFilter: readonly string[] | null,
  ): void => {
    openHostPage({
      hostId,
      tab: props.tab,
      providerId: props.providerId,
      segment: props.segment,
      focusKey: props.focusKey,
      returnTo: props.returnTo,
      hostFilter,
      hostFilterLabel: hostFilter === null ? null : props.hostFilterLabel,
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

  const diffIds = new Set(diffingHostIdsFor(summary.data, props.scope));
  const osFilter = props.selectedOs === "any" ? null : props.selectedOs;
  const scopedHosts =
    osFilter === null
      ? hosts
      : hosts.filter((host) => host.os === osFilter || host.os === null);
  const candidateHosts = scopedHosts.length > 0 ? scopedHosts : hosts;

  return (
    <SetForOneHostDropdown
      verb={verb}
      candidateHosts={candidateHosts}
      diffIds={diffIds}
      osFilter={osFilter}
      onOpenForHost={openForHost}
    />
  );
}
