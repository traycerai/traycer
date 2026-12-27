import type { ProviderMcpServer } from "@traycer/protocol/host/provider-native-schemas";
import { ToolsUnavailableState } from "../panels/mcp-tools-unavailable";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { useProvidersMcpDiscover } from "@/hooks/providers/use-providers-mcp-discover-mutation";
import { useRef, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { X } from "lucide-react";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { EnvironmentMcpServer } from "@/hooks/environment/team/use-mcp-servers";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import type { McpListData } from "@/hooks/providers/native-response-map";
import { useProvidersMcpList } from "@/hooks/providers/use-providers-mcp-list-query";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import { ConnectorLine } from "./connector-list-row";
import { providersUsing, type McpToolToggles } from "./mcp-servers-model";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";
import { useConnectorToolSaves } from "./use-connector-tool-saves";
import { focusConnectorMenu } from "./use-connector-focus";

type ToolListQuery = UseQueryResult<McpListData, HostRpcError>;

/** Where a connector's menu puts focus once it opened this panel. */
function ToolsPanelFrame(props: {
  /** "4 of 4", or null where there is nothing to count. */
  readonly count: string | null;
  readonly saving: boolean;
  readonly actions: ReactNode;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      tabIndex={-1}
      data-connector-panel=""
      role="group"
      aria-label={COPY.tools}
      className="flex min-w-0 flex-col gap-2.5 outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <h3 className="flex items-center gap-1 text-ui-sm font-semibold">
          {COPY.tools}
          {props.count === null ? null : (
            <span className="font-normal text-muted-foreground">
              {" "}
              {props.count}
            </span>
          )}
          {props.saving ? <MutedAgentSpinner /> : null}
        </h3>
        <div className="ml-auto flex items-center gap-1.5">
          {props.actions}
          <Button
            type="button"
            variant="muted"
            size="icon"
            aria-label="Close"
            onClick={(event) => {
              focusConnectorMenu(event.currentTarget);
              props.onClose();
            }}
          >
            <X />
          </Button>
        </div>
      </div>
      {props.children}
    </div>
  );
}

const ENABLE_TOOLS = "Enable this server to discover tools.";
const SIGN_IN = "Sign in to discover tools for this server.";

// A server can echo a private header in its diagnostic. Only a numeric HTTP
// status and fixed labels may cross from that text into the connector panel.
function connectionReason(server: ProviderMcpServer): string {
  const detail = server.statusDetail ?? "";
  if (server.status === "needs_auth") return SIGN_IN;
  if (server.status === "config_only") return "Not checked yet";
  if (server.status === "unknown")
    return /needs approval/i.test(detail)
      ? "Needs approval"
      : COPY.notConnected;
  const http =
    /\b(?:HTTP(?: status)?|The server returned)\s+([45]\d{2})\b/i.exec(detail);
  if (http) return `HTTP ${Number(http[1])}`;
  if (/\b(?:unauthorized|forbidden|authentication failed)\b/i.test(detail))
    return SIGN_IN;
  if (/\b(?:ETIMEDOUT|timed out|timeout)\b/i.test(detail)) return "Timed out";
  if (/\b(?:stopped|not running)\b/i.test(detail)) return "Stopped";
  if (
    (server.statusSource === "probe" && server.status === "disconnected") ||
    /\b(?:ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|unreachable|fetch failed)\b/i.test(
      detail,
    )
  )
    return "Couldn’t reach this address";
  return COPY.notConnected;
}

function NoTools(): ReactNode {
  return <ConnectorLine tone="plain">No tools listed yet</ConnectorLine>;
}

interface ConnectorToolsPanelProps {
  readonly name: string;
  readonly server: EnvironmentMcpServer;
  readonly providers: readonly ProviderId[];
  readonly canEdit: boolean;
  readonly pageCurrent: () => boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onClose: () => void;
}

/** A connector's tools, as this computer's agents list them. */
export function ConnectorToolsPanel(
  props: ConnectorToolsPanelProps,
): ReactNode {
  const { server, providers } = props;
  const using = providersUsing(server, providers);
  const disabled =
    server.item === null || (providers.length > 0 && using.length === 0);
  const unlisted = (
    <ToolsPanelFrame
      saving={false}
      count={null}
      actions={null}
      onClose={props.onClose}
    >
      <ConnectorLine tone="plain">
        {disabled ? ENABLE_TOOLS : COPY.notConnected}
      </ConnectorLine>
    </ToolsPanelFrame>
  );
  if (disabled) return unlisted;
  return (
    <TeamViewingHostBinding unavailable={unlisted}>
      <McpToolReads providers={using} lists={[]}>
        {(lists) => <ListedTools {...props} using={using} lists={lists} />}
      </McpToolReads>
    </TeamViewingHostBinding>
  );
}

/** Each provider retains its own cached read and discovery polling. */
function McpToolReads(props: {
  readonly providers: readonly ProviderId[];
  readonly lists: readonly ToolListQuery[];
  readonly children: (lists: readonly ToolListQuery[]) => ReactNode;
}): ReactNode {
  const providerId = props.providers.at(0);
  const list = useProvidersMcpList({
    providerId: providerId ?? "claude-code",
    scope: "global",
    workspaceRoot: null,
    enabled: providerId !== undefined && providerId !== "antigravity",
  });
  if (providerId === undefined) return props.children(props.lists);
  return (
    <McpToolReads
      providers={props.providers.slice(1)}
      lists={[...props.lists, list]}
    >
      {props.children}
    </McpToolReads>
  );
}

/**
 * A person's retry of a tools read. When the read never reached the computer
 * it went to, that computer's session redials first; a read the computer
 * answered is only asked again.
 */
function retryToolRead(list: ToolListQuery, hostId: string | null): void {
  if (
    hostId !== null &&
    list.error !== null &&
    isHostTransportFailure(list.error)
  ) {
    redialHostForRetry(hostId);
  }
  void list.refetch();
}

function ListedTools(
  props: ConnectorToolsPanelProps & {
    readonly using: readonly ProviderId[];
    readonly lists: readonly ToolListQuery[];
  },
): ReactNode {
  const { lists, using } = props;
  const hostId = useAddressableHostId();
  const { shown, change, canEdit, saving } = useConnectorToolSaves(props);
  const groups = groupServerTools(shown, using, lists);
  const unread = lists.filter((list) => list.isError);
  // `isLoading`, not `isPending`: a read disabled on purpose (Antigravity's)
  // with nothing cached stays pending for good.
  const reading = lists.some(
    (list) => list.isLoading || (list.isError && list.isFetching),
  );
  const enabled = groups.filter(toolEnabled).length;
  const editable = canEdit && groups.length > 0;
  return (
    <ToolsPanelFrame
      saving={saving}
      count={groups.length === 0 ? null : `${enabled} of ${groups.length}`}
      onClose={props.onClose}
      actions={
        editable ? (
          <EveryTool
            groups={groups}
            enabled={enabled}
            onChange={(next) =>
              change((stored) => setTools(stored, groups, next), next)
            }
          />
        ) : null
      }
    >
      <ToolReads
        reading={reading}
        unread={unread}
        empty={
          groups.length === 0 ? (
            <EmptyTools
              lists={lists}
              providers={using}
              name={shown.item?.key}
            />
          ) : null
        }
        onRetry={() => {
          for (const list of unread) retryToolRead(list, hostId);
        }}
      />
      {groups.length === 0 ? null : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,190px),1fr))] gap-2">
          {groups.map((group) => (
            <div
              key={group.name}
              className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-1.5"
            >
              <McpToolName name={group.label} />
              <Switch
                aria-label={`${props.name} ${group.label}`}
                checked={toolEnabled(group)}
                disabled={!canEdit}
                onCheckedChange={(next) =>
                  change((stored) => setTools(stored, [group], next), null)
                }
              />
            </div>
          ))}
        </div>
      )}
    </ToolsPanelFrame>
  );
}

function EmptyTools(props: {
  readonly lists: readonly ToolListQuery[];
  readonly providers: readonly ProviderId[];
  readonly name: string | undefined;
}): ReactNode {
  const catalog = useProvidersList({ enabled: true, subscribed: true });
  const discover = useProvidersMcpDiscover();
  const rows = props.lists.flatMap((list, index) => {
    const server = list.data?.servers.find((row) => row.name === props.name);
    const providerId = props.providers.at(index);
    return server && providerId ? [{ server, providerId }] : [];
  });
  const enabled = rows.filter(({ server }) => server.enabled);
  if (rows.length === 0) {
    // Disabled reads have no answer. Only hosts without native MCP support
    // can omit the list altogether and still use the legacy empty state.
    const answers = props.lists.flatMap((list) =>
      list.data ? [list.data] : [],
    );
    if (answers.length > 0 && answers.every((list) => list.missingNativeList))
      return <NoTools />;
    return <ConnectorLine tone="plain">{COPY.notConnected}</ConnectorLine>;
  }
  if (enabled.length === 0)
    return <ConnectorLine tone="plain">{ENABLE_TOOLS}</ConnectorLine>;

  // One provider may still find tools when another has already failed.
  const checking = enabled.find(
    ({ server, providerId }) =>
      server.discoveryPending ||
      server.status === "connecting" ||
      (discover.isPending &&
        discover.variables.serverName === server.name &&
        discover.variables.providerId === providerId),
  );
  const read =
    checking ??
    enabled.find(
      ({ server }) =>
        server.status === "error" || server.status === "disconnected",
    ) ??
    enabled.find(
      ({ server }) =>
        server.status !== "connected" ||
        server.stdioDegraded ||
        server.configOnly,
    );
  if (!read) return <NoTools />;
  const { providerId, server } = read;
  const canDiscover = catalog.data?.providers
    .find((row) => row.providerId === providerId)
    ?.nativeCapabilities.mcp?.actionScopes.discover.includes("global");
  return (
    <ToolsUnavailableState
      message={checking ? "Connecting…" : connectionReason(server)}
      status={server.status}
      pending={checking !== undefined}
      onLogin={null}
      onRefresh={
        canDiscover
          ? () =>
              discover.mutate({
                providerId,
                scope: "global",
                workspaceRoot: null,
                serverName: server.name,
                forceRefresh: true,
              })
          : null
      }
    />
  );
}

/** How the reads of the tools stand, where that needs saying. */
function ToolReads(props: {
  readonly reading: boolean;
  readonly unread: readonly ToolListQuery[];
  readonly empty: ReactNode;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.reading) return <MutedAgentSpinner />;
  if (props.unread.length === 0) return props.empty;
  return (
    <>
      <ConnectorLine tone="failed">Couldn't read the tools</ConnectorLine>
      <div>
        <Button type="button" variant="outline" onClick={props.onRetry}>
          {COPY.tryAgain}
        </Button>
      </div>
    </>
  );
}

function EveryTool(props: {
  readonly groups: readonly McpToolGroup[];
  readonly enabled: number;
  readonly onChange: (next: boolean) => void;
}): ReactNode {
  const { groups, enabled, onChange } = props;
  // A mixed group counts as off but can still be turned off everywhere.
  const canDisableAll = groups.some((group) =>
    group.listed.some((entry) => entry.enabled),
  );
  const enable = enabled < groups.length;
  const first = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={first}
        type="button"
        variant="ghost"
        onClick={() => onChange(enable)}
      >
        {enable ? "Enable all" : "Disable all"}
      </Button>
      {enable && canDisableAll ? (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            first.current?.focus({ preventScroll: true });
            onChange(false);
          }}
        >
          Disable all
        </Button>
      ) : null}
    </>
  );
}

function McpToolName(props: { readonly name: string }): ReactNode {
  const { ref, isTruncated } = useIsTextTruncated<HTMLSpanElement>(props.name);
  return (
    <div className="min-w-0 flex-1">
      <TooltipWrapper
        label={isTruncated ? props.name : null}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <span ref={ref} className="block truncate text-ui-sm">
          {props.name}
        </span>
      </TooltipWrapper>
    </div>
  );
}

interface McpToolListing {
  readonly providerId: ProviderId;
  readonly enabled: boolean;
}

function toolLabel(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    // Split URLInfo before Info but keep the plural in URLs.
    .replace(/([A-Z])([A-Z](?!s(?:$|[_\s-]))[a-z])/g, "$1 $2")
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) =>
      /^[A-Z][A-Z0-9]+s?$/.test(word) ? word : word.toLowerCase(),
    );
  const label = words.join(" ");
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : name;
}

interface McpToolGroup {
  readonly label: string;
  readonly name: string;
  readonly listed: readonly McpToolListing[];
}

function toolEnabled(group: McpToolGroup): boolean {
  return group.listed.every((entry) => entry.enabled);
}

function groupServerTools(
  server: EnvironmentMcpServer,
  providers: readonly ProviderId[],
  lists: readonly ToolListQuery[],
): readonly McpToolGroup[] {
  const item = server.item;
  if (item === null) return [];
  const tools = new Map<string, McpToolListing[]>();
  lists.forEach((list, index) => {
    const providerId = providers.at(index);
    if (providerId === undefined) return;
    const harness = providerIdToGuiHarnessId(providerId);
    list.data?.servers
      .find((row) => row.name === item.key)
      ?.tools.forEach((tool) => {
        const listed = tools.get(tool.name) ?? [];
        listed.push({
          providerId,
          enabled: item.toolToggles[harness]?.[tool.name] ?? tool.enabled,
        });
        tools.set(tool.name, listed);
      });
  });
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  const groups = [...tools].map(([name, listed]) => {
    const label = toolLabel(name);
    if (seen.has(label)) ambiguous.add(label);
    seen.add(label);
    return { name, label, listed };
  });
  return groups.map((group) =>
    ambiguous.has(group.label) ? { ...group, label: group.name } : group,
  );
}

/** Only the providers listing a changed group at the press receive its value. */
function setTools(
  stored: McpToolToggles,
  groups: readonly McpToolGroup[],
  next: boolean,
): McpToolToggles {
  const toggles = { ...stored };
  for (const group of groups) {
    if (group.listed.every((entry) => entry.enabled === next)) continue;
    for (const entry of group.listed) {
      const harness = providerIdToGuiHarnessId(entry.providerId);
      if (toggles[harness] === stored[harness])
        toggles[harness] = { ...stored[harness] };
      toggles[harness][group.name] = next;
    }
  }
  return toggles;
}
