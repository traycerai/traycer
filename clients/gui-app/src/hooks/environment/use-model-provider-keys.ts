import {
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  changeModelProviderKey,
  listModelProviderKeys,
  type ModelProviderKeyAddress,
  type ModelProviderKeyChange,
  type ModelProviderKeyChangeAnswer,
  type ModelProviderKeyRead,
} from "@traycer-clients/shared/environment/model-provider-keys";
import { useCanEditConfigurationNow } from "@/components/settings/environment/configuration-source";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import {
  answerAsIs,
  useHostOverrideCloudRead,
} from "@/hooks/environment/use-host-overrides-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  hostOverrideMutationKeys,
  hostOverrideQueryKeys,
} from "@/lib/query-keys/host-override-keys";

/** Which model providers Traycer holds a key for in this environment; never a key. */
export function useModelProviderKeysQuery(args: {
  readonly environmentId: string | null;
  readonly enabled: boolean;
}): UseQueryResult<readonly ModelProviderKeyRead[]> {
  const { environmentId } = args;
  return useHostOverrideCloudRead({
    queryKey: (viewerId) =>
      hostOverrideQueryKeys.modelProviderKeys(environmentId ?? "", viewerId),
    read:
      environmentId === null
        ? null
        : (cloud) => listModelProviderKeys(cloud, environmentId),
    select: answerAsIs,
    enabled: args.enabled,
  });
}

export const MODEL_PROVIDER_KEY_FAILED = "Couldn't change this key.";

export interface ModelProviderKeyWrite {
  readonly address: ModelProviderKeyAddress;
  readonly change: ModelProviderKeyChange;
}

interface KeyPress {
  readonly cloud: EnvironmentCloud | null;
  readonly mayWrite: () => boolean;
}

/** Connects or disconnects one model provider's key for the environment, once per press. */
export function useModelProviderKeyMutation(): UseMutationResult<
  ModelProviderKeyChangeAnswer,
  Error,
  ModelProviderKeyWrite
> {
  const source = useEnvironmentCloud();
  const mayWrite = useCanEditConfigurationNow();
  const queries = useQueryClient();
  return usePressCapturedMutation(
    (): KeyPress => ({ cloud: source === null ? null : source(), mayWrite }),
    {
      mutationKey: hostOverrideMutationKeys.modelProviderKey(),
      mutationFn: async (write, captured) => {
        if (captured.cloud === null || !captured.mayWrite())
          throw new Error(MODEL_PROVIDER_KEY_FAILED);
        try {
          return await changeModelProviderKey(
            captured.cloud,
            write.address,
            write.change,
          );
        } finally {
          await queries.invalidateQueries({
            queryKey: hostOverrideQueryKeys.environment(
              write.address.environmentId,
            ),
          });
        }
      },
    },
  );
}
