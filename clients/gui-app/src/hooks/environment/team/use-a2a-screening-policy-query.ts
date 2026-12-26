import {
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  EnvironmentCloudError,
  NEEDS_CONNECTION_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import { readA2aScreeningPolicy } from "@traycer-clients/shared/environment/configuration-settings";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentA2aScreeningPolicy,
  EnvironmentA2aScreeningPolicyPutResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import type { A2aReviewScreeningStatusResponse } from "@traycer/protocol/host/a2a-review/schemas";
import { authLifetime, verifiedSessionKey } from "@/lib/auth/sign-in-lifetime";
import {
  ENVIRONMENT_CLOUD_QUERY_SCOPE,
  useEnvironmentCloudMutation,
  useEnvironmentCloudOwnRead,
} from "@/hooks/environment/use-environment-cloud";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  useHostQueryWithResponseMap,
  type HostQueryResult,
} from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useRequesterHostId } from "@/hooks/host/use-requester-host-id";
import { useHostBinding } from "@/lib/host";
import { environmentMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import { ARTIFACT_SHARING_POLICY_READ_METHOD } from "./use-artifact-sharing-policy-query";

const READ_METHOD = "environment.configuration.a2aScreeningPolicy.get";

/** How the person lost their standing to read the policy: authn's 401, 403, or coded 404. */
export type A2aScreeningStandingLoss =
  | "unauthorized"
  | "forbidden"
  | "not_readable";

/**
 * What one origin (a verified session in an environment) holds of the policy:
 * the policy, or that the person lost their standing to read it, in the
 * origin's standing `generation`. A loss replaces the policy it held; only a
 * later read that answers brings one back, in a new generation.
 */
export type A2aScreeningPolicyRead =
  | {
      readonly standing: "held";
      readonly policy: EnvironmentA2aScreeningPolicy;
      readonly generation: number;
    }
  | {
      readonly standing: "lost";
      readonly reason: A2aScreeningStandingLoss;
      readonly generation: number;
    };

function isStandingLoss(kind: string): kind is A2aScreeningStandingLoss {
  return (
    kind === "unauthorized" || kind === "forbidden" || kind === "not_readable"
  );
}

/** A write's answer that says the person may no longer read the policy. */
export function putStandingLoss(
  answer: EnvironmentA2aScreeningPolicyPutResponse,
): A2aScreeningStandingLoss | null {
  if (answer.outcome === "forbidden") return "forbidden";
  if (answer.outcome !== "refused") return null;
  if (answer.reason === "unauthorized") return "unauthorized";
  if (answer.reason === "environment_not_found") return "not_readable";
  return null;
}

interface A2aScreeningOrigin {
  readonly environmentId: string;
  readonly session: string;
}

function originKey(origin: A2aScreeningOrigin) {
  return [
    ...hostQueryKeys.scope(ENVIRONMENT_CLOUD_QUERY_SCOPE),
    READ_METHOD,
    { environmentId: origin.environmentId, session: origin.session },
  ] as const;
}

/**
 * The standing generations minted per origin. They only rise, so a generation
 * never comes back, even once the origin's read has left the cache.
 */
const minted = new Map<string, number>();

function mintGeneration(origin: A2aScreeningOrigin): number {
  const key = JSON.stringify(originKey(origin));
  const generation = (minted.get(key) ?? 0) + 1;
  minted.set(key, generation);
  return generation;
}

/**
 * The origin's read as the cache publishes it: its standing and generation
 * are the origin's, so nothing TanStack declines to publish moves them.
 */
function publishedRead(
  queryClient: QueryClient,
  origin: A2aScreeningOrigin,
): A2aScreeningPolicyRead | undefined {
  return queryClient
    .getQueriesData<A2aScreeningPolicyRead>({ queryKey: originKey(origin) })
    .find(([, data]) => data !== undefined)?.[1];
}

/** The read's origin moved: nothing was sent, or its answer is dropped. */
function originMoved(): EnvironmentCloudError {
  return new EnvironmentCloudError(
    "no_response",
    NEEDS_CONNECTION_MESSAGE.settings,
  );
}

/**
 * A team environment's screening policy for `session`, the window's verified
 * session (`useVerifiedSession`), keyed by it and the environment. The read
 * is sent only while `session` is the window's. Its answer, or its refusal,
 * is dropped when TanStack cancelled it, the session ended, or the origin's
 * published generation moved while it was out, so nothing reaches another
 * session's or generation's editor. authn's 401, 403 and coded 404 become a
 * loss of standing, held as the origin's answer; an answer that changes the
 * published standing takes a new generation, published with it. Polled
 * while shown, so another Admin's save reaches the editor.
 */
export function useA2aScreeningPolicyQuery(
  environmentId: string,
  session: string,
): UseQueryResult<A2aScreeningPolicyRead, HostRpcError> {
  const auth = useHostBinding()?.auth ?? null;
  const queryClient = useQueryClient();
  const origin: A2aScreeningOrigin = { environmentId, session };
  return useEnvironmentCloudOwnRead({
    method: READ_METHOD,
    params: origin,
    read: async (cloud, query): Promise<A2aScreeningPolicyRead> => {
      // Touched first, so a cancellation by TanStack aborts this read.
      const { signal } = query;
      if (auth === null || verifiedSessionKey(auth) !== session)
        throw originMoved();
      const lifetime = authLifetime(auth, null);
      const generationNow = (): number | null =>
        publishedRead(queryClient, origin)?.generation ?? null;
      const sentIn = generationNow();
      const onOrigin = (): boolean =>
        !signal.aborted &&
        !lifetime.ended &&
        cloud.onOriginSignIn() &&
        generationNow() === sentIn;
      const generationFor = (standing: "held" | "lost"): number => {
        const published = publishedRead(queryClient, origin);
        return published?.standing === standing
          ? published.generation
          : mintGeneration(origin);
      };
      try {
        if (!onOrigin()) throw originMoved();
        const policy = await readA2aScreeningPolicy(cloud, environmentId);
        if (!onOrigin()) throw originMoved();
        return { standing: "held", policy, generation: generationFor("held") };
      } catch (error) {
        if (!onOrigin()) throw originMoved();
        if (
          error instanceof EnvironmentCloudError &&
          isStandingLoss(error.kind)
        )
          return {
            standing: "lost",
            reason: error.kind,
            generation: generationFor("lost"),
          };
        throw error;
      } finally {
        lifetime.dispose();
      }
    },
    enabled: true,
    poll: true,
  });
}

/**
 * Retires one origin at once, when its published read is still in
 * `generation`: the read answers `lost` in a new generation, and every reply
 * sent before is dropped. A refusal from an older generation, or for an
 * origin the cache no longer holds, retires nothing.
 */
function retireOrigin(
  queryClient: QueryClient,
  origin: A2aScreeningOrigin,
  generation: number,
  reason: A2aScreeningStandingLoss,
): void {
  if (publishedRead(queryClient, origin)?.generation !== generation) return;
  const lost: A2aScreeningPolicyRead = {
    standing: "lost",
    reason,
    generation: mintGeneration(origin),
  };
  queryClient.setQueriesData<A2aScreeningPolicyRead>(
    { queryKey: originKey(origin) },
    lost,
  );
}

/**
 * Whether Auto can be newly chosen for a team environment, asked of the host
 * the review queue asks (`useHostClientForHostId(null)`) for the policy's
 * standing `generation`, the one its held read published (null: none yet).
 * Keyed by the environment, `session` and that generation, so every loss and
 * recovery starts with no answer, and asked only once the policy has
 * published a held read, so the first status belongs to the same admission
 * as the guide it governs. It is sent only while `session` is the window's,
 * and an answer that lands after the session or the published generation
 * moved, or after the read was cancelled, is dropped. A host without the
 * method is never asked.
 *
 * `not_admin` is a loss of standing: it retires the origin in `generation`,
 * as the policy read's 403 does.
 */
export function useA2aScreeningStatusQuery(
  environmentId: string,
  session: string,
  generation: number | null,
): HostQueryResult<A2aReviewScreeningStatusResponse> {
  const auth = useHostBinding()?.auth ?? null;
  const queryClient = useQueryClient();
  const client = useHostClientForHostId(null);
  const support = useHostMethodSupport(
    useRequesterHostId(client),
    "a2aReview.screening.status",
  );
  const origin: A2aScreeningOrigin = { environmentId, session };
  const onSession = (): boolean =>
    auth !== null && verifiedSessionKey(auth) === session;
  return useHostQueryWithResponseMap({
    client,
    method: "a2aReview.screening.status",
    params: { environmentId },
    cacheKeyIdentity: [session, generation],
    options: { enabled: support === true && generation !== null },
    preflight: () => {
      if (!onSession()) throw originMoved();
    },
    mapResponse: ({ response, signal }) => {
      if (
        signal.aborted ||
        !onSession() ||
        generation === null ||
        publishedRead(queryClient, origin)?.generation !== generation
      )
        throw originMoved();
      if (response.status === "refused" && response.reason === "not_admin")
        retireOrigin(queryClient, origin, generation, "forbidden");
      return response;
    },
  });
}

/**
 * Whether Auto can be newly chosen, from the status read as it stands: only
 * an enabled read's own current `ok` answer with `autoAvailable`, and never
 * one a later failed refresh left behind.
 */
export function autoSelectable(
  status: HostQueryResult<A2aReviewScreeningStatusResponse>,
): boolean {
  return (
    status.isEnabled &&
    status.error === null &&
    status.data?.status === "ok" &&
    status.data.autoAvailable
  );
}

/**
 * One change to the policy, from the editor of `generation` in one origin.
 * The origin and generation are taken at the press; a refusal that loses
 * standing retires that origin when the write completes, whether or not the
 * editor is still mounted. Every answer, or none, re-reads the policy, and the
 * artifact sharing setting, whose verdict follows the mode.
 */
export function useA2aScreeningPolicyMutation(
  environmentId: string,
  session: string,
  generation: number,
) {
  const queryClient = useQueryClient();
  return useEnvironmentCloudMutation({
    method: "environment.configuration.a2aScreeningPolicy.put",
    mutationKey: environmentMutationKeys.configurationA2aScreeningPolicyPut(),
    errorMessage: "Couldn't save message review.",
    invalidateMethods: [READ_METHOD, ARTIFACT_SHARING_POLICY_READ_METHOD],
    captureContext: () => ({ environmentId, session, generation }),
    onSuccess: (answer, _request, _hostId, pressed) => {
      const loss = putStandingLoss(answer);
      if (loss === null) return;
      retireOrigin(
        queryClient,
        { environmentId: pressed.environmentId, session: pressed.session },
        pressed.generation,
        loss,
      );
    },
  });
}
