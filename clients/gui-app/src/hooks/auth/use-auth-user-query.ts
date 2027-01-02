import { useCallback } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { AuthService } from "@/lib/auth/auth-service";
import { pressSignIn } from "@/lib/auth/press-sign-in";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useAuthService } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { authQueryKeys } from "@/lib/query-keys";
import { isWebApp } from "@/lib/mobile-app";

export function authUserQueryOptions(
  auth: AuthService,
  enabled: boolean,
  userId: string | null,
) {
  return queryOptions<AuthenticatedUser | null>({
    queryKey: authQueryKeys.user(auth),
    meta: signInReadMeta(userId, null),
    queryFn: () => auth.fetchAuthenticatedUser(),
    enabled,
    // A top-up in another tab can finish while the cached balance is fresh.
    refetchOnWindowFocus: isWebApp() ? "always" : true,
  });
}

/**
 * Fetches the signed-in user's full identity + credits via `AuthService`
 * (`/api/v3/user`). Disabled while signed-out. Credits live only in this query
 * cache - never the auth store, which keeps only its narrow projections.
 */
export function useAuthUser(): UseQueryResult<AuthenticatedUser | null> {
  return useAuthUserWhen(true);
}

// A screen with its own initial verification can observe later updates
// without starting a competing user read when it mounts.
export function useAuthUserWhen(
  enabled: boolean,
): UseQueryResult<AuthenticatedUser | null> {
  const auth = useAuthService();
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  return useQuery(authUserQueryOptions(auth, signedIn && enabled, userId));
}

/**
 * Reads the user with a read that starts now, and shows it. An ordinary read
 * can join one that began before a change and bring the old answer back.
 * `null` when nothing was read, or when the sign-in ended meanwhile.
 */
export function useAuthRereadUser(): () => Promise<AuthenticatedUser | null> {
  const auth = useAuthService();
  const queryClient = useQueryClient();
  return useCallback(async () => {
    const signIn = pressSignIn(auth);
    const read = await auth
      .revalidateCurrentContextAfterInvalidation()
      .catch(() => null);
    if (read?.kind !== "valid" || !signIn.isCurrent()) return null;
    queryClient.setQueryData(authQueryKeys.user(auth), read.user);
    return read.user;
  }, [auth, queryClient]);
}
