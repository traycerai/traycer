import { useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { X } from "lucide-react";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  useConfigurationMcpServerMutations,
  type EnvironmentMcpServer,
} from "@/hooks/environment/team/use-mcp-servers";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import type { McpListData } from "@/hooks/providers/native-response-map";
import { useProvidersMcpList } from "@/hooks/providers/use-providers-mcp-list-query";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  useCanEditConfigurationNow,
  useConfigurationSource,
} from "./configuration-source";
import {
  configurationWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { connectorDisplayName } from "./connector-list-model";
import { ConnectorLine } from "./connector-list-row";
import {
  mcpItemValue,
  providersUsing,
  type McpToolToggles,
} from "./mcp-servers-model";
import { TeamReadFailed } from "./team-read-failed";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";

type ToolListQuery = UseQueryResult<McpListData, HostRpcError>;

/** Where a connector's menu puts focus once it opened this panel. */
function ToolsPanelFrame(props: {
  /** "4 of 4", or null where there is nothing to count. */
  readonly count: string | null;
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
        <h3 className="text-ui-sm font-semibold">
          {COPY.tools}
          {props.count === null ? null : (
            <span className="font-normal text-muted-foreground">
              {" "}
              {props.count}
            </span>
          )}
        </h3>
        <div className="ml-auto flex items-center gap-1.5">
          {props.actions}
          <Button
            type="button"
            variant="muted"
            size="icon"
            aria-label="Close"
            onClick={(event) => {
              // Back to the menu that opened it, before this button is gone.
              event.currentTarget
                .closest("[data-connector]")
                ?.querySelector<HTMLElement>("[data-connector-menu]")
                ?.focus();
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

function NoTools(): ReactNode {
  return <ConnectorLine tone="plain">No tools listed yet</ConnectorLine>;
}

interface ConnectorToolsPanelProps {
  readonly name: string;
  readonly server: EnvironmentMcpServer;
  readonly providers: readonly ProviderId[];
  readonly canEdit: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onClose: () => void;
}

/** A connector's tools, as this computer's agents list them. */
export function ConnectorToolsPanel(
  props: ConnectorToolsPanelProps,
): ReactNode {
  const { server, providers } = props;
  const unlisted = (
    <ToolsPanelFrame count={null} actions={null} onClose={props.onClose}>
      <NoTools />
    </ToolsPanelFrame>
  );
  if (server.item === null) return unlisted;
  const using = providersUsing(server, providers);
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
    pollWhilePending: false,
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
  const source = useConfigurationSource();
  const hostId = useAddressableHostId();
  const { putItem } = useConfigurationMcpServerMutations();
  // The draft and its baseline are one snapshot: a refreshed server replaces both or neither.
  const [baseline, setBaseline] = useState(props.server);
  // After a save settles saved or as a revision conflict, the next server replaces
  // the draft, edited or not.
  const [adoptNext, setAdoptNext] = useState(false);
  const groups = groupServerTools(baseline, using, lists);
  const draft = useToolDraft(groups);
  const dirty = toolDraftDirty(groups, draft.value, draft.edited);
  if (props.server !== baseline && (adoptNext || !dirty)) {
    setBaseline(props.server);
    draft.reset();
    setAdoptNext(false);
  }
  const unread = lists.filter((list) => list.isError);
  // `isLoading`, not `isPending`: a read disabled on purpose (Antigravity's)
  // with nothing cached stays pending for good.
  const reading = lists.some(
    (list) => list.isLoading || (list.isError && list.isFetching),
  );
  const enabled = enabledInDraft(groups, draft.value);
  const editable = props.canEdit && groups.length > 0;
  const save = (): void => {
    const { item } = baseline;
    if (source.kind !== "pool" || item === null || !dirty) return;
    putItem.mutate(
      {
        environmentId: source.environmentId,
        kind: "mcp_server",
        key: item.key,
        os: null,
        value: mcpItemValue(
          baseline,
          togglesFromDraft(item.toolToggles, groups, draft.value, draft.edited),
          item.offFor,
        ),
        revision: item.revision,
        from: null,
      },
      {
        onSuccess: (result) => {
          if (result.outcome === "saved" || result.outcome === "conflict")
            setAdoptNext(true);
          props.onIssue(configurationWriteIssue(result));
        },
      },
    );
  };
  return (
    <ToolsPanelFrame
      count={groups.length === 0 ? null : `${enabled} of ${groups.length}`}
      onClose={props.onClose}
      actions={
        editable ? (
          <EveryTool
            groups={groups}
            draft={draft}
            enabled={enabled}
            disabled={putItem.isPending}
          />
        ) : null
      }
    >
      <ToolReads
        reading={reading}
        unread={unread}
        empty={groups.length === 0}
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
              <McpToolName name={group.name} />
              <Switch
                aria-label={`${props.name} ${group.name}`}
                checked={draft.value[group.name]}
                disabled={!props.canEdit || putItem.isPending}
                onCheckedChange={(next) => draft.setTool(group.name, next)}
              />
            </div>
          ))}
        </div>
      )}
      {editable ? (
        <div className="flex justify-end">
          <Button
            type="button"
            disabled={!dirty || putItem.isPending}
            onClick={save}
          >
            Save changes
            {putItem.isPending ? <MutedAgentSpinner /> : null}
          </Button>
        </div>
      ) : null}
    </ToolsPanelFrame>
  );
}

/** How the reads of the tools stand, where that needs saying. */
function ToolReads(props: {
  readonly reading: boolean;
  readonly unread: readonly ToolListQuery[];
  readonly empty: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.reading) return <MutedAgentSpinner />;
  if (props.unread.length === 0) return props.empty ? <NoTools /> : null;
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

/** Turns every tool on or off in the draft. */
function EveryTool(props: {
  readonly groups: readonly McpToolGroup[];
  readonly draft: ToolDraftState;
  readonly enabled: number;
  readonly disabled: boolean;
}): ReactNode {
  const { groups, draft, enabled, disabled } = props;
  const canDisableAll = groups.some(
    (group) =>
      draft.value[group.name] ||
      (!draft.edited.has(group.name) &&
        group.listed.some((entry) => entry.enabled)),
  );
  return (
    <>
      {enabled < groups.length ? (
        <Button
          type="button"
          variant="ghost"
          disabled={disabled}
          onClick={() => draft.setAll(true)}
        >
          Enable all
        </Button>
      ) : null}
      {canDisableAll ? (
        <Button
          type="button"
          variant="ghost"
          disabled={disabled}
          onClick={() => draft.setAll(false)}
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

interface McpToolGroup {
  readonly name: string;
  readonly listed: readonly McpToolListing[];
}

type ToolDraft = Readonly<Record<string, boolean>>;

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
  return [...tools].map(([name, listed]) => ({ name, listed }));
}

interface ToolDraftState {
  readonly value: ToolDraft;
  readonly edited: ReadonlySet<string>;
  readonly setTool: (name: string, next: boolean) => void;
  readonly setAll: (next: boolean) => void;
  readonly reset: () => void;
}

function useToolDraft(groups: readonly McpToolGroup[]): ToolDraftState {
  const signature = groups
    .map(
      (group) =>
        `${group.name}:${group.listed.every((entry) => entry.enabled)}`,
    )
    .join("|");
  const [held, setHeld] = useState(signature);
  const [value, setValue] = useState<ToolDraft>(() => initialToolDraft(groups));
  const [edited, setEdited] = useState<ReadonlySet<string>>(() => new Set());
  if (held !== signature) {
    setHeld(signature);
    // A group that left the list takes its edit with it: its value goes too.
    const listed = new Set(groups.map((group) => group.name));
    const kept = new Set([...edited].filter((name) => listed.has(name)));
    setEdited(kept);
    setValue(adoptToolDraft(groups, value, kept));
  }
  return {
    value,
    edited,
    setTool: (name, next) => {
      setEdited((current) => {
        const names = new Set(current);
        names.add(name);
        return names;
      });
      setValue((current) => ({ ...current, [name]: next }));
    },
    setAll: (next) => {
      setEdited(new Set(groups.map((group) => group.name)));
      setValue(draftAll(groups, next));
    },
    reset: () => {
      setEdited(new Set());
      setValue(initialToolDraft(groups));
    },
  };
}

/**
 * A key the person has not changed is not an edit, including one filled in
 * while the tool list was still loading. Keep only names they set, and take
 * the rest from the lists that just arrived.
 */
function adoptToolDraft(
  groups: readonly McpToolGroup[],
  draft: ToolDraft,
  edited: ReadonlySet<string>,
): ToolDraft {
  const next: { [name: string]: boolean } = { ...initialToolDraft(groups) };
  for (const group of groups) {
    if (!edited.has(group.name)) continue;
    next[group.name] = draft[group.name];
  }
  return next;
}

function initialToolDraft(groups: readonly McpToolGroup[]): ToolDraft {
  const draft: { [name: string]: boolean } = {};
  for (const group of groups) {
    draft[group.name] = group.listed.every((entry) => entry.enabled);
  }
  return draft;
}

function draftAll(groups: readonly McpToolGroup[], next: boolean): ToolDraft {
  const draft: { [name: string]: boolean } = {};
  for (const group of groups) draft[group.name] = next;
  return draft;
}

/**
 * Whether saving writes this group: only an edited group whose providers do
 * not all match the draft. An untouched group never is, a mixed one included.
 */
function draftChangesGroup(
  group: McpToolGroup,
  draft: ToolDraft,
  edited: ReadonlySet<string>,
): boolean {
  return (
    edited.has(group.name) &&
    group.listed.some((entry) => entry.enabled !== draft[group.name])
  );
}

function toolDraftDirty(
  groups: readonly McpToolGroup[],
  draft: ToolDraft,
  edited: ReadonlySet<string>,
): boolean {
  return groups.some((group) => draftChangesGroup(group, draft, edited));
}

function enabledInDraft(
  groups: readonly McpToolGroup[],
  draft: ToolDraft,
): number {
  return groups.filter((group) => draft[group.name]).length;
}

/**
 * A group saving changes gets the draft on every listed harness, so a mixed
 * group turned off still clears the providers that were on.
 */
function togglesFromDraft(
  stored: { [harness: string]: { [tool: string]: boolean } },
  groups: readonly McpToolGroup[],
  draft: ToolDraft,
  edited: ReadonlySet<string>,
): { [harness: string]: { [tool: string]: boolean } } {
  const toggles: { [harness: string]: { [tool: string]: boolean } } = {};
  for (const [harness, tools] of Object.entries(stored)) {
    toggles[harness] = { ...tools };
  }
  for (const group of groups) {
    if (!draftChangesGroup(group, draft, edited)) continue;
    const next = draft[group.name];
    for (const entry of group.listed) {
      const harness = providerIdToGuiHarnessId(entry.providerId);
      toggles[harness] = { ...toggles[harness], [group.name]: next };
    }
  }
  return toggles;
}

/**
 * A GitHub account's tools, a switch per agent and per tool, each saved at
 * once. The only fields it edits are `toolToggles` and `offFor`.
 */
export function GithubToolsPanel(props: {
  readonly server: ConfigurationConnectorServer;
  readonly providers: readonly ProviderId[];
  readonly canEdit: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onClose: () => void;
}): ReactNode {
  const { server, providers, onIssue } = props;
  const source = useConfigurationSource();
  const { putItem } = useConfigurationMcpServerMutations();
  const slot = useWriteSlot<string>();
  const mayEdit = useCanEditConfigurationNow();
  const { item, managedGithub } = server;
  if (!item || !managedGithub) return null;
  const canEdit = props.canEdit && slot.holder === null;
  const disabledProviders = new Set(item.offFor);
  const save = (
    control: string,
    toggles: McpToolToggles,
    offFor: readonly string[],
  ) => {
    if (!canEdit || !mayEdit() || source.kind !== "pool") return;
    const release = slot.take(control);
    if (!release) return;
    void putItem
      .mutateAsync({
        environmentId: source.environmentId,
        kind: "mcp_server",
        key: item.key,
        os: null,
        value: mcpItemValue(server, toggles, offFor),
        revision: item.revision,
        from: null,
      })
      .then((result) => {
        if (mayEdit()) onIssue(configurationWriteIssue(result));
      })
      .catch(() => undefined)
      .finally(release);
  };
  return (
    <ToolsPanelFrame count={null} actions={null} onClose={props.onClose}>
      {providers.map((providerId) => {
        const harness = providerIdToGuiHarnessId(providerId);
        const enabled = !disabledProviders.has(harness);
        const label = providerDisplayName(providerId);
        return (
          <div key={providerId} className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-ui-xs">
              <span className="inline-flex items-center gap-1">
                {label}
                {slot.holder === providerId ? <MutedAgentSpinner /> : null}
              </span>
              <Switch
                checked={enabled}
                aria-label={GITHUB_ACCOUNT_COPY.toolsSwitch(
                  managedGithub.accountLogin,
                  label,
                )}
                disabled={!canEdit}
                onCheckedChange={(next) => {
                  if (next === enabled) return;
                  save(
                    providerId,
                    item.toolToggles,
                    next
                      ? item.offFor.filter((id) => id !== harness)
                      : [...item.offFor, harness],
                  );
                }}
              />
            </div>
            {enabled ? (
              <TeamViewingHostBinding unavailable={null}>
                <McpServerTools
                  server={server}
                  providerId={providerId}
                  pending={slot.holder}
                  saveToggles={save}
                  canEdit={canEdit}
                />
              </TeamViewingHostBinding>
            ) : null}
          </div>
        );
      })}
    </ToolsPanelFrame>
  );
}

/**
 * One provider's tools of a server, each with its switch, as the viewing host
 * reports them. A tool's switch writes the server's item.
 */
function McpServerTools(props: {
  readonly server: EnvironmentMcpServer;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly pending: string | null;
  readonly saveToggles: (
    control: string,
    toggles: McpToolToggles,
    offFor: readonly string[],
  ) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const item = props.server.item;
  const hostId = useAddressableHostId();
  const listEnabled = item !== null && props.providerId !== "antigravity";
  const list = useProvidersMcpList({
    providerId: props.providerId,
    scope: "global",
    workspaceRoot: null,
    enabled: listEnabled,
    pollWhilePending: false,
  });
  if (item === null) return null;
  const harness = providerIdToGuiHarnessId(props.providerId);
  const reported = list.data?.servers.find((row) => row.name === item.key);
  const tools = reported?.tools ?? [];
  const label = providerDisplayName(props.providerId);
  return (
    <div className="flex flex-col gap-2">
      {listEnabled && list.isPending ? <MutedAgentSpinner /> : null}
      {/* The tools are the host's read, not the page's: say where it is. */}
      {list.isError && !list.isFetching ? (
        <TeamReadFailed
          message={`Couldn't read ${label}'s tools for this server.`}
          onRetry={() => retryToolRead(list, hostId)}
        />
      ) : null}
      {list.data !== undefined && reported === undefined ? (
        <p role="status" className="text-ui-xs text-muted-foreground">
          {`${label} hasn't listed this server's tools yet.`}
        </p>
      ) : null}
      {tools.map((tool) => {
        const control = `${props.providerId}:${tool.name}`;
        const enabled = item.toolToggles[harness]?.[tool.name] ?? tool.enabled;
        return (
          <div
            key={tool.name}
            className="flex items-center justify-between gap-3"
          >
            <span className="min-w-0 wrap-anywhere text-ui-sm">
              {tool.name}
              {props.pending === control ? <MutedAgentSpinner /> : null}
            </span>
            <Switch
              aria-label={`${connectorDisplayName(props.server)} ${label} ${tool.name}`}
              checked={enabled}
              disabled={!props.canEdit}
              onCheckedChange={(next) => {
                if (
                  source.kind !== "pool" ||
                  !props.canEdit ||
                  next === enabled
                )
                  return;
                const toggles = {
                  ...item.toolToggles,
                  [harness]: {
                    ...item.toolToggles[harness],
                    [tool.name]: next,
                  },
                };
                props.saveToggles(control, toggles, item.offFor);
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
