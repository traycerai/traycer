import {
  queryOptions,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { SandboxSecretRequestOriginLookupResponse } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import { useHostBinding } from "@/lib/host";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";

export type SecretRequestOriginLookupQueryResult =
  | {
      readonly kind: "ok";
      readonly body: SandboxSecretRequestOriginLookupResponse;
    }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "not-found" }
  | { readonly kind: "network-error"; readonly detail: string }
  | { readonly kind: "skipped" };

export function useSecretRequestOriginLookupQuery(
  requestId: string,
  hostId: string | null,
  enabled: boolean,
): UseQueryResult<SecretRequestOriginLookupQueryResult> {
  const authService = useHostBinding()?.auth ?? null;
  const userId = useAuthStore(signedInUserId);
  return useQuery(
    queryOptions({
      queryKey: sandboxQueryKeys.secretRequestOriginLookup(
        authService ?? {},
        userId,
        { requestId, hostId },
      ),
      enabled: enabled && requestId.length > 0 && authService !== null,
      staleTime: 0,
      retry: false,
      queryFn: async (): Promise<SecretRequestOriginLookupQueryResult> => {
        if (authService === null) {
          return { kind: "skipped" };
        }
        const answer = await authService.lookupSecretRequestOrigin(
          requestId,
          hostId,
        );
        switch (answer.kind) {
          case "ok":
            return { kind: "ok", body: answer.body };
          case "unauthorized":
            return { kind: "unauthorized" };
          case "not-found":
            return { kind: "not-found" };
          case "network-error":
            return { kind: "network-error", detail: answer.detail };
          default: {
            const _unreachable: never = answer;
            return _unreachable;
          }
        }
      },
    }),
  );
}
