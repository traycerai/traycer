import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import { useHostLease } from "@/hooks/host/use-host-lease";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { useAppReturn } from "@/hooks/use-app-return";
import { isDocumentVisible } from "@/lib/dom/document-visibility";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostAsleep } from "@/lib/host/asleep-sandbox-context";
import { isProviderAmbientSignedOut } from "@/lib/providers/provider-ambient-auth";
import { providersListQueryKey } from "@/lib/query-keys";

const REFUSAL_LIFETIME_MS = 30_000;

interface ReturnCheck {
  timer: number | undefined;
  event: "focus" | "resume";
  at: number;
}

function signedOutClaude(list: ProvidersListResponse | undefined) {
  const row = list?.providers.find((p) => p.providerId === "claude-code");
  return row && isProviderAmbientSignedOut(row) ? row : undefined;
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
  const attempt = useRef<ReturnCheck | null>(null);
  useEffect(
    () =>
      presence.during(() => () => {
        window.clearTimeout(attempt.current?.timer);
        attempt.current = null;
      }),
    [presence],
  );

  useAppReturn(true, async (event) => {
    if (!presence.isOnScreen() || !isDocumentVisible()) return;
    const ready = readHostReadiness(client);
    if (!ready.canExecute || ready.hostId !== hostId) return;
    const queryKey = providersListQueryKey(hostId);
    const read = () =>
      queries.refetchQueries(
        { queryKey, exact: true, type: "active" },
        { cancelRefetch: false },
      );
    const started = Date.now();
    const previous = attempt.current;
    if (previous !== null) {
      // A phone can deliver both signals for one return, even when the
      // first read has already settled. A later return gets its own read,
      // but never arms a second timer for the same warning.
      if (previous.event !== event && started - previous.at < 1_000) return;
      previous.event = event;
      previous.at = started;
      return read();
    }

    const current: ReturnCheck = { timer: undefined, event, at: started };
    attempt.current = current;
    const joined = queries.getQueryState(queryKey)?.fetchStatus === "fetching";
    await read();
    if (attempt.current !== current) return;
    const answer = queries.getQueryState<ProvidersListResponse>(queryKey);
    if (!answer) return;
    const row = signedOutClaude(answer.data);
    if (!row) return;

    // A refused turn is reported with its original checkedAt. On an older
    // host without a time, allow the full interval from the return.
    const due =
      Math.min(row.checkedAt ?? started, Date.now()) + REFUSAL_LIFETIME_MS;
    // A read already travelling when the app returned can still carry
    // a refusal that had expired by the time we joined it.
    if (!joined && due <= started) return;
    current.timer = window.setTimeout(
      () => {
        if (
          attempt.current !== current ||
          !presence.isOnScreen() ||
          !isDocumentVisible()
        )
          return;
        const now = readHostReadiness(client);
        if (
          !now.canExecute ||
          now.hostId !== hostId ||
          now.requestContextUserId !== ready.requestContextUserId
        )
          return;
        const latest = queries.getQueryState<ProvidersListResponse>(queryKey);
        // A sibling banner or a manual check may already have answered.
        if (
          !latest ||
          (latest.dataUpdateCount !== answer.dataUpdateCount &&
            latest.dataUpdatedAt >= due)
        )
          return;
        if (signedOutClaude(latest.data)) void read();
      },
      Math.max(0, due - Date.now()),
    );
  });
  return null;
}
