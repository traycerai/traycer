import type {
  AuthnSecretsCreateResponse,
  AuthnSecretsReplaceValueResponse,
} from "@traycer-clients/shared/environment/configuration-secrets";
import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  HostRpcError,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { useSecretsMayWriteNow } from "@/hooks/environment/team/use-environment-secret-access";
import { useSecretsListNow } from "@/hooks/environment/team/use-secrets-query";
import {
  invalidateEnvironmentReads,
  useEnvironmentHandOver,
} from "@/hooks/environment/use-environment-cloud";
import {
  useSecretsEnvironment,
  useSecretsOperationMutation,
} from "@/hooks/environment/use-environment-secrets-calls";
import type { HostRpcRegistry } from "@/lib/host";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { mayHaveLanded } from "@/lib/environment/environment-cloud-calls";
import { settingsDetailsMutationKeys } from "@/lib/query-keys/settings-details-query-keys";
import { replaceOutcome } from "@/lib/sandboxes/secret-replace-outcome";

/**
 * The writes that carry a typed secret value: Add a secret's Verify and Save,
 * and Replace value. Each takes a reader the dialog fills, called at
 * dispatch, so the value never becomes the mutation's variables and reaches
 * no query or mutation cache.
 *
 * Each is the app's own call to authn on the person's sign-in, naming the
 * environment the page's secrets calls name (`useSecretsEnvironment`). Its
 * sign-in is captured at the press, before the mutation can yield; the typed
 * value is still read only when its request is dispatched.
 */

interface CapturedHost {
  readonly hostId: string | null;
}

/** A create's request, and what tells its draft from another (`SentSecretCreate`). */
interface SecretCreateToSend {
  readonly request: RequestOfMethod<
    HostRpcRegistry,
    "environment.secrets.create"
  >;
  /** Renewed when any field changes, the limits with them. */
  readonly draft: symbol;
}

/**
 * A create. When its answer is lost the list decides: a key it names now by
 * the name sent, and did not before, was saved, unless an earlier press of the
 * name sent something else and may be what landed.
 */
export function useEnvironmentSecretsCreateMutation(
  client: HostClient<HostRpcRegistry>,
  readToSend: () => SecretCreateToSend,
): UseMutationResult<
  AuthnSecretsCreateResponse,
  HostRpcError,
  void,
  CapturedHost
> {
  const { environmentId } = useSecretsEnvironment(client);
  const queryClient = useQueryClient();
  const mayWriteNow = useSecretsMayWriteNow();
  const listNow = useSecretsListNow();
  const handOver = useEnvironmentHandOver();
  return useSecretsOperationMutation<
    AuthnSecretsCreateResponse,
    void,
    CapturedHost
  >({
    mutationKey: settingsDetailsMutationKeys.secretCreate(),
    failedText: "Couldn't save this secret.",
    mutationFn: async (_variables, send, sendFollowed) => {
      if (!mayWriteNow(environmentId)) {
        throw new Error("Couldn't save this secret.");
      }
      const toSend = readToSend();
      const request = { ...toSend.request, environmentId };
      const sent = { name: request.name, draft: toSend.draft, limits: [] };
      const before = listNow.lastRead(environmentId);
      try {
        return await listNow.sendCreate(environmentId, sent, () =>
          sendFollowed("environment.secrets.create", request, (outcome) => {
            if (outcome.outcome !== "refused") {
              void invalidateEnvironmentReads(queryClient, SECRET_READS);
            }
          }),
        );
      } catch (error) {
        if (!mayHaveLanded(error)) throw error;
        const list =
          (await listNow.readNow(environmentId, () =>
            send("environment.secrets.list", { environmentId }),
          )) ?? listNow.lastRead(environmentId);
        const saved =
          list === null
            ? null
            : listNow.savedBy(environmentId, sent, before, list);
        if (saved === null) throw error;
        if (environmentId !== null) {
          void handOver(environmentId).catch(ignoreError);
        }
        return { outcome: "created", secret: saved };
      }
    },
    onMutate: () => ({ hostId: null }),
  });
}

export function useEnvironmentSecretsVerifyCandidateMutation(
  client: HostClient<HostRpcRegistry>,
  readRequest: () => RequestOfMethod<
    HostRpcRegistry,
    "environment.secrets.verify"
  >,
): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "environment.secrets.verify">,
  HostRpcError,
  void
> {
  const { environmentId } = useSecretsEnvironment(client);
  const mayWriteNow = useSecretsMayWriteNow();
  return useSecretsOperationMutation<
    ResponseOfMethod<HostRpcRegistry, "environment.secrets.verify">,
    void
  >({
    mutationKey: settingsDetailsMutationKeys.secretVerifyCandidate(),
    failedText: "Couldn't check.",
    mutationFn: async (_variables, _send, sendFollowed) => {
      if (!mayWriteNow(environmentId)) throw new Error("Couldn't check.");
      return sendFollowed(
        "environment.secrets.verify",
        { ...readRequest(), environmentId },
        () => undefined,
      );
    },
  });
}

/** The compare-and-set a replacement names; the value is read at dispatch. */
export interface SecretReplaceTarget {
  readonly secretId: string;
  readonly expectedVersionId: string;
}

export function useEnvironmentSecretsReplaceValueMutation(
  client: HostClient<HostRpcRegistry>,
  readValue: () => string,
): UseMutationResult<
  AuthnSecretsReplaceValueResponse,
  HostRpcError,
  SecretReplaceTarget,
  CapturedHost
> {
  const { environmentId } = useSecretsEnvironment(client);
  const queryClient = useQueryClient();
  const mayWriteNow = useSecretsMayWriteNow();
  return useSecretsOperationMutation<
    AuthnSecretsReplaceValueResponse,
    SecretReplaceTarget,
    CapturedHost
  >({
    mutationKey: settingsDetailsMutationKeys.secretReplaceValue(),
    failedText: "Couldn't replace the value.",
    mutationFn: async (target, _send, sendFollowed) => {
      if (!mayWriteNow(environmentId)) {
        throw new Error("Couldn't replace the value.");
      }
      return sendFollowed(
        "environment.secrets.replaceValue",
        { ...target, value: readValue(), environmentId },
        (answer) => {
          // Accepted, or changed elsewhere: either way the list moved.
          const outcome = replaceOutcome(answer);
          if (outcome.kind === "accepted" || outcome.reread) {
            void invalidateEnvironmentReads(queryClient, SECRET_READS);
          }
        },
      );
    },
    onMutate: () => ({ hostId: null }),
  });
}
