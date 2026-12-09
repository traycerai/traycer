import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  readHarnessConnectionKind,
  readManagedProfileBinding,
  unlinkConfigurationPlanForHost,
  type ManagedProfileBinding,
} from "@traycer-clients/shared/environment/configuration-settings";
import { writeForExpectedHost } from "@traycer-clients/shared/environment/expected-host";
import {
  SETTINGS_REFUSED_MESSAGE,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import { hostAnswerMissing } from "@traycer-clients/shared/host-client/host-answer-missing";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { spendScopeKeysEqual } from "@traycer/protocol/host/provider-profile-inheritance";
import type {
  ProviderId,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { environmentCloudHostError } from "@/lib/environment/environment-cloud-calls";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { expectedHostOf } from "@/lib/host/expected-host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { retireProfileUsage } from "@/lib/rate-limits/retire-profile-usage";
import { toastFromHostError } from "@/lib/host-error-toast";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { PROVIDER_INVALIDATIONS } from "@/hooks/providers/invalidations";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  withHostMutationErrorBoundary,
  withHostQueryErrorBoundary,
} from "@/lib/query/host-query-error-boundary";

export interface BrokeredProfileConnection {
  /** This computer's row, which the host signs out. */
  readonly profileId: string;
  readonly environmentId: string;
  readonly environmentProfileId: string;
  readonly providerId: ProviderId;
  readonly credentialIdentity: ProviderProfile["credentialIdentity"];
}

/** A row with `aliases` is a record's, which this does not disconnect. */
export function brokeredProfileConnection(
  providerId: ProviderId,
  profile: ProviderProfile,
): BrokeredProfileConnection | null {
  const home = profile.credentialHome;
  const environmentPresence = home?.environmentPresence;
  const environmentProfileId = profile.environmentProfileId ?? null;
  if (
    profile.aliases !== undefined ||
    home?.custodyClass !== "brokered" ||
    profile.presence?.kind !== "admitted" ||
    environmentPresence?.scope !== "environment" ||
    environmentProfileId === null
  )
    return null;
  return {
    profileId: profile.profileId,
    environmentId: environmentPresence.environmentId,
    environmentProfileId,
    providerId,
    credentialIdentity: profile.credentialIdentity,
  };
}

/** "setup-token" holds only while the entry's connection is a setup token. */
function rowAccountMatch(
  connection: BrokeredProfileConnection,
  binding: ManagedProfileBinding,
): "bound" | "setup-token" | "other" {
  const identity = connection.credentialIdentity;
  const key = binding.spendScopeKey;
  if (identity?.kind === "spend-scoped")
    return key !== null && spendScopeKeysEqual(identity.spendScopeKey, key)
      ? "bound"
      : "other";
  if (identity?.kind === "accountless" && key === null) return "bound";
  return connection.providerId === "claude-code" &&
    identity?.kind === "unidentified" &&
    key === null
    ? "setup-token"
    : "other";
}

const UNLINK_METHOD = "environment.plans.unlink";

function refusedDisconnect(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: SETTINGS_REFUSED_MESSAGE,
    requestId: "",
    method: UNLINK_METHOD,
    fatalDetails: null,
  });
}

/** This code and method select the existing binding-changed toast. */
function bindingChanged(): HostRpcError {
  return new HostRpcError({
    code: "binding-changed",
    message: SETTINGS_REFUSED_MESSAGE,
    requestId: "",
    method: "providers.signOutProfile",
    fatalDetails: null,
  });
}

async function assertBoundTo(
  client: HostClient<HostRpcRegistry>,
  environmentId: string,
): Promise<void> {
  const binding = await client
    .request("environment.host.read", {})
    .catch(() => null);
  if (binding === null || binding.sharingGeneration === null)
    throw refusedDisconnect();
  if (binding.environment.environmentId !== environmentId)
    throw bindingChanged();
}

function readOnSignIn<T>(
  cloud: EnvironmentCloud | null,
  read: (cloud: EnvironmentCloud) => Promise<T>,
): Promise<T> {
  return withHostQueryErrorBoundary(UNLINK_METHOD, async () => {
    cloudVerdictPreflight(UNLINK_METHOD)();
    if (cloud === null) throw hostClientUnavailableError(UNLINK_METHOD);
    try {
      return await read(cloud);
    } catch (error) {
      throw environmentCloudHostError(UNLINK_METHOD, error);
    }
  });
}

const SIGN_OUT_METHOD = "providers.signOutProfile";

/**
 * Ends the entry's connection at authn. Sends the entry's binding version, not the row's presence counter (this
 * computer's); no entry means it is already disconnected. The unlink names this
 * computer, so it lands only while the computer is still in the environment; a
 * refusal runs the whole check once more only if the computer is still there.
 * Answers whether this call ended the connection.
 */
async function disconnect(
  client: HostClient<HostRpcRegistry>,
  cloud: EnvironmentCloud | null,
  connection: BrokeredProfileConnection,
  queryClient: QueryClient,
): Promise<boolean> {
  const { environmentId } = connection;
  const disconnectIn = async (
    hostId: string | null,
  ): Promise<"unlinked" | "already_disconnected" | "host_not_bound"> => {
    const assertBound = (): Promise<void> =>
      assertBoundTo(client, environmentId);
    await assertBound();
    const harness = providerIdToGuiHarnessId(connection.providerId);
    const binding = await readOnSignIn(cloud, (signedIn) =>
      readManagedProfileBinding(
        signedIn,
        environmentId,
        harness,
        connection.environmentProfileId,
      ),
    );
    await assertBound();
    if (binding === null) return "already_disconnected";
    const match = rowAccountMatch(connection, binding);
    if (match === "other") throw bindingChanged();
    if (match === "setup-token") {
      const kind = await readOnSignIn(cloud, (signedIn) =>
        readHarnessConnectionKind(
          signedIn,
          environmentId,
          harness,
          binding.entryProfileId,
        ),
      );
      await assertBound();
      if (kind !== "setup_token") throw bindingChanged();
    }
    const bindingVersion = binding.bindingVersion;
    if (typeof bindingVersion !== "number") throw refusedDisconnect();
    const answer = await readOnSignIn(cloud, (signedIn) =>
      unlinkConfigurationPlanForHost(
        signedIn,
        environmentId,
        binding.entryProfileId,
        bindingVersion,
        hostId,
      ),
    );
    if (answer.outcome === "forbidden") throw refusedDisconnect();
    if (answer.outcome === "host_not_bound") return "host_not_bound";
    return answer.outcome === "unlinked" ? "unlinked" : "already_disconnected";
  };
  const outcome = await writeForExpectedHost(
    {
      environmentId,
      expectedHost: expectedHostOf(
        client,
        client.getActiveHostId(),
        queryClient,
      ),
    },
    disconnectIn,
    (answer) => answer === "host_not_bound",
    () => cloud?.onOriginSignIn() === true,
  );
  // A second refusal is the one any other 409 from this unlink gives.
  if (outcome === "host_not_bound") throw bindingChanged();
  return outcome === "unlinked";
}

/** Both legs' sign-in, taken at the press: the unlink's cloud and the host's. */
interface PressedSignOut {
  readonly write: WritePress;
  readonly cloud: EnvironmentCloud | null;
}

/**
 * Once this call ended the connection, a host that never answers the sign-out
 * is not a failure: the host signs out from the environment's published
 * sign-out when it reads it. The same holds for a host leg the press's ended
 * sign-in keeps from going out. A refusal the host answers still fails.
 */
export function useSignOutBrokeredProfile(): UseMutationResult<
  void,
  HostRpcError,
  BrokeredProfileConnection,
  { readonly hostId: string | null }
> {
  const source = useEnvironmentCloud();
  const client = useHostClient();
  const queryClient = useQueryClient();
  const press = useWritePress();
  return usePressCapturedMutation<
    void,
    HostRpcError,
    BrokeredProfileConnection,
    PressedSignOut,
    { readonly hostId: string | null }
  >(
    () => ({ write: press(), cloud: source === null ? null : source() }),
    {
      onMutate: () => ({ hostId: client.getActiveHostId() }),
      mutationFn: (connection, { write, cloud }) =>
        failedOnPress(write, SIGN_OUT_METHOD, async () => {
          const ended = await disconnect(
            client,
            cloud,
            connection,
            queryClient,
          );
          await withHostMutationErrorBoundary(SIGN_OUT_METHOD, async () => {
            try {
              await sendOnPress(write, SIGN_OUT_METHOD, () =>
                client.request(SIGN_OUT_METHOD, {
                  providerId: connection.providerId,
                  profileId: connection.profileId,
                }),
              );
            } catch (error) {
              if (
                !ended ||
                !(
                  hostAnswerMissing(error) ||
                  error instanceof SettingsSaveSignInEndedError
                )
              )
                throw error;
            }
          });
        }),
    onSuccess: (_data, connection, context) => {
      if (context.hostId === null) return;
      retireProfileUsage(
        queryClient,
        context.hostId,
        connection.providerId,
        connection.profileId,
      );
      for (const method of PROVIDER_INVALIDATIONS) {
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(context.hostId, method),
        });
      }
    },
      onError: (error) => toastFromHostError(error, "Couldn't sign out."),
    },
  );
}
