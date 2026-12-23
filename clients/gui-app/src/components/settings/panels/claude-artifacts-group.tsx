/**
 * Docs: see ../SETTINGS.md (Providers ▸ CLI & Args ▸ Claude artifacts).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { PROVIDERS } from "@/components/settings/panels/providers-settings.definitions";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
import { useCanEditConfiguration } from "@/components/settings/environment/configuration-source";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";

const READ = "providers.claudeArtifacts.get";
const WRITE = "providers.claudeArtifacts.set";

/**
 * Whether the Claude Code sessions the scoped host starts may also use
 * Claude's own artifacts, beside Traycer's. Claude Code only; off unless the
 * person turns it on.
 */
export function ClaudeArtifactsGroup(props: {
  readonly providerId: ProviderId;
  readonly hostId: string | null;
}): ReactNode {
  if (props.providerId !== "claude-code" || props.hostId === null) return null;
  return <ClaudeArtifactsGate hostId={props.hostId} />;
}

/**
 * Drawn only when the host can both read and write the value: a host that
 * predates the pair has nothing to configure, so it draws no switch.
 */
function ClaudeArtifactsGate(props: { readonly hostId: string }): ReactNode {
  const readSupported = useHostMethodSupport(props.hostId, READ);
  const writeSupported = useHostMethodSupport(props.hostId, WRITE);
  if (readSupported !== true || writeSupported !== true) return null;
  // Keyed by host: a pending flip belongs to the host it was sent to.
  return <ClaudeArtifactsRow key={props.hostId} hostId={props.hostId} />;
}

function ClaudeArtifactsRow(props: { readonly hostId: string }): ReactNode {
  const canEdit = useCanEditConfiguration();
  const client = useHostClient();
  const queryClient = useQueryClient();
  const query = useHostQuery<HostRpcRegistry, typeof READ>({
    cacheKeyIdentity: undefined,
    client,
    method: READ,
    params: {},
    options: { enabled: true },
  });
  const save = useHostScopedMutationForClient(client, {
    method: WRITE,
    mutationKey: [WRITE],
    errorMessage: "Couldn't save the Claude artifacts setting.",
    invalidateMethods: [READ],
    scope: { id: `${WRITE}:${props.hostId}` },
    // The host's echo is the stored value: settle the switch on it rather
    // than on the refetch the invalidation starts.
    onSuccess: async (saved, _change, hostId) => {
      if (hostId === null) return;
      const queryKey = hostQueryKeys.method<HostRpcRegistry, typeof READ>(
        hostId,
        READ,
        {},
      );
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(queryKey, saved);
    },
  });

  const stored = query.data;
  const row = PROVIDERS.definitions.claudeArtifactsAllowed;
  const readStatus = query.isError ? (
    <p role="alert">Couldn't read the Claude artifacts setting.</p>
  ) : (
    <MutedAgentSpinner />
  );
  return (
    <SettingsGroup
      group={PROVIDERS.definitions.claudeArtifacts}
      showTitle
      tone="default"
      dataTestId="claude-artifacts-group"
      fill={false}
    >
      {stored === undefined ? (
        readStatus
      ) : (
        <SettingsRow
          row={row}
          control={
            <div className="flex items-center gap-2">
              {save.isPending ? <MutedAgentSpinner /> : null}
              <Switch
                // The person's choice while the write is in flight; a refused
                // write ends the pending state and puts the stored value back.
                checked={
                  save.isPending ? save.variables.allowed : stored.allowed
                }
                disabled={save.isPending || query.isFetching || !canEdit}
                aria-label={row.label}
                data-testid="claude-artifacts-switch"
                onCheckedChange={(allowed) => {
                  if (!canEdit) return;
                  save.mutate({ allowed });
                }}
              />
            </div>
          }
        />
      )}
    </SettingsGroup>
  );
}
