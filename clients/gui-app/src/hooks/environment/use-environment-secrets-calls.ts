import type {
  UseMutationOptions,
  UseMutationResult,
  UseQueryResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  beginEnvironmentCloudOperation,
  beginFollowedEnvironmentCloudOperation,
  onPressedSignIn,
  useCloudSavePress,
  useEnvironmentCloudQuery,
  useEnvironmentHandOver,
  type PressedCloudSave,
} from "@/hooks/environment/use-environment-cloud";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useConfigurationSource } from "@/components/settings/environment/configuration-source";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  useHostOwnEnvironment,
  type HostOwnEnvironment,
} from "@/hooks/environment/use-host-own-environment";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import type {
  EnvironmentCloudFollowedSend,
  EnvironmentCloudMethod,
  EnvironmentCloudResponse,
  EnvironmentCloudSend,
  EnvironmentHandOver,
} from "@/lib/environment/environment-cloud-calls";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import type { HostRpcRegistry } from "@/lib/host";

type SecretsMethod = Extract<
  EnvironmentCloudMethod,
  `environment.secrets.${string}`
>;

export function useSecretsEnvironment(
  client: HostClient<HostRpcRegistry> | null,
): HostOwnEnvironment {
  const source = useConfigurationSource();
  const pick = useEnvironmentPick();
  const onPersonal = source.kind === "host" && pick.kind === "personal";
  const personal = usePersonalEnvironment(onPersonal);
  const own = useHostOwnEnvironment(
    client,
    useRequesterHostId(client),
    source.kind === "host" && pick.kind === "local",
  );
  if (source.kind === "pool") {
    return {
      environmentId: source.environmentId,
      resolved: true,
      retry: own.retry,
    };
  }
  if (onPersonal) {
    return {
      ...personal,
      resolved: personal.resolved && personal.environmentId !== null,
    };
  }
  return own;
}

export function useSecretsRead<Method extends SecretsMethod>(args: {
  readonly method: Method;
  readonly params: RequestOfMethod<HostRpcRegistry, Method>;
  readonly enabled: boolean;
  readonly poll: boolean;
}): UseQueryResult<EnvironmentCloudResponse<Method>, HostRpcError> {
  return useEnvironmentCloudQuery({
    method: args.method,
    params: args.params,
    cacheKeyIdentity: [],
    mapResponse: (response) => response,
    enabled: args.enabled,
    poll: args.poll,
  });
}

/**
 * A Secrets press keeps its own senders; typed values remain dispatch-time
 * reads. A page's write goes through `sendFollowed`: it settles on authn's
 * answer and what the page does with it, while the computers catch up after
 * it. One sent through `send` settles once the computers have read it. Once
 * its sign-in has ended a press fails with the page's `failedText`.
 */
export function useSecretsOperationMutation<
  TData,
  TVariables,
  TContext = unknown,
>(
  args: Omit<
    UseMutationOptions<TData, HostRpcError, TVariables, TContext>,
    "mutationFn"
  > & {
    readonly mutationFn: (
      variables: TVariables,
      send: EnvironmentCloudSend,
      sendFollowed: EnvironmentCloudFollowedSend,
    ) => Promise<TData>;
    readonly failedText: string;
  },
): UseMutationResult<TData, HostRpcError, TVariables, TContext> {
  const press = useCloudSavePress();
  const handOver = useEnvironmentHandOver();
  const { mutationFn, failedText, ...options } = args;
  const startHandOver: EnvironmentHandOver = (environmentId) => {
    void handOver(environmentId).catch(ignoreError);
    return Promise.resolve();
  };
  return usePressCapturedMutation<
    TData,
    HostRpcError,
    TVariables,
    PressedCloudSave,
    TContext
  >(() => press(null), {
    ...options,
    mutationFn: (variables, pressed) =>
      onPressedSignIn(pressed, "environment.secrets", failedText, (cloud) => {
        const source = cloud === null ? null : () => cloud;
        return mutationFn(
          variables,
          beginEnvironmentCloudOperation(source, handOver),
          beginFollowedEnvironmentCloudOperation(source, startHandOver),
        );
      }),
  });
}

export function useSecretsWrite<Method extends SecretsMethod>(args: {
  readonly method: Method;
  readonly mutationKey: ReadonlyArray<unknown>;
  readonly failedText: string;
  /** Asked inside the mutation, just before the send: false sends nothing. */
  readonly mayWrite: (
    request: RequestOfMethod<HostRpcRegistry, Method>,
  ) => boolean;
  /** Starts at authn's answer; the write settles once it has. */
  readonly onAnswer: (
    answer: EnvironmentCloudResponse<Method>,
  ) => Promise<void> | void;
}): UseMutationResult<
  EnvironmentCloudResponse<Method>,
  HostRpcError,
  RequestOfMethod<HostRpcRegistry, Method>
> {
  const { method, mayWrite, failedText, onAnswer } = args;
  return useSecretsOperationMutation<
    EnvironmentCloudResponse<Method>,
    RequestOfMethod<HostRpcRegistry, Method>
  >({
    mutationKey: args.mutationKey,
    mutationFn: async (request, _send, sendFollowed) => {
      if (!mayWrite(request)) throw new Error(failedText);
      return sendFollowed(method, request, onAnswer);
    },
    failedText: args.failedText,
  });
}
