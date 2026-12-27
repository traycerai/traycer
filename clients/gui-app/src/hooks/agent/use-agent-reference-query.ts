import { publicIdsEqual } from "@/stores/epics/canvas/types";
import { useMemo } from "react";
import type {
  QueryClient,
  UseMutationResult,
  UseQueryResult,
} from "@tanstack/react-query";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  HostRpcError,
  isTransientHostRpcFailure,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  readHostMethodSupport,
  useHostMethodSupport,
} from "@/hooks/host/use-host-supports-method";
import {
  hostQueryEntryKey,
  useHostMutation,
  useHostQuery,
} from "@/hooks/host/use-host-query";
import {
  readHostReadiness,
  useReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import type {
  ChatOpenAddress,
  ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import type { HostRpcRegistry } from "@/lib/host";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { titleOrUntitled } from "@/markdown/components/agent-chip-label";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { readEffectiveHostIdSnapshot } from "@/stores/host/selection-authority-store";

const METHOD = "agent.resolveReference";

/**
 * The agent a complete id names, asked of the computer the surface is on and
 * anchored on the surface's task. With no task (`taskId` null) nothing is
 * asked.
 *
 * The method is optional, so a computer that has not advertised it is never
 * asked, and a reader keeps whatever it already drew. The answer is the
 * viewer's (which rows the cloud lets them see), so the key carries the
 * viewer and the read waits for a cloud verdict. One read per id per viewer
 * and computer, shared by every chip that names it.
 */
export function useAgentReferenceQuery(args: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly taskId: string | null;
  readonly text: string;
}): UseQueryResult<
  ResponseOfMethod<HostRpcRegistry, "agent.resolveReference">,
  HostRpcError
> {
  const { client, taskId, text } = args;
  const hostId = useReactiveHostReadiness(client).hostId;
  const supported = useHostMethodSupport(hostId, METHOD) === true;
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const params = useMemo(
    () => ({ taskId: taskId ?? "", text }),
    [taskId, text],
  );
  return useHostQuery<HostRpcRegistry, "agent.resolveReference">({
    cacheKeyIdentity: [viewerUserId],
    client,
    method: METHOD,
    params,
    preflight: cloudVerdictPreflight(METHOD),
    options: {
      enabled: isAgentReferenceQueryAllowed({
        taskId,
        supported,
        cloudAuthorized,
        viewerUserId,
      }),
      refetchOnWindowFocus: false,
      // A refusal is the answer; only a transport failure can recover.
      retry: (_failureCount, error) => isTransientHostRpcFailure(error),
    },
  });
}

function isAgentReferenceQueryAllowed(args: {
  readonly taskId: string | null;
  readonly supported: boolean;
  readonly cloudAuthorized: boolean;
  readonly viewerUserId: string;
}): boolean {
  return (
    args.taskId !== null &&
    args.supported &&
    args.cloudAuthorized &&
    args.viewerUserId.length > 0
  );
}

/**
 * The agent an {@link useAgentReferenceQuery} result draws, or `null` when the
 * lookup cannot run now, its last read failed, or it found no agent.
 */
export function locatedAgentFromLookup(args: {
  readonly enabled: boolean;
  readonly isError: boolean;
  readonly data:
    | ResponseOfMethod<HostRpcRegistry, "agent.resolveReference">
    | undefined;
}): ReferencedAgent | null {
  const result = args.enabled && !args.isError ? args.data?.result : undefined;
  return result?.match === "agent" ? result.agent : null;
}

/**
 * The chip label {@link useAgentReferenceQuery}'s cached answer would draw for
 * `text` under `taskId`, or `null` when the lookup would not run now, failed,
 * or holds no matching agent. Reads the query cache synchronously and sends no
 * host request.
 */
export function readCachedLocatedAgentLabel(args: {
  readonly queryClient: QueryClient;
  readonly client: HostClient<HostRpcRegistry>;
  readonly taskId: string | null;
  readonly text: string;
}): string | null {
  const { queryClient, client, taskId, text } = args;
  if (taskId === null) return null;
  const readiness = readHostReadiness(client);
  const supported = readHostMethodSupport(readiness.hostId, METHOD) === true;
  const authState = useAuthStore.getState();
  const viewerUserId = authState.contextMetadata?.userId ?? "";
  const cloudAuthorized = authorizesCloudCapability(authState.status);
  const enabled =
    readiness.canExecute &&
    isAgentReferenceQueryAllowed({
      taskId,
      supported,
      cloudAuthorized,
      viewerUserId,
    });
  if (!enabled) return null;
  const queryKey = hostQueryEntryKey<HostRpcRegistry, typeof METHOD>({
    hostId: readiness.hostId,
    effectiveHostId: readEffectiveHostIdSnapshot(),
    method: METHOD,
    params: { taskId, text },
    cacheKeyIdentity: [viewerUserId],
    serving: readAppServingDecision(),
  });
  const query = queryClient
    .getQueryCache()
    .find<ResponseOfMethod<HostRpcRegistry, typeof METHOD>, HostRpcError>({
      queryKey,
      exact: true,
    });
  const agent = locatedAgentFromLookup({
    enabled,
    isError: query?.state.status === "error",
    data: query?.state.data,
  });
  return agent === null ? null : titleOrUntitled(agent.title, "chat");
}

/**
 * The owner an open by address stated, once the method, asked again, still
 * names that agent at the tile's address: same task, chat, owner and host,
 * and the public id the expectation states, if it states one (a re-check that
 * lost or changed it names something else). `null` while disabled or
 * unanswered, and when the answer names anything else.
 *
 * For the published copy a not-visible tile swaps in: the copy is read by
 * owner, and a tile opened by address has no record to take one from, so it
 * takes the expectation's, and only after this. Keyed by the expectation's
 * token, so each open asks afresh rather than reading the chip's cached answer.
 * `hostId` is the host `client` speaks to.
 */
export function useReconfirmedAddressOwner(args: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly entry: ChatOpenExpectationEntry | null;
  readonly address: ChatOpenAddress;
  readonly enabled: boolean;
}): string | null {
  const { client, entry, address } = args;
  const supported = useHostMethodSupport(args.hostId, METHOD) === true;
  const viewerUserId = useCloudChatViewerId();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const askedText = entry?.askedText ?? null;
  const params = useMemo(
    () => ({ taskId: address.epicId, text: askedText ?? "" }),
    [address.epicId, askedText],
  );
  const enabled =
    args.enabled &&
    askedText !== null &&
    supported &&
    cloudAuthorized &&
    viewerUserId.length > 0;
  const reask = useHostQuery<HostRpcRegistry, "agent.resolveReference">({
    cacheKeyIdentity: [viewerUserId, entry?.token ?? null],
    client,
    method: METHOD,
    params,
    preflight: cloudVerdictPreflight(METHOD),
    options: {
      enabled,
      refetchOnWindowFocus: false,
      retry: (_failureCount, error) => isTransientHostRpcFailure(error),
    },
  });
  // A query that cannot run now (disabled by the caller, or by the host
  // losing readiness) or whose last read failed keeps its last data; the
  // owner it named is not this hook's answer then.
  return reask.isEnabled && !reask.isError
    ? ownerIfSameAddress(entry, reask.data, address)
    : null;
}

function ownerIfSameAddress(
  entry: ChatOpenExpectationEntry | null,
  response:
    | ResponseOfMethod<HostRpcRegistry, "agent.resolveReference">
    | undefined,
  address: ChatOpenAddress,
): string | null {
  if (entry === null || response === undefined) return null;
  const result = response.result;
  if (result.match !== "agent") return null;
  const { agent } = result;
  const { expected } = entry;
  const sameAddress =
    agent.identity.taskId === address.epicId &&
    agent.identity.chatId === address.chatId &&
    agent.identity.ownerUserId === expected.ownerUserId &&
    agent.ownerHostId === address.hostId &&
    (expected.publicId === null ||
      publicIdsEqual(agent.publicId, expected.publicId));
  return sameAddress ? expected.ownerUserId : null;
}

interface AgentReferenceReaskVariables {
  readonly client: HostClient<HostRpcRegistry>;
  readonly taskId: string;
  readonly text: string;
  readonly signal: AbortSignal;
}

function uncheckedReaskError(): HostRpcError {
  return new HostRpcError({
    code: "AGENT_REFERENCE_UNCHECKED",
    message: "The agent reference could not be checked.",
    requestId: "client-reference-recheck",
    method: METHOD,
    fatalDetails: null,
  });
}

/** Each click asks once, independently of the query that drew the chip. */
export function useAgentReferenceReask(): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, typeof METHOD>,
  HostRpcError,
  AgentReferenceReaskVariables
> {
  return useHostMutation<
    HostRpcRegistry,
    typeof METHOD,
    unknown,
    AgentReferenceReaskVariables
  >({
    // The serving wait can outlast the client selected at the click.
    client: ({ client }) => client,
    method: METHOD,
    mapVariables: ({ taskId, text }) => {
      try {
        cloudVerdictPreflight(METHOD)();
      } catch {
        throw uncheckedReaskError();
      }
      return { taskId, text };
    },
    signalFor: ({ signal }) => signal,
    mapDispatchError: (error) =>
      error instanceof HostRpcError ? error : uncheckedReaskError(),
    options: { networkMode: "always", retry: false },
  });
}
