import {
  queryOptions,
  replaceEqualDeep,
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
import { mayChangeConfiguration } from "@/components/settings/environment/configuration-source";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloud,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useCloudReadAllowed } from "@/hooks/environment/use-gitlab-projects";
import { useSandboxDefaultsEnvironments } from "@/hooks/sandboxes/use-sandbox-defaults";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import {
  environmentMutationKeys,
  environmentQueryKeys,
} from "@/lib/query-keys";
import {
  configurationEnvironmentKey,
  type SandboxPageConfiguration,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  keepNetworkRulesDraft,
  useNetworkRulesDraftUnsaved,
} from "@/stores/sandboxes/network-rules-draft-store";

export const NETWORK_RULES_SAVE_FAILED =
  "Couldn't save these rules. Try again.";

function revisionOf(read: unknown): number | null {
  return typeof read === "object" &&
    read !== null &&
    "policyRevision" in read &&
    typeof read.policyRevision === "number"
    ? read.policyRevision
    : null;
}

/**
 * The cache entry's `structuralSharing`: the newest rules stay, whichever read
 * or save answers last.
 */
function keepNewerRules(held: unknown, answer: unknown): unknown {
  const heldRevision = revisionOf(held);
  const revision = revisionOf(answer);
  return heldRevision !== null && revision !== null && revision < heldRevision
    ? held
    : replaceEqualDeep(held, answer);
}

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
      structuralSharing: keepNewerRules,
      enabled: shown && source !== null && allowed,
      queryFn: ({ signal }) => {
        if (source === null)
          throw new EnvironmentCloudError("no_response", "No sign-in");
        return readNetworkRules(source(), environmentId, signal);
      },
    }),
  );
}

/**
 * Whether the configuration has typed rules its reader can still save. Reads no
 * rules itself: it goes by the ones at hand.
 */
export function useNetworkRulesUnsaved(
  configuration: SandboxPageConfiguration,
): boolean {
  const viewerId = useCloudChatViewerId();
  const environment = useSandboxDefaultsEnvironments(true).get(
    configurationEnvironmentKey(configuration),
  );
  const environmentId = environment?.environmentId ?? "";
  const { data } = useNetworkRulesQuery(environmentId, false);
  const unsaved = useNetworkRulesDraftUnsaved(
    { viewerId, environmentId },
    data,
  );
  return unsaved && mayChangeConfiguration(environment?.role ?? null);
}

export interface NetworkRulesSave {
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

/** Whether a save is under way, also one sent before its page was left. */
export function useNetworkRulesSaving(environmentId: string): boolean {
  return (
    useIsMutatingOf({
      mutationKey: environmentMutationKeys.networkRulesPut(environmentId),
    }) > 0
  );
}

/**
 * Saves the rules over the ones the person saw. The service takes the last
 * write, so the rules are read again just before it: a change made meanwhile
 * comes back as `changed`, for the person to see first. Rules that are saved
 * are no longer a draft.
 */
export function useNetworkRulesSave(
  environmentId: string,
): UseMutationResult<NetworkRulesSaveAnswer, Error, NetworkRulesSave> {
  const queries = useQueryClient();
  const press = useCloudSavePress();
  const viewerId = useCloudChatViewerId();
  return usePressCapturedMutation<
    NetworkRulesSaveAnswer,
    Error,
    NetworkRulesSave,
    PressedCloudSave
  >(() => press(null), {
    mutationKey: environmentMutationKeys.networkRulesPut(environmentId),
    mutationFn: ({ rules, seenRevision }, pressed) =>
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
    onSuccess: (answer) => {
      if (answer.outcome === "invalid") return;
      queries.setQueryData(
        environmentQueryKeys.networkRules(environmentId, viewerId),
        answer.read,
      );
      if (answer.outcome === "saved")
        keepNetworkRulesDraft({ viewerId, environmentId }, null);
    },
    // A save whose answer was lost may still have landed.
    onError: () => {
      void queries.invalidateQueries({
        queryKey: environmentQueryKeys.networkRules(environmentId, viewerId),
      });
    },
  });
}
