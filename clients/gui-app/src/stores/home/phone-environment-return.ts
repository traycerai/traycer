import { create } from "zustand";
import type { QueryClient } from "@tanstack/react-query";
import type { AuthService } from "@/lib/auth/auth-service";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { isMobileApp } from "@/lib/mobile-app";
import { authQueryKeys } from "@/lib/query-keys/auth-query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";

const useReturnState = create(() => ({ ready: true, revision: 0 }));

export function usePhoneEnvironmentReady(): boolean {
  const ready = useReturnState((state) => state.ready);
  return !isMobileApp() || ready;
}

export function phoneEnvironmentReady(): boolean {
  return !isMobileApp() || useReturnState.getState().ready;
}

let activeRefresh: Promise<boolean> | null = null;

export function invalidatePhoneEnvironment(): void {
  activeRefresh = null;
  useReturnState.setState(({ revision }) => ({
    ready: false,
    revision: revision + 1,
  }));
}

/** Even a focus immediately after a resume needs a read begun after that
 * signal. AuthService queues the trailing read. Only the last one may make
 * the restored draft actionable. */
export async function refreshPhoneEnvironment(
  auth: AuthService,
  queryClient: QueryClient,
): Promise<boolean> {
  const viewer = currentViewerGeneration();
  invalidatePhoneEnvironment();
  const requested = readCurrentAccount(auth, queryClient);
  activeRefresh = requested;
  return waitForLatestRefresh(requested, viewer);
}

async function waitForLatestRefresh(
  requested: Promise<boolean>,
  viewer: number,
): Promise<boolean> {
  let pending = requested;
  for (;;) {
    const verified = await pending;
    if (viewer !== currentViewerGeneration() || activeRefresh === null)
      return false;
    if (pending === activeRefresh) return verified;
    pending = activeRefresh;
  }
}

function directoryReady(required: boolean) {
  const metadata = useAuthStore.getState().contextMetadata;
  if (metadata?.directoryIncomplete) return false;
  return !required || metadata?.directory?.nextCursor === null;
}

async function readCurrentAccount(
  auth: AuthService,
  queryClient: QueryClient,
): Promise<boolean> {
  const state = useAuthStore.getState();
  const userId = signedInUserId(state);
  if (!userId) return false;
  const hadDirectory =
    state.contextMetadata?.directory !== undefined ||
    state.contextMetadata?.directoryIncomplete;
  const viewer = currentViewerGeneration();
  const { revision } = useReturnState.getState();
  try {
    const result = await queryClient.fetchQuery({
      queryKey: [...authQueryKeys.user(auth), "phone-return", userId, revision],
      queryFn: () => auth.revalidateEnvironmentDirectory(),
      meta: signInReadMeta(userId, null),
      retry: false,
      gcTime: 0,
      networkMode: "always",
    });
    if (
      result?.kind !== "valid" ||
      result.user.user.id !== userId ||
      signedInUserId(useAuthStore.getState()) !== userId ||
      viewer !== currentViewerGeneration() ||
      revision !== useReturnState.getState().revision
    )
      return false;
    if (
      !directoryReady(
        hadDirectory || result.user.environments.directory !== undefined,
      )
    )
      return false;
    queryClient.setQueryData(authQueryKeys.user(auth), result.user);
    useReturnState.setState({ ready: true });
    return true;
  } catch {
    return false;
  }
}
