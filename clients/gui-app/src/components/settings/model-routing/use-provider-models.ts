import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { useGuiHarnessModelsQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useHostMutation, useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { queryKeys } from "@/lib/query-keys";

/** One provider's models across every account on the answering computer. */
export interface ProviderModels {
  readonly models: readonly GuiAgentModelOption[];
  readonly accountsPending: number;
  readonly error: string | null;
  readonly loaded: boolean;
  readonly refresh: () => void;
}

const NO_MODELS: readonly GuiAgentModelOption[] = [];
const METHOD = "agent.gui.listProviderModels";

/**
 * `harnessId`'s merged list from `client`, read only while `enabled`.
 * `client` null (no computer online) lists nothing. A computer from before the
 * merged read lists its local sign-in's models instead.
 */
export function useProviderModels(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  enabled: boolean,
): ProviderModels {
  const hostId = useReactiveHostReadiness(client).hostId;
  // `null` until the computer's handshake says which read it has.
  const merges = useHostMethodSupport(hostId, METHOD);
  const reading = enabled && client !== null;
  const merged = useMergedModels(
    client,
    hostId,
    harnessId,
    reading && merges === true,
  );
  const local = useLocalSignInModels(
    client,
    harnessId,
    reading && merges === false,
  );
  return merges === false ? local : merged;
}

function useMergedModels(
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  harnessId: GuiHarnessId,
  reading: boolean,
): ProviderModels {
  const queryClient = useQueryClient();
  const query = useHostQuery<HostRpcRegistry, "agent.gui.listProviderModels">({
    cacheKeyIdentity: undefined,
    client,
    method: METHOD,
    params: { harnessId, refresh: false },
    options: {
      enabled: reading,
      subscribed: reading,
      // Answered from the computer's memory, so every opening asks again.
      staleTime: 0,
    },
  });
  const askAgain = useHostMutation<
    HostRpcRegistry,
    "agent.gui.listProviderModels"
  >({
    client,
    method: METHOD,
    mapVariables: (variables) => variables,
    options: {
      onSuccess: () =>
        queryClient.invalidateQueries({
          queryKey: queryKeys.hostMethodScope(hostId, METHOD),
        }),
      onError: (error) => toastFromHostError(error, "Couldn't list models."),
    },
  });
  const answer = query.data;
  const refresh = (): void => askAgain.mutate({ harnessId, refresh: true });
  if (answer === undefined) {
    return {
      models: NO_MODELS,
      accountsPending: 0,
      error: query.error?.message ?? null,
      loaded: false,
      refresh,
    };
  }
  return {
    models: answer.models,
    accountsPending: answer.accountsPending,
    error: answer.error,
    loaded: true,
    refresh,
  };
}

function useLocalSignInModels(
  client: HostClient<HostRpcRegistry> | null,
  harnessId: GuiHarnessId,
  reading: boolean,
): ProviderModels {
  const query = useGuiHarnessModelsQueryForClient(client, harnessId, null, {
    enabled: reading,
    subscribed: reading,
    profileId: null,
  });
  const loaded = query.data !== undefined;
  return {
    models: query.data?.models ?? NO_MODELS,
    accountsPending: 0,
    error: loaded ? null : (query.error?.message ?? null),
    loaded,
    refresh: () => void query.refetch(),
  };
}
