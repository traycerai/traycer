import { useEffect, useRef } from "react";
import {
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostAsleep } from "@/lib/host/asleep-sandbox-context";
import { isProviderAmbientSignedOut } from "@/lib/providers/provider-ambient-auth";
import { providersListQueryKey } from "@/lib/query-keys";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

const REFUSAL_LIFETIME_MS = 30_000;

type StillShowing = () => boolean;
interface ReturnCheck {
  readonly viewers: Set<StillShowing>;
  readonly timer: number;
}

// Split panes can show the same computer. Its existing query belongs to
// this window and gives both panes one read and one follow-up.
const checks = new WeakMap<Query<ProvidersListResponse>, ReturnCheck>();

function checkOnReturn(
  queries: QueryClient,
  hostId: string,
  stillShowing: StillShowing,
): (() => void) | undefined {
  const queryKey = providersListQueryKey(hostId);
  const cache = queries.getQueryCache();
  const query = cache.find<ProvidersListResponse>({ queryKey, exact: true });
  if (!query?.isActive()) return;

  const read = () =>
    queries.refetchQueries(
      { queryKey, exact: true, type: "active" },
      { cancelRefetch: false },
    );
  let check = checks.get(query);
  if (!check) {
    const viewers = new Set<StillShowing>();
    const stillSignedOut = () => {
      const claude = query.state.data?.providers.find(
        (row) => row.providerId === "claude-code",
      );
      return (
        query.state.status === "success" &&
        claude &&
        isProviderAmbientSignedOut(claude)
      );
    };
    const initial = read().then(stillSignedOut);
    const followUp = async () => {
      if (!(await initial) || viewers.size === 0) return;
      // A read started before expiry can still carry the refusal. Let it
      // settle, then start a fresh read only if the same warning remains.
      if (query.state.fetchStatus !== "idle") {
        try {
          await query.promise;
        } catch {
          // A lost reply or a manual check cancelling this read ends it.
          return;
        }
      }
      if (cache.get<ProvidersListResponse>(query.queryHash) !== query) return;
      if (stillSignedOut() && [...viewers].some((shown) => shown())) {
        await read();
      }
    };
    // The computer and viewer need not agree on the time. Give a refusal
    // the full interval on the viewer, measured from this return.
    const timer = window.setTimeout(() => void followUp(), REFUSAL_LIFETIME_MS);
    check = { viewers, timer };
    checks.set(query, check);
  }
  const { viewers, timer } = check;
  viewers.add(stillShowing);
  return () => {
    viewers.delete(stillShowing);
    if (viewers.size === 0) {
      window.clearTimeout(timer);
      checks.delete(query);
    }
  };
}

/** Mounted only beside a local Claude warning. The gate already owns the list. */
export function ClaudeSignInOnReturn({
  hostId,
  client,
}: {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry>;
}) {
  const queries = useQueryClient();
  const selected = useTabBodySelected();
  const visible = usePaneVisible();
  const asleep = useHostAsleep(hostId);
  const lease = useHostLease(hostId);
  const presence = useSurfacePresence(
    selected && visible && !asleep && lease?.status !== "dead",
  );
  const runner = useRunnerHostOrNull();
  const leave = useRef<(() => void) | undefined>(undefined);
  const locked = useRef(false);
  const waitingForVisibility = useRef(false);
  useEffect(() => {
    const away = () => {
      waitingForVisibility.current = false;
      leave.current?.();
      leave.current = undefined;
    };
    // A focus and an unlocked resume can arrive in either order. Until
    // the person leaves again they describe one return, however far apart.
    const returned = () => {
      if (locked.current || leave.current || !presence.isOnScreen()) return;
      waitingForVisibility.current = !isDocumentVisible();
      if (waitingForVisibility.current) return;
      const ready = readHostReadiness(client);
      if (!ready.canExecute || ready.hostId !== hostId) return;
      leave.current = checkOnReturn(queries, hostId, () => {
        const now = readHostReadiness(client);
        return (
          presence.isOnScreen() &&
          isDocumentVisible() &&
          now.canExecute &&
          now.hostId === hostId &&
          now.requestContextUserId === ready.requestContextUserId
        );
      });
    };
    window.addEventListener("blur", away);
    window.addEventListener("focus", returned);
    const visibility = subscribeDocumentVisibility(() => {
      if (!isDocumentVisible()) away();
      else if (waitingForVisibility.current) returned();
    });
    // useAppReturn filters out locked wakes. Here they also have to
    // retire a timer armed before the machine slept.
    const suspended = runner?.onSystemSuspended((cause) => {
      if (cause === "interrupted") return;
      locked.current = cause === "locked";
      away();
    });
    const resumed = runner?.onSystemResumed(({ screenLocked }) => {
      locked.current = screenLocked;
      if (screenLocked) away();
      else returned();
    });
    return () => {
      window.removeEventListener("blur", away);
      window.removeEventListener("focus", returned);
      visibility();
      suspended?.dispose();
      resumed?.dispose();
    };
  }, [client, hostId, presence, queries, runner]);
  useEffect(
    () =>
      presence.during(() => () => {
        waitingForVisibility.current = false;
        leave.current?.();
        leave.current = undefined;
      }),
    [presence, client, queries],
  );
  return null;
}
