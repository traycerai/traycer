import {
  queryOptions,
  useQuery,
  type QueryObserverResult,
  type RefetchOptions,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { SandboxGrantRequestDetailResponse } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

export type SecretRequestDetailQueryResult =
  | { readonly kind: "ok"; readonly detail: SandboxGrantRequestDetailResponse }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "not-found" }
  | { readonly kind: "network-error"; readonly detail: string };

/** Detail payload on `kind: "ok"` grant-request detail fetches and terminal sync. */
export type SecretRequestDetailGrantPayload = SandboxGrantRequestDetailResponse;

export type SecretRequestDetailRefetch = (
  options: RefetchOptions | undefined,
) => Promise<QueryObserverResult<SecretRequestDetailQueryResult>>;

export function secretRequestDetailQueryOptions(input: {
  readonly authService: object;
  readonly userId: string | null;
  readonly environmentId: string;
  readonly requestId: string;
  readonly hostId: string | null;
  readonly fetchDetail: (
    environmentId: string,
    requestId: string,
  ) => Promise<SecretRequestDetailQueryResult>;
}) {
  return queryOptions({
    queryKey: sandboxQueryKeys.secretRequestDetail(
      input.authService,
      input.userId,
      {
        environmentId: input.environmentId,
        requestId: input.requestId,
        hostId: input.hostId,
      },
    ),
    queryFn: async (): Promise<SecretRequestDetailQueryResult> => {
      return input.fetchDetail(input.environmentId, input.requestId);
    },
    enabled: input.requestId.length > 0,
    staleTime: 0,
    retry: false,
  });
}

export function useSecretRequestDetailQuery(
  environmentId: string,
  requestId: string,
  hostId: string | null,
): UseQueryResult<SecretRequestDetailQueryResult> {
  const binding = useHostBinding();
  const userId = useAuthStore(signedInUserId);
  const authService = binding?.auth ?? null;
  return useQuery(
    secretRequestDetailQueryOptions({
      authService: authService ?? {},
      userId,
      environmentId,
      requestId,
      hostId,
      fetchDetail: async (envId, reqId) => {
        if (binding === null) {
          return { kind: "unauthorized" };
        }
        const answer = await binding.auth.fetchGrantRequestDetail(envId, reqId);
        switch (answer.kind) {
          case "ok":
            return { kind: "ok", detail: answer.detail };
          case "unauthorized":
            return { kind: "unauthorized" };
          case "not-found":
            return { kind: "not-found" };
          case "network-error":
            return { kind: "network-error", detail: answer.detail };
        }
      },
    }),
  );
}
