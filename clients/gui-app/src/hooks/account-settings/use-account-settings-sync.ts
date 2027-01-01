import { useEffect, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { hostClientUnavailableError } from "@/hooks/host/use-host-query";
import { usePoolViewerClient } from "@/hooks/host/use-pool-viewer-client";
import {
  claimAccountSettings,
  startAccountSettingsSync,
  type AccountSettingsCloud,
} from "@/lib/account-settings/account-settings-sync";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  withHostMutationErrorBoundary,
  withHostQueryErrorBoundary,
} from "@/lib/query/host-query-error-boundary";
import {
  admitsLocalPlane,
  authorizesCloudCapability,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";

/** The longest the tour waits to hear whether the person has seen it. */
const TOUR_WAIT_MS = 3_000;

/**
 * The sign-in that is under way, and whether its first settings answer is in
 * or failed. Signing in again, as the same person too, asks again.
 */
const useSettingsSessionStore = create<{
  readonly session: number;
  readonly answered: boolean;
}>(() => ({ session: 0, answered: false }));

function isSignedInAs(state: AuthState, viewer: string): boolean {
  return (
    authorizesCloudCapability(state.status) &&
    state.contextMetadata?.userId === viewer
  );
}

function settingsCloud(
  client: HostClient<HostRpcRegistry>,
  viewer: string,
  queryClient: QueryClient,
): AccountSettingsCloud {
  const requireViewer = (method: string): void => {
    if (client.getRequestContextUserId() !== viewer)
      throw hostClientUnavailableError(method);
  };
  return {
    read: () =>
      queryClient.fetchQuery({
        queryKey: [
          ...hostQueryKeys.methodScope(POOL_HOST_ID, "userSettings.get"),
          viewer,
        ],
        queryFn: ({ signal }) =>
          withHostQueryErrorBoundary("userSettings.get", () => {
            requireViewer("userSettings.get");
            return client.requestWithSignal("userSettings.get", {}, signal);
          }),
        staleTime: 0,
        gcTime: 0,
        retry: false,
      }),
    merge: (changes) =>
      withHostMutationErrorBoundary("userSettings.merge", () => {
        requireViewer("userSettings.merge");
        return client.request("userSettings.merge", { changes });
      }),
  };
}

/** Keeps the settings that follow the account in step while a person is in. */
export function AccountSettingsSyncMount(): null {
  const { client, viewer } = usePoolViewerClient();
  const queryClient = useQueryClient();
  // Moves on when the session ends, so signing in again as the same person
  // starts over even when no render saw the time between.
  const session = useSettingsSessionStore((state) => state.session);
  useEffect(
    () =>
      useAuthStore.subscribe((state, previous) => {
        const person = previous.contextMetadata?.userId;
        if (
          person !== undefined &&
          isSignedInAs(previous, person) &&
          !isSignedInAs(state, person)
        )
          useSettingsSessionStore.setState((current) => ({
            session: current.session + 1,
            answered: false,
          }));
      }),
    [],
  );
  const isIn = useAuthStore((state) => admitsLocalPlane(state.status));
  useEffect(() => {
    if (viewer === null || !isIn || readProcessHostRpcTierPlan().pool === null)
      return;
    void claimAccountSettings(viewer, () => {
      const { status, contextMetadata } = useAuthStore.getState();
      return admitsLocalPlane(status) && contextMetadata?.userId === viewer;
    });
  }, [viewer, isIn]);
  useEffect(() => {
    if (client === null || viewer === null) return;
    const sync = startAccountSettingsSync({
      accountId: viewer,
      cloud: settingsCloud(client, viewer, queryClient),
      onFirstAnswer: () => {
        useSettingsSessionStore.setState({ answered: true });
      },
    });
    const offAuth = useAuthStore.subscribe((state) => {
      if (!isSignedInAs(state, viewer)) sync.stop();
    });
    // A window can come to the front without having been hidden.
    const onFront = (): void => {
      if (document.visibilityState === "visible") sync.refresh();
    };
    window.addEventListener("focus", onFront);
    document.addEventListener("visibilitychange", onFront);
    return () => {
      sync.stop();
      offAuth();
      window.removeEventListener("focus", onFront);
      document.removeEventListener("visibilitychange", onFront);
    };
  }, [client, viewer, session, queryClient]);
  return null;
}

/**
 * Whether the tour is still held back because the account may say it is done.
 * Never in a build with no pool: nothing else could say so.
 */
export function useTourWaitsForAccount(tourDue: boolean): boolean {
  const viewer = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const session = useSettingsSessionStore((state) => state.session);
  const answered = useSettingsSessionStore((state) => state.answered);
  const [gaveUpOn, setGaveUpOn] = useState<number | null>(null);
  const waits =
    tourDue &&
    viewer !== null &&
    !answered &&
    gaveUpOn !== session &&
    readProcessHostRpcTierPlan().pool !== null;
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setGaveUpOn(session), TOUR_WAIT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waits, session]);
  return waits;
}
