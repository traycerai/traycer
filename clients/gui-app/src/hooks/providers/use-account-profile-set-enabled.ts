import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ProfileRecordEnablementResult } from "@traycer-clients/shared/host-client/provider-profile-enablement";
import {
  HostRpcError,
  type RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  type ProviderProfile,
  TUI_HARNESS_ID_TO_PROVIDER_ID,
} from "@traycer/protocol/host/provider-schemas";
import { profileUsesRecord } from "@/components/providers/provider-profile-model";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { expectedHostOf } from "@/lib/host/expected-host";
import {
  HOST_UNSUPPORTED_MESSAGE,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import {
  hostLabelAtSentenceStart,
  hostNameFromLabel,
} from "@/lib/host/host-name";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
  useHandOverFromClient,
  type ClientHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useProvidersSetProfileEnabledForClient } from "./use-providers-set-profile-enabled-mutation";

type SetEnabledRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.setProfileEnabled"
>;

/**
 * Settings, usage and the composer's Enable profile share the record edit;
 * other consumers keep their local action.
 */
export function useAccountProfileSetEnabledForClient(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string | null,
  source: {
    readonly profiles: readonly ProviderProfile[];
    readonly environmentId: string | undefined;
  },
): { readonly mutate: (variables: SetEnabledRequest) => void } {
  const local = useProvidersSetProfileEnabledForClient(
    client,
    providerId,
    undefined,
  );
  const auth = useHostBinding()?.auth ?? null;
  const queryClient = useQueryClient();
  const hostId = useRequesterHostId(client);
  const press = useAuthSavePress(auth);
  const handOver = useHandOverFromClient();
  const hostLabel = useHostDirectoryEntry(hostId)?.label ?? null;
  const record = usePressCapturedMutation<
    boolean,
    HostRpcError,
    SetEnabledRequest & { readonly environmentId: string | undefined },
    PressedCloudSave
  >(press, {
    mutationKey: providersMutationKeys.setProfileEnabled(hostId, providerId),
    retry: false,
    mutationFn: (variables, pressed) =>
      onPressedSignIn(
        pressed,
        "profile-records.set-enabled",
        "Couldn't update profile availability.",
        async () => {
          if (variables.environmentId === undefined)
            throw enablementError("E_HOST_UNSUPPORTED");
          if (hostId === null || client === null || auth === null)
            throw enablementError("RPC_ERROR");
          const pinnedClient = resolveNamedHostClient(
            { hostClient: client },
            hostId,
          );
          const context = pinnedClient?.getRequestContext() ?? null;
          if (
            pinnedClient === null ||
            context === null ||
            context.abortSignal.aborted ||
            !context.cloudAuthorized
          )
            throw enablementError("RPC_ERROR");
          const harnessId =
            Object.entries(TUI_HARNESS_ID_TO_PROVIDER_ID).find(
              (entry) => entry[1] === variables.providerId,
            )?.[0] ?? variables.providerId;
          const result = await auth.setProfileRecordEnabled(
            {
              environmentId: variables.environmentId,
              expectedHost: expectedHostOf(pinnedClient, hostId, queryClient),
            },
            harnessId,
            { profileId: variables.profileId, enabled: variables.enabled },
            context.abortSignal,
          );
          const pickedUp = await settleOnComputer(
            queryClient,
            {
              client: pinnedClient,
              hostId,
              environmentId: variables.environmentId,
              signInCurrent: () => !pressedSignInEnded(pressed),
            },
            result,
            handOver,
          );
          // Said only where the press may still be told.
          return (
            !pickedUp &&
            (!pressedSignInEnded(pressed) || pressed.notice.shows())
          );
        },
      ),
    onSuccess: (notPickedUp) => {
      if (!notPickedUp || hostId === null) return;
      const computer = hostLabelAtSentenceStart(
        hostNameFromLabel(hostLabel, hostId),
      );
      // One read may have answered for several switches.
      toast.warning(`Saved. ${computer} hasn't picked up the change yet.`, {
        id: `save-not-picked-up:${hostId}`,
      });
    },
    onError: (error) =>
      toastFromHostError(error, "Couldn't update profile availability."),
  });
  return {
    mutate: (variables) => {
      const profile = source.profiles.find(
        (row) => row.profileId === variables.profileId,
      );
      if (profile !== undefined && profileUsesRecord(profile))
        record.mutate({ ...variables, environmentId: source.environmentId });
      else local.mutate(variables);
    },
  };
}

/**
 * The computer runs and refuses turns from its own copy of the list, and
 * nothing else tells it of the write until the cloud's ring reaches it. It
 * reads the list again before the switch redraws from it, so the switch
 * settles on the cloud's answer instead of snapping back, only while the
 * press's sign-in holds. Resolves whether the computer has read the write.
 */
async function settleOnComputer(
  queryClient: QueryClient,
  computer: {
    readonly client: HostClient<HostRpcRegistry>;
    readonly hostId: string;
    readonly environmentId: string;
    readonly signInCurrent: () => boolean;
  },
  result: ProfileRecordEnablementResult,
  handOver: ClientHandOver,
): Promise<boolean> {
  const pickedUp =
    result.kind === "ok" &&
    computer.signInCurrent() &&
    (await handOver(computer.client, computer.environmentId));
  if (result.kind !== "failed")
    await queryClient.invalidateQueries({
      queryKey: hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        computer.hostId,
        "providers.list",
        { native: null },
      ),
      exact: true,
    });
  if (result.kind === "forbidden") throw enablementError("FORBIDDEN");
  if (result.kind === "conflict") throw enablementError("binding-changed");
  if (result.kind === "failed") throw enablementError("RPC_ERROR");
  return pickedUp;
}

function enablementError(
  code: "RPC_ERROR" | "FORBIDDEN" | "binding-changed" | "E_HOST_UNSUPPORTED",
): HostRpcError {
  return new HostRpcError({
    code,
    method: "providers.setProfileEnabled",
    requestId: "profile-availability",
    message:
      code === "E_HOST_UNSUPPORTED"
        ? HOST_UNSUPPORTED_MESSAGE
        : "Profile availability update failed",
    fatalDetails: null,
  });
}
