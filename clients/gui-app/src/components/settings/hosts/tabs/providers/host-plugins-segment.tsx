import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION } from "@traycer/protocol/host";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { Button } from "@/components/ui/button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useHostQueryWithResponseMap } from "@/hooks/host/use-host-query";
import {
  mapProvidersListToPlugins,
  type PluginsListData,
} from "@/hooks/providers/native-response-map";
import type { HostRpcRegistry } from "@/lib/host";
import { nativePluginsListParams } from "@/lib/query-keys/providers-native-query-keys";
import { AntigravityAccountScopeBar } from "@/components/settings/panels/antigravity-account-scope-bar";
import type {
  AntigravityAccountSelection,
  AntigravityAccountTabContext,
} from "@/components/settings/panels/antigravity-account-selection";
import type { HostLiveReadiness } from "./use-host-live-readiness";

export function HostPluginsSegment(props: {
  readonly isCloudHost: boolean;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
  readonly readiness: HostLiveReadiness;
  readonly antigravityContext: AntigravityAccountTabContext | null;
  readonly antigravitySelection: AntigravityAccountSelection | null;
}): ReactNode {
  const {
    isCloudHost,
    providerId,
    canEdit,
    readiness,
    antigravityContext,
    antigravitySelection,
  } = props;

  const account = antigravitySelection?.account ?? null;
  const requiresAccountFloor =
    account !== null || providerId === "antigravity";

  // Strictly host-live: disabled when offline or suspended (zero dials/wakes).
  const pluginsQuery = useHostQueryWithResponseMap<
    HostRpcRegistry,
    "providers.list",
    PluginsListData
  >({
    cacheKeyIdentity: ["providers", "native", "plugins"],
    client: readiness.client,
    method: "providers.list",
    params: nativePluginsListParams({
      providerId,
      scope: "global",
      workspaceRoot: null,
      account,
    }),
    requiredHostMethodVersion: () =>
      requiresAccountFloor
        ? ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION
        : null,
    mapResponse: ({ response }) => mapProvidersListToPlugins({ response }),
    options: {
      enabled: readiness.liveReadable && readiness.client !== null,
      staleTime: 30_000,
      poll: false,
    },
  });

  if (!readiness.liveReadable) {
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

  const plugins = pluginsQuery.data?.plugins ?? [];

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

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-ui-xs text-muted-foreground">
          Applies to every folder on this host.
        </p>
        <Button
          type="button"
          variant={isCloudHost ? "outline" : "default"}
          size="sm"
          disabled={!canEdit}
          data-testid="host-add-plugin-button"
        >
          <Plus className="size-3.5" aria-hidden />
          Add plugin
        </Button>
      </div>

      <HostPluginsListBody
        isPending={pluginsQuery.isPending}
        plugins={plugins}
      />
    </div>
  );
}

function HostPluginsListBody(props: {
  readonly isPending: boolean;
  readonly plugins: PluginsListData["plugins"];
}): ReactNode {
  if (props.isPending) {
    return <MutedAgentSpinner />;
  }
  if (props.plugins.length === 0) {
    return (
      <div className="rounded-lg border border-border/60 p-4 text-ui-xs text-muted-foreground">
        No plugins installed yet. Add one from a source or marketplace.
      </div>
    );
  }
  return (
    <ul className="flex flex-col gap-2">
      {props.plugins.map((plugin) => (
        <li
          key={plugin.id}
          className="flex items-center justify-between gap-3 rounded-lg border border-border/60 px-3 py-2.5"
        >
          <div className="flex min-w-0 flex-col">
            <div className="flex items-center gap-2">
              <span className="truncate text-ui-sm font-medium text-foreground">
                {plugin.name}
              </span>
              {plugin.version !== null ? (
                <span className="text-ui-xs text-muted-foreground">
                  {plugin.version}
                </span>
              ) : null}
            </div>
            {plugin.description !== null ? (
              <p className="truncate text-ui-xs text-muted-foreground">
                {plugin.description}
              </p>
            ) : null}
          </div>
          <span className="shrink-0 text-ui-xs text-muted-foreground">
            {plugin.enabled ? "Enabled" : "Disabled"}
          </span>
        </li>
      ))}
    </ul>
  );
}
