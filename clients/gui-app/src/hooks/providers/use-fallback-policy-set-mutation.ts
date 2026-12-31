import {
  useQueryClient,
  type Query,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  ProvidersFallbackPolicyGetResponse,
  ProvidersFallbackPolicySetRequest,
  ProvidersFallbackPolicySetResponse,
} from "@traycer/protocol/host/fallback-policy";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { useHostMutation } from "@/hooks/host/use-host-query";
import {
  fallbackPolicyWriteScope,
  providersMutationKeys,
} from "@/lib/query-keys";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useSettingsSave } from "@/hooks/environment/use-settings-save";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { samePolicy } from "@/components/settings/model-routing/routing-draft";

/** Only a warning or change of owner belongs in the cache while we wait. */
export class UnconfirmedRoutingSave extends HostRpcError {
  constructor(readonly read: ProvidersFallbackPolicyGetResponse | null) {
    super({
      code: "RPC_ERROR",
      method: "providers.fallbackPolicy.set",
      requestId: "",
      message: "Couldn't confirm your changes were saved.",
      fatalDetails: null,
    });
  }
}

const SAVED_KINDS = ["fallback_policy"] as const;

interface FallbackPolicySaveContext {
  readonly entry: Query<ProvidersFallbackPolicyGetResponse> | undefined;
}

/**
 * Saves the fallback policy on the SURFACE's host.
 *
 * **No `onError` toast, deliberately.** This is an inline-error surface: a
 * rejected save reverts the control it came from and prints the host's reason
 * under that control, because a toast cannot say WHICH of a dozen settings on
 * the page was refused, and by the time it is read the reverted control looks
 * like it was never touched. The caller awaits this and dispatches its own
 * `save-failed`.
 *
 * The read query is updated in place rather than invalidated: a refetch would
 * race the user's next keystroke, and the response already carries the
 * authoritative policy. A forwarded save needs a separate read to confirm it.
 */
export function useFallbackPolicySetMutation(
  entryHash: string,
): UseMutationResult<
  ProvidersFallbackPolicySetResponse,
  HostRpcError,
  ProvidersFallbackPolicySetRequest,
  FallbackPolicySaveContext
> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  const requesterHostId = useRequesterHostId(client);
  const prepareSave = useSettingsSave(client, SAVED_KINDS);
  const cloudSource = useEnvironmentCloud();
  return useHostMutation<
    HostRpcRegistry,
    "providers.fallbackPolicy.set",
    FallbackPolicySaveContext
  >({
    client,
    method: "providers.fallbackPolicy.set",
    mapVariables: (variables) => variables,
    followSettingsSave: {
      source: cloudSource,
      follow: (request, sentOn, pressedOn) =>
        prepareSave(
          { method: "providers.fallbackPolicy.set", request },
          sentOn.getActiveHostId(),
          pressedOn,
        ),
      // The service already took the write. A failure here is about
      // the confirmation, even if the GET never left this window.
      answerSaved: async ({ client: savedOn }) => {
        let read: ProvidersFallbackPolicyGetResponse;
        try {
          read = await savedOn.request("providers.fallbackPolicy.get", {});
        } catch (error) {
          if (error instanceof SettingsSaveSignInEndedError) throw error;
          throw new UnconfirmedRoutingSave(null);
        }
        if (read.storedPolicyUnreadable || read.source === "team")
          throw new UnconfirmedRoutingSave(read);
        return { policy: read.policy };
      },
    },
    // Both paths must confirm the sent policy before the cache or the
    // queue sees a success. The computer can still be catching up.
    onResponse: (answer, sent) => {
      if (!samePolicy(answer.policy, sent.policy))
        throw new UnconfirmedRoutingSave(null);
    },
    options: {
      mutationKey: providersMutationKeys.setFallbackPolicy(),
      // Shared with the restore and reset hooks beside this one - see
      // `fallbackPolicyWriteScope`. Without it two rapid saves race and the
      // cache update below writes whichever response LANDED last.
      scope: fallbackPolicyWriteScope(requesterHostId),
      // Captured before dispatch: the host can change under a slow save, and
      // writing the result into the new host's cache slot would show one
      // machine's policy under another's name.
      onMutate: () => ({
        entry: queryClient
          .getQueryCache()
          .get<ProvidersFallbackPolicyGetResponse>(entryHash),
      }),
      onSettled: async (data, error, _variables, ctx) => {
        const entry = ctx?.entry;
        const read =
          error instanceof UnconfirmedRoutingSave ? error.read : null;
        if (entry === undefined || (data === undefined && read === null))
          return;
        // A Retry or reconnect begun before this answer must not put an
        // older policy back. Leave the independently polled count alone.
        await entry.cancel({ revert: true });
        if (queryClient.getQueryCache().get(entry.queryHash) !== entry) return;
        queryClient.setQueryData<ProvidersFallbackPolicyGetResponse>(
          entry.queryKey,
          (previous) => {
            if (previous === undefined || previous.source === "team")
              return undefined;
            if (read !== null) return read;
            // An edit already queued when the warning arrived may finish.
            // Only a readable GET can reopen the editor.
            if (data === undefined || previous.storedPolicyUnreadable)
              return undefined;
            return { ...previous, policy: data.policy };
          },
        );
      },
    },
  });
}
