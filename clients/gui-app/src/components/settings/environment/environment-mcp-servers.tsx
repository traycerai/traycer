import { useConfigurationKey } from "@/components/settings/environment/use-configuration-key";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import {
  CONNECTOR_CATALOGUE,
  type ConnectorCatalogueEntry,
} from "@traycer/protocol/environment/connector-catalogue";
import { useOpenLink } from "@/lib/links/open-link";
import { useEnvironmentHandOver } from "@/hooks/environment/use-environment-cloud";
import type { McpListData } from "@/hooks/providers/native-response-map";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentConfigurationWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useProvidersMcpList } from "@/hooks/providers/use-providers-mcp-list-query";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import {
  useConfigurationMcpServerMutations,
  useConfigurationMcpServerSave,
  useConfigurationMcpServersQuery,
  useConnectorAction,
  type EnvironmentMcpServer,
  type McpServerSave,
} from "@/hooks/environment/team/use-mcp-servers";
import {
  isHostTransportFailure,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { cn } from "@/lib/utils";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  useCanEditConfiguration,
  useConfigurationIsPersonal,
  useConfigurationSource,
} from "./configuration-source";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  configurationWriteIssue,
  typedWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { McpServerDialog } from "./mcp-server-dialog";
import { OnHostOnlyServersLine } from "./on-host-only-entries";
import {
  initialMcpServerForm,
  mcpServerSave,
  mcpServerReady,
  type McpServerForm,
} from "./mcp-server-form";
import {
  mcpItemValue,
  providersUsing,
  useConfigurationName,
  useMcpProviders,
} from "./mcp-servers-model";
import {
  DISABLED_SERVER_PHRASE,
  REMOVE_SERVER_LABEL,
  mcpReadFailed,
  providersPhrase,
  removeReach,
  removeSecretLine,
  removeTitle,
  serverSwitchFailed,
  serverSwitchLabel,
  serverSwitchRefusal,
  toolCountPhrase,
} from "./mcp-skills-copy";
import { TeamReadFailed } from "./team-read-failed";
import { TeamViewingHostBinding } from "./team-viewing-host-binding";

/** An endpoint edit leaves the server's sign-in as it is. */
const UNCHANGED_CREDENTIAL = { kind: "unchanged" } as const;

export function EnvironmentMcpServersPage(): ReactNode {
  const configurationKey = useConfigurationKey();
  return <EnvironmentMcpServers key={configurationKey} />;
}

function McpPage(props: { readonly children: ReactNode }): ReactNode {
  return (
    <SettingsPanelShell
      title="Connectors"
      description={undefined}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      {props.children}
    </SettingsPanelShell>
  );
}

function EnvironmentMcpServers(): ReactNode {
  const [pendingAttempt, setPendingAttempt] = useState<{
    serverId: string;
    attempt: number;
    expiresAt: number;
  } | null>(null);
  const activeAttempt = useRef(0);
  const query = useConfigurationMcpServersQuery(pendingAttempt !== null);
  const providers = useMcpProviders();
  const canEdit = useCanEditConfiguration();
  const name = useConfigurationName();
  const source = useConfigurationSource();
  const handOver = useEnvironmentHandOver();
  const openLink = useOpenLink();
  const action = useConnectorAction();
  const [adding, setAdding] = useState(false);
  const [fallback, setFallback] = useState<{
    entry: ConnectorCatalogueEntry;
    name: string;
  } | null>(null);
  const [editingToken, setEditingToken] = useState<{
    server: EnvironmentMcpServer;
    enableAfterSave: boolean;
  } | null>(null);
  const [search, setSearch] = useState("");
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const environmentId = source.kind === "pool" ? source.environmentId : null;
  const stopWaiting = (): void => {
    activeAttempt.current += 1;
    setPendingAttempt(null);
  };
  useEffect(() => {
    if (pendingAttempt === null) return;
    const timeout = window.setTimeout(
      () => {
        if (activeAttempt.current !== pendingAttempt.attempt) return;
        activeAttempt.current += 1;
        setPendingAttempt(null);
      },
      Math.max(0, pendingAttempt.expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [pendingAttempt]);
  const listedConnected =
    query.data?.some(
      (server) =>
        server.serverId === pendingAttempt?.serverId && server.oauthConnected,
    ) ?? false;
  const connecting = listedConnected ? null : pendingAttempt;
  const activationReady =
    query.data?.some(
      (server) =>
        server.serverId === pendingAttempt?.serverId &&
        server.oauthConnected &&
        server.item !== null,
    ) ?? false;
  useEffect(() => {
    if (!activationReady || environmentId === null || pendingAttempt === null)
      return;
    const attempt = pendingAttempt.attempt;
    void handOver(environmentId).finally(() => {
      if (activeAttempt.current !== attempt) return;
      activeAttempt.current += 1;
      setPendingAttempt(null);
    });
  }, [activationReady, pendingAttempt, environmentId, handOver]);
  if (query.isPending)
    return (
      <McpPage>
        <MutedAgentSpinner />
      </McpPage>
    );
  if (query.isError)
    return (
      <McpPage>
        <TeamReadFailed
          message={mcpReadFailed(name)}
          onRetry={() => void query.refetch()}
        />
        {pendingAttempt !== null ? (
          <Button type="button" variant="ghost" onClick={stopWaiting}>
            Stop waiting
          </Button>
        ) : null}
      </McpPage>
    );
  const matches = (text: string): boolean =>
    text.toLowerCase().includes(search.trim().toLowerCase());
  const servers = query.data
    .filter(
      (server) =>
        matches(server.name) ||
        matches(connectorDisplayName(server)) ||
        (server.url !== null && matches(server.url)),
    )
    .toSorted(
      (a, b) => Number(connectorConfigured(b)) - Number(connectorConfigured(a)),
    );
  const available = CONNECTOR_CATALOGUE.filter(
    (entry) => matches(entry.name) || matches(entry.category),
  ).filter(
    (entry) =>
      !query.data.some((server) => sameConnectorUrl(server.url, entry.url)),
  );
  const editCreatedToken = (serverId: string): void => {
    void query
      .refetch()
      .then((result) => {
        const server = result.data?.find((row) => row.serverId === serverId);
        if (server === undefined) {
          setIssue({
            kind: "refused",
            line: "Couldn't read this connector. Try again.",
          });
          return;
        }
        setEditingToken({ server, enableAfterSave: true });
      })
      .catch(() =>
        setIssue({
          kind: "refused",
          line: "Couldn't read this connector. Try again.",
        }),
      );
  };
  const run = (next: Parameters<typeof action.mutate>[0]): void => {
    action.mutate(next, {
      onSuccess: (result) => {
        if (
          result.reason === "oauth_client_unconfigured" &&
          next.kind === "create"
        ) {
          if (result.serverId === null)
            setFallback({ entry: next.entry, name: next.name });
          else editCreatedToken(result.serverId);
          return;
        }
        if (result.reason !== null) {
          if (
            result.reason === "oauth_client_unconfigured" &&
            next.kind === "connect"
          ) {
            const server = query.data.find(
              (row) => row.serverId === next.serverId,
            );
            if (server !== undefined)
              setEditingToken({ server, enableAfterSave: true });
            return;
          }
          if (
            result.reason === "connector_credential_conflict" &&
            next.kind === "connect"
          ) {
            const server = query.data.find(
              (row) => row.serverId === next.serverId,
            );
            if (server !== undefined)
              setEditingToken({ server, enableAfterSave: false });
            setIssue({
              kind: "refused",
              line: "Remove the existing credential before connecting.",
            });
            return;
          }
          setIssue({
            kind: "refused",
            line: "Couldn't update this connector.",
          });
          return;
        }
        setIssue(null);
        if (result.authorizationUrl !== null && result.serverId !== null) {
          const attempt = ++activeAttempt.current;
          setPendingAttempt({
            serverId: result.serverId,
            attempt,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });
          void openLink(result.authorizationUrl, "auth", null).catch(() => {
            if (activeAttempt.current !== attempt) return;
            activeAttempt.current += 1;
            setPendingAttempt(null);
            setIssue({ kind: "refused", line: "Couldn't open sign-in." });
          });
        }
      },
    });
  };
  return (
    <McpPage>
      <section className="flex flex-col gap-3" aria-label="Connectors">
        <ConfigurationWriteFeedback issue={issue} />
        <ConnectedServersHeading
          canEdit={canEdit}
          onAdd={() => setAdding(true)}
        />
        {pendingAttempt !== null ? (
          <Button type="button" size="sm" variant="ghost" onClick={stopWaiting}>
            Stop waiting
          </Button>
        ) : null}
        <Input
          aria-label="Search connectors"
          placeholder="Search connectors"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {query.data.length === 0 ? (
          <TeamViewingHostBinding unavailable={null}>
            <OnHostOnlyServersLine
              providers={providers}
              environmentNames={[]}
            />
          </TeamViewingHostBinding>
        ) : null}
        {servers.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {servers.map((server) => (
              <li key={server.serverId}>
                {server.oauthConnected ? (
                  <span role="status">Connected</span>
                ) : null}
                {!server.oauthConnected &&
                connecting?.serverId === server.serverId ? (
                  <span role="status">Connecting</span>
                ) : null}
                {server.authType === "OAUTH" &&
                canEdit &&
                source.kind === "pool" ? (
                  <div className="flex items-center justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={action.isPending || pendingAttempt !== null}
                      onClick={() => {
                        if (
                          !server.oauthConnected &&
                          catalogueEntry(server.url)?.id === "square"
                        ) {
                          setEditingToken({ server, enableAfterSave: true });
                          return;
                        }
                        run({
                          kind: server.oauthConnected
                            ? "disconnect"
                            : "connect",
                          environmentId: source.environmentId,
                          serverId: server.serverId,
                        });
                      }}
                    >
                      {connectorActionLabel(server)}
                    </Button>
                    {!server.oauthConnected && server.oauthPresent ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={action.isPending || pendingAttempt !== null}
                        onClick={() =>
                          run({
                            kind: "disconnect",
                            environmentId: source.environmentId,
                            serverId: server.serverId,
                          })
                        }
                      >
                        Disconnect
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                <McpServerRow
                  server={server}
                  displayName={connectorDisplayName(server)}
                  providers={providers}
                  canEdit={canEdit}
                  canToggle={canToggleConnector(server, action.isPending)}
                  onIssue={setIssue}
                />
              </li>
            ))}
          </ul>
        ) : null}
        <ul className="flex flex-col gap-2">
          {available.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center justify-between gap-3 rounded-lg border border-border/60 p-3"
            >
              <span className="flex min-w-0 items-center gap-3">
                <ServerLetter name={entry.name} />
                <span>{entry.name}</span>
              </span>
              {canEdit && source.kind === "pool" ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={action.isPending || pendingAttempt !== null}
                  onClick={() => {
                    const name = availableConnectorName(
                      entry.id,
                      query.data.map((server) => server.name),
                    );
                    if (entry.id === "square") {
                      setFallback({ entry, name });
                      return;
                    }
                    run({
                      kind: "create",
                      environmentId: source.environmentId,
                      entry,
                      name,
                    });
                  }}
                >
                  {entry.signIn === "none" || entry.id === "square"
                    ? "Add"
                    : "Connect"}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {adding ? (
          <McpServerDialog server={null} onClose={() => setAdding(false)} />
        ) : null}
        {fallback !== null ? (
          <McpServerDialog
            server={null}
            initialEntry={{ name: fallback.name, url: fallback.entry.url }}
            displayName={fallback.entry.name}
            tokenOnly
            onClose={() => setFallback(null)}
          />
        ) : null}
        {editingToken !== null ? (
          <McpServerDialog
            server={editingToken.server}
            lockName={catalogueLabel(editingToken.server) !== null}
            displayName={connectorDisplayName(editingToken.server)}
            tokenOnly={editingToken.enableAfterSave}
            enableAfterSave={editingToken.enableAfterSave}
            onSaved={(outcome) => {
              setIssue(
                outcome === "refused" || outcome === "unknown"
                  ? {
                      kind: "refused",
                      line:
                        outcome === "unknown"
                          ? `Token saved. Couldn't confirm whether ${connectorDisplayName(editingToken.server)} is on. Refresh and check its switch.`
                          : `Token saved. ${connectorDisplayName(editingToken.server)} is off. Check its token and try turning it on again.`,
                    }
                  : null,
              );
            }}
            onClose={() => setEditingToken(null)}
          />
        ) : null}
      </section>
    </McpPage>
  );
}

function ConnectedServersHeading(props: {
  readonly canEdit: boolean;
  readonly onAdd: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="flex-1" />
      {props.canEdit ? (
        <Button type="button" size="sm" onClick={props.onAdd}>
          Add custom
        </Button>
      ) : null}
    </div>
  );
}

function sameConnectorUrl(first: string | null, second: string): boolean {
  if (first === null) return false;
  try {
    const a = new URL(first);
    const b = new URL(second);
    return (
      a.search === "" &&
      a.hash === "" &&
      a.origin === b.origin &&
      a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "")
    );
  } catch {
    return false;
  }
}

function catalogueEntry(
  url: string | null,
): ConnectorCatalogueEntry | undefined {
  return CONNECTOR_CATALOGUE.find((entry) => sameConnectorUrl(url, entry.url));
}

function catalogueLabel(server: EnvironmentMcpServer): string | null {
  const entry = catalogueEntry(server.url);
  if (entry === undefined) return null;
  if (server.name === entry.id) return entry.name;
  const prefix = `${entry.id}-`;
  if (!server.name.startsWith(prefix)) return null;
  const suffix = server.name.slice(prefix.length);
  const number = Number(suffix);
  return Number.isSafeInteger(number) &&
    number >= 2 &&
    String(number) === suffix
    ? `${entry.name} ${suffix}`
    : null;
}

function connectorDisplayName(server: EnvironmentMcpServer): string {
  return catalogueLabel(server) ?? server.name;
}

function availableConnectorName(id: string, names: readonly string[]): string {
  const used = new Set(names.map((name) => name.toLowerCase()));
  if (!used.has(id)) return id;
  for (let number = 2; ; number += 1) {
    const suffix = `-${number}`;
    const candidate = `${id.slice(0, 64 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

function canToggleConnector(
  server: {
    readonly authType: string | null;
    readonly oauthConnected: boolean;
    readonly item: unknown;
    readonly credential: { readonly kind: string };
  },
  pending: boolean,
): boolean {
  return (
    !pending &&
    (server.authType !== "OAUTH" ||
      server.oauthConnected ||
      server.credential.kind === "secret" ||
      server.item !== null)
  );
}

function connectorActionLabel(server: {
  readonly oauthConnected: boolean;
  readonly url: string | null;
}): string {
  if (server.oauthConnected) return "Disconnect";
  if (catalogueEntry(server.url)?.id === "square") return "Add token";
  return "Connect";
}

function connectorConfigured(server: {
  readonly authType: string | null;
  readonly oauthConnected: boolean;
  readonly item: unknown;
}): boolean {
  return server.authType === "OAUTH"
    ? server.oauthConnected
    : server.item !== null;
}

function switchIssue(
  result: EnvironmentConfigurationWriteResponse,
  configuration: string,
  server: string,
  enabled: boolean,
): ConfigurationWriteIssue {
  if (result.outcome === "forbidden") return { kind: "forbidden" };
  if (result.outcome === "refused")
    return {
      kind: "refused",
      line: serverSwitchRefusal(result.reason, configuration, server, enabled),
    };
  return null;
}

function McpServerRow(props: {
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  readonly providers: readonly ProviderId[];
  readonly canEdit: boolean;
  readonly canToggle: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const { server } = props;
  const source = useConfigurationSource();
  const name = useConfigurationName();
  const { remove, setEnabled } = useConfigurationMcpServerMutations();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const using = providersUsing(server, props.providers);
  const enabled = server.item !== null;
  const pending = setEnabled.isPending || remove.isPending;
  const status =
    open && detail !== null
      ? detail
      : collapsedServerStatus(server, using, props.providers.length);
  return (
    <div className="rounded-lg border border-border/60">
      <div className="flex items-center justify-between gap-3 p-3">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
          aria-expanded={open}
          onClick={() => {
            setDetail(null);
            setOpen((current) => !current);
          }}
        >
          <ServerLetter name={props.displayName} />
          <span className="min-w-0">
            <span className="block truncate text-ui-sm font-medium">
              {props.displayName}
            </span>
            <ServerStatus enabled={enabled} line={status} />
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {props.canEdit ? (
            <Switch
              aria-label={props.displayName}
              checked={enabled}
              disabled={pending || !props.canToggle}
              onCheckedChange={(next) => {
                if (source.kind !== "pool") return;
                setEnabled.mutate(
                  {
                    environmentId: source.environmentId,
                    serverId: server.serverId,
                    enabled: next,
                  },
                  {
                    // A switch answers a configuration write, not an item
                    // write: it has no conflict to show.
                    onSuccess: (result) =>
                      props.onIssue(
                        switchIssue(result, name, props.displayName, next),
                      ),
                    onError: (error) =>
                      toastFromHostError(
                        error,
                        serverSwitchFailed(props.displayName, next),
                      ),
                  },
                );
              }}
            />
          ) : null}
          {props.canEdit ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              disabled={pending}
              aria-label={`Remove ${props.displayName}`}
              onClick={() => setConfirming(true)}
            >
              <Trash2 className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>
      <RemoveServerDialog
        server={server}
        displayName={props.displayName}
        open={confirming}
        pending={remove.isPending}
        onOpenChange={setConfirming}
        onConfirm={() => {
          if (source.kind !== "pool") return;
          remove.mutate(
            { environmentId: source.environmentId, serverId: server.serverId },
            {
              // A refusal leaves the server and its credential in place.
              onSuccess: (result) =>
                props.onIssue(
                  typedWriteIssue(result, "Couldn't remove this server."),
                ),
              onSettled: () => setConfirming(false),
            },
          );
        }}
      />
      {open ? (
        <McpServerCardBody
          server={server}
          using={using}
          total={props.providers.length}
          canEdit={props.canEdit}
          onIssue={props.onIssue}
          onDetail={setDetail}
        />
      ) : null}
    </div>
  );
}

function ServerLetter(props: { readonly name: string }): ReactNode {
  return (
    <span
      aria-hidden
      className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-foreground/6 text-ui-sm font-semibold text-muted-foreground"
    >
      {props.name.trim().slice(0, 1).toUpperCase()}
    </span>
  );
}

function ServerStatus(props: {
  readonly enabled: boolean;
  readonly line: string;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          props.enabled ? "bg-success" : "bg-muted-foreground/30",
        )}
      />
      <span className="truncate">{props.line}</span>
    </span>
  );
}

function collapsedServerStatus(
  server: EnvironmentMcpServer,
  using: readonly ProviderId[],
  total: number,
): string {
  if (server.item === null)
    return [server.transport, DISABLED_SERVER_PHRASE].join(" · ");
  return [
    serverSwitchLabel(true),
    server.transport,
    providersPhrase(
      using.map((id) => providerDisplayName(id)),
      total,
    ),
  ].join(" · ");
}

/** Remove's confirm: where the server goes from, and what its secret does. */
function RemoveServerDialog(props: {
  readonly server: EnvironmentMcpServer;
  readonly displayName: string;
  readonly open: boolean;
  readonly pending: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const name = useConfigurationName();
  const { credential } = props.server;
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={removeTitle(props.displayName)}
      description={removeReach(personal, name, props.displayName)}
      cascadeSummary={null}
      actionLabel={REMOVE_SERVER_LABEL}
      isPending={props.pending}
      blockedReason={null}
      onConfirm={props.onConfirm}
    >
      {credential.kind === "secret" && credential.secretName !== null ? (
        <p className="px-5 pb-5 text-ui-sm text-muted-foreground">
          {removeSecretLine(credential.secretName, credential.owned)}
        </p>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}

/**
 * One provider's tools of a server, each with its switch, as the viewing host
 * reports them. A tool's switch writes the server's item.
 */
export function McpServerTools(props: {
  readonly server: EnvironmentMcpServer;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly showProvider: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const { putItem } = useConfigurationMcpServerMutations();
  const item = props.server.item;
  const hostId = useAddressableHostId();
  const list = useProvidersMcpList({
    providerId: props.providerId,
    scope: "global",
    workspaceRoot: null,
    enabled: item !== null && props.providerId !== "antigravity",
    pollWhilePending: false,
  });
  if (item === null) return null;
  const harness = providerIdToGuiHarnessId(props.providerId);
  const reported = list.data?.servers.find((row) => row.name === item.key);
  const tools = reported?.tools ?? [];
  const label = providerDisplayName(props.providerId);
  return (
    <div className="flex flex-col gap-2">
      {props.showProvider ? (
        <h4 className="text-ui-xs font-medium">{label}</h4>
      ) : null}
      {list.isPending ? <MutedAgentSpinner /> : null}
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
        const enabled = item.toolToggles[harness]?.[tool.name] ?? tool.enabled;
        return (
          <div
            key={tool.name}
            className="flex items-center justify-between gap-3"
          >
            <span className="min-w-0 wrap-anywhere text-ui-sm">
              {tool.name}
            </span>
            <Switch
              aria-label={`${connectorDisplayName(props.server)} ${label} ${tool.name}`}
              checked={enabled}
              disabled={!props.canEdit || putItem.isPending}
              onCheckedChange={(next) => {
                if (source.kind !== "pool") return;
                putItem.mutate(
                  {
                    environmentId: source.environmentId,
                    kind: "mcp_server",
                    key: item.key,
                    os: null,
                    value: mcpItemValue(
                      props.server,
                      {
                        ...item.toolToggles,
                        [harness]: {
                          ...item.toolToggles[harness],
                          [tool.name]: next,
                        },
                      },
                      item.offFor,
                    ),
                    revision: item.revision,
                    from: null,
                  },
                  {
                    onSuccess: (result) =>
                      props.onIssue(configurationWriteIssue(result)),
                  },
                );
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

type ToolListQuery = UseQueryResult<McpListData, HostRpcError>;

/**
 * A person's Retry of a tools read. When the read never reached the computer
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

/** Each provider retains its own cached read and discovery polling. */
function McpToolReads(props: {
  readonly providers: readonly ProviderId[];
  readonly enabled: boolean;
  readonly lists: readonly ToolListQuery[];
  readonly children: (lists: readonly ToolListQuery[]) => ReactNode;
}): ReactNode {
  const providerId = props.providers.at(0);
  const list = useProvidersMcpList({
    providerId: providerId ?? "claude-code",
    scope: "global",
    workspaceRoot: null,
    enabled:
      props.enabled && providerId !== undefined && providerId !== "antigravity",
    pollWhilePending: false,
  });
  if (providerId === undefined) return props.children(props.lists);
  return (
    <McpToolReads
      providers={props.providers.slice(1)}
      enabled={props.enabled}
      lists={[...props.lists, list]}
    >
      {props.children}
    </McpToolReads>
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

function McpServerCardBody(props: {
  readonly server: EnvironmentMcpServer;
  readonly using: readonly ProviderId[];
  readonly total: number;
  readonly canEdit: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onDetail: (line: string | null) => void;
}): ReactNode {
  if (props.server.item === null) {
    return (
      <McpOpenEditor
        server={props.server}
        using={props.using}
        total={props.total}
        lists={[]}
        toolsKnown={false}
        canEdit={props.canEdit}
        onIssue={props.onIssue}
        onDetail={props.onDetail}
      />
    );
  }
  return (
    <TeamViewingHostBinding
      unavailable={
        <McpOpenEditor
          server={props.server}
          using={props.using}
          total={props.total}
          lists={[]}
          toolsKnown={false}
          canEdit={props.canEdit}
          onIssue={props.onIssue}
          onDetail={props.onDetail}
        />
      }
    >
      <McpToolReads providers={props.using} enabled lists={[]}>
        {(lists) => (
          <McpOpenEditor
            server={props.server}
            using={props.using}
            total={props.total}
            lists={lists}
            toolsKnown
            canEdit={props.canEdit}
            onIssue={props.onIssue}
            onDetail={props.onDetail}
          />
        )}
      </McpToolReads>
    </TeamViewingHostBinding>
  );
}

function McpOpenEditor(props: {
  readonly server: EnvironmentMcpServer;
  readonly using: readonly ProviderId[];
  readonly total: number;
  readonly lists: readonly ToolListQuery[];
  readonly toolsKnown: boolean;
  readonly canEdit: boolean;
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
  readonly onDetail: (line: string | null) => void;
}): ReactNode {
  const source = useConfigurationSource();
  const { putItem } = useConfigurationMcpServerMutations();
  const put = useConfigurationMcpServerSave(() => UNCHANGED_CREDENTIAL, false);
  // The draft and its baseline are one snapshot: a refreshed server replaces both or neither.
  const [baseline, setBaseline] = useState(props.server);
  // After a save settles saved or as a revision conflict, the next server replaces
  // the draft, edited or not.
  const [adoptNext, setAdoptNext] = useState(false);
  const initial = endpointInitial(baseline);
  const [endpoint, setEndpoint] = useState(initial);
  const groups = groupServerTools(baseline, props.using, props.lists);
  const draft = useToolDraft(groups);
  const endpointDirty = endpoint !== initial;
  const toolsDirty = toolDraftDirty(groups, draft.value, draft.edited);
  if (
    props.server !== baseline &&
    (adoptNext || !(endpointDirty || toolsDirty))
  ) {
    setBaseline(props.server);
    setEndpoint(endpointInitial(props.server));
    draft.reset();
    setAdoptNext(false);
  }
  const canDisableAll = groups.some(
    (group) =>
      draft.value[group.name] ||
      (!draft.edited.has(group.name) &&
        group.listed.some((entry) => entry.enabled)),
  );
  const ready = endpointReady(baseline, endpoint);
  const pending = put.isPending || putItem.isPending;
  const canSave =
    !pending && (toolsDirty || endpointDirty) && (!endpointDirty || ready);
  const { onDetail, toolsKnown } = props;
  const enabledCount = enabledInDraft(groups, draft.value);
  const line =
    toolsKnown && groups.length > 0 ? enabledToolsLine(enabledCount) : null;
  useEffect(() => {
    onDetail(line);
  }, [onDetail, line]);
  const save = (): void => {
    if (source.kind !== "pool" || !canSave) return;
    const item = baseline.item;
    // mcpServers.put writes the item's toggles itself. Sending the stored
    // toggles beside a parallel items.put loses whichever lands last.
    if (endpointDirty) {
      const request = endpointPutRequest(
        baseline,
        endpoint,
        source.environmentId,
      );
      const saved =
        request === null || !toolsDirty || item === null
          ? request
          : {
              ...request,
              request: {
                ...request.request,
                toolToggles: togglesFromDraft(
                  item.toolToggles,
                  groups,
                  draft.value,
                  draft.edited,
                ),
              },
            };
      if (saved !== null)
        put.mutate(saved, {
          onSuccess: (result) => {
            if (
              result.outcome === "saved" ||
              result.reason === "revision_conflict"
            )
              setAdoptNext(true);
            props.onIssue(
              typedWriteIssue(result, "Couldn't save this server."),
            );
          },
        });
    }
    if (toolsDirty && item !== null && !endpointDirty)
      putItem.mutate(
        {
          environmentId: source.environmentId,
          kind: "mcp_server",
          key: item.key,
          os: null,
          value: mcpItemValue(
            baseline,
            togglesFromDraft(
              item.toolToggles,
              groups,
              draft.value,
              draft.edited,
            ),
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
    <div className="flex flex-col gap-4 border-t border-border/60 px-3 py-4">
      <McpServerDetails
        server={baseline}
        endpoint={endpoint}
        using={props.using}
        total={props.total}
        toolCount={toolsKnown && groups.length > 0 ? groups.length : null}
        canEdit={props.canEdit}
        pending={pending}
        onEndpoint={setEndpoint}
      />
      <ToolReadNotices
        serverKey={baseline.item?.key ?? baseline.name}
        providers={props.using}
        lists={props.lists}
      />
      <McpToolGrid
        serverName={connectorDisplayName(baseline)}
        groups={groups}
        draft={draft.value}
        canEdit={props.canEdit}
        canDisableAll={canDisableAll}
        pending={pending}
        onToggle={draft.setTool}
        onEnableAll={() => draft.setAll(true)}
        onDisableAll={() => draft.setAll(false)}
      />
      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={!canSave} onClick={save}>
          Save changes
        </Button>
      </div>
    </div>
  );
}

function McpServerDetails(props: {
  readonly server: EnvironmentMcpServer;
  readonly endpoint: string;
  readonly using: readonly ProviderId[];
  readonly total: number;
  readonly toolCount: number | null;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onEndpoint: (value: string) => void;
}): ReactNode {
  const label = props.server.transport === "http" ? "Endpoint URL" : "Command";
  const fieldId = `mcp-endpoint-${props.server.serverId}`;
  return (
    <div className="flex flex-col gap-3 rounded-lg bg-foreground/5 p-4">
      <h3 className="text-ui-sm font-medium">Server details</h3>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={fieldId} variant="muted">
          {label}
        </Label>
        <Input
          id={fieldId}
          value={props.endpoint}
          disabled={!props.canEdit || props.pending}
          spellCheck={false}
          aria-label={`${label} for ${connectorDisplayName(props.server)}`}
          onChange={(event) => props.onEndpoint(event.target.value)}
          font="mono"
          size="xs"
        />
      </div>
      <p className="text-ui-xs text-muted-foreground">
        {serverDetailsMeta(
          props.server,
          props.using,
          props.total,
          props.toolCount,
        )}
      </p>
    </div>
  );
}

function serverDetailsMeta(
  server: EnvironmentMcpServer,
  using: readonly ProviderId[],
  total: number,
  toolCount: number | null,
): string {
  const names = using.map((id) => providerDisplayName(id));
  const phrase = providersPhrase(names, total);
  const parts: string[] = [server.transport];
  if (toolCount !== null) parts.push(toolCountPhrase(toolCount));
  parts.push(phrase);
  if (phrase === "all providers" && names.length > 0)
    parts.push(names.join(", "));
  return parts.join(" · ");
}

function endpointInitial(server: EnvironmentMcpServer): string {
  return server.transport === "http"
    ? (server.url ?? "")
    : (server.command ?? "");
}

function formForEndpoint(
  server: EnvironmentMcpServer,
  endpoint: string,
): McpServerForm {
  const form = initialMcpServerForm(server);
  if (server.transport === "http") return { ...form, url: endpoint };
  return { ...form, command: endpoint };
}

function endpointReady(
  server: EnvironmentMcpServer,
  endpoint: string,
): boolean {
  const form = formForEndpoint(server, endpoint);
  return mcpServerReady(form, UNCHANGED_CREDENTIAL);
}

function endpointPutRequest(
  server: EnvironmentMcpServer,
  endpoint: string,
  environmentId: string,
): McpServerSave | null {
  const form = formForEndpoint(server, endpoint);
  if (!mcpServerReady(form, UNCHANGED_CREDENTIAL)) return null;
  return mcpServerSave(form, server, environmentId);
}

function ToolReadNotices(props: {
  readonly serverKey: string;
  readonly providers: readonly ProviderId[];
  readonly lists: readonly ToolListQuery[];
}): ReactNode {
  return (
    <>
      {/* `isLoading`, not `isPending`: a read disabled on purpose (Antigravity's)
          with nothing cached stays pending for good, and the list keeps its
          slot so it lines up with `providers`. */}
      {props.lists.some((list) => list.isLoading) ? (
        <MutedAgentSpinner />
      ) : null}
      {props.lists.map((list, index) => {
        const providerId = props.providers.at(index);
        if (providerId === undefined) return null;
        return (
          <ToolReadNotice
            key={providerId}
            providerId={providerId}
            serverKey={props.serverKey}
            list={list}
          />
        );
      })}
    </>
  );
}

function ToolReadNotice(props: {
  readonly providerId: ProviderId;
  readonly serverKey: string;
  readonly list: ToolListQuery;
}): ReactNode {
  const label = providerDisplayName(props.providerId);
  const hostId = useAddressableHostId();
  if (props.list.isError && !props.list.isFetching)
    return (
      <TeamReadFailed
        message={`Couldn't read ${label}'s tools for this server.`}
        onRetry={() => retryToolRead(props.list, hostId)}
      />
    );
  if (
    props.list.data !== undefined &&
    !props.list.data.servers.some((server) => server.name === props.serverKey)
  )
    return (
      <p role="status" className="text-ui-xs text-muted-foreground">
        {`${label} hasn't listed this server's tools yet.`}
      </p>
    );
  return null;
}

function McpToolGrid(props: {
  readonly serverName: string;
  readonly groups: readonly McpToolGroup[];
  readonly draft: ToolDraft;
  readonly canEdit: boolean;
  readonly canDisableAll: boolean;
  readonly pending: boolean;
  readonly onToggle: (name: string, next: boolean) => void;
  readonly onEnableAll: () => void;
  readonly onDisableAll: () => void;
}): ReactNode {
  if (props.groups.length === 0) return null;
  const enabled = enabledInDraft(props.groups, props.draft);
  const total = props.groups.length;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ui-sm font-medium">
          {"Available tools "}
          <span className="font-normal text-muted-foreground">
            {`(${enabled} of ${total})`}
          </span>
        </h3>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!props.canEdit || props.pending || enabled === total}
            onClick={props.onEnableAll}
          >
            Enable all
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!props.canEdit || props.pending || !props.canDisableAll}
            onClick={props.onDisableAll}
          >
            Disable all
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {props.groups.map((group) => (
          <div
            key={group.name}
            className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-3 py-2"
          >
            <McpToolName name={group.name} />
            <Switch
              aria-label={`${props.serverName} ${group.name}`}
              checked={props.draft[group.name]}
              disabled={!props.canEdit || props.pending}
              onCheckedChange={(next) => props.onToggle(group.name, next)}
            />
          </div>
        ))}
      </div>
    </div>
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

function useToolDraft(groups: readonly McpToolGroup[]): {
  readonly value: ToolDraft;
  readonly edited: ReadonlySet<string>;
  readonly setTool: (name: string, next: boolean) => void;
  readonly setAll: (next: boolean) => void;
  readonly reset: () => void;
} {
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
    setValue(adoptToolDraft(groups, value, edited));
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

function enabledToolsLine(count: number): string {
  return count === 1 ? "1 tool enabled" : `${count} tools enabled`;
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
