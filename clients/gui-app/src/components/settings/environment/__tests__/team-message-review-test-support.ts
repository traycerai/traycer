import { act } from "@testing-library/react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { A2aReviewScreeningStatusResponse } from "@traycer/protocol/host/a2a-review/schemas";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import type { HostRpcRegistry } from "@/lib/host";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import {
  poolSource,
  type TeamPageHarness,
} from "./team-configuration-test-support";

// The status contract validates the id's shape.
export const ENV_A = "env_AAAAAAAAAAAAAAAAAAAAAAAAAA";

export function teamSource(
  role: "owner" | "admin" | "editor" | "viewer",
): Extract<ConfigurationSource, { kind: "pool" }> {
  const source = poolSource(role);
  if (source.kind !== "pool") throw new Error("Expected a team pool");
  return { ...source, environmentId: ENV_A };
}

const STATUS_HOST_ID = "22222222-2222-4222-8222-222222222222";

/**
 * A host client that answers `a2aReview.screening.status` through the real
 * contract, and negotiates the method when `negotiated`.
 */
export function screeningStatusClient(
  answer: (
    environmentId: string,
  ) =>
    | A2aReviewScreeningStatusResponse
    | Promise<A2aReviewScreeningStatusResponse>,
  negotiated: boolean,
): HostClient<HostRpcRegistry> {
  const { client } = buildEnvironmentClient({
    hostId: STATUS_HOST_ID,
    handlers: {
      "a2aReview.screening.status": (request) => answer(request.environmentId),
    },
  });
  if (negotiated)
    recordNegotiatedHostMethods(STATUS_HOST_ID, ["a2aReview.screening.status"]);
  return client;
}

export function screeningPolicyPath(environmentId: string): string {
  return `/api/v3/environments/${environmentId}/a2a-screening-policy`;
}

export function sharingPolicyPath(environmentId: string): string {
  return `/api/v3/environments/${environmentId}/artifact-sharing-policy`;
}

/**
 * Resolves once no write is in flight. A write's own callbacks run before the
 * mutation cache reports it settled, so anything it would draw has been drawn.
 */
export async function writesSettled(harness: TeamPageHarness): Promise<void> {
  const { queryClient } = harness;
  const cache = queryClient.getMutationCache();
  await act(
    () =>
      new Promise<void>((resolve) => {
        if (queryClient.isMutating() === 0) {
          resolve();
          return;
        }
        const unsubscribe = cache.subscribe(() => {
          if (queryClient.isMutating() !== 0) return;
          unsubscribe();
          resolve();
        });
      }),
  );
}
