import { useIdentityGeneration } from "./use-identity-generation";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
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
import { useRowSwitches } from "@/components/settings/environment/use-row-switches";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { expectedHostOf } from "@/lib/host/expected-host";
import { keptProviderSaves } from "@/lib/environment/kept-saves";
import { toastFromHostError } from "@/lib/host-error-toast";
import { toastSaveNotPickedUp } from "@/lib/host/host-write-notice";
import { providersListQueryKey, providersMutationKeys } from "@/lib/query-keys";
import {
  onPressedSignIn,
  pressedSignInEnded,
  useAuthSavePress,
  useHandOverFromClient,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { useKeepSave } from "@/hooks/environment/use-kept-saves";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { profileEnabledChange } from "./kept-provider-changes";
import { useProvidersSetProfileEnabledForClient } from "./use-providers-set-profile-enabled-mutation";

type SetEnabledRequest = RequestOfMethod<
  HostRpcRegistry,
  "providers.setProfileEnabled"
>;
type RecordRequest = SetEnabledRequest & {
  readonly environmentId: string | undefined;
};

interface PressedComputer {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
}

interface AccountProfiles {
  readonly profiles: readonly ProviderProfile[];
  readonly environmentId: string | undefined;
}

const RECORD_METHOD = "profile-records.set-enabled";
const FAILED_TEXT = "Couldn't update profile availability.";
const UNCONFIRMED_TEXT = "Couldn't confirm this change was saved.";

/**
 * The composer's Enable profile: Send opens on it, and the computer refuses the
 * turn until it has the change, so the save lasts until then. A local profile
 * keeps the computer's own action.
 */
export function useAccountProfileSetEnabledForClient(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string | null,
  source: AccountProfiles,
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
  const record = usePressCapturedMutation<
    { readonly hostId: string; readonly label: string | null } | null,
    HostRpcError,
    RecordRequest,
    PressedCloudSave
  >(press, {
    mutationKey: providersMutationKeys.setProfileEnabled(hostId, providerId),
    retry: false,
    mutationFn: (variables, pressed) =>
      onPressedSignIn(pressed, RECORD_METHOD, FAILED_TEXT, async () => {
        const { result, computer } = await writeEnablement(
          { auth, client, hostId, queryClient },
          variables,
        );
        const pickedUp =
          result.kind === "ok" &&
          !pressedSignInEnded(pressed) &&
          (await handOver(computer.client, computer.environmentId));
        // The switch settles on what the computer has read, so it never snaps
        // back.
        if (result.kind !== "failed")
          await readProvidersAgain(queryClient, computer.hostId);
        throwRefusal(result);
        // Said only where the press may still be told.
        return !pickedUp &&
          (!pressedSignInEnded(pressed) || pressed.notice.shows())
          ? {
              hostId: computer.hostId,
              label: computer.client.getActiveHost()?.label ?? null,
            }
          : null;
      }),
    onSuccess: (notPickedUp) => {
      if (notPickedUp !== null)
        toastSaveNotPickedUp(notPickedUp.label, notPickedUp.hostId);
    },
    onError: (error) => toastFromHostError(error, error.message),
  });
  return {
    mutate: (variables) => {
      if (isRecordProfile(source, variables.profileId))
        record.mutate({ ...variables, environmentId: source.environmentId });
      else local.mutate(variables);
    },
  };
}

export interface AccountProfileSwitches {
  /** The profiles with every switch where the person last put it. */
  readonly profiles: readonly ProviderProfile[];
  readonly setEnabled: (variables: SetEnabledRequest) => void;
}

/**
 * The switches of the pages that show one computer's profiles. A record is
 * switched at the service, each row on its own, and nothing waits for the
 * computer; a local profile keeps the computer's own action.
 */
export function useAccountProfileSwitchesForClient(
  client: HostClient<HostRpcRegistry> | null,
  providerId: string | null,
  source: AccountProfiles,
): AccountProfileSwitches {
  const local = useProvidersSetProfileEnabledForClient(
    client,
    providerId,
    undefined,
  );
  const auth = useHostBinding()?.auth ?? null;
  const queryClient = useQueryClient();
  const hostId = useRequesterHostId(client);
  const press = useAuthSavePress(auth);
  const keep = useKeepSave(keptProviderSaves);
  const viewerId = useCloudChatViewerId();
  const identityGeneration = useIdentityGeneration(auth);
  /** The computer pressed on: the page may move to another before a send. */
  const on = { client, hostId };
  const rowOf = (profileId: string): string => `${hostId}:${profileId}`;
  // Once saved, the row is drawn from the kept save.
  const switches = useRowSwitches<true, true>(
    `${viewerId}:${identityGeneration}`,
    () => true,
  );
  const record = usePressCapturedMutation<
    void,
    HostRpcError,
    RecordRequest & {
      readonly pressed: PressedCloudSave;
      readonly on: PressedComputer;
    },
    PressedCloudSave
  >((variables) => variables.pressed, {
    mutationKey: providersMutationKeys.switchProfileRecord(),
    retry: false,
    mutationFn: (variables, pressed) =>
      onPressedSignIn(pressed, RECORD_METHOD, FAILED_TEXT, async () => {
        const { result, computer } = await writeEnablement(
          { auth, ...variables.on, queryClient },
          variables,
        );
        if (
          result.kind !== "ok" &&
          (result.kind !== "failed" || result.mayHaveLanded)
        )
          void readProvidersAgain(queryClient, computer.hostId);
        throwRefusal(result);
        keep(
          { ...computer, pressed },
          profileEnabledChange(
            variables.providerId,
            variables.profileId,
            variables.enabled,
          ),
        );
      }),
    onError: (error) => toastFromHostError(error, error.message),
  });
  const shown = (profile: ProviderProfile): boolean =>
    switches.shown(rowOf(profile.profileId)) ?? profile.enabled;
  const moved = source.profiles.some(
    (profile) => shown(profile) !== profile.enabled,
  );
  return {
    profiles: moved
      ? source.profiles.map((profile) => ({
          ...profile,
          enabled: shown(profile),
        }))
      : source.profiles,
    setEnabled: (variables) => {
      if (!isRecordProfile(source, variables.profileId)) {
        local.mutate(variables);
        return;
      }
      const pressed = press();
      const { environmentId } = source;
      switches.press(rowOf(variables.profileId), {
        enabled: variables.enabled,
        send: () =>
          record.mutateAsync({ ...variables, environmentId, pressed, on }).then(
            () => true as const,
            () => null,
          ),
        reread: () => Promise.resolve(true as const),
      });
    },
  };
}

function isRecordProfile(source: AccountProfiles, profileId: string): boolean {
  const profile = source.profiles.find((row) => row.profileId === profileId);
  return profile !== undefined && profileUsesRecord(profile);
}

function readProvidersAgain(
  queryClient: QueryClient,
  hostId: string,
): Promise<void> {
  return queryClient.invalidateQueries({
    queryKey: providersListQueryKey(hostId),
    exact: true,
  });
}

/** Writes a record's switch at the service, for the computer whose list shows it. */
async function writeEnablement(
  from: PressedComputer & {
    readonly auth: HostRuntimeBinding<HostRpcRegistry>["auth"] | null;
    readonly queryClient: QueryClient;
  },
  variables: RecordRequest,
): Promise<{
  readonly result: ProfileRecordEnablementResult;
  readonly computer: {
    readonly client: HostClient<HostRpcRegistry>;
    readonly hostId: string;
    readonly environmentId: string;
  };
}> {
  const { auth, hostId, queryClient } = from;
  const { environmentId } = variables;
  if (environmentId === undefined)
    throw enablementError("E_HOST_UNSUPPORTED", FAILED_TEXT);
  if (hostId === null || from.client === null || auth === null)
    throw enablementError("RPC_ERROR", FAILED_TEXT);
  const client = resolveNamedHostClient({ hostClient: from.client }, hostId);
  const context = client?.getRequestContext() ?? null;
  if (
    client === null ||
    context === null ||
    context.abortSignal.aborted ||
    !context.cloudAuthorized
  )
    throw enablementError("RPC_ERROR", FAILED_TEXT);
  const harnessId =
    Object.entries(TUI_HARNESS_ID_TO_PROVIDER_ID).find(
      (entry) => entry[1] === variables.providerId,
    )?.[0] ?? variables.providerId;
  const result = await auth.setProfileRecordEnabled(
    {
      environmentId,
      expectedHost: expectedHostOf(client, hostId, queryClient),
    },
    harnessId,
    { profileId: variables.profileId, enabled: variables.enabled },
    context.abortSignal,
  );
  return { result, computer: { client, hostId, environmentId } };
}

function throwRefusal(result: ProfileRecordEnablementResult): void {
  if (result.kind === "forbidden")
    throw enablementError("FORBIDDEN", FAILED_TEXT);
  if (result.kind === "conflict")
    throw enablementError("binding-changed", FAILED_TEXT);
  if (result.kind === "failed")
    throw enablementError(
      "RPC_ERROR",
      result.mayHaveLanded ? UNCONFIRMED_TEXT : FAILED_TEXT,
    );
}

function enablementError(
  code: "RPC_ERROR" | "FORBIDDEN" | "binding-changed" | "E_HOST_UNSUPPORTED",
  message: string,
): HostRpcError {
  return new HostRpcError({
    code,
    method: "providers.setProfileEnabled",
    requestId: "profile-availability",
    message,
    fatalDetails: null,
  });
}
