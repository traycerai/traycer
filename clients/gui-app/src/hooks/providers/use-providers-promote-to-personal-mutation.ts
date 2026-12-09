import { useCallback, useState } from "react";
import {
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  readMcpPromoteIntent,
  recordMcpPromoteIntent,
  type McpPromoteIntentState,
} from "@traycer-clients/shared/environment/mcp-promote-intent";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import { readServingTierHostId } from "@/lib/host/app-serving-decision";
import type {
  HostRpcError,
  RequiredHostMethodVersion,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  NativePromoteToPersonalMutationV15,
  ProviderNativeScope,
} from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderId,
  ProvidersNativeMutateRequestV15,
} from "@traycer/protocol/host/provider-schemas";
import { negotiatedVersionMeetsRequirement } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  addToConfigurationFailure,
  promoteRefusalText,
} from "@/components/settings/environment/mcp-skills-copy";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { withHostMutationLifecycleBoundary } from "@/hooks/host/use-host-query";
import {
  failedOnPress,
  pressEndedError,
  sendOnPress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { toastFromHostError } from "@/lib/host-error-toast";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { withHostQueryErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";

const METHOD = "providers.nativeMutate";

/** Below it the arm drops `intentOperationId` and no intent is recorded. */
const PROMOTE_INTENT_REQUIRED_HOST_VERSION: RequiredHostMethodVersion = {
  method: METHOD,
  version: { major: 1, minor: 5 },
};

export interface PromoteToEnvironmentVariables {
  readonly providerId: ProviderId;
  readonly entryKind: "mcp" | "skills";
  readonly scope: ProviderNativeScope;
  readonly workspaceRoot: string | null;
  readonly name: string;
  /** null writes wherever this host writes. */
  readonly expectedEnvironmentId: string | null;
}

/** `refreshLists` reads again for an upload that may still land. */
export type PromoteToEnvironmentOutcome =
  | { readonly kind: "added" }
  | {
      readonly kind: "refused";
      readonly text: string;
      readonly refreshLists: boolean;
    };

interface PromoteContext {
  readonly hostId: string | null;
}

type CapturedPromoteRequest =
  | {
      readonly kind: "ready";
      readonly hostId: string | null;
      readonly write: WritePress;
      readonly operation: EnvironmentCloud | null;
      readonly intentRequired: boolean;
    }
  | {
      readonly kind: "failed";
      readonly hostId: string | null;
      readonly error: unknown;
    };

interface RecordedIntent {
  readonly environmentId: string;
  readonly operationId: string;
  /** The read back goes on the click's sign-in too. */
  readonly operation: EnvironmentCloud;
}

/**
 * "Add to <environment>" on an MCP server or skill this host has and the
 * environment it serves does not (`providers.nativeMutate`'s
 * `promoteToPersonal`): the entry is uploaded so every computer of that
 * environment gets it. Never sent without the click.
 *
 * For an MCP server, on a host that takes it, the click first records an `mcp_promote` intent on
 * the person's sign-in for this computer at its sharing generation and the server's name; the
 * computer uploads on its own token against it, and the intent is read back. The click is one
 * operation on the sign-in current when it was pressed: both authn calls go on it, and the upload
 * is not asked for once that sign-in is gone. A skill is promoted with no intent.
 *
 * A refusal is an answer, not a transport error: it comes back as
 * `refused` with its words, and only a failed send toasts. Every leg goes only
 * while the click's sign-in is current. Once it has ended the click fails as
 * that press, with no inline refusal: told only where its notice shows.
 */
export function useProvidersPromoteToPersonal(
  environmentName: string,
): UseMutationResult<
  PromoteToEnvironmentOutcome,
  HostRpcError,
  PromoteToEnvironmentVariables,
  PromoteContext
> {
  const client = useHostClient();
  const cloud = useEnvironmentCloud();
  const press = useWritePress();
  const queries = useQueryClient();
  const [capturedRequests] = useState(
    () => new WeakMap<PromoteToEnvironmentVariables, CapturedPromoteRequest>(),
  );
  const mutationFn = useCallback(
    (
      variables: PromoteToEnvironmentVariables,
    ): Promise<PromoteToEnvironmentOutcome> =>
      withHostQueryErrorBoundary(METHOD, async () => {
        const captured = capturedRequests.get(variables);
        if (captured === undefined)
          throw new Error("Missing promote request capture.");
        if (captured.kind === "failed") throw captured.error;
        const { write, operation } = captured;
        // The intent's operation was taken at the same press: either ending
        // ends the click.
        const ended = (): boolean =>
          writePressEnded(write) ||
          (operation !== null && !operation.onOriginSignIn());
        const run = async (): Promise<PromoteToEnvironmentOutcome> => {
          let intent: RecordedIntent | null = null;
          if (captured.intentRequired) {
            if (operation === null) return intentOutcome(null, environmentName);
            if (ended()) throw pressEndedError(write, METHOD, null);
            const operationId = crypto.randomUUID();
            const binding = await sendOnPress(
              write,
              "environment.host.read",
              () => client.request("environment.host.read", {}),
            );
            const recorded = await recordIntent(
              binding,
              operation,
              operationId,
              variables.name,
            );
            if (ended()) throw pressEndedError(write, METHOD, null);
            if (recorded === null) return intentOutcome(null, environmentName);
            intent = { environmentId: recorded, operationId, operation };
          }
          const promote: NativePromoteToPersonalMutationV15 = {
            kind: "promoteToPersonal",
            entryKind: variables.entryKind,
            scope: variables.scope,
            workspaceRoot: variables.workspaceRoot,
            name: variables.name,
            intentOperationId: intent?.operationId ?? null,
          };
          const request: ProvidersNativeMutateRequestV15 = {
            providerId: variables.providerId,
            mutation: promote,
            executableWriteGrant: null,
            expectedEnvironmentId: variables.expectedEnvironmentId,
          };
          if (ended()) throw pressEndedError(write, METHOD, null);
          const { result } = await sendOnPress(write, METHOD, () =>
            client.request(METHOD, request),
          );
          if (!result.ok) {
            return {
              kind: "refused",
              text: promoteRefusalText(
                result.code,
                result.detail,
                environmentName,
              ),
              refreshLists: false,
            };
          }
          if (intent === null) return { kind: "added" };
          if (ended()) throw pressEndedError(write, METHOD, null);
          return intentOutcome(await readIntentState(intent), environmentName);
        };
        return failedOnPress(write, METHOD, async () => {
          const outcome = await run();
          // A refusal shows inline to whoever is on the page now, so once the
          // click's sign-in ended it is the press's failure instead.
          if (outcome.kind === "refused" && ended())
            throw pressEndedError(write, METHOD, null);
          return outcome;
        });
      }),
    [capturedRequests, client, environmentName],
  );
  const onMutate = useCallback(
    (variables: PromoteToEnvironmentVariables) => ({
      hostId: capturedRequests.get(variables)?.hostId ?? null,
    }),
    [capturedRequests],
  );
  const onSettled = useCallback(
    (
      outcome: PromoteToEnvironmentOutcome | undefined,
      error: HostRpcError | null,
      variables: PromoteToEnvironmentVariables,
      context: PromoteContext | undefined,
    ) => {
      capturedRequests.delete(variables);
      if (context?.hostId === null || context === undefined) return;
      if (
        error === null &&
        outcome?.kind === "refused" &&
        !outcome.refreshLists
      )
        return;
      // The native lists (the row's mark) and the host's status (where the
      // item now applies) both change, on the host the click was sent on.
      // A lost answer may follow a committed upload, so errors re-read too.
      for (const method of ["providers.list", "environment.status"] as const) {
        void queries.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            readServingTierHostId(method, context.hostId, null, null),
            method,
          ),
        });
      }
    },
    [capturedRequests, queries],
  );
  const mutation = useMutation<
    PromoteToEnvironmentOutcome,
    HostRpcError,
    PromoteToEnvironmentVariables,
    PromoteContext
  >(
    withHostMutationLifecycleBoundary(METHOD, {
      mutationKey: providersMutationKeys.promoteToPersonal(),
      mutationFn,
      onMutate,
      onSuccess: (outcome, variables) => {
        if (outcome.kind === "refused" && !outcome.refreshLists) return;
        // The entry joins the configuration, so the MCP servers and Skills
        // pages' lists move too, on every host that read them.
        if (variables.expectedEnvironmentId !== null) {
          invalidateConfigurationReads(
            queries,
            variables.expectedEnvironmentId,
            [
              "environment.configuration.mcpServers.list",
              "environment.configuration.items",
              "environment.configuration.skills.list",
            ],
          );
        }
      },
      onSettled,
      onError: (error) => {
        toastFromHostError(error, addToConfigurationFailure(environmentName));
      },
    }),
  );

  const capture = (
    variables: PromoteToEnvironmentVariables,
  ): PromoteToEnvironmentVariables => {
    // TanStack yields before onMutate. A distinct variables object pairs
    // each press with its own capture, even when callers reuse their input.
    const request = { ...variables };
    const hostId = client.getActiveHostId();
    try {
      const intentRequired =
        variables.entryKind === "mcp" && takesIntent(client);
      const operation = intentRequired && cloud !== null ? cloud() : null;
      capturedRequests.set(request, {
        kind: "ready",
        hostId,
        write: press(),
        operation,
        intentRequired,
      });
    } catch (error) {
      capturedRequests.set(request, { kind: "failed", hostId, error });
    }
    return request;
  };

  return {
    ...mutation,
    mutate: (variables, options) =>
      mutation.mutate(capture(variables), options),
    mutateAsync: (variables, options) =>
      mutation.mutateAsync(capture(variables), options),
  };
}

function takesIntent(client: HostRequester<HostRpcRegistry>): boolean {
  const hostId = client.getActiveHostId();
  if (hostId === null) return false;
  const version = readNegotiatedMethodVersion(hostId, METHOD);
  return (
    version !== null &&
    version !== false &&
    negotiatedVersionMeetsRequirement(
      version,
      PROMOTE_INTENT_REQUIRED_HOST_VERSION,
    )
  );
}

/** null when the computer cannot name its generation or authn did not hold the intent. */
async function recordIntent(
  binding: ResponseOfMethod<HostRpcRegistry, "environment.host.read">,
  operation: EnvironmentCloud,
  operationId: string,
  serverName: string,
): Promise<string | null> {
  if (binding.sharingGeneration === null) return null;
  const environmentId = binding.environment.environmentId;
  try {
    await recordMcpPromoteIntent(operation, environmentId, {
      operationId,
      sourceHostId: binding.hostId,
      sourceSharingGeneration: binding.sharingGeneration,
      serverName,
    });
  } catch {
    return null;
  }
  return environmentId;
}

async function readIntentState(
  intent: RecordedIntent,
): Promise<McpPromoteIntentState | null> {
  try {
    return await readMcpPromoteIntent(
      intent.operation,
      intent.environmentId,
      intent.operationId,
    );
  } catch {
    return null;
  }
}

/** A pending intent may still be used a moment later, so its lists are read again. */
function intentOutcome(
  state: McpPromoteIntentState | null,
  environmentName: string,
): PromoteToEnvironmentOutcome {
  if (state?.state === "consumed") return { kind: "added" };
  return {
    kind: "refused",
    text: addToConfigurationFailure(environmentName),
    refreshLists: state?.state === "pending",
  };
}
