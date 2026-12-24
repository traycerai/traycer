import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import {
  sandboxListQueryOptions,
  useSandboxHostListed,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import type { FileUploadGate } from "@/lib/composer/file-attachment-upload";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * When the sandbox `hostId` can take a file: the list says it is awake and the
 * app has a session with it. `undefined` for a host that is no sandbox. It
 * reads the list's cache, so an upload that waits outlives the surface it was
 * picked in.
 */
export function useSandboxUploadGate(
  hostId: string,
): FileUploadGate | undefined {
  const listed = useSandboxHostListed(hostId);
  const auth = useHostBinding()?.auth ?? null;
  const userId = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  const queryClient = useQueryClient();
  return useMemo(() => {
    if (!listed) return undefined;
    const { queryKey } = sandboxListQueryOptions(auth, userId, false);
    const { queryHash } = queryClient.defaultQueryOptions({ queryKey });
    const cache = queryClient.getQueryCache();
    return {
      read: () => {
        const list =
          cache.get<SandboxListResponse | null>(queryHash)?.state.data ?? null;
        if (list === null) return "shut";
        const row = list.sandboxes.find((item) => item.hostId === hostId);
        if (row === undefined || row.state === "destroyed") return "gone";
        return row.state === "awake" && hasReadyRemoteSession(hostId)
          ? "open"
          : "shut";
      },
      subscribe: (listener) => {
        const stopList = cache.subscribe(({ query }) => {
          if (query.queryHash === queryHash) listener();
        });
        const stopSessions = subscribeRemoteSessionReadiness(listener);
        return () => {
          stopList();
          stopSessions();
        };
      },
    };
  }, [auth, hostId, listed, queryClient, userId]);
}
