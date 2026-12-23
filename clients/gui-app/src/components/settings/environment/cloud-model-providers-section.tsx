import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { ListFilter, Search } from "lucide-react";
import type { EnvironmentConfigurationItemWriteResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import type { ModelProviderAuthResult } from "@traycer/protocol/host/provider-native-schemas";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import {
  environmentPath,
  errorBodyCode,
  isSuccess,
  sendSettings,
  settingsRefusal,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import type {
  HostOverrideRow,
  HostOverrideSummaryHostRead,
  HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import type {
  ModelProviderKeyAddress,
  ModelProviderKeyChangeAnswer,
  ModelProviderKeyRead,
} from "@traycer-clients/shared/environment/model-provider-keys";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  hostOverrideMutationKeys,
  hostOverrideQueryKeys,
} from "@/lib/query-keys/host-override-keys";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  OVERRIDE_WRITE_FAILED,
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import {
  MODEL_PROVIDER_KEY_FAILED,
  useModelProviderKeyMutation,
  useModelProviderKeysQuery,
} from "@/hooks/environment/use-model-provider-keys";
import {
  ENVIRONMENT_ITEM_WRITE_FAILED,
  modelProviderConfigValueSchema,
  readModelProviderHidden,
  usePutProviderEnvironmentItemMutation,
} from "@/hooks/environment/use-provider-environment-items";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { invalidateAfterModelProviderMutation } from "@/hooks/providers/model-provider-invalidations";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { redactLogText } from "@/lib/logger";
import { modelProviderAuthErrorMessage } from "@/lib/providers/model-provider-error-copy";
import { providersMutationKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { useCanEditConfigurationNow } from "./configuration-source";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import type { ConfigurationWriteIssue } from "./configuration-write-issue";
import { useConfigurationName } from "./team-pick-label";
import { UsedByHostsLabel } from "./environment-host-controls";
import {
  HostValueSource,
  UseDefaultButton,
  type HostValueSourceKind,
} from "./host-value-source";
import {
  diffingHostIdsFor,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";
import { TeamReadFailed } from "./team-read-failed";

export type ModelProvidersFilterMode = "all" | "connected" | "available";

interface KnownModelProvider {
  readonly id: string;
  readonly name: string;
}

const KNOWN_OPENCODE_MODEL_PROVIDERS: readonly KnownModelProvider[] = [
  { id: "anthropic", name: "Anthropic" },
  { id: "openai", name: "OpenAI" },
  { id: "google", name: "Google" },
  { id: "openrouter", name: "OpenRouter" },
  { id: "mistral", name: "Mistral" },
  { id: "groq", name: "Groq" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "xai", name: "xAI" },
  { id: "amazon-bedrock", name: "Amazon Bedrock" },
  { id: "azure", name: "Azure" },
  { id: "google-vertex", name: "Google Vertex" },
  { id: "togetherai", name: "Together AI" },
  { id: "fireworks-ai", name: "Fireworks AI" },
  { id: "perplexity", name: "Perplexity" },
  { id: "cohere", name: "Cohere" },
];

export interface HostNativeModelProvider {
  readonly id: string;
  readonly name: string;
  readonly sourceLabel: string;
  readonly canDisconnect: boolean;
  readonly configDeclaredCustom: boolean;
}

export type CloudModelProvidersMode =
  | {
      readonly kind: "environment";
      readonly hosts: readonly EnvironmentOverrideHost[];
      readonly summary: readonly HostOverrideSummaryHostRead[] | undefined;
    }
  | {
      readonly kind: "host";
      readonly hostId: string;
      readonly hostDisplayName: string;
      readonly environmentName: string;
      readonly overrides: readonly HostOverrideRow[];
      readonly focusKey: string | null;
      readonly overridesReady: boolean;
      /** Live local-native OpenCode providers (OAuth / API / env vars) when host is online. */
      readonly nativeProviders: readonly HostNativeModelProvider[];
      readonly nativeDiscovery: "loading" | "ready" | "unavailable";
      /** Live host client when online/awake; null when offline or suspended (never dials/wakes). */
      readonly liveClient: HostClient<HostRpcRegistry> | null;
      /** Non-null when the host is offline or suspended and native discovery is skipped. */
      readonly offlineNote: string | null;
    };

interface NativeRowError {
  readonly modelProviderId: string;
  readonly message: string;
}

function nativeDisconnectDescription(
  target: HostNativeModelProvider | null,
  providerLabel: string,
): string {
  if (target === null) return "";
  if (target.configDeclaredCustom) {
    return `Disconnect ${target.name}? Its declaration stays in ${providerLabel}'s config file, so you can turn it back on later.`;
  }
  return `Remove the stored ${target.name} credential from ${providerLabel}? If an environment variable or config file also provides it, ${target.name} keeps working from that source.`;
}

function nativeDisconnectRowError(
  modelProviderId: string,
  result: ModelProviderAuthResult,
): NativeRowError | null {
  if (result.kind === "error") {
    return {
      modelProviderId,
      message: redactLogText(
        modelProviderAuthErrorMessage(result.code, result.detail),
      ),
    };
  }
  if (result.kind === "unsupported") {
    return {
      modelProviderId,
      message: redactLogText(
        result.reason ??
          "Removing this credential isn't available on this host.",
      ),
    };
  }
  return null;
}

function resolveHostModelProviderHidden(
  overrideRow: HostOverrideRow | null,
): boolean | null {
  if (overrideRow === null) return null;
  const parsed = modelProviderConfigValueSchema.safeParse(overrideRow.value);
  return parsed.success ? parsed.data.hidden : null;
}

function ConnectedRowTrailingAction(props: {
  readonly mode: CloudModelProvidersMode;
  readonly entryName: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly nativeRemovingId: string | null;
  readonly hasHostOverride: boolean;
  readonly shown: boolean;
  readonly environmentShown: boolean;
  readonly removableNative: HostNativeModelProvider | null;
  readonly onDisconnect: () => void;
  readonly onResetHostOverride: () => void;
  readonly onRequestNativeRemove: (target: HostNativeModelProvider) => void;
}): ReactNode {
  const {
    mode,
    entryName,
    canEdit,
    pending,
    nativeRemovingId,
    hasHostOverride,
    removableNative,
  } = props;
  if (mode.kind === "environment") {
    return (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending || !canEdit}
        aria-label={`Disconnect ${entryName}`}
        onClick={props.onDisconnect}
      >
        Disconnect
      </Button>
    );
  }
  if (!canEdit) return null;
  if (!hasHostOverride && removableNative === null) return null;
  return (
    <>
      {hasHostOverride ? (
        <UseDefaultButton
          hostName={mode.hostDisplayName}
          environmentName={mode.environmentName}
          settingName={`Show ${entryName} in Traycer`}
          current={{ text: props.shown ? "On" : "Off", mono: false }}
          fallback={{
            text: props.environmentShown ? "On" : "Off",
            mono: false,
          }}
          confirmLabel={`Turn ${props.environmentShown ? "on" : "off"} for ${mode.hostDisplayName}`}
          disabled={pending}
          onConfirm={props.onResetHostOverride}
        />
      ) : null}
      {removableNative !== null ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={pending || nativeRemovingId !== null}
          aria-label={`Remove ${entryName}`}
          onClick={() => props.onRequestNativeRemove(removableNative)}
        >
          {nativeRemovingId === removableNative.id ? (
            <MutedAgentSpinner />
          ) : null}
          Remove
        </Button>
      ) : null}
    </>
  );
}

function resolveConfirmedNativeOnly(args: {
  readonly entryId: string;
  readonly sharedKeysReady: boolean;
  readonly connectedKeyIds: ReadonlySet<string>;
  readonly nativeById: ReadonlyMap<string, HostNativeModelProvider>;
}): HostNativeModelProvider | null {
  if (!args.sharedKeysReady || args.connectedKeyIds.has(args.entryId)) {
    return null;
  }
  return args.nativeById.get(args.entryId) ?? null;
}

function resolveConnectedRowView(args: {
  readonly entryId: string;
  readonly providerId: ProviderId;
  readonly harnessId: string;
  readonly items: readonly ConfigurationItem[];
  readonly sharedKeysReady: boolean;
  readonly connectedKeyIds: ReadonlySet<string>;
  readonly nativeById: ReadonlyMap<string, HostNativeModelProvider>;
  readonly overrideRow: HostOverrideRow | null;
  readonly mode: CloudModelProvidersMode;
}) {
  const key = `${args.harnessId}:${args.entryId}`;
  const envRead = readModelProviderHidden(
    args.items,
    args.providerId,
    args.entryId,
  );
  const hostHidden = resolveHostModelProviderHidden(args.overrideRow);
  const shown = !(hostHidden ?? envRead.hidden);
  const unconfirmedNative = args.connectedKeyIds.has(args.entryId)
    ? null
    : (args.nativeById.get(args.entryId) ?? null);
  const confirmedNativeOnly = resolveConfirmedNativeOnly({
    entryId: args.entryId,
    sharedKeysReady: args.sharedKeysReady,
    connectedKeyIds: args.connectedKeyIds,
    nativeById: args.nativeById,
  });
  const sourceLabel =
    unconfirmedNative !== null ? unconfirmedNative.sourceLabel : "API key";
  const removableNative =
    args.mode.kind === "host" &&
    args.mode.liveClient !== null &&
    confirmedNativeOnly !== null &&
    confirmedNativeOnly.canDisconnect
      ? confirmedNativeOnly
      : null;
  const isOverridden = args.mode.kind === "host" && hostHidden !== null;
  const hasHostOverride = isOverridden && args.overrideRow !== null;
  const showHostAccent = isOverridden || confirmedNativeOnly !== null;
  const diffingIds =
    args.mode.kind === "environment"
      ? diffingHostIdsFor(args.mode.summary, {
          kinds: ["model_provider_config"],
          exactKey: key,
          keyPrefix: null,
          keys: null,
          envOs: null,
        })
      : [];
  return {
    key,
    shown,
    environmentShown: !envRead.hidden,
    hostOnly: confirmedNativeOnly !== null,
    sourceLabel,
    hasHostOverride,
    removableNative,
    showHostAccent,
    diffingIds,
  };
}

function rowSourceKind(
  hostOnly: boolean,
  hasHostOverride: boolean,
): HostValueSourceKind {
  if (hostOnly) return "host-only";
  return hasHostOverride ? "overridden" : "inherited";
}

function ConnectedModelProviderRow(props: {
  readonly entry: KnownModelProvider;
  readonly providerId: ProviderId;
  readonly harnessId: string;
  readonly items: readonly ConfigurationItem[];
  readonly sharedKeysReady: boolean;
  readonly connectedKeyIds: ReadonlySet<string>;
  readonly nativeById: ReadonlyMap<string, HostNativeModelProvider>;
  readonly overrideRow: HostOverrideRow | null;
  readonly mode: CloudModelProvidersMode;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly nativeRemovingId: string | null;
  readonly writingKey: string | null;
  readonly rowErrorMessage: string | null;
  readonly onRegisterRow: (id: string, node: HTMLLIElement | null) => void;
  readonly onToggleVisibility: (id: string, shown: boolean) => void;
  readonly onDisconnect: (id: string) => void;
  readonly onResetOverride: (key: string, revision: string) => void;
  readonly onRequestNativeRemove: (target: HostNativeModelProvider) => void;
}): ReactNode {
  const {
    entry,
    providerId,
    overrideRow,
    mode,
    canEdit,
    pending,
    nativeRemovingId,
    rowErrorMessage,
  } = props;
  const {
    key,
    shown,
    environmentShown,
    hostOnly,
    sourceLabel,
    hasHostOverride,
    removableNative,
    showHostAccent,
    diffingIds,
  } = resolveConnectedRowView({
    entryId: entry.id,
    providerId,
    harnessId: props.harnessId,
    items: props.items,
    sharedKeysReady: props.sharedKeysReady,
    connectedKeyIds: props.connectedKeyIds,
    nativeById: props.nativeById,
    overrideRow,
    mode,
  });

  return (
    <li
      ref={(node) => props.onRegisterRow(entry.id, node)}
      tabIndex={-1}
      data-host-override-row={showHostAccent ? "" : undefined}
      className={cn(
        "flex flex-col gap-1.5 px-3 py-2.5",
        showHostAccent && "pl-4",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/60 text-ui-xs font-semibold text-foreground">
            {entry.name.slice(0, 1).toUpperCase()}
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-ui-sm font-medium text-foreground">
              {entry.name}
            </span>
            <span className="text-ui-xs text-muted-foreground">
              {entry.id} · {sourceLabel}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {props.writingKey === key ? <MutedAgentSpinner /> : null}
          <Switch
            checked={shown}
            disabled={pending || !canEdit}
            aria-label={`Show ${entry.name} in Traycer`}
            onCheckedChange={(checked) =>
              props.onToggleVisibility(entry.id, checked)
            }
          />
          <ConnectedRowTrailingAction
            mode={mode}
            entryName={entry.name}
            canEdit={canEdit}
            pending={pending}
            nativeRemovingId={nativeRemovingId}
            hasHostOverride={hasHostOverride}
            shown={shown}
            environmentShown={environmentShown}
            removableNative={removableNative}
            onDisconnect={() => props.onDisconnect(entry.id)}
            onResetHostOverride={() => {
              if (overrideRow !== null) {
                props.onResetOverride(key, overrideRow.revision);
              }
            }}
            onRequestNativeRemove={props.onRequestNativeRemove}
          />
        </div>
      </div>
      {mode.kind === "environment" ? (
        <div>
          <UsedByHostsLabel
            hosts={mode.hosts}
            diffingHostIds={mode.summary === undefined ? null : diffingIds}
            row={null}
            className={undefined}
          />
        </div>
      ) : null}
      {mode.kind === "host" ? (
        <HostValueSource
          kind={rowSourceKind(hostOnly, hasHostOverride)}
          environmentName={mode.environmentName}
          className={undefined}
        />
      ) : null}
      {rowErrorMessage !== null ? (
        <p role="alert" className="text-ui-xs text-destructive">
          {rowErrorMessage}
        </p>
      ) : null}
    </li>
  );
}

function AvailableConnectInlineForm(props: {
  readonly entryName: string;
  readonly keyDraft: string;
  readonly pending: boolean;
  readonly keyPending: boolean;
  readonly saveDisabled: boolean;
  readonly onKeyDraftChange: (value: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const environmentName = useConfigurationName();
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        ref={inputRef}
        type="password"
        value={props.keyDraft}
        onChange={(event) => props.onKeyDraftChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") props.onSave();
        }}
        placeholder={`Paste your ${props.entryName} API key`}
        aria-label={`${props.entryName} API key`}
        autoComplete="off"
        size="sm"
        font="mono"
        disabled={props.pending}
        className="flex-1"
      />
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="max-w-full min-w-0 shrink"
        disabled={props.saveDisabled}
        onClick={props.onSave}
      >
        {props.keyPending ? <MutedAgentSpinner /> : null}
        <span className="truncate">Save for {environmentName}</span>
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={props.onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function AvailableModelProviderRow(props: {
  readonly entry: KnownModelProvider;
  readonly isEnvironmentMode: boolean;
  readonly isConnecting: boolean;
  readonly keyDraft: string;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly keyPending: boolean;
  readonly onToggleConnect: () => void;
  readonly onKeyDraftChange: (value: string) => void;
  readonly onSave: () => void;
  readonly onCancel: () => void;
}): ReactNode {
  const { entry, isEnvironmentMode, isConnecting, keyDraft, canEdit, pending } =
    props;
  const saveDisabled = !canEdit || pending || keyDraft.trim().length === 0;
  return (
    <li className="flex flex-col gap-2 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border/60 text-ui-xs font-semibold text-foreground">
            {entry.name.slice(0, 1).toUpperCase()}
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-ui-sm font-medium text-foreground">
              {entry.name}
            </span>
            <span className="text-ui-xs text-muted-foreground">{entry.id}</span>
          </div>
        </div>
        {isEnvironmentMode ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={pending || !canEdit}
            aria-label={`Connect ${entry.name}`}
            onClick={props.onToggleConnect}
          >
            Connect
          </Button>
        ) : null}
      </div>
      {isConnecting && isEnvironmentMode ? (
        <AvailableConnectInlineForm
          entryName={entry.name}
          keyDraft={keyDraft}
          pending={pending}
          keyPending={props.keyPending}
          saveDisabled={saveDisabled}
          onKeyDraftChange={props.onKeyDraftChange}
          onSave={props.onSave}
          onCancel={props.onCancel}
        />
      ) : null}
    </li>
  );
}

function ModelProvidersSearchFilterToolbar(props: {
  readonly query: string;
  readonly filter: ModelProvidersFilterMode;
  readonly onQueryChange: (value: string) => void;
  readonly onFilterChange: (next: ModelProvidersFilterMode) => void;
}): ReactNode {
  const filterLabel =
    props.filter === "all"
      ? "Filter model providers"
      : `Filter model providers, showing ${props.filter}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="text"
          value={props.query}
          onChange={(event) => props.onQueryChange(event.target.value)}
          placeholder="Search model providers"
          aria-label="Search model providers"
          autoComplete="off"
          spellCheck={false}
          size="sm"
          className="pl-8"
          data-testid="model-providers-search-input"
        />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={filterLabel}
            data-testid="model-providers-filter-button"
          >
            <ListFilter className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>Show</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={props.filter}
            onValueChange={(next) => {
              if (
                next === "all" ||
                next === "connected" ||
                next === "available"
              ) {
                props.onFilterChange(next);
              }
            }}
          >
            <DropdownMenuRadioItem value="all">All</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="connected">
              Connected
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="available">
              Available
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

interface NativeModelProviderRemoveGate {
  readonly harnessId: string;
  readonly canEdit: boolean;
  readonly sharedKeysReady: boolean;
  readonly keysQueryKey: QueryKey;
  readonly renderedKeysData: readonly ModelProviderKeyRead[] | undefined;
  readonly renderedDataUpdatedAt: number;
  readonly mode: CloudModelProvidersMode;
  readonly connectedKeyIds: ReadonlySet<string>;
  readonly nativeById: ReadonlyMap<string, HostNativeModelProvider>;
}

function hasLiveSharedModelProviderKey(
  rows: readonly ModelProviderKeyRead[],
  harnessId: string,
  modelProviderId: string,
): boolean {
  return rows.some(
    (row) =>
      row.harnessId === harnessId && row.modelProviderId === modelProviderId,
  );
}

function sameModelProviderKeyRows(
  left: readonly ModelProviderKeyRead[],
  right: readonly ModelProviderKeyRead[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let idx = 0; idx < left.length; idx += 1) {
    const leftRow = left[idx];
    const rightRow = right[idx];
    if (
      leftRow.harnessId !== rightRow.harnessId ||
      leftRow.modelProviderId !== rightRow.modelProviderId
    ) {
      return false;
    }
  }
  return true;
}

function areSharedKeysSettledWithoutId(args: {
  readonly queryClient: QueryClient;
  readonly keysQueryKey: QueryKey;
  readonly renderedKeysData: readonly ModelProviderKeyRead[] | undefined;
  readonly renderedDataUpdatedAt: number;
  readonly harnessId: string;
  readonly modelProviderId: string;
}): boolean {
  const liveKeysState = args.queryClient.getQueryState<
    readonly ModelProviderKeyRead[]
  >(args.keysQueryKey);
  const liveKeysData = liveKeysState?.data;
  return (
    liveKeysState !== undefined &&
    liveKeysState.status === "success" &&
    liveKeysState.fetchStatus !== "fetching" &&
    !liveKeysState.isInvalidated &&
    liveKeysData !== undefined &&
    args.renderedKeysData !== undefined &&
    liveKeysState.dataUpdatedAt === args.renderedDataUpdatedAt &&
    sameModelProviderKeyRows(liveKeysData, args.renderedKeysData) &&
    !hasLiveSharedModelProviderKey(
      liveKeysData,
      args.harnessId,
      args.modelProviderId,
    )
  );
}

type CreateModelProviderKeyAnswer =
  | { readonly outcome: "saved" }
  | { readonly outcome: "conflict" }
  | { readonly outcome: "forbidden" };

interface ModelProviderKeyCreatePress {
  readonly cloud: EnvironmentCloud | null;
  readonly mayWrite: () => boolean;
}

async function createModelProviderKey(
  cloud: EnvironmentCloud,
  address: ModelProviderKeyAddress,
  apiKey: string,
): Promise<CreateModelProviderKeyAnswer> {
  const path = `${environmentPath(address.environmentId)}/model-provider-keys/${encodeURIComponent(address.harnessId)}/${encodeURIComponent(address.modelProviderId)}`;
  const answer = await sendSettings(cloud, "PUT", path, {
    key: apiKey,
    onlyIfAbsent: true,
  });
  if (
    answer.status === 409 &&
    errorBodyCode(answer.body) === "provider_key_present"
  ) {
    return { outcome: "conflict" };
  }
  if (answer.status === 403) return { outcome: "forbidden" };
  if (!isSuccess(answer)) throw settingsRefusal(answer);
  return { outcome: "saved" };
}

function useCreateModelProviderKeyMutation(
  readApiKey: () => string,
): UseMutationResult<
  CreateModelProviderKeyAnswer,
  Error,
  ModelProviderKeyAddress
> {
  const source = useEnvironmentCloud();
  const mayWrite = useCanEditConfigurationNow();
  const queries = useQueryClient();
  return usePressCapturedMutation(
    (): ModelProviderKeyCreatePress => ({
      cloud: source === null ? null : source(),
      mayWrite,
    }),
    {
      mutationKey: hostOverrideMutationKeys.modelProviderKey(),
      mutationFn: async (address, captured) => {
        const apiKey = readApiKey();
        if (captured.cloud === null || !captured.mayWrite()) {
          throw new Error(MODEL_PROVIDER_KEY_FAILED);
        }
        try {
          return await createModelProviderKey(captured.cloud, address, apiKey);
        } finally {
          await queries.invalidateQueries({
            queryKey: hostOverrideQueryKeys.environment(address.environmentId),
          });
        }
      },
    },
  );
}

function isNativeModelProviderRemovableNow(
  gate: NativeModelProviderRemoveGate,
  targetId: string,
): boolean {
  if (
    !gate.canEdit ||
    !gate.sharedKeysReady ||
    gate.mode.kind !== "host" ||
    gate.mode.liveClient === null
  ) {
    return false;
  }
  const confirmed = resolveConfirmedNativeOnly({
    entryId: targetId,
    sharedKeysReady: gate.sharedKeysReady,
    connectedKeyIds: gate.connectedKeyIds,
    nativeById: gate.nativeById,
  });
  return confirmed !== null && confirmed.canDisconnect;
}

function useNativeModelProviderRemove(
  args: NativeModelProviderRemoveGate & { readonly providerId: ProviderId },
) {
  const { mode, providerId } = args;
  const queryClient = useQueryClient();
  const [nativeRemoveTarget, setNativeRemoveTarget] =
    useState<HostNativeModelProvider | null>(null);
  const [nativeRowError, setNativeRowError] = useState<NativeRowError | null>(
    null,
  );
  const nativeRemoveInFlightRef = useRef(false);

  const liveGateRef = useRef<NativeModelProviderRemoveGate>(args);
  useLayoutEffect(() => {
    liveGateRef.current = args;
    return () => {
      liveGateRef.current = { ...args, canEdit: false };
    };
  });

  const client = mode.kind === "host" ? mode.liveClient : null;
  const canRemove = (id: string): boolean => {
    const gate = liveGateRef.current;
    return (
      isNativeModelProviderRemovableNow(gate, id) &&
      areSharedKeysSettledWithoutId({
        queryClient,
        keysQueryKey: gate.keysQueryKey,
        renderedKeysData: gate.renderedKeysData,
        renderedDataUpdatedAt: gate.renderedDataUpdatedAt,
        harnessId: gate.harnessId,
        modelProviderId: id,
      })
    );
  };
  const remove = useHostMutation<
    HostRpcRegistry,
    "providers.modelProviderAuth",
    { readonly hostId: string | null },
    HostNativeModelProvider
  >({
    // The press captures the client. Eligibility can still change before dispatch.
    client: (target) => (canRemove(target.id) ? client : null),
    method: "providers.modelProviderAuth",
    mapVariables: (target) => ({
      providerId,
      action: { action: "disconnect", modelProviderId: target.id },
    }),
    options: {
      mutationKey: providersMutationKeys.modelProviderAuth(),
      onMutate: () => ({
        hostId:
          client?.getActiveHostId() ??
          (mode.kind === "host" ? mode.hostId : null),
      }),
      onSuccess: async (data, target, context) => {
        if (data.result.kind === "done" || target.configDeclaredCustom) {
          await invalidateAfterModelProviderMutation({
            queryClient,
            hostId: context.hostId,
            providerId,
          });
        }
        setNativeRowError(nativeDisconnectRowError(target.id, data.result));
      },
      onError: (error) =>
        toastFromHostError(error, "Couldn't remove model provider."),
      onSettled: () => {
        nativeRemoveInFlightRef.current = false;
        setNativeRemoveTarget(null);
      },
    },
  });

  const confirmNativeRemove = (): void => {
    if (nativeRemoveTarget === null || nativeRemoveInFlightRef.current) {
      return;
    }
    if (!canRemove(nativeRemoveTarget.id)) {
      setNativeRemoveTarget(null);
      return;
    }
    nativeRemoveInFlightRef.current = true;
    setNativeRowError(null);
    remove.mutate(nativeRemoveTarget);
  };

  if (
    nativeRemoveTarget !== null &&
    !isNativeModelProviderRemovableNow(args, nativeRemoveTarget.id)
  ) {
    setNativeRemoveTarget(null);
  }

  return {
    activeDialogTarget: nativeRemoveTarget,
    nativeRemovingId: remove.isPending ? remove.variables.id : null,
    nativeRowError,
    setNativeRowError,
    setNativeRemoveTarget,
    confirmNativeRemove,
  };
}

function resolveTargetModelProviderId(
  mode: CloudModelProvidersMode,
  prefix: string,
): string | null {
  if (mode.kind !== "host" || mode.focusKey === null) return null;
  return mode.focusKey.startsWith(prefix)
    ? mode.focusKey.slice(prefix.length)
    : mode.focusKey;
}

function useModelProviderFocusEffect(args: {
  readonly mode: CloudModelProvidersMode;
  readonly providerId: ProviderId;
  readonly prefix: string;
  readonly canEdit: boolean;
  readonly sharedKeysReady: boolean;
  readonly connected: readonly KnownModelProvider[];
  readonly rowRefs: React.RefObject<Map<string, HTMLLIElement>>;
}): void {
  const { mode, providerId, prefix, connected, rowRefs } = args;
  const lastFocusedSignatureRef = useRef<string | null>(null);
  const targetId = resolveTargetModelProviderId(mode, prefix);
  const hostId = mode.kind === "host" ? mode.hostId : null;
  // A native row can arrive before its switch is enabled. Read-only
  // navigation targets the row itself and need not wait for keys.
  const ready =
    mode.kind === "host" &&
    mode.overridesReady &&
    (!args.canEdit || args.sharedKeysReady);

  useEffect(() => {
    if (targetId === null || hostId === null) {
      lastFocusedSignatureRef.current = null;
      return;
    }
    if (!ready) return;
    const signature = `${hostId}\0${providerId}\0${targetId}`;
    if (lastFocusedSignatureRef.current === signature) return;
    const rowNode = rowRefs.current.get(targetId);
    if (rowNode !== undefined) {
      lastFocusedSignatureRef.current = signature;
      rowNode.scrollIntoView({ block: "nearest" });
      const control =
        rowNode.querySelector<HTMLElement>("[role='switch']:not(:disabled)") ??
        rowNode;
      control.focus();
    }
  }, [connected, hostId, providerId, ready, rowRefs, targetId]);
}

function buildModelProviderCatalog(
  connectedKeyIds: ReadonlySet<string>,
  nativeById: ReadonlyMap<string, HostNativeModelProvider>,
): readonly KnownModelProvider[] {
  const byId = new Map<string, KnownModelProvider>();
  for (const entry of KNOWN_OPENCODE_MODEL_PROVIDERS) {
    byId.set(entry.id, entry);
  }
  for (const id of connectedKeyIds) {
    if (!byId.has(id)) byId.set(id, { id, name: id });
  }
  for (const native of nativeById.values()) {
    if (!byId.has(native.id)) {
      byId.set(native.id, { id: native.id, name: native.name });
    }
  }
  return [...byId.values()];
}

function useModelProviderWrites(harnessId: string) {
  const submittedKey = useSubmittedSecretInput<string>(
    "Couldn't save the API key.",
  );

  const createKeyMutation = useCreateModelProviderKeyMutation(
    submittedKey.read,
  );
  const keyMutation = useModelProviderKeyMutation();
  const putEnv = usePutProviderEnvironmentItemMutation();
  const putHost = usePutHostOverrideMutation();
  const deleteHost = useDeleteHostOverrideMutation();
  const pendingVisibility = [putEnv, putHost, deleteHost].find(
    (write) => write.isPending,
  );
  const pending =
    createKeyMutation.isPending ||
    keyMutation.isPending ||
    pendingVisibility !== undefined;
  const writingKey = keyMutation.isPending
    ? `${harnessId}:${keyMutation.variables.address.modelProviderId}`
    : (pendingVisibility?.variables.key ?? null);

  return {
    submittedKey,
    createKeyMutation,
    keyMutation,
    putEnv,
    putHost,
    deleteHost,
    pending,
    writingKey,
  };
}

function ModelProvidersEmptyFeedback(props: {
  readonly ready: boolean;
  readonly showConnected: boolean;
  readonly showAvailable: boolean;
  readonly filter: ModelProvidersFilterMode;
  readonly query: string;
  readonly mode: CloudModelProvidersMode;
}): ReactNode {
  if (!props.ready || props.showConnected || props.showAvailable) return null;
  const nativeDiscovery =
    props.mode.kind === "host" ? props.mode.nativeDiscovery : "ready";
  let message: string;
  if (nativeDiscovery === "loading")
    message = "Checking this host’s connections…";
  else if (nativeDiscovery === "unavailable")
    message =
      "No shared credentials match. This host’s connections couldn’t be checked.";
  else
    message =
      props.filter === "connected" && props.query.length === 0
        ? "No connected model providers."
        : "No model providers match. Clear the search or change the filter.";
  return (
    <p className="text-ui-sm text-muted-foreground" role="status">
      {message}
    </p>
  );
}

export function CloudModelProvidersSection(props: {
  readonly environmentId: string;
  readonly providerId: ProviderId;
  readonly items: readonly ConfigurationItem[];
  readonly canEdit: boolean;
  readonly mode: CloudModelProvidersMode;
}): ReactNode {
  const { environmentId, providerId, items, canEdit, mode } = props;
  const harnessId = harnessIdOfProvider(providerId);
  const providerName = PROVIDER_DISPLAY_NAMES[providerId];

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ModelProvidersFilterMode>("all");
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [writeIssue, setWriteIssue] = useState<ConfigurationWriteIssue>(null);
  const createKeyInFlightRef = useRef(false);
  const {
    submittedKey,
    createKeyMutation,
    keyMutation,
    putEnv,
    putHost,
    deleteHost,
    pending,
    writingKey,
  } = useModelProviderWrites(harnessId);

  const queryClient = useQueryClient();
  const viewerId = useCloudChatViewerId();
  const keysQueryKey = hostOverrideQueryKeys.modelProviderKeys(
    environmentId,
    viewerId,
  );
  const keysQuery = useModelProviderKeysQuery({
    environmentId,
    enabled: true,
  });
  const keysCacheState = queryClient.getQueryState(keysQueryKey);
  const sharedKeysReady =
    keysQuery.isSuccess &&
    !keysQuery.isFetching &&
    keysCacheState?.isInvalidated !== true;
  const rowRefs = useRef(new Map<string, HTMLLIElement>());
  const registerRow = useCallback(
    (id: string, node: HTMLLIElement | null): void => {
      if (node !== null) rowRefs.current.set(id, node);
      else rowRefs.current.delete(id);
    },
    [],
  );

  const connectedKeyIds = useMemo(
    () =>
      new Set(
        (keysQuery.data ?? [])
          .filter((row) => row.harnessId === harnessId)
          .map((row) => row.modelProviderId),
      ),
    [harnessId, keysQuery.data],
  );

  if (
    connectingId !== null &&
    (!canEdit ||
      mode.kind !== "environment" ||
      connectedKeyIds.has(connectingId))
  ) {
    setConnectingId(null);
    setKeyDraft("");
  }

  const hostOverrideByKey = useMemo(() => {
    const map = new Map<string, HostOverrideRow>();
    if (mode.kind !== "host") return map;
    for (const row of mode.overrides) {
      if (row.kind === "model_provider_config") map.set(row.key, row);
    }
    return map;
  }, [mode]);

  const nativeById = useMemo(() => {
    const map = new Map<string, HostNativeModelProvider>();
    if (mode.kind === "host") {
      for (const native of mode.nativeProviders) map.set(native.id, native);
    }
    return map;
  }, [mode]);

  const nativeRemove = useNativeModelProviderRemove({
    providerId,
    harnessId,
    canEdit,
    sharedKeysReady,
    keysQueryKey,
    renderedKeysData: keysQuery.data,
    renderedDataUpdatedAt: keysQuery.dataUpdatedAt,
    mode,
    connectedKeyIds,
    nativeById,
  });

  const catalog = useMemo(
    () => buildModelProviderCatalog(connectedKeyIds, nativeById),
    [connectedKeyIds, nativeById],
  );

  const normalizedQuery = query.trim().toLowerCase();
  const matchesQuery = (entry: KnownModelProvider): boolean =>
    normalizedQuery.length === 0 ||
    entry.name.toLowerCase().includes(normalizedQuery) ||
    entry.id.toLowerCase().includes(normalizedQuery);

  const connected = catalog.filter(
    (entry) =>
      (connectedKeyIds.has(entry.id) || nativeById.has(entry.id)) &&
      matchesQuery(entry),
  );
  const available = catalog.filter(
    (entry) =>
      !connectedKeyIds.has(entry.id) &&
      !nativeById.has(entry.id) &&
      matchesQuery(entry),
  );

  useModelProviderFocusEffect({
    mode,
    providerId,
    prefix: `${harnessId}:`,
    canEdit,
    sharedKeysReady,
    connected,
    rowRefs,
  });

  const showConnected = filter !== "available" && connected.length > 0;
  const showAvailable = filter !== "connected" && available.length > 0;
  const saveApiKey = (modelProviderId: string): void => {
    const trimmed = keyDraft.trim();
    if (
      mode.kind !== "environment" ||
      !canEdit ||
      trimmed.length === 0 ||
      pending ||
      createKeyInFlightRef.current ||
      !sharedKeysReady ||
      connectedKeyIds.has(modelProviderId) ||
      !areSharedKeysSettledWithoutId({
        queryClient,
        keysQueryKey,
        renderedKeysData: keysQuery.data,
        renderedDataUpdatedAt: keysQuery.dataUpdatedAt,
        harnessId,
        modelProviderId,
      })
    ) {
      return;
    }
    createKeyInFlightRef.current = true;
    setWriteIssue(null);
    submittedKey.set(trimmed);
    void createKeyMutation
      .mutateAsync({ environmentId, harnessId, modelProviderId })
      .then(
        (answer) => {
          if (answer.outcome === "saved") {
            setWriteIssue(null);
            setKeyDraft("");
            setConnectingId(null);
            return;
          }
          if (answer.outcome === "conflict") {
            setWriteIssue({ kind: "conflict", changedBy: null });
            setKeyDraft("");
            setConnectingId(null);
            return;
          }
          setWriteIssue({ kind: "forbidden" });
        },
        () => {
          setWriteIssue({
            kind: "refused",
            line: MODEL_PROVIDER_KEY_FAILED,
          });
        },
      )
      .finally(() => {
        createKeyInFlightRef.current = false;
        submittedKey.clear();
      });
  };

  const reportWrite = (
    write: Promise<
      | EnvironmentConfigurationItemWriteResponse
      | HostOverrideWriteAnswer
      | ModelProviderKeyChangeAnswer
    >,
    failedLine: string,
  ): void => {
    setWriteIssue(null);
    void write.then(
      (answer) => {
        switch (answer.outcome) {
          case "saved":
            return;
          case "conflict":
            setWriteIssue({
              kind: "conflict",
              changedBy:
                answer.current !== null && "changedBy" in answer.current
                  ? answer.current.changedBy
                  : null,
            });
            return;
          case "forbidden":
            setWriteIssue({ kind: "forbidden" });
            return;
          case "host_not_bound":
            setWriteIssue({ kind: "refused", line: failedLine });
        }
      },
      () => setWriteIssue({ kind: "refused", line: failedLine }),
    );
  };

  const toggleVisibility = (modelProviderId: string, shown: boolean): void => {
    if (!canEdit || pending) return;
    const key = `${harnessId}:${modelProviderId}`;
    const change = {
      environmentId,
      kind: "model_provider_config" as const,
      key,
      value: { hidden: !shown },
    };
    const environmentValue = readModelProviderHidden(
      items,
      providerId,
      modelProviderId,
    );
    if (mode.kind === "environment") {
      reportWrite(
        putEnv.mutateAsync({
          ...change,
          revision: environmentValue.item?.revision ?? null,
        }),
        ENVIRONMENT_ITEM_WRITE_FAILED,
      );
      return;
    }
    const override = hostOverrideByKey.get(key) ?? null;
    // Back at the environment's value, the host follows the environment again.
    if (override !== null && environmentValue.hidden === !shown) {
      reportWrite(
        deleteHost.mutateAsync({
          environmentId,
          hostId: mode.hostId,
          kind: "model_provider_config",
          key,
          revision: override.revision,
        }),
        OVERRIDE_WRITE_FAILED,
      );
      return;
    }
    reportWrite(
      putHost.mutateAsync({
        ...change,
        hostId: mode.hostId,
        revision: override?.revision ?? null,
      }),
      OVERRIDE_WRITE_FAILED,
    );
  };

  // Hoisted out of JSX so `react/jsx-no-leaked-render` never widens booleans to `boolean | null`.
  const dialogOpen = nativeRemove.activeDialogTarget !== null;
  const dialogPending =
    nativeRemove.activeDialogTarget !== null &&
    nativeRemove.nativeRemovingId === nativeRemove.activeDialogTarget.id;

  return (
    <div
      className="flex flex-col gap-4"
      data-testid="cloud-model-providers-section"
    >
      <p className="text-ui-xs text-muted-foreground">
        Credentials for the upstream model providers {providerName} can call.
        API keys added here sync through Traycer. Turn a provider off to hide
        its models in Traycer; it stays connected in {providerName}.
      </p>

      {keysQuery.isError ? (
        <TeamReadFailed
          message="Couldn't read model provider keys."
          onRetry={() => {
            void keysQuery.refetch({ cancelRefetch: false });
          }}
        />
      ) : null}
      <ConfigurationWriteFeedback issue={writeIssue} />

      {mode.kind === "host" && mode.offlineNote !== null ? (
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="host-model-providers-offline-note"
        >
          {mode.offlineNote}
        </p>
      ) : null}

      <ModelProvidersSearchFilterToolbar
        query={query}
        filter={filter}
        onQueryChange={setQuery}
        onFilterChange={setFilter}
      />

      <ModelProvidersEmptyFeedback
        ready={sharedKeysReady}
        showConnected={showConnected}
        showAvailable={showAvailable}
        filter={filter}
        query={normalizedQuery}
        mode={mode}
      />

      {showConnected ? (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-ui-xs font-medium text-muted-foreground">
            <span>Connected</span>
            <span>{connected.length}</span>
          </h3>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {connected.map((entry) => (
              <ConnectedModelProviderRow
                key={entry.id}
                entry={entry}
                providerId={providerId}
                harnessId={harnessId}
                items={items}
                sharedKeysReady={sharedKeysReady}
                connectedKeyIds={connectedKeyIds}
                nativeById={nativeById}
                overrideRow={
                  hostOverrideByKey.get(`${harnessId}:${entry.id}`) ?? null
                }
                mode={mode}
                canEdit={canEdit}
                pending={pending || !sharedKeysReady}
                writingKey={writingKey}
                nativeRemovingId={nativeRemove.nativeRemovingId}
                rowErrorMessage={
                  nativeRemove.nativeRowError?.modelProviderId === entry.id
                    ? nativeRemove.nativeRowError.message
                    : null
                }
                onRegisterRow={registerRow}
                onToggleVisibility={toggleVisibility}
                onDisconnect={(id) => {
                  if (!canEdit || pending) return;
                  reportWrite(
                    keyMutation.mutateAsync({
                      address: {
                        environmentId,
                        harnessId,
                        modelProviderId: id,
                      },
                      change: { action: "clear" },
                    }),
                    MODEL_PROVIDER_KEY_FAILED,
                  );
                }}
                onResetOverride={(key, revision) => {
                  if (!canEdit || pending || mode.kind !== "host") return;
                  reportWrite(
                    deleteHost.mutateAsync({
                      environmentId,
                      hostId: mode.hostId,
                      kind: "model_provider_config",
                      key,
                      revision,
                    }),
                    OVERRIDE_WRITE_FAILED,
                  );
                }}
                onRequestNativeRemove={(target) => {
                  nativeRemove.setNativeRowError(null);
                  nativeRemove.setNativeRemoveTarget(target);
                }}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {showAvailable ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-ui-xs font-medium text-muted-foreground">
            Available
          </h3>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {available.map((entry) => {
              const isConnecting = connectingId === entry.id;
              return (
                <AvailableModelProviderRow
                  key={entry.id}
                  entry={entry}
                  isEnvironmentMode={mode.kind === "environment"}
                  isConnecting={isConnecting}
                  keyDraft={keyDraft}
                  canEdit={canEdit}
                  pending={pending || !sharedKeysReady}
                  keyPending={createKeyMutation.isPending}
                  onToggleConnect={() => {
                    setWriteIssue(null);
                    setConnectingId(isConnecting ? null : entry.id);
                    setKeyDraft("");
                  }}
                  onKeyDraftChange={(next) => {
                    setWriteIssue(null);
                    setKeyDraft(next);
                  }}
                  onSave={() => saveApiKey(entry.id)}
                  onCancel={() => {
                    setWriteIssue(null);
                    setConnectingId(null);
                    setKeyDraft("");
                  }}
                />
              );
            })}
          </ul>
        </section>
      ) : null}

      <ConfirmDestructiveDialog
        blockedReason={null}
        open={dialogOpen}
        onOpenChange={(open) => {
          if (!open) nativeRemove.setNativeRemoveTarget(null);
        }}
        title="Remove provider"
        description={nativeDisconnectDescription(
          nativeRemove.activeDialogTarget,
          providerName,
        )}
        cascadeSummary={null}
        actionLabel="Remove"
        isPending={dialogPending}
        onConfirm={nativeRemove.confirmNativeRemove}
      />
    </div>
  );
}
