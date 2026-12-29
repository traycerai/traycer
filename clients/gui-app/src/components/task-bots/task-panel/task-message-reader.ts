import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  readHostDirectoryEntry,
  subscribeHostRowChanged,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostOwnership } from "@traycer-clients/shared/host-client/host-ownership";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostOwner } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useReactiveHostsReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { directoryHostOwner, type HostOwnerRead } from "@/lib/host/host-owner";
import { chatSearchGroupKey } from "@/lib/chat-search/chat-search-results";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { authQueryKeys } from "@/lib/query-keys";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  firstStep,
  readTaskPages,
  unsupportedSearch,
  type MessagePage,
  type SearchPeer,
} from "./task-message-pages";

export interface SourceAnswer {
  readonly peer: SearchPeer | null;
  readonly page: MessagePage | null;
  readonly waiting: boolean;
  readonly failed: boolean;
  readonly unsupported: boolean;
  readonly more: (() => void) | null;
  readonly retry: () => void;
}
export interface SourceProps {
  readonly hostId: string;
  readonly personal: boolean;
  readonly team: boolean;
  readonly viewer: string;
  readonly epicId: string;
  readonly query: string;
  readonly publish: (hostId: string, answer: SourceAnswer | null) => void;
}

function startReader(peer: SearchPeer, props: SourceProps, retry: () => void) {
  const { hostId, query, epicId, publish } = props;
  let page: MessagePage | null = null;
  let retained: MessagePage["matches"] = [];
  let next = firstStep(hostId);
  let busy = false;
  let replace = false;
  const visited = new Set<string>();
  const showMore = () => {
    void load(false);
  };
  const refreshIndex = () => {
    void load(true);
  };
  function show(waiting: boolean, failed: boolean, unsupported: boolean) {
    const resume = failed ? showMore : refreshIndex;
    publish(hostId, {
      peer,
      page:
        page && retained.length
          ? { ...page, matches: [...page.matches, ...retained] }
          : page,
      waiting,
      failed,
      unsupported,
      more: page?.next && !waiting && !failed ? showMore : null,
      retry: unsupported ? retry : resume,
    });
  }
  async function load(refresh: boolean) {
    if (busy || !peer.current()) return;
    busy = true;
    const controller = new AbortController();
    const stop = () => {
      window.clearTimeout(deadline);
      controller.abort();
    };
    peer.signal.addEventListener("abort", stop, { once: true });
    const deadline = window.setTimeout(() => {
      stop();
      busy = false;
      if (peer.current()) show(false, true, false);
    }, TILE_CONTENT_BUDGET_MS);
    show(true, false, false);
    if (refresh) {
      visited.clear();
      replace = true;
      next = firstStep(hostId);
    }
    try {
      await readTaskPages({
        peer,
        visited,
        epicId,
        query,
        step: next,
        signal: controller.signal,
        accept: (part) => {
          // The new index starts with new cursors. Keep previously seen
          // matches until it has finished, without accumulating duplicates.
          if (replace && page) retained = [...page.matches, ...retained];
          const before = replace ? null : page;
          replace = false;
          page = {
            ...part,
            partial: part.partial || before?.partial === true,
            matches: [...(before?.matches ?? []), ...part.matches],
          };
          if (!page.partial && !page.next) retained = [];
          else if (retained.length) {
            const seen = new Set(part.matches.map(chatSearchGroupKey));
            retained = retained.filter(
              (row) => !seen.has(chatSearchGroupKey(row)),
            );
          }
          if (part.next) next = part.next;
          show(true, false, false);
        },
      });
      if (!controller.signal.aborted && peer.current())
        show(false, false, false);
    } catch (error) {
      if (!controller.signal.aborted && peer.current())
        show(false, true, unsupportedSearch(error));
    } finally {
      if (!controller.signal.aborted) busy = false;
      window.clearTimeout(deadline);
      peer.signal.removeEventListener("abort", stop);
    }
  }
  showMore();
}

function consistentOwner(
  actual: HostOwnership["owner"] | null | undefined,
  expected: Pick<HostOwnership["owner"], "id" | "kind">,
) {
  return (
    !actual || (actual.id === expected.id && actual.kind === expected.kind)
  );
}

/** A mounted reader owns one cursor chain. Its lifetime also bounds expansion reads. */
export function TaskMessageReader(props: SourceProps) {
  const { hostId, viewer, personal, team, publish, epicId, query } = props;
  const binding = useHostBinding();
  const session = useEpicSessionHostClient();
  const client = useMemo(
    () =>
      session?.getActiveHostId() === hostId
        ? session
        : resolveNamedHostClient(binding, hostId),
    [binding, hostId, session],
  );
  const clients = useMemo(() => [client], [client]);
  const [ready] = useReactiveHostsReadiness(clients);
  const subscribe = useCallback(
    (changed: () => void) => subscribeHostRowChanged(hostId, changed),
    [hostId],
  );
  const local = useSyncExternalStore(
    subscribe,
    () => directoryHostOwner(hostId) === "local",
  );
  // Only the sign-in service knows who owns this machine. The open task already
  // reads and writes through it, so a search there starts without that answer
  // and is not started over when it arrives.
  const ownLocal = local && client !== null && client === session;
  const known = useHostOwner(hostId);
  const owner = ownLocal ? null : known;
  // This reader lives for one viewer, task, host and query. A directory
  // replacement cannot inherit the query addressed to the prior owner.
  const recipient = useRef<HostOwnerRead | null>(null);
  const cache = useQueryClient();
  const [attempt, setAttempt] = useState(0);
  useLayoutEffect(() => {
    const lifetime = new AbortController();
    const { signal } = lifetime;
    const retry = () => {
      if (signal.aborted) return;
      if (current()) redialHostForRetry(hostId);
      else if (directoryHostOwner(hostId) === "local")
        void cache.invalidateQueries({ queryKey: key });
      setAttempt((n) => n + 1);
    };
    const key = authQueryKeys.hostOwnership(
      binding?.auth ?? null,
      viewer,
      hostId,
    );
    const authorized = () => {
      return (
        !!client &&
        !signal.aborted &&
        signedInUserId(useAuthStore.getState()) === viewer &&
        client.getActiveHostId() === hostId &&
        client.getRequestContextUserId() === viewer
      );
    };
    if (owner && !recipient.current) recipient.current = owner;
    const ownerAllowed = (expected: HostOwnerRead) =>
      expected.kind === "team"
        ? team || personal
        : expected.id === viewer && personal;
    const localOwner = () => {
      const record = cache.getQueryData<HostOwnership>(key);
      const read = record?.hostId === hostId ? record.owner : null;
      return read ?? readHostDirectoryEntry(hostId)?.owner ?? null;
    };
    const ownerMatches = (
      live: HostOwnerRead | null,
      expected: HostOwnerRead,
    ) => {
      const row = readHostDirectoryEntry(hostId);
      if (
        !row ||
        row.kind === "pool" ||
        row.transportDialability !== "dialable" ||
        live?.kind !== expected.kind ||
        live.id !== expected.id
      )
        return false;
      if (
        !consistentOwner(row.owner, expected) ||
        !consistentOwner(client?.getActiveHost()?.owner, expected)
      )
        return false;
      return ownerAllowed(expected);
    };
    const current = () => {
      if (!authorized()) return false;
      const source = directoryHostOwner(hostId);
      const live = source === "local" ? localOwner() : source;
      if (ownLocal && source === "local" && !live) return true;
      const expected = ownLocal ? live : owner;
      if (!expected) return false;
      recipient.current ??= expected;
      if (
        recipient.current.id !== expected.id ||
        recipient.current.kind !== expected.kind
      )
        return false;
      return ownerMatches(live, expected);
    };
    const fail = (unsupported: boolean) =>
      publish(hostId, {
        peer: null,
        page: null,
        waiting: false,
        failed: true,
        unsupported,
        more: null,
        retry,
      });
    const admitted = current();
    guardHostDispatch(signal, current);
    const invalidate = () => {
      if (!signal.aborted && current() !== admitted) {
        lifetime.abort();
        publish(hostId, null);
        setAttempt((n) => n + 1);
      }
    };
    const offAuth = useAuthStore.subscribe((state, previous) => {
      if (signedInUserId(state) !== signedInUserId(previous)) invalidate();
    });
    const offRow = subscribeHostRowChanged(hostId, invalidate);
    const offClient = client?.onChange(invalidate);
    const ownerHash = cache.defaultQueryOptions({ queryKey: key }).queryHash;
    const offCache = cache.getQueryCache().subscribe((event) => {
      if (
        event.query.queryHash === ownerHash &&
        directoryHostOwner(hostId) === "local"
      )
        invalidate();
    });
    if (!client || !ready.canExecute || !admitted) fail(false);
    else if (readNegotiatedMethodVersion(hostId, "chat.search") === false)
      fail(true);
    else {
      startReader(
        { hostId, client, current, signal, key: crypto.randomUUID() },
        { hostId, personal, team, viewer, epicId, query, publish },
        retry,
      );
    }
    return () => {
      offAuth();
      offRow();
      offClient?.();
      offCache();
      if (signal.aborted) return;
      lifetime.abort();
      publish(hostId, null);
    };
  }, [
    attempt,
    binding,
    cache,
    client,
    epicId,
    hostId,
    owner,
    ownLocal,
    personal,
    team,
    publish,
    query,
    ready,
    viewer,
  ]);
  return null;
}
