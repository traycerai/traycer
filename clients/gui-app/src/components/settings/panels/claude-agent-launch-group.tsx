import type { ReactNode } from "react";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { PROVIDERS } from "@/components/settings/panels/providers-settings.definitions";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Switch } from "@/components/ui/switch";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostScopedMutationForClient } from "@/hooks/host/use-host-scoped-mutation";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";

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
  const client = useHostClient();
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
    errorMessage: "Couldn't save the settings for chats started by agents.",
    invalidateMethods: [READ],
    scope: { id: `${WRITE}:${props.hostId}` },
  });

  const preferences =
    save.data !== undefined && save.submittedAt >= query.dataUpdatedAt
      ? save.data
      : query.data;
  const settling = save.isPending || query.isFetching;
  const readStatus = query.isError ? (
    <p role="alert">Couldn't read the settings for chats started by agents.</p>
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
              <Switch
                checked={preferences.nativeMemory}
                disabled={settling}
                aria-label="Use memories in chats started by agents"
                onCheckedChange={(value) =>
                  save.mutate({ preference: "nativeMemory", value })
                }
              />
            }
          />
          <SettingsRow
            row={PROVIDERS.definitions.claudeAgentLaunchLeanSkills}
            control={
              <Switch
                checked={preferences.leanSkills}
                disabled={settling}
                aria-label="Use a shorter skill list"
                onCheckedChange={(value) =>
                  save.mutate({ preference: "leanSkills", value })
                }
              />
            }
          />
        </>
      )}
    </SettingsGroup>
  );
}
