import { useStore } from "zustand";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import { use, useLayoutEffect, useRef, useState } from "react";
import {
  notifyManager,
  QueryClientContext,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { SingleHostQueryResult } from "@/hooks/host/use-host-query";
import { onReadAfterNow, readNow } from "@/lib/query/read-after-now";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";

type Check = "installation" | "recovery" | "both" | null;

function afterRecovery(check: Check): Check {
  return check === "installation" || check === "both" ? "both" : "recovery";
}

type CatalogHistory = Map<
  string,
  { version: string | undefined; waiting: boolean }
>;

// A side prompt temporarily uses the new chat's catalog. Leaving a
// catalog cancels its reads, but its installation still needs checking.
function needsInstallationRead(
  history: CatalogHistory,
  scope: string,
  {
    version,
    installing,
    entering,
  }: { version: string | undefined; installing: boolean; entering: boolean },
) {
  const previous = history.get(scope);
  // A version can be unknown during reconnect. Only two known versions
  // of the same pack establish that the engine changed.
  const changed =
    version !== undefined &&
    previous?.version !== undefined &&
    previous.version !== version;
  const waiting = installing || changed || previous?.waiting === true;
  history.set(scope, { version: version ?? previous?.version, waiting });
  return installing || changed || (entering && waiting);
}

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
  const stops = reads.map(({ entryHash: queryHash, refetch }) =>
    onReadAfterNow({
      queryClient,
      queryHash,
      retryOnce: () => void refetch({ cancelRefetch: false }),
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
  strict: boolean;
  matches: boolean;
  version: string | undefined;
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
  const owed = useRef<Check>(null);
  const checking = useStore(store, (state) => state.checkingNewBot === true);
  const { cached, strict, version, matches } = input;
  const history = useRef<CatalogHistory>(new Map());
  const [needsMatch, setNeedsMatch] = useState(false);
  // A refresh of the same slot changes isFetchedAfterMount. Only a
  // change in scope can turn that initial observation into a new check.
  useLayoutEffect(() => {
    const entering = current.current !== scope;
    current.current = scope;
    if (entering) {
      if (!strict) owed.current = null;
      else if (scope && cached && !installing) owed.current = "recovery";
      setNeedsMatch(false);
    }
    if (!scope) return;
    if (
      needsInstallationRead(history.current, scope, {
        version,
        installing,
        entering,
      })
    ) {
      owed.current =
        owed.current === "recovery" || owed.current === "both"
          ? "both"
          : "installation";
      setNeedsMatch(true);
    }
  }, [scope, strict, cached, installing, version]);
  useLayoutEffect(() => {
    const mark = (reason: Check) => {
      owed.current = reason;
      const checkingNewBot =
        reason !== null && (strict || reason !== "recovery");
      if ((store.getState().checkingNewBot === true) !== checkingNewBot)
        store.setState({ checkingNewBot });
    };
    if (scope === null) {
      mark(null);
      return;
    }
    mark(owed.current);
    if (!queryClient || !client || !hostId) return;
    // An off-screen composer must remember a reconnect without starting
    // reads or drawing the hidden box. Its model cache can be infinite-fresh.
    let refresh: (() => void) | undefined;
    let account = readHostReadiness(client).requestContextUserId;
    const stop = client.onChange((event) => {
      if (event.reason === "auth-changed") {
        const next = readHostReadiness(client).requestContextUserId;
        if (account === next) return;
        // Host query keys survive account changes. Discard even partial
        // answers and resume an outstanding check under the new account.
        account = next;
        if (owed.current) refresh?.();
        return;
      }
      if (event.currentHostId !== hostId) return;
      owed.current = afterRecovery(owed.current);
      refresh?.();
    });
    const leave = presence.during(() => {
      let cancel: (() => void) | undefined;
      function start(cache: QueryClient) {
        cancel?.();
        if (!owed.current || installing || account === null) return;
        const reads = [
          { entryHash: harnessKey, refetch: readHarnesses },
          { entryHash: modelKey, refetch: readModels },
        ];
        if (owed.current !== "installation")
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
    strict,
    version,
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
  useLayoutEffect(() => {
    if (!scope || !matches || checking || owed.current) return;
    const entry = history.current.get(scope);
    if (entry) entry.waiting = false;
    setNeedsMatch(false);
  }, [scope, matches, checking]);
  return managed && (checking || (needsMatch && !matches));
}
