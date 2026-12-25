import { useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ProviderKeyProviderId,
  ProviderKeyRecord,
  ProviderKeyRecordClient,
  ProviderKeyRecordChangeResult,
} from "@traycer-clients/shared/host-client/provider-api-key-change";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useEnvironmentHandOver } from "@/hooks/environment/use-environment-cloud";
import type { CloudProviderKeyScope } from "@/hooks/providers/use-cloud-provider-api-key-query";
import { useAuthService } from "@/lib/host";
import type { EnvironmentHandOver } from "@/lib/environment/environment-cloud-calls";
import { toastFromHostError } from "@/lib/host-error-toast";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";

export interface CloudProviderKeyChange {
  readonly action: "set" | "clear";
}

interface CapturedKeyChange {
  readonly action: CloudProviderKeyChange["action"];
  readonly environmentId: string;
  readonly providerId: ProviderKeyProviderId;
  readonly onOriginSignIn: () => boolean;
  readonly readValue: () => string;
}

function abandonedKeyChange(
  mayHaveDispatched: boolean,
): HostRequestAbortedError {
  return new HostRequestAbortedError({
    message: "Couldn't save the API key.",
    requestId: "",
    method: "provider-keys.change",
    mayHaveDispatched,
  });
}

/** The list as a change's answer leaves it: its provider's live key, or none. */
function withKeyRecord(
  list: EnvironmentProfileRecords,
  record: ProviderKeyRecord,
): EnvironmentProfileRecords {
  const others = list.providerKeys.filter(
    (held) => held.providerId !== record.providerId,
  );
  return {
    ...list,
    providerKeys:
      record.state === "live"
        ? [...others, { ...record, removedAt: null }]
        : others,
  };
}

interface KeyListUpdates {
  readonly show: (record: ProviderKeyRecord) => void;
  readonly reread: () => Promise<void>;
}

/**
 * A captured change owns its secret consumption and what the page reads after
 * it. A key record it changed is handed over: this page reads the cloud's list,
 * and a computer runs from its own copy.
 */
async function executeCloudProviderKeyChange(
  client: ProviderKeyRecordClient,
  captured: CapturedKeyChange,
  handOver: EnvironmentHandOver,
  list: KeyListUpdates,
): Promise<ProviderKeyRecordChangeResult> {
  if (!captured.onOriginSignIn()) throw abandonedKeyChange(false);
  let apiKey = "";
  if (captured.action === "set") {
    try {
      apiKey = captured.readValue();
    } catch {
      throw abandonedKeyChange(false);
    }
  }
  // No await between the captured-person check and the verified-bearer leaf.
  if (!captured.onOriginSignIn()) throw abandonedKeyChange(false);
  let shown = false;
  try {
    const result = await client.changeProviderKeyRecord(
      // The page names its environment; no computer's placement chose it.
      { environmentId: captured.environmentId, expectedHost: null },
      captured.providerId,
      captured.action === "set"
        ? { action: "set", apiKey }
        : { action: "clear" },
      null,
    );
    if (!captured.onOriginSignIn()) throw abandonedKeyChange(true);
    if (result.kind === "refused" || result.kind === "legacy") {
      throw new HostRpcError({
        code: result.kind === "refused" ? result.code : "RPC_ERROR",
        message:
          captured.action === "set"
            ? "Couldn't save the API key."
            : "Couldn't clear the API key.",
        requestId: "",
        method: "provider-keys.change",
        fatalDetails: null,
      });
    }
    // The key is spent; it is not held while a computer reads.
    apiKey = "";
    if (result.kind === "record") {
      handOver(captured.environmentId);
      list.show(result.record);
      shown = true;
    }
    return result;
  } finally {
    apiKey = "";
    if (captured.onOriginSignIn()) {
      // In the same tick as the write above, so a read that began before the
      // change is replaced and cannot put the old key back.
      const read = list.reread();
      // A lost reply may still have applied: Save stays pending through its reread.
      if (!shown) await read;
    }
  }
}

export function useCloudProviderApiKeyMutation(
  scope: CloudProviderKeyScope,
  providerId: ProviderKeyProviderId,
  readValue: () => string,
  clearValueInput: () => void,
): UseMutationResult<
  ProviderKeyRecordChangeResult,
  HostRpcError,
  CloudProviderKeyChange
> {
  const auth = useAuthService();
  const handOver = useEnvironmentHandOver();
  const queries = useQueryClient();
  const recordsKey = cloudProviderKeyKeys.records(
    scope.viewerId,
    scope.identityGeneration,
    scope.environmentId,
  );
  return usePressCapturedMutation<
    ProviderKeyRecordChangeResult,
    HostRpcError,
    CloudProviderKeyChange,
    CapturedKeyChange
  >(
    (variables) => {
      const chosen = auth.chosenSignIn();
      if (
        !scope.canEdit ||
        scope.environmentId === "" ||
        scope.viewerId === "" ||
        chosen.userId !== scope.viewerId ||
        chosen.identityGeneration !== scope.identityGeneration
      ) {
        throw abandonedKeyChange(false);
      }
      return {
        action: variables.action,
        environmentId: scope.environmentId,
        providerId,
        onOriginSignIn: auth.environmentCloud().onOriginSignIn,
        readValue,
      };
    },
    {
      mutationKey: cloudProviderKeyKeys.change(
        scope.viewerId,
        scope.identityGeneration,
        scope.environmentId,
        providerId,
      ),
      // Serialize key writes for one scope+provider so an older write cannot
      // race and commit after a newer one across permission or tab changes.
      scope: {
        id: `cloud-provider-key:${scope.viewerId}:${String(scope.identityGeneration)}:${scope.environmentId}:${providerId}`,
      },
      retry: false,
      mutationFn: (_variables, captured) =>
        executeCloudProviderKeyChange(auth, captured, handOver, {
          show: (record) => {
            queries.setQueryData<EnvironmentProfileRecords>(
              recordsKey,
              (list) =>
                list === undefined ? undefined : withKeyRecord(list, record),
            );
          },
          reread: () =>
            queries.invalidateQueries({ queryKey: recordsKey, exact: true }),
        }),
      onError: (error, variables) =>
        toastFromHostError(
          error,
          variables.action === "set"
            ? "Couldn't save the API key."
            : "Couldn't clear the API key.",
        ),
      onSettled: clearValueInput,
    },
  );
}
