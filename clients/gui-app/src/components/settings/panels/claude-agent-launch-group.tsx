import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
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

const READ = "providers.claudeAgentLaunch.get";
const WRITE = "providers.claudeAgentLaunch.set";

export function ClaudeAgentLaunchGroup(props: {
  readonly hostId: string;
}): ReactNode {
  const readSupported = useHostMethodSupport(props.hostId, READ);
  const writeSupported = useHostMethodSupport(props.hostId, WRITE);
  if (readSupported !== true || writeSupported !== true) return null;

  return <ClaudeAgentLaunchRows hostId={props.hostId} />;
}

function ClaudeAgentLaunchRows(props: { readonly hostId: string }): ReactNode {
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
    errorMessage: "Couldn't save settings for agents started by another agent.",
    invalidateMethods: [READ],
    scope: { id: `${WRITE}:${props.hostId}` },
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

  const preferences = query.data;
  const settling = save.isPending || query.isFetching;
  const readStatus = query.isError ? (
    <p role="alert">
      Couldn't read settings for agents started by another agent.
    </p>
  ) : (
    <MutedAgentSpinner />
  );
  return (
    <SettingsGroup
      group={PROVIDERS.definitions.claudeAgentLaunch}
      showTitle
      tone="default"
      dataTestId="claude-agent-launch-group"
      fill={false}
    >
      {preferences === undefined ? (
        readStatus
      ) : (
        <>
          <SettingsRow
            row={PROVIDERS.definitions.claudeAgentLaunchNativeMemory}
            control={
              <div className="flex items-center gap-2">
                {save.isPending &&
                save.variables.preference === "nativeMemory" ? (
                  <MutedAgentSpinner />
                ) : null}
                <Switch
                  checked={preferences.nativeMemory}
                  disabled={settling || !canEdit}
                  aria-label={
                    PROVIDERS.definitions.claudeAgentLaunchNativeMemory.label
                  }
                  onCheckedChange={(value) => {
                    if (!canEdit) return;
                    save.mutate({ preference: "nativeMemory", value });
                  }}
                />
              </div>
            }
          />
          <SettingsRow
            row={PROVIDERS.definitions.claudeAgentLaunchLeanSkills}
            control={
              <div className="flex items-center gap-2">
                {save.isPending &&
                save.variables.preference === "leanSkills" ? (
                  <MutedAgentSpinner />
                ) : null}
                <Switch
                  checked={preferences.leanSkills}
                  disabled={settling || !canEdit}
                  aria-label="Use a shorter skill list"
                  onCheckedChange={(value) => {
                    if (!canEdit) return;
                    save.mutate({ preference: "leanSkills", value });
                  }}
                />
              </div>
            }
          />
        </>
      )}
    </SettingsGroup>
  );
}
