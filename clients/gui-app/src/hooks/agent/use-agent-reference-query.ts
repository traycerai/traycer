import { useMemo } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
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
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type {
  ChatOpenAddress,
  ChatOpenExpectationEntry,
} from "@/lib/chats/chat-open-expectations";
import type { HostRpcRegistry } from "@/lib/host";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";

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
      enabled:
        taskId !== null &&
        supported &&
        cloudAuthorized &&
        viewerUserId.length > 0,
      refetchOnWindowFocus: false,
      // A refusal is the answer; only a transport failure can recover.
      retry: (_failureCount, error) => isTransientHostRpcFailure(error),
    },
  });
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
    (expected.publicId === null || agent.publicId === expected.publicId);
  return sameAddress ? expected.ownerUserId : null;
}

export type AgentReferenceReask =
  | {
      readonly kind: "answered";
      readonly response: ResponseOfMethod<
        HostRpcRegistry,
        "agent.resolveReference"
      >;
    }
  /** Nothing is known to have changed: the agent could not be checked. */
  | { readonly kind: "unchecked" }
  /** The host failed the call itself, which is not "could not check". */
  | { readonly kind: "fault"; readonly error: HostRpcError };

/**
 * The same question asked again, now and never from the cache, for an open
 * that must act on the current answer. Could not check is the method's own
 * `AGENT_REFERENCE_UNCHECKED`, a transport failure (this computer's host not
 * connected, a timeout), or a session with no cloud verdict to ask with. Any
 * other error is the host's fault.
 */
export async function reaskAgentReference(
  client: HostClient<HostRpcRegistry>,
  taskId: string,
  text: string,
  signal: AbortSignal,
): Promise<AgentReferenceReask> {
  try {
    cloudVerdictPreflight(METHOD)();
  } catch {
    return { kind: "unchecked" };
  }
  try {
    const response = await client.requestWithSignal(
      METHOD,
      { taskId, text },
      signal,
    );
    return { kind: "answered", response };
  } catch (error) {
    if (!(error instanceof HostRpcError)) return { kind: "unchecked" };
    if (
      error.code === "AGENT_REFERENCE_UNCHECKED" ||
      isTransientHostRpcFailure(error)
    ) {
      return { kind: "unchecked" };
    }
    return { kind: "fault", error };
  }
}
