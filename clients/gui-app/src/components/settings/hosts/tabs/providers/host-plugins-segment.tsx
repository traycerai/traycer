import {
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient, type Mutation } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostMethodVersionUnsatisfiedError,
  toHostRpcError,
  type HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { markRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import { Package, Plus, Trash2 } from "lucide-react";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
} from "@traycer/protocol/host";
import {
  providersPluginsMutateActionSchema,
  type ProviderNativeAccountSelector,
  type ProviderNativeScope,
  type ProviderPlugin,
  type ProviderPluginIconTheme,
  type ProviderPluginsCapabilities,
  type ProvidersPluginsMutateAction,
} from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { HostReadFailure } from "@/components/settings/host-scope/host-scope-gate";
import { AntigravityAccountScopeBar } from "@/components/settings/panels/antigravity-account-scope-bar";
import {
  antigravityAccountKey,
  type AntigravityAccountSelection,
  type AntigravityAccountTabContext,
} from "@/components/settings/panels/antigravity-account-selection";
import { ProviderEntryIcon } from "@/components/settings/panels/provider-entry-icon";
import {
  ProviderListSearch,
  ProviderListSearchEmptyState,
} from "@/components/settings/panels/provider-list-search";
import {
  filterProviderPlugins,
  isProviderListSearchActive,
} from "@/components/settings/panels/provider-list-search-filter";
import { registerSettingsEscapeConsumer } from "@/components/settings/settings-escape-consumers";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  useHostMutation,
  useHostQueryWithResponseMap,
} from "@/hooks/host/use-host-query";
import {
  isProviderNativeRpcError,
  mapNativeMutateToPluginsMutate,
  mapProvidersListToPluginIcon,
  mapProvidersListToPlugins,
  type PluginIconData,
  type PluginsListData,
} from "@/hooks/providers/native-response-map";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import {
  nativePluginIconParams,
  nativePluginsListParams,
  providersNativeQueryKeys,
} from "@/lib/query-keys/providers-native-query-keys";
import { cn } from "@/lib/utils";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import type { HostLiveReadiness } from "./use-host-live-readiness";

const PLUGIN_WRITE_FAILED = "Couldn't update plugins.";
const EMPTY_PLUGINS: readonly ProviderPlugin[] = [];

const SESSION_TOOLS_NOTICE =
  "Plugin tools may not appear in Traycer-launched sessions. They load for this provider's own CLI, but not for the session stream Traycer drives.";

function pluginCapabilityFlags(
  caps: ProviderPluginsCapabilities,
  effectiveScope: ProviderNativeScope,
): {
  readonly isReadOnly: boolean;
  readonly canAdd: boolean;
  readonly canRemove: boolean;
  readonly canEnableDisable: boolean;
} {
  const writableModes = caps.addModes.some(
    (mode) =>
      mode === "cli-source" ||
      mode === "marketplace" ||
      mode === "file-drop" ||
      mode === "patch",
  );
  const canRemove = caps.actionScopes.remove.includes(effectiveScope);
  const canEnableDisable =
    caps.actionScopes.setEnabled.includes(effectiveScope);
  const canAddAtScope = caps.actionScopes.add.includes(effectiveScope);
  const isReadOnly =
    caps.addModes.length === 0 ||
    (caps.addModes.length === 1 && caps.addModes[0] === "read-only") ||
    (!canRemove && !canEnableDisable && !(writableModes && canAddAtScope));
  const canAdd = !isReadOnly && writableModes && canAddAtScope;
  return { isReadOnly, canAdd, canRemove, canEnableDisable };
}

function HostPluginsNotices(props: {
  readonly showSessionNotice: boolean;
  readonly reloadHint: boolean;
  readonly openChatsApplyNextMessage: boolean;
  readonly localError: string | null;
}): ReactNode {
  return (
    <>
      {props.showSessionNotice ? (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-ui-xs text-warning-foreground">
          {SESSION_TOOLS_NOTICE}
        </div>
      ) : null}
      {props.reloadHint ? (
        <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-ui-xs text-muted-foreground">
          {props.openChatsApplyNextMessage
            ? "Plugin changes applied. Open agents that use this plugin setup pick them up with their next message. An agent that has to restart for a change stops its background work."
            : "Plugin changes applied. Restart the provider agent for them to take effect in active sessions."}
        </div>
      ) : null}
      {props.localError !== null ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive"
        >
          {props.localError}
        </div>
      ) : null}
    </>
  );
}

function HostPluginAddInlineForm(props: {
  readonly sourceDraft: string;
  readonly pending: boolean;
  readonly onChange: (value: string) => void;
  readonly onInstall: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const cancelRef = useRef(props.onCancel);
  useEffect(() => {
    cancelRef.current = props.onCancel;
  }, [props.onCancel]);
  useEffect(() => {
    inputRef.current?.focus();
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

  const trimmed = props.sourceDraft.trim();
  return (
    <div
      ref={containerRef}
      className="flex flex-col gap-2 rounded-lg border border-border/60 p-3"
    >
      <span className="text-ui-xs text-muted-foreground">
        Source (npm package, path, git URL, or plugin@marketplace)
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={inputRef}
          value={props.sourceDraft}
          onChange={(event) => props.onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !props.pending && trimmed.length > 0) {
              props.onInstall();
            }
          }}
          placeholder="plugin@marketplace or /path/to/plugin"
          aria-label="Plugin source"
          size="xs"
          autoComplete="off"
          spellCheck={false}
          disabled={props.pending}
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          size="sm"
          disabled={props.pending || trimmed.length === 0}
          onClick={props.onInstall}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Install
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={props.pending}
          onClick={props.onCancel}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

function useHostPluginIconDataUri(args: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
  readonly account: ProviderNativeAccountSelector | null;
  readonly plugin: ProviderPlugin;
}): string | null {
  const themeContext = use(ResolvedThemeContext);
  const resolvedTheme = themeContext?.resolvedTheme ?? "light";
  const theme: ProviderPluginIconTheme =
    args.plugin.hasDarkIcon === true && resolvedTheme === "dark"
      ? "dark"
      : "light";
  const requiresAccountFloor =
    args.account !== null || args.providerId === "antigravity";

  const iconQuery = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    PluginIconData
  >({
    cacheKeyIdentity: [
      "providers",
      "native",
      "pluginIcon",
      args.plugin.version,
    ],
    client: args.client,
    method: "providers.list",
    params: nativePluginIconParams({
      providerId: args.providerId,
      scope: args.scope,
      workspaceRoot: null,
      account: args.account,
      pluginId: args.plugin.id,
      theme,
    }),
    requiredHostMethodVersion: () =>
      requiresAccountFloor
        ? ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION
        : null,
    mapResponse: ({ response }) => mapProvidersListToPluginIcon({ response }),
    options: {
      enabled: args.plugin.hasIcon === true,
      staleTime: Infinity,
      poll: false,
    },
  });

  return iconQuery.data?.icon.dataUri ?? null;
}

function HostPluginRowActions(props: {
  readonly plugin: ProviderPlugin;
  readonly canEnableDisable: boolean;
  readonly canRemove: boolean;
  readonly isReadOnly: boolean;
  readonly pending: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly onRemove: () => void;
}): ReactNode {
  const { plugin, isReadOnly, pending } = props;
  const sourceBadge = plugin.source ?? null;
  return (
    <div className="flex max-w-1/2 min-w-0 items-center gap-2">
      {sourceBadge !== null ? (
        <TruncatedTextWithTooltip
          text={sourceBadge}
          className="min-w-0 truncate rounded bg-foreground/8 px-1.5 py-0.5 text-ui-xs text-muted-foreground"
        />
      ) : null}
      {props.canEnableDisable && !isReadOnly ? (
        <Switch
          checked={plugin.enabled}
          disabled={pending}
          onCheckedChange={props.onToggle}
          aria-label={
            plugin.enabled ? `Disable ${plugin.name}` : `Enable ${plugin.name}`
          }
        />
      ) : null}
      {props.canRemove && !isReadOnly ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          disabled={pending}
          onClick={props.onRemove}
          aria-label={`Remove ${plugin.name}`}
        >
          <Trash2 className="size-3.5" aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

function HostPluginRow(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly providerId: ProviderId;
  readonly scope: ProviderNativeScope;
  readonly account: ProviderNativeAccountSelector | null;
  readonly plugin: ProviderPlugin;
  readonly canEnableDisable: boolean;
  readonly canRemove: boolean;
  readonly isReadOnly: boolean;
  readonly pending: boolean;
  readonly reserveIconSpace: boolean;
  readonly onToggle: (enabled: boolean) => void;
  readonly onRemove: () => void;
}): ReactNode {
  const { plugin, pending } = props;
  const iconDataUri = useHostPluginIconDataUri({
    client: props.client,
    providerId: props.providerId,
    scope: props.scope,
    account: props.account,
    plugin,
  });
  const title = plugin.displayName ?? plugin.name;
  const subtitle =
    plugin.description !== null &&
    plugin.description !== undefined &&
    plugin.description.length > 0
      ? plugin.description
      : plugin.id;

  return (
    <li
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2.5",
        pending && "opacity-70",
      )}
    >
      <ProviderEntryIcon
        iconUrl={iconDataUri}
        reserveSpace={props.reserveIconSpace}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-ui-sm font-medium text-foreground">
            {title}
          </span>
          {plugin.version !== null ? (
            <TruncatedTextWithTooltip
              text={plugin.version}
              className="truncate text-ui-xs text-muted-foreground"
            />
          ) : null}
          {pending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </div>
        <p className="truncate text-ui-xs text-muted-foreground">{subtitle}</p>
      </div>
      <HostPluginRowActions
        plugin={plugin}
        canEnableDisable={props.canEnableDisable}
        canRemove={props.canRemove}
        isReadOnly={props.isReadOnly}
        pending={pending}
        onToggle={props.onToggle}
        onRemove={props.onRemove}
      />
    </li>
  );
}

function HostPluginsListSection(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly providerId: ProviderId;
  readonly account: ProviderNativeAccountSelector | null;
  readonly listLoading: boolean;
  readonly listError: boolean;
  readonly listFailure: HostRpcError | null;
  readonly plugins: readonly ProviderPlugin[];
  readonly unfilteredCount: number;
  readonly searchQuery: string;
  readonly searchActive: boolean;
  readonly isReadOnly: boolean;
  readonly canEnableDisable: boolean;
  readonly canRemove: boolean;
  readonly pendingIds: ReadonlySet<string>;
  readonly onToggle: (plugin: ProviderPlugin, enabled: boolean) => void;
  readonly onRequestRemove: (plugin: ProviderPlugin) => void;
}): ReactNode {
  if (props.listLoading) {
    return <MutedAgentSpinner />;
  }
  if (props.listError) {
    return (
      <HostReadFailure
        scope="picked"
        error={props.listFailure}
        form="notice"
        retry={null}
      >
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive">
          {props.listFailure?.message ?? "Couldn't load plugins."}
        </div>
      </HostReadFailure>
    );
  }
  if (props.unfilteredCount === 0) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border/60 px-4 py-8 text-center">
        <Package className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-ui-xs text-muted-foreground">
          {props.isReadOnly
            ? "No plugins installed."
            : "No plugins installed yet. Add one from a source or marketplace."}
        </p>
      </div>
    );
  }
  if (props.searchActive && props.plugins.length === 0) {
    return (
      <ProviderListSearchEmptyState
        query={props.searchQuery}
        resourceLabel="plugins"
      />
    );
  }
  const reserveIconSpace = props.plugins.some(
    (plugin) => plugin.hasIcon === true,
  );
  return (
    <ul className="flex flex-col gap-2">
      {props.plugins.map((plugin) => (
        <HostPluginRow
          key={plugin.id}
          client={props.client}
          providerId={props.providerId}
          scope="global"
          account={props.account}
          plugin={plugin}
          canEnableDisable={props.canEnableDisable}
          canRemove={props.canRemove}
          isReadOnly={props.isReadOnly || plugin.readOnly}
          pending={props.pendingIds.has(plugin.id)}
          reserveIconSpace={reserveIconSpace}
          onToggle={(enabled) => props.onToggle(plugin, enabled)}
          onRemove={() => props.onRequestRemove(plugin)}
        />
      ))}
    </ul>
  );
}

function resolvePluginsMutateRequiredVersion(args: {
  readonly requiresAccountFloor: boolean;
  readonly environmentId: string | null;
}) {
  if (args.requiresAccountFloor) {
    return ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION;
  }
  if (args.environmentId !== null) {
    return {
      method: "providers.nativeMutate" as const,
      version: { major: 1 as const, minor: 4 as const },
    };
  }
  return null;
}

function formatPluginsMutationError(error: HostRpcError): string {
  if (error instanceof HostMethodVersionUnsatisfiedError) {
    return "Changing plugins needs an updated host.";
  }
  return error.message;
}

function pluginTrackId(action: ProvidersPluginsMutateAction): string {
  return action.action === "add" ? `add:${action.source}` : action.id;
}

function pendingPluginId(mutation: Mutation): string {
  return pluginTrackId(
    providersPluginsMutateActionSchema.parse(mutation.state.variables),
  );
}

function writablePlugin(
  plugins: readonly ProviderPlugin[],
  target: ProviderPlugin,
): boolean {
  return plugins.some(
    (plugin) =>
      plugin.id === target.id &&
      !plugin.readOnly &&
      plugin.name === target.name &&
      plugin.source === target.source &&
      plugin.version === target.version,
  );
}

function checkPluginWrite(
  allowed: boolean,
  environmentId: string | null,
): void {
  try {
    if (!allowed) throw new Error(PLUGIN_WRITE_FAILED);
    if (environmentId !== null)
      cloudVerdictPreflight("providers.nativeMutate")();
  } catch (error) {
    throw markRequestNotSent(toHostRpcError(error, "providers.nativeMutate"));
  }
}

function useHostPluginsController(args: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly canAdd: boolean;
  readonly canRemove: boolean;
  readonly canToggle: boolean;
  readonly listId: string;
  readonly plugins: readonly ProviderPlugin[];
  readonly effectiveScope: ProviderNativeScope;
  readonly account: ProviderNativeAccountSelector | null;
  readonly requiresAccountFloor: boolean;
}) {
  const { client, environmentId, hostId, providerId, effectiveScope, account } =
    args;
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [sourceDraft, setSourceDraft] = useState("");
  const [reloadHint, setReloadHint] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ProviderPlugin | null>(null);
  if (
    removeTarget !== null &&
    (!args.canRemove || !writablePlugin(args.plugins, removeTarget))
  ) {
    setRemoveTarget(null);
  }
  const listParams = {
    providerId,
    scope: effectiveScope,
    workspaceRoot: null,
    account,
  };
  const listId = args.listId;
  const mutationKey = providersMutationKeys.pluginsMutate();
  const pendingIds = new Set(
    useMutationStateOf(
      {
        mutationKey,
        status: "pending",
        predicate: (mutation) => mutation.options.scope?.id === listId,
      },
      pendingPluginId,
    ),
  );

  const mayAdd = useLiveFlag(args.canAdd);
  const mayRemove = useLiveFlag(args.canRemove);
  const mayToggle = useLiveFlag(args.canToggle);
  const mayWrite = (action: ProvidersPluginsMutateAction): boolean => {
    if (action.action === "add") return mayAdd();
    if (action.action === "remove" ? !mayRemove() : !mayToggle()) return false;
    const pressed =
      action.action === "remove"
        ? removeTarget
        : args.plugins.find((plugin) => plugin.id === action.id);
    // A queued action can resume before React renders the preceding answer.
    const list = queryClient
      .getQueryCache()
      .get<PluginsListData>(listId)?.state;
    return (
      pressed?.id === action.id &&
      list?.status === "success" &&
      list.fetchStatus === "idle" &&
      !list.isInvalidated &&
      list.data !== undefined &&
      writablePlugin(list.data.plugins, pressed)
    );
  };

  const write = useHostMutation<
    HostRpcRegistry,
    "providers.nativeMutate",
    string,
    ProvidersPluginsMutateAction
  >({
    client,
    method: "providers.nativeMutate",
    mapVariables: (action) => {
      checkPluginWrite(mayWrite(action), environmentId);
      return {
        providerId,
        executableWriteGrant: null,
        expectedEnvironmentId: environmentId,
        ...(account !== null ? { account } : {}),
        mutation: {
          kind: "plugins",
          scope: effectiveScope,
          workspaceRoot: null,
          mutation: action,
        },
      };
    },
    requiredHostMethodVersion: () => resolvePluginsMutateRequiredVersion(args),
    options: {
      mutationKey,
      // Each answer replaces the entire list, so even different rows must
      // finish in order. Other hosts, providers and accounts stay independent.
      scope: { id: listId },
      onMutate: () => client.getActiveHostId() ?? hostId,
      onSuccess: async (response, action, targetHostId) => {
        const mapped = mapNativeMutateToPluginsMutate({ response });
        const queryKey = providersNativeQueryKeys.pluginsList(
          targetHostId,
          listParams,
        );
        await queryClient.cancelQueries({ queryKey, exact: true });
        queryClient.setQueryData<PluginsListData>(queryKey, mapped);
        void queryClient.invalidateQueries({
          predicate: (query) =>
            providersNativeQueryKeys.isPluginIconKey(
              targetHostId,
              query.queryKey,
            ),
        });
        setReloadHint(true);
        if (action.action === "add") {
          setSourceDraft("");
          setAddOpen(false);
        } else if (action.action === "remove") {
          setRemoveTarget(null);
        }
      },
      onError: async (error, action, targetHostId) => {
        if (action.action === "remove") setRemoveTarget(null);
        setLocalError(formatPluginsMutationError(error));
        if (
          isProviderNativeRpcError(error) &&
          error.nativeCode === "environment_mismatch"
        ) {
          await queryClient.invalidateQueries({
            predicate: (query) =>
              hostQueryKeys.matchesMethodOnAnyHost(
                query.queryKey,
                "environment.host.list",
              ),
          });
          return;
        }
        if (
          targetHostId === undefined ||
          hostWriteFailureOutcome(error, targetHostId) === "not-sent"
        ) {
          return;
        }
        // The host can fail listing after it writes. Keep the queue held until
        // a fresh read settles so the next row can be validated against it.
        const list = {
          queryKey: providersNativeQueryKeys.pluginsList(
            targetHostId,
            listParams,
          ),
          exact: true,
        };
        await queryClient.cancelQueries(list);
        await queryClient.invalidateQueries(list);
      },
    },
  });

  const runMutation = (action: ProvidersPluginsMutateAction): void => {
    const trackId = pluginTrackId(action);
    if (
      queryClient.isMutating({
        mutationKey,
        predicate: (mutation) =>
          mutation.options.scope?.id === listId &&
          pendingPluginId(mutation) === trackId,
      }) > 0
    )
      return;
    if (!mayWrite(action)) {
      if (action.action === "remove") setRemoveTarget(null);
      setLocalError(PLUGIN_WRITE_FAILED);
      return;
    }
    setLocalError(null);
    write.mutate(action);
  };

  return {
    addOpen,
    setAddOpen,
    sourceDraft,
    setSourceDraft,
    pendingIds,
    reloadHint,
    localError,
    setLocalError,
    removeTarget,
    setRemoveTarget,
    runMutation,
  };
}

function isUnsupportedAccountError(error: HostRpcError | null): boolean {
  return (
    error !== null &&
    isProviderNativeRpcError(error) &&
    error.nativeCode === "unsupported_action"
  );
}

function useHostPluginsListQuery(args: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly providerId: ProviderId;
  readonly effectiveScope: ProviderNativeScope;
  readonly account: ProviderNativeAccountSelector | null;
  readonly accountReady: boolean;
  readonly requiresAccountFloor: boolean;
}) {
  return useHostQueryWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    PluginsListData
  >({
    cacheKeyIdentity: ["providers", "native", "plugins"],
    client: args.client,
    method: "providers.list",
    params: nativePluginsListParams({
      providerId: args.providerId,
      scope: args.effectiveScope,
      workspaceRoot: null,
      account: args.account,
    }),
    requiredHostMethodVersion: () =>
      args.requiresAccountFloor
        ? ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION
        : null,
    mapResponse: ({ response }) => mapProvidersListToPlugins({ response }),
    options: {
      enabled: args.accountReady,
      staleTime: 30_000,
      poll: false,
    },
  });
}

function HostPluginsAddControlsSection(props: {
  readonly isCloudHost: boolean;
  readonly canEdit: boolean;
  readonly showAddButton: boolean;
  readonly addOpen: boolean;
  readonly sourceDraft: string;
  readonly pendingIds: ReadonlySet<string>;
  readonly onToggleOpen: () => void;
  readonly onChangeDraft: (value: string) => void;
  readonly onInstallSource: (trimmedSource: string) => void;
  readonly onCloseDraft: () => void;
}): ReactNode {
  const addTriggerRef = useRef<HTMLButtonElement | null>(null);
  const trimmedDraft = props.sourceDraft.trim();
  const addTrackId = pluginTrackId({ action: "add", source: trimmedDraft });
  const addPending =
    trimmedDraft.length > 0 && props.pendingIds.has(addTrackId);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-xs text-muted-foreground">
          Applies to every folder on this host.
        </p>
        {props.showAddButton ? (
          <Button
            ref={addTriggerRef}
            type="button"
            variant={props.isCloudHost ? "outline" : "default"}
            size="sm"
            disabled={!props.canEdit || props.pendingIds.size > 0}
            data-testid="host-add-plugin-button"
            onClick={props.onToggleOpen}
          >
            <Plus className="size-3.5" aria-hidden />
            Add plugin
          </Button>
        ) : null}
      </div>

      {props.addOpen && props.showAddButton && props.canEdit ? (
        <HostPluginAddInlineForm
          sourceDraft={props.sourceDraft}
          pending={addPending}
          onChange={props.onChangeDraft}
          onInstall={() => {
            if (trimmedDraft.length === 0) return;
            props.onInstallSource(trimmedDraft);
          }}
          onCancel={() => {
            if (addPending) return;
            props.onCloseDraft();
            queueMicrotask(() => addTriggerRef.current?.focus());
          }}
        />
      ) : null}
    </>
  );
}

function HostPluginRemoveConfirmDialog(props: {
  readonly canEdit: boolean;
  readonly removeTarget: ProviderPlugin | null;
  readonly pendingIds: ReadonlySet<string>;
  readonly onClearTarget: () => void;
  readonly onConfirmRemove: (plugin: ProviderPlugin) => void;
}): ReactNode {
  const target = props.removeTarget;
  // Hoisted out of JSX so `react/jsx-no-leaked-render` never widens booleans to `boolean | null`.
  const dialogOpen = props.canEdit && target !== null;
  const dialogPending = target !== null && props.pendingIds.has(target.id);
  return (
    <ConfirmDestructiveDialog
      blockedReason={null}
      open={dialogOpen}
      onOpenChange={(open) => {
        if (!open) props.onClearTarget();
      }}
      title="Remove plugin"
      description={
        target === null ? "" : `Remove “${target.name}” from this provider?`
      }
      cascadeSummary={null}
      actionLabel="Remove"
      isPending={dialogPending}
      onConfirm={() => {
        if (target === null) return;
        props.onConfirmRemove(target);
      }}
    />
  );
}

function resolvePluginsAccountAccess(
  providerId: ProviderId,
  antigravitySelection: AntigravityAccountSelection | null,
) {
  const account = antigravitySelection?.account ?? null;
  const requiresAccount = providerId === "antigravity";
  const accountReady = !requiresAccount || account !== null;
  const requiresAccountFloor = account !== null || requiresAccount;
  return { account, accountReady, requiresAccountFloor };
}

function HostPluginsOnlineBody(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly isCloudHost: boolean;
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly caps: ProviderPluginsCapabilities;
  readonly antigravityContext: AntigravityAccountTabContext | null;
  readonly antigravitySelection: AntigravityAccountSelection | null;
}): ReactNode {
  const {
    client,
    isCloudHost,
    environmentId,
    hostId,
    providerId,
    canEdit,
    caps,
    antigravityContext,
    antigravitySelection,
  } = props;
  const effectiveScope: ProviderNativeScope = "global";
  const { account, accountReady, requiresAccountFloor } =
    resolvePluginsAccountAccess(providerId, antigravitySelection);
  const capabilityFlags = pluginCapabilityFlags(caps, effectiveScope);

  const pluginsQuery = useHostPluginsListQuery({
    client,
    providerId,
    effectiveScope,
    account,
    accountReady,
    requiresAccountFloor,
  });

  const plugins = pluginsQuery.data?.plugins ?? EMPTY_PLUGINS;
  const showAddButton =
    capabilityFlags.canAdd &&
    accountReady &&
    !isUnsupportedAccountError(pluginsQuery.error);
  const isReadOnly = !canEdit || !accountReady || capabilityFlags.isReadOnly;
  const canRemove =
    !isReadOnly && capabilityFlags.canRemove && !pluginsQuery.isError;
  const controller = useHostPluginsController({
    client,
    environmentId,
    hostId,
    providerId,
    canAdd: canEdit && showAddButton,
    canRemove,
    canToggle: !isReadOnly && capabilityFlags.canEnableDisable,
    listId: pluginsQuery.entryHash,
    plugins,
    effectiveScope,
    account,
    requiresAccountFloor,
  });
  const [searchQuery, setSearchQuery] = useState("");

  const filteredPlugins = useMemo(
    () => filterProviderPlugins(plugins, searchQuery),
    [plugins, searchQuery],
  );
  const searchActive = isProviderListSearchActive(searchQuery);
  // Hoisted out of JSX so `react/jsx-no-leaked-render` never widens booleans to `boolean | null`.
  const listLoading = accountReady && pluginsQuery.isPending;

  return (
    <div className="flex flex-col gap-3" data-testid="host-plugins-segment">
      {antigravityContext !== null && antigravitySelection !== null ? (
        <AntigravityAccountScopeBar
          context={antigravityContext}
          selection={antigravitySelection}
          surfaceLabel="plugins"
          listOnly={!canEdit}
        />
      ) : null}

      <HostPluginsNotices
        showSessionNotice={caps.traycerSessionToolsNotice}
        reloadHint={controller.reloadHint}
        openChatsApplyNextMessage={caps.openChatsApplyNextMessage === true}
        localError={controller.localError}
      />

      <HostPluginsAddControlsSection
        isCloudHost={isCloudHost}
        canEdit={canEdit}
        showAddButton={showAddButton}
        addOpen={controller.addOpen}
        sourceDraft={controller.sourceDraft}
        pendingIds={controller.pendingIds}
        onToggleOpen={() => controller.setAddOpen((prev) => !prev)}
        onChangeDraft={controller.setSourceDraft}
        onInstallSource={(source) =>
          controller.runMutation({ action: "add", source })
        }
        onCloseDraft={() => {
          controller.setAddOpen(false);
          controller.setSourceDraft("");
        }}
      />

      {plugins.length > 0 || searchActive ? (
        <ProviderListSearch
          query={searchQuery}
          onQueryChange={setSearchQuery}
          resultCount={filteredPlugins.length}
          resourceLabel="plugins"
        />
      ) : null}

      <HostPluginsListSection
        client={client}
        providerId={providerId}
        account={account}
        listLoading={listLoading}
        listError={pluginsQuery.isError}
        listFailure={pluginsQuery.error}
        plugins={filteredPlugins}
        unfilteredCount={plugins.length}
        searchQuery={searchQuery}
        searchActive={searchActive}
        isReadOnly={isReadOnly}
        canEnableDisable={capabilityFlags.canEnableDisable}
        canRemove={canRemove}
        pendingIds={controller.pendingIds}
        onToggle={(plugin, enabled) =>
          controller.runMutation({
            action: "setEnabled",
            id: plugin.id,
            enabled,
          })
        }
        onRequestRemove={(plugin) => {
          controller.setLocalError(null);
          controller.setRemoveTarget(plugin);
        }}
      />

      <HostPluginRemoveConfirmDialog
        canEdit={canRemove}
        removeTarget={controller.removeTarget}
        pendingIds={controller.pendingIds}
        onClearTarget={() => controller.setRemoveTarget(null)}
        onConfirmRemove={(target) =>
          controller.runMutation({ action: "remove", id: target.id })
        }
      />
    </div>
  );
}

function UnsupportedPluginsCard(): ReactNode {
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border border-border/60 p-4"
      data-testid="host-plugins-segment"
    >
      <div className="text-ui-sm font-medium text-foreground">Plugins</div>
      <p className="text-ui-xs text-muted-foreground">
        This provider does not support plugins.
      </p>
    </div>
  );
}

export function HostPluginsSegment(props: {
  readonly isCloudHost: boolean;
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly readiness: HostLiveReadiness;
  readonly liveState: ProviderCliState | null;
  readonly liveStateLoading: boolean;
  readonly antigravityContext: AntigravityAccountTabContext | null;
  readonly antigravitySelection: AntigravityAccountSelection | null;
}): ReactNode {
  const { readiness, liveState, liveStateLoading } = props;

  // Strictly host-live: never dial offline hosts or wake suspended sandboxes.
  if (!readiness.liveReadable || readiness.client === null) {
    return (
      <div
        className="rounded-lg border border-border/60 p-4 text-ui-xs text-muted-foreground"
        data-testid="host-plugins-offline-note"
      >
        {readiness.offlineNote ??
          "Host is offline. Plugins load when this host is online."}
      </div>
    );
  }

  if (liveState === null) {
    if (liveStateLoading) {
      return (
        <div data-testid="host-plugins-segment">
          <MutedAgentSpinner />
        </div>
      );
    }
    return <UnsupportedPluginsCard />;
  }

  const caps = liveState.nativeCapabilities.plugins;
  if (caps === null || !caps.actionScopes.list.includes("global")) {
    return <UnsupportedPluginsCard />;
  }

  return (
    <HostPluginsOnlineBody
      key={`${props.environmentId ?? ""}\0${props.hostId}\0${props.providerId}\0${antigravityAccountKey(props.antigravityContext)}`}
      client={readiness.client}
      isCloudHost={props.isCloudHost}
      environmentId={props.environmentId}
      hostId={props.hostId}
      providerId={props.providerId}
      canEdit={props.canEdit}
      caps={caps}
      antigravityContext={props.antigravityContext}
      antigravitySelection={props.antigravitySelection}
    />
  );
}
