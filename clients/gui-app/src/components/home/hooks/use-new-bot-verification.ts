import { useStore } from "zustand";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { use, useLayoutEffect, useRef } from "react";
import {
  notifyManager,
  QueryClientContext,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import { onReadAfterNow, readNow } from "@/lib/query/read-after-now";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";

type Read = Pick<SingleHostQueryResult<unknown>, "entryHash" | "refetch">;

// Recovery already refreshes active provider and harness lists, except for
// requests in flight. Observe the start, not just the result. A request
// begun before the reconnect can finish with the old computer's answer.
function verify(queryClient: QueryClient, reads: Read[], done: () => void) {
  const waiting = new Set(reads.map((read) => read.entryHash));
  const unstarted = new Set(waiting);
  const stopWatching = queryClient.getQueryCache().subscribe((event) => {
    if (event.type === "updated" && event.action.type === "fetch")
      unstarted.delete(event.query.queryHash);
  });
  const stops = reads.map(({ entryHash: queryHash }) =>
    onReadAfterNow({
      queryClient,
      queryHash,
      onAnswer: () => {
        waiting.delete(queryHash);
        if (!waiting.size) done();
      },
    }),
  );
  // Let the host invalidator dispatch its reads first. Model lists are
  // exempt from that sweep. Request only this pick's scoped entry.
  notifyManager.schedule(() => {
    stopWatching();
    for (const { entryHash: queryHash, refetch } of reads) {
      if (unstarted.has(queryHash))
        stops.push(
          readNow({ queryClient, queryHash, refetch: () => void refetch() }),
        );
    }
  });
  return () => {
    stopWatching();
    unstarted.clear();
    for (const stop of stops) stop();
  };
}

/** An empty model list can stay cached indefinitely after installation.
 * Require reads begun after activation, including across a host reconnect. */
export function useNewBotVerification(input: {
  store: ComposerToolbarStore;
  client: HostClient<HostRpcRegistry> | null;
  hostId: string | null;
  active: boolean;
  managed: boolean;
  installing: boolean;
  cached: boolean;
  providers: Read;
  harnesses: Read;
  models: Read;
}): boolean {
  const { store, client, hostId, active, managed, installing } = input;
  const queryClient = use(QueryClientContext);
  const presence = useSurfacePresence(active);
  const { entryHash: providerKey, refetch: readProviders } = input.providers;
  const { entryHash: harnessKey, refetch: readHarnesses } = input.harnesses;
  const { entryHash: modelKey, refetch: readModels } = input.models;
  const scope = managed
    ? JSON.stringify([hostId, providerKey, harnessKey, modelKey])
    : null;
  const current = useRef<string | null>(null);
  const owed = useRef<"installation" | "recovery" | null>(null);
  const checking = useStore(store, (state) => state.checkingNewBot === true);
  const { cached } = input;
  // A refresh of the same slot changes isFetchedAfterMount. Only a
  // change in scope can turn that initial observation into a new check.
  useLayoutEffect(() => {
    if (current.current === scope) return;
    current.current = scope;
    if (scope && cached && !installing) owed.current = "recovery";
  }, [scope, cached, installing]);
  useLayoutEffect(() => {
    const mark = (reason: "installation" | "recovery" | null) => {
      owed.current = reason;
      const checkingNewBot = reason !== null;
      if ((store.getState().checkingNewBot === true) !== checkingNewBot)
        store.setState({ checkingNewBot });
    };
    if (scope === null) {
      mark(null);
      return;
    }
    if (installing && !owed.current) owed.current = "installation";
    mark(owed.current);
    if (!queryClient || !client || !hostId) return;
    // An off-screen composer must remember a reconnect without starting
    // reads or drawing the hidden box. Its model cache can be infinite-fresh.
    let refresh: (() => void) | undefined;
    const stop = client.onChange((event) => {
      if (
        event.reason !== "availability-recovered" ||
        event.currentHostId !== hostId
      )
        return;
      owed.current = "recovery";
      refresh?.();
    });
    const leave = presence.during(() => {
      let cancel: (() => void) | undefined;
      function start(cache: QueryClient) {
        cancel?.();
        if (!owed.current || installing) return;
        const reads = [
          { entryHash: harnessKey, refetch: readHarnesses },
          { entryHash: modelKey, refetch: readModels },
        ];
        if (owed.current === "recovery")
          reads.push({ entryHash: providerKey, refetch: readProviders });
        cancel = verify(cache, reads, () => mark(null));
      }
      refresh = () => {
        mark(owed.current);
        start(queryClient);
      };
      refresh();
      return () => {
        refresh = undefined;
        cancel?.();
      };
    });
    return () => {
      stop();
      leave();
    };
  }, [
    store,
    scope,
    installing,
    queryClient,
    presence,
    client,
    hostId,
    providerKey,
    harnessKey,
    modelKey,
    readProviders,
    readHarnesses,
    readModels,
  ]);
  return managed && checking;
}
