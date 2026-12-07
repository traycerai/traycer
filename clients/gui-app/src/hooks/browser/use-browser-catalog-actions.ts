import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { BrowserCatalogIdentity } from "@traycer/protocol/host/browser/catalog-contracts";
import { hostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import { useHostClient, useHostDirectory } from "@/lib/host";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useDurableStreamTransportFactory } from "@/lib/host/use-durable-stream-transport";
import {
  dialableHostEndpoint,
  remoteAwareOwnerIdentityKey,
} from "@/lib/host/transport-key";
import {
  jarBridgeForHost,
  jarFreeBridgeForHost,
} from "@/components/epic-canvas/renderers/use-browser-sessions";
import { useEpicNestedFocusNavigation } from "@/hooks/epic/use-epic-nested-focus-navigation";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  closeBrowserCatalogTab,
  runBrowserCatalogOwnerAction,
} from "@/lib/browser-view/sessions/browser-catalog-owner-action";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { isBrowserCatalogQueryKey } from "@/lib/query-keys/host-query-keys";
import {
  noteClosedBrowserCatalogTab,
  withoutClosedBrowserCatalogTabs,
} from "./browser-catalog-closed-tabs";
import type { BrowserCatalogQueryData } from "./use-browser-catalog-inventory";

/** Resolve the owner at action time; merely mounting a list never dials it. */
export function useBrowserCatalogActions(epicId: string) {
  const queryClient = useQueryClient();
  const directory = useHostDirectory();
  const client = useHostClient();
  const userId = useRequestContextUserId(client);
  const localHostId = useReactiveLocalHostId();
  const runner = useRunnerHost();
  const openTransport = useDurableStreamTransportFactory();
  const navigateNested = useEpicNestedFocusNavigation();
  const findOwner = useCallback(
    (hostId: string) => {
      const entry = directory.findById(hostId);
      const liveUserId = client.getRequestContextUserId();
      if (userId === null || liveUserId !== userId)
        return { reason: "Sign in to use this browser tab." } as const;
      if (entry === null)
        return { reason: "Couldn't find this device. Try again." } as const;
      if (
        hostUnavailability(entry) === "offline" &&
        !hasReadyRemoteSession(hostId)
      )
        return { reason: "This device is offline." } as const;
      const identityKey = remoteAwareOwnerIdentityKey(entry, userId);
      if (identityKey === null)
        return {
          reason: "Couldn't connect to this device. Try again.",
        } as const;
      return { entry, identityKey, userId };
    },
    [client, directory, userId],
  );
  const canDialOwner = useCallback(
    (hostId: string): boolean => {
      const { entry } = findOwner(hostId);
      return (
        entry !== undefined &&
        entry.kind !== "pool" &&
        dialableHostEndpoint(entry) !== null
      );
    },
    [findOwner],
  );
  const ownerContext = useCallback(
    (hostId: string) => {
      const target = findOwner(hostId);
      if (target.entry === undefined) throw new Error(target.reason);
      return {
        owner: { hostId, identityKey: target.identityKey },
        runtime: {
          browserView:
            jarBridgeForHost(runner.browserView, target.entry) ??
            jarFreeBridgeForHost(runner.browserView, target.entry),
          userId: target.userId,
          localHostId,
          presentation: null,
          navigateNested,
          openTransport,
        },
      };
    },
    [findOwner, localHostId, navigateNested, openTransport, runner.browserView],
  );
  const closeTab = useCallback(
    async (identity: BrowserCatalogIdentity, tabId: string) => {
      if (identity.epicId !== epicId)
        throw new Error("Browser tab task does not match.");
      try {
        await closeBrowserCatalogTab({
          identity,
          tabId,
          ...ownerContext(identity.hostId),
        });
        if (userId !== null) {
          noteClosedBrowserCatalogTab(userId, identity, tabId);
          queryClient.setQueriesData<BrowserCatalogQueryData>(
            {
              predicate: (query) =>
                isBrowserCatalogQueryKey(query.queryKey, userId, epicId),
            },
            (data) =>
              data === undefined
                ? undefined
                : {
                    ...data,
                    records: withoutClosedBrowserCatalogTabs(
                      userId,
                      epicId,
                      data.records,
                    ),
                  },
          );
        }
      } finally {
        if (userId !== null)
          void queryClient.invalidateQueries({
            predicate: (query) =>
              isBrowserCatalogQueryKey(query.queryKey, userId, epicId),
          });
      }
    },
    [epicId, ownerContext, queryClient, userId],
  );
  const withOwner = useCallback(
    async <T>(
      hostId: string,
      action: (state: BrowserSessionsState) => Promise<T>,
    ): Promise<T> =>
      runBrowserCatalogOwnerAction({
        epicId,
        ...ownerContext(hostId),
        action,
      }),
    [epicId, ownerContext],
  );
  return { closeTab, withOwner, canDialOwner };
}
