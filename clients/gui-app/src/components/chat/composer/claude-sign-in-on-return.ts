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
  readonly cancel: () => void;
  blurred: boolean;
}

interface WarningViewer {
  readonly check: ReturnCheck;
  readonly leave: () => void;
}

// Split panes can show the same computer. Its existing query belongs to
// this window and gives both panes one read and one follow-up.
const checks = new WeakMap<Query<ProvidersListResponse>, ReturnCheck>();

function checkOnReturn(
  queries: QueryClient,
  hostId: string,
  stillShowing: StillShowing,
): WarningViewer | undefined {
  const queryKey = providersListQueryKey(hostId);
  const cache = queries.getQueryCache();
  const query = cache.find<ProvidersListResponse>({ queryKey, exact: true });
  if (!query?.isActive()) return;

  let check = checks.get(query);
  if (!check || check.blurred) {
    check?.cancel();
    check = startCheck(queries, query);
    checks.set(query, check);
  }
  const current = check;
  current.viewers.add(stillShowing);
  return {
    check: current,
    leave: () => {
      current.viewers.delete(stillShowing);
      if (current.viewers.size === 0) {
        current.cancel();
        if (checks.get(query) === current) checks.delete(query);
      }
    },
  };
}

function startCheck(
  queries: QueryClient,
  query: Query<ProvidersListResponse>,
): ReturnCheck {
  const cache = queries.getQueryCache();
  const queryKey = query.queryKey;
  const read = () =>
    queries.refetchQueries(
      { queryKey, exact: true, type: "active" },
      { cancelRefetch: false },
    );
  const viewers = new Set<StillShowing>();
  const refusal = () => {
    const claude = query.state.data?.providers.find(
      (row) => row.providerId === "claude-code",
    );
    return query.state.status === "success" &&
      claude &&
      isProviderAmbientSignedOut(claude)
      ? claude
      : undefined;
  };
  let checkedAt = refusal()?.checkedAt;
  let timer: number | undefined;
  const initial = read().then(() => Boolean(refusal()));
  const followUp = async (deadline: number) => {
    const confirmed = await initial;
    if (deadline !== timer) return;
    if (!confirmed) {
      cancel();
      return;
    }
    // A read started before expiry may still report a later failed turn.
    // Its cache update can move the deadline while we wait.
    if (query.state.fetchStatus !== "idle") {
      try {
        await query.promise;
      } catch {
        if (deadline === timer) cancel();
        return;
      }
    }
    if (deadline !== timer) return;
    cancel();
    if (cache.get<ProvidersListResponse>(query.queryHash) !== query) return;
    if (refusal() && [...viewers].some((shown) => shown())) {
      await read();
    }
  };
  function schedule() {
    window.clearTimeout(timer);
    const deadline = window.setTimeout(
      () => void followUp(deadline),
      REFUSAL_LIFETIME_MS,
    );
    timer = deadline;
  }
  // Compare only stamps from this list, never the two machines' clocks.
  // Stop listening before our own follow-up so it cannot arm another.
  const unsubscribe = cache.subscribe((event) => {
    if (event.query !== query) return;
    if (event.type === "removed") cancel();
    if (event.type !== "updated" || event.action.type !== "success") return;
    const latest = refusal();
    if (!latest) {
      cancel();
    } else if (latest.checkedAt !== null && latest.checkedAt !== checkedAt) {
      checkedAt = latest.checkedAt;
      schedule();
    }
  });
  function cancel() {
    unsubscribe();
    window.clearTimeout(timer);
    timer = undefined;
  }
  schedule();
  return { viewers, cancel, blurred: false };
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
  const viewer = useRef<WarningViewer | undefined>(undefined);
  const locked = useRef(false);
  const waitingForVisibility = useRef(false);
  useEffect(() => {
    const away = () => {
      waitingForVisibility.current = false;
      viewer.current?.leave();
      viewer.current = undefined;
    };
    // Blur permits another return but the warning can still be visible.
    const blur = () => {
      if (viewer.current) viewer.current.check.blurred = true;
    };
    // A focus and an unlocked resume can arrive in either order. Until
    // the person leaves again they describe one return, however far apart.
    const returned = () => {
      if (
        locked.current ||
        (viewer.current && !viewer.current.check.blurred) ||
        !presence.isOnScreen()
      )
        return;
      waitingForVisibility.current = !isDocumentVisible();
      if (waitingForVisibility.current) return;
      const ready = readHostReadiness(client);
      if (!ready.canExecute || ready.hostId !== hostId) return;
      away();
      viewer.current = checkOnReturn(queries, hostId, () => {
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
    window.addEventListener("blur", blur);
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
      window.removeEventListener("blur", blur);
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
        viewer.current?.leave();
        viewer.current = undefined;
      }),
    [presence, client, queries],
  );
  return null;
}
