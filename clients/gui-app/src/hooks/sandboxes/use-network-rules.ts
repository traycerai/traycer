import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  readNetworkRules,
  writeNetworkRules,
  type NetworkRules,
  type NetworkRulesRead,
  type NetworkRulesWriteAnswer,
} from "@traycer-clients/shared/environment/configuration-network-rules";
import { EnvironmentCloudError } from "@traycer-clients/shared/environment/environment-cloud";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloud,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useCloudReadAllowed } from "@/hooks/environment/use-gitlab-projects";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  environmentMutationKeys,
  environmentQueryKeys,
} from "@/lib/query-keys";

export const NETWORK_RULES_SAVE_FAILED =
  "Couldn't save these rules. Try again.";

/** Where an environment's sandboxes may connect, read while `shown`. */
export function useNetworkRulesQuery(
  environmentId: string,
  shown: boolean,
): UseQueryResult<NetworkRulesRead> {
  const source = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const allowed = useCloudReadAllowed();
  return useQuery(
    // `source` is the sign-in of the viewer the key already names.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions({
      queryKey: environmentQueryKeys.networkRules(environmentId, viewerId),
      meta: signInReadMeta(viewerId, null),
      retry: false,
      refetchOnWindowFocus: true,
      enabled: shown && source !== null && allowed,
      queryFn: ({ signal }) => {
        if (source === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return readNetworkRules(source(), environmentId, signal);
      },
    }),
  );
}

export interface NetworkRulesSave {
  readonly environmentId: string;
  readonly rules: NetworkRules;
  /** The revision of the rules on screen when the person pressed Save. */
  readonly seenRevision: number;
}

export type NetworkRulesSaveAnswer =
  | NetworkRulesWriteAnswer
  /** Nothing was sent: the rules are no longer the ones on screen. */
  | { readonly outcome: "changed"; readonly read: NetworkRulesRead };

/** A read before the write fails as a save that was not sent. */
async function readBeforeWrite(
  cloud: Parameters<typeof readNetworkRules>[0],
  environmentId: string,
): Promise<NetworkRulesRead> {
  try {
    return await readNetworkRules(cloud, environmentId, null);
  } catch (error) {
    if (
      error instanceof EnvironmentCloudError &&
      (error.kind === "unauthorized" || error.kind === "forbidden")
    )
      throw error;
    throw new EnvironmentCloudError("no_response", NETWORK_RULES_SAVE_FAILED);
  }
}

/**
 * Saves the rules over the ones the person saw. The service takes the last
 * write, so the rules are read again just before it: a change made meanwhile
 * comes back as `changed`, for the person to see first.
 */
export function useNetworkRulesSave(): UseMutationResult<
  NetworkRulesSaveAnswer,
  Error,
  NetworkRulesSave
> {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    NetworkRulesSaveAnswer,
    Error,
    NetworkRulesSave,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.networkRulesPut(),
    mutationFn: ({ environmentId, rules, seenRevision }, pressed) =>
      onPressedSignIn(
        pressed,
        "environment.networkRules.put",
        NETWORK_RULES_SAVE_FAILED,
        async (cloud) => {
          if (cloud === null)
            throw new EnvironmentCloudError(
              "no_response",
              NETWORK_RULES_SAVE_FAILED,
            );
          const read = await readBeforeWrite(cloud, environmentId);
          if (read.policyRevision !== seenRevision)
            return { outcome: "changed", read };
          return writeNetworkRules(cloud, environmentId, rules);
        },
      ),
    onSuccess: async (answer, { environmentId }) => {
      if (answer.outcome === "invalid") return;
      const queryKey = environmentQueryKeys.networkRules(
        environmentId,
        viewerId,
      );
      // A read sent before the save would put the old rules back.
      await queries.cancelQueries({ queryKey });
      queries.setQueryData(queryKey, answer.read);
    },
    // A save whose answer was lost may still have landed.
    onError: (_error, { environmentId }) => {
      void queries.invalidateQueries({
        queryKey: environmentQueryKeys.networkRules(environmentId, viewerId),
      });
    },
  });
}
