import { useMemo, useRef, useState, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { z } from "zod";
import {
  listMcpServerNames,
  type HostOverrideRow,
} from "@traycer-clients/shared/environment/host-overrides";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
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
import type {
  AntigravityAccountSelection,
  AntigravityAccountTabContext,
} from "@/components/settings/panels/antigravity-account-selection";
import { cn } from "@/lib/utils";

const mcpToggleValueSchema = z.object({
  enabled: z.boolean(),
});

const hostMcpServerValueSchema = z.object({
  transport: z.enum(["stdio", "http", "sse"]).optional(),
  command: z.string().optional(),
  url: z.string().optional(),
  enabled: z.boolean().optional(),
});

const envMcpItemSchema = z.object({
  mcpServerId: z.string().min(1),
  offFor: z.array(z.string()).optional(),
});

export function HostConnectorsSegment(props: {
  readonly environmentId: string | null;
  readonly hostId: string;
  readonly hostDisplayName: string;
  readonly environmentName: string;
  readonly providerId: ProviderId;
  readonly canEdit: boolean;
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

  const putOverride = usePutHostOverrideMutation();
  const deleteOverride = useDeleteHostOverrideMutation();
  const pending = putOverride.isPending || deleteOverride.isPending;

  const [adding, setAdding] = useState(false);
  const [addName, setAddName] = useState("");
  const [addTarget, setAddTarget] = useState("");
  const addInputRef = useRef<HTMLInputElement | null>(null);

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

  const envServers = serversQuery.data ?? [];
  const addedServers = useMemo(
    () =>
      overrides
        .filter(
          (row) => row.kind === "host_mcp_server" && row.key.startsWith(prefix),
        )
        .sort((a, b) => a.key.localeCompare(b.key)),
    [overrides, prefix],
  );

  const commitAdd = (): void => {
    const trimmed = addName.trim();
    if (!canEdit || environmentId === null || trimmed.length === 0) return;
    const target = addTarget.trim();
    const isUrl =
      target.startsWith("http://") || target.startsWith("https://");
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
        onSuccess: (answer) => {
          if (answer.outcome === "saved") {
            setAdding(false);
            setAddName("");
            setAddTarget("");
          }
        },
      },
    );
  };

  const totalCount = envServers.length + addedServers.length;

  return (
    <div
      className="flex flex-col gap-3"
      data-testid="host-connectors-segment"
    >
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
          type="button"
          variant={isCloudHost ? "outline" : "default"}
          size="sm"
          disabled={!canEdit || pending}
          data-testid="host-add-connector-button"
          onClick={() => {
            setAdding(true);
            queueMicrotask(() => addInputRef.current?.focus());
          }}
        >
          <Plus className="size-3.5" aria-hidden />
          {isCloudHost ? "Add connector" : "Add MCP server"}
        </Button>
      </div>

      {adding ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border/60 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              ref={addInputRef}
              value={addName}
              onChange={(event) => setAddName(event.target.value)}
              placeholder="Name"
              aria-label="Connector name"
              size="sm"
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1"
            />
            <Input
              value={addTarget}
              onChange={(event) => setAddTarget(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitAdd();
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
              disabled={pending || addName.trim().length === 0}
              onClick={commitAdd}
            >
              Add
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setAdding(false);
                setAddName("");
                setAddTarget("");
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {totalCount === 0 ? (
        <div className="rounded-lg border border-border/60 p-4 text-ui-sm font-medium text-foreground">
          {isCloudHost ? "No connectors" : "No MCP servers"}
        </div>
      ) : (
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
            return (
              <li
                key={server.id}
                data-host-override-row={overrideRow !== null ? "" : undefined}
                className={cn(
                  "flex flex-col gap-1.5 rounded-lg border border-border/60 px-3 py-2.5",
                  overrideRow !== null && "pl-4",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-ui-sm font-medium text-foreground">
                      {server.name}
                    </span>
                    <span className="text-ui-xs text-muted-foreground">
                      {effectiveEnabled ? "Connected" : "Disabled"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {overrideRow !== null ? (
                      <>
                        <span data-host-override-only-tag="">
                          {providerName} on {hostDisplayName} only
                        </span>
                        {canEdit && environmentId !== null ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            onClick={() => {
                              deleteOverride.mutate({
                                environmentId,
                                hostId,
                                kind: "mcp_server_toggle",
                                key: `${prefix}${server.id}`,
                                revision: overrideRow.revision,
                              });
                            }}
                          >
                            Use {environmentName}&apos;s value
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                    <Switch
                      checked={effectiveEnabled}
                      disabled={!canEdit || pending || environmentId === null}
                      aria-label={`${server.name} for ${providerName} on ${hostDisplayName}`}
                      onCheckedChange={(checked) => {
                        if (environmentId === null) return;
                        putOverride.mutate({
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
            const name = row.key.slice(prefix.length);
            const parsed = hostMcpServerValueSchema.safeParse(row.value);
            const enabled = parsed.success ? (parsed.data.enabled ?? true) : true;
            const detail = parsed.success
              ? (parsed.data.url ?? parsed.data.command ?? "")
              : "";
            return (
              <li
                key={`added:${row.key}`}
                data-host-override-row=""
                className="flex flex-col gap-1.5 rounded-lg border border-border/60 py-2.5 pr-3 pl-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-col">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-ui-sm font-medium text-foreground">
                        {name}
                      </span>
                      <span className="text-ui-xs text-muted-foreground">
                        {enabled ? "Connected" : "Disabled"}
                      </span>
                    </div>
                    {detail.length > 0 ? (
                      <span className="truncate font-mono text-ui-xs text-muted-foreground">
                        {detail}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2">
                    <span data-host-override-only-tag="">
                      {providerName} on {hostDisplayName} only
                    </span>
                    {canEdit && environmentId !== null ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => {
                          deleteOverride.mutate({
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
                      disabled={!canEdit || pending || environmentId === null}
                      aria-label={`${name} for ${providerName} on ${hostDisplayName}`}
                      onCheckedChange={(checked) => {
                        if (environmentId === null) return;
                        putOverride.mutate({
                          environmentId,
                          hostId,
                          kind: "host_mcp_server",
                          key: row.key,
                          value: {
                            ...(parsed.success ? parsed.data : {}),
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
      )}
    </div>
  );
}
