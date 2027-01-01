import type { A2aReviewRequestResult } from "@traycer-clients/shared/host-client/a2a-review-request";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { useMemo, useState } from "react";
import { z } from "zod";
import {
  a2aReviewListResponseSchema,
  a2aReviewReadResponseSchema,
  a2aReviewDecideResponseSchema,
  a2aReviewScreeningStatusResponseSchema,
} from "@traycer/protocol/host/a2a-review/schemas";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { isTeamComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useRequesterHost } from "@/hooks/host/use-requester-host-id";
import { verifiedSessionKey } from "@/lib/auth/sign-in-lifetime";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";

const operations = {
  "a2aReview.list": ["list", a2aReviewListResponseSchema],
  "a2aReview.read": ["read", a2aReviewReadResponseSchema],
  "a2aReview.decide": ["decide", a2aReviewDecideResponseSchema],
  "a2aReview.screening.status": [
    "screening/status",
    a2aReviewScreeningStatusResponseSchema,
  ],
} as const;

const wire = z.looseObject({ protocolVersion: z.literal(1) });

interface Lifetime {
  readonly signal?: AbortSignal;
  readonly dispatchSignal?: AbortSignal;
}

/**
 * Keep the queue's pinned client for cache identity, polling and opening checks.
 * On a team computer only the app has the reviewer's sign-in. Make those four
 * requests in the shell and never forward them or a sign-in to that computer.
 */
export function useA2aReviewClient(
  hostId: string | null,
  viewerId: string | null,
) {
  const client = useHostClientForHostId(hostId);
  const host = useRequesterHost(client);
  const registered = useRegisteredHosts();
  const auth = useHostBinding()?.auth ?? null;
  const [teamHostId, setTeamHostId] = useState<string | null>(null);
  const localId = host?.kind === "local" && !host.owner ? host.hostId : null;
  const viaSignIn =
    host !== null &&
    (isTeamComputer(host) ||
      (localId !== null && localId === teamHostId) ||
      (host.kind === "local" &&
        registered.data?.hosts.some(
          (row) => row.hostId === host.hostId && row.owner?.kind === "team",
        ) === true));
  const waitingForOwner =
    localId !== null && registered.isLoading && !viaSignIn;
  const checkLocalRead = localId !== null && registered.isError;
  return useMemo(() => {
    if (client === null || (!viaSignIn && !checkLocalRead))
      return { client, viaSignIn, waitingForOwner };

    async function request(
      method: keyof typeof operations,
      params: object,
      options: Lifetime,
    ) {
      options.signal?.throwIfAborted();
      options.dispatchSignal?.throwIfAborted();
      if (
        options.dispatchSignal !== undefined &&
        !hostDispatchIsCurrent(options.dispatchSignal)
      )
        throw new Error("Review request withdrawn");
      if (auth === null) throw new Error("Missing review session");
      const session = verifiedSessionKey(auth);
      const userId = viewerId ?? auth.chosenSignIn().userId;
      if (session === null || !userId)
        throw new Error("Missing review session");
      const [route] = operations[method];
      const answer = await auth.a2aReviewRequest(
        route,
        { ...params, protocolVersion: 1 },
        userId,
      );
      options.signal?.throwIfAborted();
      if (session !== verifiedSessionKey(auth))
        throw new Error("Review session changed");
      return parseAnswer(answer, method, params);
    }

    const routed = new Proxy(client, {
      get(target, key) {
        if (key === "requestWithOptions" && viaSignIn) return request;
        if (key === "requestWithSignal")
          return async (
            method: keyof typeof operations,
            params: RequestOfMethod<HostRpcRegistry, keyof typeof operations>,
            signal: AbortSignal,
          ) => {
            if (viaSignIn) return request(method, params, { signal });
            // With no registry answer a personal host can still serve reads.
            // A team host refuses before dispatch. Resolve that read here,
            // before the queue latches the refusal for this opening.
            const session = auth === null ? null : verifiedSessionKey(auth);
            const answer = await target.requestWithSignal(
              method,
              params,
              signal,
            );
            if (
              answer.status !== "refused" ||
              answer.reason !== "not_personal_host" ||
              method === "a2aReview.decide"
            )
              return answer;
            signal.throwIfAborted();
            if (
              auth === null ||
              session === null ||
              session !== verifiedSessionKey(auth)
            )
              throw new Error("Review session changed");
            setTeamHostId(localId);
            return request(method, params, { signal });
          };
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
    return { client: routed, viaSignIn, waitingForOwner };
  }, [
    auth,
    checkLocalRead,
    client,
    localId,
    viaSignIn,
    viewerId,
    waitingForOwner,
  ]);
}

function parseAnswer(
  answer: A2aReviewRequestResult,
  method: keyof typeof operations,
  params: object,
) {
  const [, schema] = operations[method];
  if (
    answer.kind === "unauthorized" ||
    (answer.kind === "answered" &&
      (answer.status === 403 || answer.status === 401))
  )
    return { status: "refused", reason: "not_admin" };
  if (
    answer.kind !== "answered" ||
    answer.status !== 200 ||
    answer.text === null
  )
    throw new Error("Review request failed");
  let data: unknown;
  try {
    data = JSON.parse(answer.text);
  } catch {
    throw new Error("Invalid review response");
  }
  const parsed = wire.safeParse(data);
  if (!parsed.success) throw new Error("Invalid review version");
  const { protocolVersion: _version, ...payload } = parsed.data;
  const result = schema.safeParse({ ...payload, status: "ok" });
  if (
    !result.success ||
    ("environmentId" in result.data &&
      (!("environmentId" in params) ||
        params.environmentId !== result.data.environmentId))
  )
    throw new Error("Invalid review response");
  return result.data;
}
