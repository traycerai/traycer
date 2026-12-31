import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { z } from "zod";
import {
  listMcpServerNames,
  type HostOverrideDelete,
  type HostOverridePut,
  type HostOverrideRow,
  type HostOverrideWriteAnswer,
  type McpServerName,
} from "@traycer-clients/shared/environment/host-overrides";
import type {
  EnvironmentConnectorSummary,
  GithubConnectorSummary,
} from "@traycer/protocol/environment/connector-installs";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import {
  useConnectorServices,
  type ConnectorServicesResult,
} from "@/hooks/environment/use-connector-services";
import {
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import {
  answerAsIs,
  useHostOverrideCloudRead,
} from "@/hooks/environment/use-host-overrides-query";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { AntigravityAccountScopeBar } from "@/components/settings/panels/antigravity-account-scope-bar";
import {
  antigravityAccountKey,
  type AntigravityAccountSelection,
  type AntigravityAccountTabContext,
} from "@/components/settings/panels/antigravity-account-selection";
import { registerSettingsEscapeConsumer } from "@/components/settings/settings-escape-consumers";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { cn } from "@/lib/utils";
import {
  HostOverrideWriteNotice,
  type HostOverrideWriteFailure,
} from "./host-env-segment";
import {
  resetHostFormOnSwitch,
  useHostFormScope,
  writeLocksScope,
} from "./use-host-form-scope";
import {
  HostValueSource,
  UseDefaultButton,
} from "@/components/settings/environment/host-value-source";

const EMPTY_SERVERS: readonly McpServerName[] = [];

const mcpToggleValueSchema = z.object({
  enabled: z.boolean(),
});

const hostMcpServerValueSchema = z
  .looseObject({
    transport: z.enum(["stdio", "http", "sse"]),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    url: z.string().min(1).optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (value) =>
      (value.transport === "stdio" && value.command !== undefined) ||
      ((value.transport === "http" || value.transport === "sse") &&
        value.url !== undefined),
  );

const envMcpItemSchema = z.object({
  mcpServerId: z.string().min(1),
  offFor: z.array(z.string()).optional(),
});

function resolveTargetConnectorKey(
  focusKey: string | null,
  prefix: string,
): string | null {
  if (focusKey === null) return null;
  if (focusKey.startsWith(prefix)) return focusKey.slice(prefix.length);
  return focusKey;
}

function readableConnectorServices(
  services: ConnectorServicesResult,
): readonly EnvironmentConnectorSummary[] | null {
  if (
    !services.isViewAllowed() ||
    services.accessRefused ||
    services.isPending ||
    services.isError ||
    services.data === undefined
  ) {
    return null;
  }
  return services.data.connectors;
}

function githubAccountOf(
  serverId: string,
  connectors: readonly EnvironmentConnectorSummary[],
): GithubConnectorSummary["github"]["accounts"][number] | undefined {
  return connectors
    .flatMap((service) => ("github" in service ? service.github.accounts : []))
    .find(
      (account) =>
        account.toolsServerId === serverId || account.linkId === serverId,
    );
}

function envConnectorStatusWord(
  server: McpServerName,
  effectiveEnabled: boolean,
  connectors: readonly EnvironmentConnectorSummary[] | null,
  serversError: boolean,
): "Connected" | "Not connected" | "Disabled" | null {
  if (!effectiveEnabled) return "Disabled";
  if (connectors === null) return null;
  const namedService = connectors.find(
    (service) =>
      (service.tools?.serverId ?? service.actionSnapshot.tools?.serverId) ===
      server.id,
  );
  if (
    namedService?.tools?.status === "connected" ||
    namedService?.events?.status === "connected"
  ) {
    return "Connected";
  }
  // The server can hide a connected tools side. Only the entry shows its state then.
  if (namedService?.tools) return "Not connected";
  const account = githubAccountOf(server.id, connectors);
  if (account !== undefined) {
    return account.status === "connected" ? "Connected" : "Not connected";
  }
  if (serversError) return null;
  if (server.oauthDisconnected) return "Not connected";
  return "Connected";
}

function HostConnectorInlineAddForm(props: {
  readonly addName: string;
  readonly addTarget: string;
  readonly disabled: boolean;
  readonly pendingPut: HostOverridePut | null;
  readonly failure: HostOverrideWriteFailure | null;
  readonly onNameChange: (value: string) => void;
  readonly onTargetChange: (value: string) => void;
  readonly onCommit: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const saving =
    props.pendingPut?.kind === "host_mcp_server" &&
    props.pendingPut.revision === null;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef(props.onCancel);
  useEffect(() => {
    cancelRef.current = props.onCancel;
  }, [props.onCancel]);
  useEffect(() => {
    nameInputRef.current?.focus();
  }, []);
  useEffect(() => {
    const unregister = registerSettingsEscapeConsumer(() => {
      const panel = containerRef.current;
      if (panel === null || !panel.contains(document.activeElement)) {
        return false;
      }
      cancelRef.current();
      return true;
    });
    const panel = containerRef.current;
    if (panel === null) return unregister;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        cancelRef.current();
      }
    };
    panel.addEventListener("keydown", handleKeyDown);
    return () => {
      panel.removeEventListener("keydown", handleKeyDown);
      unregister();
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className="flex flex-col gap-2 rounded-lg border border-border/60 p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={nameInputRef}
          value={props.addName}
          onChange={(event) => props.onNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") props.onCommit();
          }}
          placeholder="Name"
          aria-label="Connector name"
          size="sm"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1"
        />
        <Input
          value={props.addTarget}
          onChange={(event) => props.onTargetChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") props.onCommit();
          }}
          placeholder="Command or URL"
          aria-label="Connector command or URL"
          font="mono"
          size="sm"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          size="sm"
          disabled={props.disabled || props.addName.trim().length === 0}
          aria-busy={saving}
          onClick={props.onCommit}
        >
          {saving ? <MutedAgentSpinner /> : null}
          Add
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={props.onCancel}
        >
          Cancel
        </Button>
      </div>
      <HostOverrideWriteNotice failure={props.failure} />
    </div>
  );
}

function ConnectorListStatus(props: {
  readonly query: UseQueryResult<readonly McpServerName[]> | null;
  readonly overridesReady: boolean;
  readonly totalCount: number;
}): ReactNode {
  const { query, overridesReady, totalCount } = props;
  if (query?.isPending) {
    return (
      <div role="status" aria-label="Loading connectors">
        <MutedAgentSpinner />
      </div>
    );
  }
  if (query?.isError) {
    return (
      <TeamReadFailed
        message="Couldn't load connectors."
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (totalCount > 0 || (query !== null && !overridesReady)) return null;
  return (
    <div className="rounded-lg border border-border/60 p-4 text-ui-sm font-medium text-foreground">
      {query === null ? "No MCP servers" : "No connectors"}
    </div>
  );
}

export function HostConnectorsSegment(props: {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly focusKey: string | null;
  readonly overridesReady: boolean;
  readonly envItems: readonly ConfigurationItem[];
  readonly overrides: readonly HostOverrideRow[];
  readonly antigravityContext: AntigravityAccountTabContext | null;
  readonly antigravitySelection: AntigravityAccountSelection | null;
}): ReactNode {
  const {
    environmentId,
    hostId,
    hostDisplayName,
    environmentName,
    providerId,
    canEdit,
    focusKey,
    overridesReady,
    envItems,
    overrides,
    antigravityContext,
    antigravitySelection,
  } = props;
  const isCloudHost = environmentId !== null;
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];
  const prefix = `${harnessId}:`;

  const serversQuery = useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.connectorNames(environmentId ?? "", viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) => listMcpServerNames(cloud, environmentId),
    select: answerAsIs,
    enabled: environmentId !== null,
  });
  const services = useConnectorServices(environmentId);
  const readableConnectors = readableConnectorServices(services);

  const putOverride = usePutHostOverrideMutation();
  const deleteOverride = useDeleteHostOverrideMutation();
  const pending = putOverride.isPending || deleteOverride.isPending;

  const [draft, setDraft] = useState<{
    name: string;
    target: string;
    failure: HostOverrideWriteFailure | null;
  } | null>(null);
  const addTriggerRef = useRef<HTMLButtonElement | null>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const lastFocusedSignatureRef = useRef<string | null>(null);

  const scope = useHostFormScope(
    `${environmentId ?? ""}\0${hostId}\0${providerId}\0${antigravityAccountKey(antigravityContext)}`,
  );
  const [writeScope, setWriteScope] = useState<string | null>(null);
  const locked = writeLocksScope(scope, pending, writeScope);
  const addDisabled = !canEdit || locked;
  const [rowFailure, setRowFailure] = useState<HostOverrideWriteFailure | null>(
    null,
  );
  resetHostFormOnSwitch(scope, () => {
    setDraft(null);
    setRowFailure(null);
  });

  const rowFeedback = () => {
    const pressed = scope.capture();
    setWriteScope(pressed);
    setRowFailure(null);
    return {
      onSettled: (
        answer: HostOverrideWriteAnswer | undefined,
        error: unknown,
      ) => {
        if (!scope.matches(pressed) || answer?.outcome === "saved") return;
        setRowFailure(
          answer === undefined
            ? { kind: "error", error }
            : { kind: "answer", answer },
        );
      },
    };
  };
  const putRow = (write: HostOverridePut): void =>
    putOverride.mutate(write, rowFeedback());
  const deleteRow = (write: HostOverrideDelete): void =>
    deleteOverride.mutate(write, rowFeedback());

  const toggleOverrideByServerId = useMemo(() => {
    const map = new Map<string, HostOverrideRow>();
    for (const row of overrides) {
      if (row.kind === "mcp_server_toggle" && row.key.startsWith(prefix)) {
        map.set(row.key.slice(prefix.length), row);
      }
    }
    return map;
  }, [overrides, prefix]);

  const envOffForByServerId = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const item of envItems) {
      if (item.kind !== "mcp_server") continue;
      const parsed = envMcpItemSchema.safeParse(item.value);
      if (parsed.success) {
        const off = parsed.data.offFor?.includes(harnessId) === true;
        map.set(parsed.data.mcpServerId, !off);
      }
    }
    return map;
  }, [envItems, harnessId]);

  const envServers = serversQuery.data ?? EMPTY_SERVERS;
  const addedServers = useMemo(
    () =>
      overrides
        .filter(
          (row) => row.kind === "host_mcp_server" && row.key.startsWith(prefix),
        )
        .sort((a, b) => a.key.localeCompare(b.key)),
    [overrides, prefix],
  );

  const targetConnectorKey = resolveTargetConnectorKey(focusKey, prefix);

  useEffect(() => {
    if (targetConnectorKey === null) {
      lastFocusedSignatureRef.current = null;
      return;
    }
    if (!overridesReady) return;
    const signature = `${hostId}\0${providerId}\0${targetConnectorKey}`;
    if (lastFocusedSignatureRef.current === signature) return;
    const rowNode = rowRefs.current.get(targetConnectorKey);
    if (rowNode !== undefined) {
      lastFocusedSignatureRef.current = signature;
      rowNode.scrollIntoView({ block: "nearest" });
      const control =
        rowNode.querySelector<HTMLElement>("[role='switch']:not(:disabled)") ??
        rowNode;
      control.focus();
    }
  }, [
    addedServers,
    envServers,
    hostId,
    overridesReady,
    providerId,
    targetConnectorKey,
  ]);

  const cancelAdd = (): void => {
    setDraft(null);
    queueMicrotask(() => addTriggerRef.current?.focus());
  };

  const commitAdd = (): void => {
    if (draft === null) return;
    const trimmed = draft.name.trim();
    if (!canEdit || environmentId === null || trimmed.length === 0) return;
    setWriteScope(scope.capture());
    setRowFailure(null);
    const target = draft.target.trim();
    const isUrl = target.startsWith("http://") || target.startsWith("https://");
    putOverride.mutate(
      {
        environmentId,
        hostId,
        kind: "host_mcp_server",
        key: `${prefix}${trimmed}`,
        value: isUrl
          ? { transport: "http", url: target, enabled: true }
          : {
              transport: "stdio",
              command: target.length > 0 ? target : trimmed,
              enabled: true,
            },
        revision: null,
      },
      {
        onSettled: (answer, error) => {
          setDraft((current) => {
            if (current !== draft) return current;
            if (answer?.outcome === "saved") return null;
            const failure: HostOverrideWriteFailure =
              answer === undefined
                ? { kind: "error", error }
                : { kind: "answer", answer };
            return { ...draft, failure };
          });
        },
      },
    );
  };

  const totalCount = envServers.length + addedServers.length;

  return (
    <div className="flex flex-col gap-3" data-testid="host-connectors-segment">
      {antigravityContext !== null && antigravitySelection !== null ? (
        <AntigravityAccountScopeBar
          context={antigravityContext}
          selection={antigravitySelection}
          surfaceLabel="MCP servers"
          listOnly={!canEdit}
        />
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-xs text-muted-foreground">
          Applies to every folder on this host.
        </p>
        <Button
          ref={addTriggerRef}
          type="button"
          variant={isCloudHost ? "outline" : "default"}
          size="sm"
          disabled={addDisabled}
          data-testid="host-add-connector-button"
          onClick={() => {
            setDraft(
              (current) => current ?? { name: "", target: "", failure: null },
            );
          }}
        >
          <Plus className="size-3.5" aria-hidden />
          {isCloudHost ? "Add connector" : "Add MCP server"}
        </Button>
      </div>

      {draft !== null ? (
        <HostConnectorInlineAddForm
          addName={draft.name}
          addTarget={draft.target}
          disabled={addDisabled}
          pendingPut={
            locked && putOverride.isPending ? putOverride.variables : null
          }
          failure={draft.failure}
          onNameChange={(name) => setDraft({ ...draft, name, failure: null })}
          onTargetChange={(target) =>
            setDraft({ ...draft, target, failure: null })
          }
          onCommit={commitAdd}
          onCancel={cancelAdd}
        />
      ) : null}

      <HostOverrideWriteNotice failure={rowFailure} />
      <ConnectorListStatus
        query={isCloudHost ? serversQuery : null}
        overridesReady={overridesReady}
        totalCount={totalCount}
      />
      {totalCount > 0 ? (
        <ul className="flex flex-col gap-2">
          {envServers.map((server) => {
            const overrideRow = toggleOverrideByServerId.get(server.id) ?? null;
            const parsedToggle =
              overrideRow === null
                ? null
                : mcpToggleValueSchema.safeParse(overrideRow.value);
            const envEnabled = envOffForByServerId.get(server.id) ?? true;
            const effectiveEnabled =
              parsedToggle !== null && parsedToggle.success
                ? parsedToggle.data.enabled
                : envEnabled;
            const statusWord = envConnectorStatusWord(
              server,
              effectiveEnabled,
              readableConnectors,
              serversQuery.isError,
            );
            return (
              <li
                key={server.id}
                ref={(node) => {
                  if (node !== null) {
                    rowRefs.current.set(server.id, node);
                    rowRefs.current.set(server.name, node);
                  } else {
                    rowRefs.current.delete(server.id);
                    rowRefs.current.delete(server.name);
                  }
                }}
                tabIndex={-1}
                data-host-override-row={overrideRow !== null ? "" : undefined}
                className={cn(
                  "@container flex flex-col gap-1.5 rounded-lg border border-border/60 px-3 py-2.5",
                  overrideRow !== null && "pl-4",
                )}
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-[min(10rem,100%)] flex-1 items-center gap-2">
                    <span className="truncate text-ui-sm font-medium text-foreground">
                      {server.name}
                    </span>
                    {statusWord !== null ? (
                      <span className="shrink-0 text-ui-xs text-muted-foreground">
                        {statusWord}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex max-w-full min-w-0 items-center gap-2 @xl:max-w-1/2">
                    <ConnectorToggleSource
                      serverName={server.name}
                      hostDisplayName={hostDisplayName}
                      environmentName={environmentName}
                      enabled={effectiveEnabled}
                      environmentEnabled={envEnabled}
                      overrideRevision={overrideRow?.revision ?? null}
                      canReset={canEdit ? environmentId !== null : false}
                      pending={pending}
                      onReset={(revision) => {
                        if (environmentId === null) return;
                        deleteRow({
                          environmentId,
                          hostId,
                          kind: "mcp_server_toggle",
                          key: `${prefix}${server.id}`,
                          revision,
                        });
                      }}
                    />
                    <Switch
                      checked={effectiveEnabled}
                      disabled={!canEdit || pending || environmentId === null}
                      aria-label={`${server.name} for ${providerName} on ${hostDisplayName}`}
                      onCheckedChange={(checked) => {
                        if (environmentId === null) return;
                        // Back at the environment's value, the host follows it again.
                        if (overrideRow !== null && checked === envEnabled) {
                          deleteRow({
                            environmentId,
                            hostId,
                            kind: "mcp_server_toggle",
                            key: `${prefix}${server.id}`,
                            revision: overrideRow.revision,
                          });
                          return;
                        }
                        putRow({
                          environmentId,
                          hostId,
                          kind: "mcp_server_toggle",
                          key: `${prefix}${server.id}`,
                          value: { enabled: checked },
                          revision: overrideRow?.revision ?? null,
                        });
                      }}
                    />
                  </div>
                </div>
              </li>
            );
          })}

          {addedServers.map((row) => {
            const native = row.origin === "provider_config";
            const name = row.key.slice(prefix.length);
            const parsed = hostMcpServerValueSchema.safeParse(row.value);
            const validServer = parsed.success ? parsed.data : null;
            const enabled =
              validServer !== null && validServer.enabled !== false;
            const detail =
              validServer !== null
                ? (validServer.url ?? validServer.command ?? "")
                : "";
            return (
              <li
                key={`added:${row.key}`}
                ref={(node) => {
                  if (node !== null) rowRefs.current.set(name, node);
                  else rowRefs.current.delete(name);
                }}
                tabIndex={-1}
                data-host-override-row={native ? undefined : ""}
                className="@container flex flex-col gap-1.5 rounded-lg border border-border/60 py-2.5 pr-3 pl-4"
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-[min(10rem,100%)] flex-1 flex-col">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-ui-sm font-medium text-foreground">
                        {name}
                      </span>
                      <span className="shrink-0 text-ui-xs text-muted-foreground">
                        {enabled ? "Connected" : "Off"}
                      </span>
                    </div>
                    {detail.length > 0 ? (
                      <TruncatedTextWithTooltip
                        text={detail}
                        className="truncate font-mono text-ui-xs text-muted-foreground"
                      />
                    ) : null}
                  </div>
                  <div className="flex max-w-full min-w-0 items-center gap-2 @xl:max-w-1/2">
                    <HostValueSource
                      kind={native ? "inherited" : "host-only"}
                      environmentName={native ? providerName : environmentName}
                      className={undefined}
                    />
                    {canEdit && environmentId !== null ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => {
                          deleteRow({
                            environmentId,
                            hostId,
                            kind: "host_mcp_server",
                            key: row.key,
                            revision: row.revision,
                          });
                        }}
                      >
                        Remove
                      </Button>
                    ) : null}
                    <Switch
                      checked={enabled}
                      disabled={
                        !canEdit ||
                        pending ||
                        environmentId === null ||
                        validServer === null
                      }
                      aria-label={`${name} for ${providerName} on ${hostDisplayName}`}
                      onCheckedChange={(checked) => {
                        if (environmentId === null || validServer === null) {
                          return;
                        }
                        putRow({
                          environmentId,
                          hostId,
                          kind: "host_mcp_server",
                          key: row.key,
                          value: {
                            ...validServer,
                            enabled: checked,
                          },
                          revision: row.revision,
                        });
                      }}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function ConnectorToggleSource(props: {
  readonly serverName: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly enabled: boolean;
  readonly environmentEnabled: boolean;
  readonly overrideRevision: string | null;
  readonly canReset: boolean;
  readonly pending: boolean;
  readonly onReset: (revision: string) => void;
}): ReactNode {
  const { overrideRevision } = props;
  const fallback = props.environmentEnabled ? "On" : "Off";
  return (
    <>
      <HostValueSource
        kind={overrideRevision === null ? "inherited" : "overridden"}
        environmentName={props.environmentName}
        className={overrideRevision === null ? undefined : "shrink-0"}
      />
      {overrideRevision !== null && props.canReset ? (
        <UseDefaultButton
          hostName={props.hostDisplayName}
          environmentName={props.environmentName}
          settingName={props.serverName}
          current={{ text: props.enabled ? "On" : "Off", mono: false }}
          fallback={{ text: fallback, mono: false }}
          confirmLabel={`Turn ${fallback.toLowerCase()} for ${props.hostDisplayName}`}
          disabled={props.pending}
          onConfirm={() => props.onReset(overrideRevision)}
        />
      ) : null}
    </>
  );
}
