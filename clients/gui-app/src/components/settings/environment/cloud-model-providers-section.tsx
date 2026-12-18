import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ListFilter, Search } from "lucide-react";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type {
  HostOverrideRow,
  HostOverrideSummaryHostRead,
} from "@traycer-clients/shared/environment/host-overrides";
import { Button } from "@/components/ui/button";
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
import {
  useDeleteHostOverrideMutation,
  usePutHostOverrideMutation,
} from "@/hooks/environment/use-host-override-mutations";
import {
  useModelProviderKeyMutation,
  useModelProviderKeysQuery,
} from "@/hooks/environment/use-model-provider-keys";
import {
  modelProviderConfigValueSchema,
  readModelProviderHidden,
  usePutProviderEnvironmentItemMutation,
} from "@/hooks/environment/use-provider-environment-items";
import { useSubmittedSecretInput } from "@/hooks/use-submitted-secret-input";
import { cn } from "@/lib/utils";
import type { HostPageReturn } from "@/stores/settings/hosts-page-store";
import { DiffersOnLink } from "./environment-host-controls";
import {
  diffingHostIdsFor,
  type EnvironmentOverrideHost,
} from "./environment-host-controls-model";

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
}

export type CloudModelProvidersMode =
  | {
      readonly kind: "environment";
      readonly hosts: readonly EnvironmentOverrideHost[];
      readonly summary: readonly HostOverrideSummaryHostRead[] | undefined;
      readonly returnTo: HostPageReturn;
    }
  | {
      readonly kind: "host";
      readonly hostId: string;
      readonly hostDisplayName: string;
      readonly environmentName: string;
      readonly overrides: readonly HostOverrideRow[];
      /** Live local-native OpenCode providers (OAuth / env vars) when host is online. */
      readonly nativeProviders: readonly HostNativeModelProvider[];
      /** Non-null when the host is offline or suspended and native discovery is skipped. */
      readonly offlineNote: string | null;
    };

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
  readonly hasHostOverride: boolean;
  readonly onDisconnect: () => void;
  readonly onResetHostOverride: () => void;
}): ReactNode {
  const { mode, entryName, canEdit, pending, hasHostOverride } = props;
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
  if (hasHostOverride && canEdit) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={props.onResetHostOverride}
      >
        Use {mode.environmentName}&apos;s value
      </Button>
    );
  }
  return null;
}

function resolveConnectedRowView(args: {
  readonly entryId: string;
  readonly providerId: ProviderId;
  readonly harnessId: string;
  readonly items: readonly ConfigurationItem[];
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
  const isNativeOnly =
    !args.connectedKeyIds.has(args.entryId) && args.nativeById.has(args.entryId);
  const sourceLabel = isNativeOnly
    ? (args.nativeById.get(args.entryId)?.sourceLabel ?? "Local")
    : "API key";
  const isOverridden = args.mode.kind === "host" && hostHidden !== null;
  const hasHostOverride = isOverridden && args.overrideRow !== null;
  const showHostAccent = isOverridden || isNativeOnly;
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
    sourceLabel,
    hasHostOverride,
    showHostAccent,
    diffingIds,
  };
}

function ConnectedModelProviderRow(props: {
  readonly entry: KnownModelProvider;
  readonly providerId: ProviderId;
  readonly providerName: string;
  readonly harnessId: string;
  readonly items: readonly ConfigurationItem[];
  readonly connectedKeyIds: ReadonlySet<string>;
  readonly nativeById: ReadonlyMap<string, HostNativeModelProvider>;
  readonly overrideRow: HostOverrideRow | null;
  readonly mode: CloudModelProvidersMode;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly onToggleVisibility: (id: string, shown: boolean) => void;
  readonly onDisconnect: (id: string) => void;
  readonly onResetOverride: (key: string, revision: string) => void;
}): ReactNode {
  const { entry, providerId, providerName, overrideRow, mode, canEdit, pending } =
    props;
  const {
    key,
    shown,
    sourceLabel,
    hasHostOverride,
    showHostAccent,
    diffingIds,
  } = resolveConnectedRowView({
    entryId: entry.id,
    providerId,
    harnessId: props.harnessId,
    items: props.items,
    connectedKeyIds: props.connectedKeyIds,
    nativeById: props.nativeById,
    overrideRow,
    mode,
  });

  return (
    <li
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
            hasHostOverride={hasHostOverride}
            onDisconnect={() => props.onDisconnect(entry.id)}
            onResetHostOverride={() => {
              if (overrideRow !== null) {
                props.onResetOverride(key, overrideRow.revision);
              }
            }}
          />
        </div>
      </div>
      {mode.kind === "environment" && diffingIds.length > 0 ? (
        <div>
          <DiffersOnLink
            hosts={mode.hosts}
            diffingHostIds={diffingIds}
            tab="providers"
            providerId={providerId}
            segment="model-providers"
            focusKey={entry.id}
            returnTo={mode.returnTo}
            hostFilterLabel={`${providerName} · ${entry.name}`}
            className={undefined}
          />
        </div>
      ) : null}
      {mode.kind === "host" && showHostAccent ? (
        <span data-host-override-only-tag="">
          {providerName} on {mode.hostDisplayName} only
        </span>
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
  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  return (
    <div className="flex items-center gap-2">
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
        disabled={props.saveDisabled}
        onClick={props.onSave}
      >
        {props.keyPending ? <MutedAgentSpinner /> : null}
        Save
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
  const saveDisabled = pending || keyDraft.trim().length === 0;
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
  const submittedKey = useSubmittedSecretInput<string>(
    "Couldn't save the API key.",
  );

  const keysQuery = useModelProviderKeysQuery({
    environmentId,
    enabled: true,
  });
  const keyMutation = useModelProviderKeyMutation();
  const putEnv = usePutProviderEnvironmentItemMutation();
  const putHost = usePutHostOverrideMutation();
  const deleteHost = useDeleteHostOverrideMutation();

  const connectedKeyIds = useMemo(
    () =>
      new Set(
        (keysQuery.data ?? [])
          .filter((row) => row.harnessId === harnessId)
          .map((row) => row.modelProviderId),
      ),
    [harnessId, keysQuery.data],
  );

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

  const catalog = useMemo(() => {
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
  }, [connectedKeyIds, nativeById]);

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

  const showConnected = filter !== "available" && connected.length > 0;
  const showAvailable = filter !== "connected" && available.length > 0;
  const filterLabel =
    filter === "all"
      ? "Filter model providers"
      : `Filter model providers, showing ${filter}`;
  const pending =
    keyMutation.isPending ||
    putEnv.isPending ||
    putHost.isPending ||
    deleteHost.isPending;

  const saveApiKey = (modelProviderId: string): void => {
    const trimmed = keyDraft.trim();
    if (!canEdit || trimmed.length === 0 || pending) return;
    submittedKey.set(trimmed);
    const apiKey = submittedKey.read();
    keyMutation.mutate(
      {
        address: { environmentId, harnessId, modelProviderId },
        change: { action: "set", apiKey },
      },
      {
        onSettled: () => {
          submittedKey.clear();
          setKeyDraft("");
          setConnectingId(null);
        },
      },
    );
  };

  const toggleVisibility = (modelProviderId: string, shown: boolean): void => {
    if (!canEdit || pending) return;
    const key = `${harnessId}:${modelProviderId}`;
    const envRead = readModelProviderHidden(items, providerId, modelProviderId);
    if (mode.kind === "environment") {
      putEnv.mutate({
        environmentId,
        kind: "model_provider_config",
        key,
        value: { hidden: !shown },
        revision: envRead.item?.revision ?? null,
      });
      return;
    }
    const existing = hostOverrideByKey.get(key) ?? null;
    putHost.mutate({
      environmentId,
      hostId: mode.hostId,
      kind: "model_provider_config",
      key,
      value: { hidden: !shown },
      revision: existing?.revision ?? null,
    });
  };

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

      {mode.kind === "host" && mode.offlineNote !== null ? (
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="host-model-providers-offline-note"
        >
          {mode.offlineNote}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search"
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
              value={filter}
              onValueChange={(next) => {
                if (
                  next === "all" ||
                  next === "connected" ||
                  next === "available"
                ) {
                  setFilter(next);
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

      {showConnected ? (
        <section className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-ui-xs font-medium uppercase tracking-wide text-muted-foreground">
            <span>Connected</span>
            <span>{connected.length}</span>
          </h3>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
            {connected.map((entry) => (
              <ConnectedModelProviderRow
                key={entry.id}
                entry={entry}
                providerId={providerId}
                providerName={providerName}
                harnessId={harnessId}
                items={items}
                connectedKeyIds={connectedKeyIds}
                nativeById={nativeById}
                overrideRow={
                  hostOverrideByKey.get(`${harnessId}:${entry.id}`) ?? null
                }
                mode={mode}
                canEdit={canEdit}
                pending={pending}
                onToggleVisibility={toggleVisibility}
                onDisconnect={(id) =>
                  keyMutation.mutate({
                    address: { environmentId, harnessId, modelProviderId: id },
                    change: { action: "clear" },
                  })
                }
                onResetOverride={(key, revision) => {
                  if (mode.kind !== "host") return;
                  deleteHost.mutate({
                    environmentId,
                    hostId: mode.hostId,
                    kind: "model_provider_config",
                    key,
                    revision,
                  });
                }}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {showAvailable ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-ui-xs font-medium uppercase tracking-wide text-muted-foreground">
            All providers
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
                  pending={pending}
                  keyPending={keyMutation.isPending}
                  onToggleConnect={() => {
                    setConnectingId(isConnecting ? null : entry.id);
                    setKeyDraft("");
                  }}
                  onKeyDraftChange={setKeyDraft}
                  onSave={() => saveApiKey(entry.id)}
                  onCancel={() => {
                    setConnectingId(null);
                    setKeyDraft("");
                  }}
                />
              );
            })}
          </ul>
        </section>
      ) : null}

      {!showConnected && !showAvailable ? (
        <p className="py-4 text-center text-ui-xs text-muted-foreground">
          No model providers match.
        </p>
      ) : null}
    </div>
  );
}
