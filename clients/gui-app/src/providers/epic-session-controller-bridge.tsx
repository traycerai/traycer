import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { redialRemoteSessionsFor } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  useAuthService,
  useHostBinding,
  type HostRpcRegistry,
} from "@/lib/host";
import { selectChatPrewarmRefs } from "@/components/epic-canvas/chat-prewarm-selection";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { subscribeWakeSignals } from "@/lib/host/stream-wake-reconnect";
import { hostTransportKeyFor } from "@/lib/host/transport-key";
import { isMobileApp } from "@/lib/mobile-app";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  useDurableStreamTransportFactory,
  useSharedSessionAttempt,
} from "@/lib/host/use-durable-stream-transport";
import {
  installEpicSessionControllerEnvironment,
  uninstallEpicSessionControllerEnvironment,
  type EpicSessionControllerEnvironment,
} from "@/lib/registries/epic-session-controller";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { SESSION_ARTIFACT_INDEX_LANE } from "@/lib/registries/artifact-index-seam";
// For its side effect: membership is live from the moment the controller has
// an environment to acquire with, whether or not a tab host has rendered.
import "@/lib/epics/epic-parking-open-tabs";

/**
 * Hands the epic session controller the things it needs from the app that
 * only React can reach: the durable transport opener (the runner host is
 * context-only), a requester for a named host off the app binding, auth
 * revalidation, and a shared session's attach attempt.
 *
 * App-level on purpose, and NOT a provider callback: the controller acquires
 * sessions for tabs no surface is mounted for, so its environment has to
 * exist for as long as the authenticated runtime does rather than for as long
 * as some epic happens to be on screen. Everything that is a fact about a tab
 * or a session - ownership, host selection, retry, backoff - is controller
 * state and is not passed through here.
 */
export function EpicSessionControllerBridge(): ReactNode {
  const openTransport = useDurableStreamTransportFactory();
  const attemptSharedSession = useSharedSessionAttempt();
  const runnerHost = useRunnerHostOrNull();
  const binding = useHostBinding();
  const authService = useAuthService();
  // App-lifetime, like everything else here: the History, task-context and
  // home write-throughs belong to the live session, not to a mounted surface.
  const queryClient = useQueryClient();

  const environment = useMemo((): EpicSessionControllerEnvironment => {
    // One requester per host for the life of this binding: every consumer of
    // a host must address one client object, and `handleHostClients` is
    // compared by identity. A new binding is a new map, which is exactly when
    // the requesters legitimately rotate.
    const clients = new Map<string, HostClient<HostRpcRegistry> | null>();
    return {
      runnerHost: runnerHost ?? undefined,
      openTransport,
      resolveHostClient: (hostId) => {
        if (clients.has(hostId)) return clients.get(hostId) ?? null;
        const client = resolveNamedHostClient(binding, hostId);
        clients.set(hostId, client);
        return client;
      },
      hostListed: (hostId) =>
        binding !== null && binding.directory.findById(hostId) !== null,
      revalidateAuth: () => {
        void authService.revalidateCurrentContext();
      },
      queryClient,
      attemptSharedSession,
      artifactIndexLane: SESSION_ARTIFACT_INDEX_LANE,
    };
  }, [
    attemptSharedSession,
    authService,
    binding,
    openTransport,
    queryClient,
    runnerHost,
  ]);

  // Counts installs so a deferred cleanup can tell "this environment was
  // torn down" from "this environment was re-installed after my cleanup ran".
  // React StrictMode (dev) mounts, cleans up and re-mounts the effect with the
  // SAME environment object; a deferred uninstall keyed on identity alone then
  // nulls the environment the re-mount just installed, and no epic session can
  // start for the rest of the window.
  const installSeq = useRef(0);
  useEffect(() => {
    installSeq.current += 1;
    const seq = installSeq.current;
    installEpicSessionControllerEnvironment(environment);
    return () => {
      // Deferred, and only if still current: a binding change runs this
      // cleanup a moment before the next environment installs, and a `null`
      // in between would cancel every in-flight re-point for nothing.
      queueMicrotask(() => {
        if (installSeq.current !== seq) return;
        uninstallEpicSessionControllerEnvironment(environment);
      });
    };
  }, [environment]);

  return isMobileApp() ? (
    <PhoneChatConnectionPrewarm attempt={attemptSharedSession} />
  ) : null;
}

/**
 * The phone knows the selected chat before the pool has opened its task.
 * Warm only its computer's connection. ChatStreamPrewarm and the tile still
 * decide when to subscribe, adopting the attempt through the session cache.
 */
function PhoneChatConnectionPrewarm({
  attempt,
}: {
  readonly attempt: NonNullable<
    EpicSessionControllerEnvironment["attemptSharedSession"]
  >;
}): null {
  const runnerHost = useRunnerHostOrNull();
  const chat = useEpicCanvasStore(
    useShallow((state) => {
      const tabId = state.activeTabId;
      if (tabId === null) return null;
      const canvas = state.canvasByTabId[tabId];
      if (canvas === undefined) return null;
      return (
        selectChatPrewarmRefs(
          canvas,
          true,
          state.pendingCreateArtifactIds,
          state.selfDeletedArtifactIds,
        )[0] ?? null
      );
    }),
  );
  const row = useHostDirectoryEntry(chat?.hostId ?? null);
  const userId = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  useEffect(() => {
    if (
      runnerHost === null ||
      userId === null ||
      chat === null ||
      row === null ||
      !isRemoteHostDirectoryEntry(row) ||
      row.sandbox !== null ||
      hostTransportKeyFor(row, false) === null
    )
      return;
    // The attempt releases on ready or failure. Bound a parked attach too.
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      ESTABLISHING_DEADLINE_MS,
    );
    void attempt(chat.hostId, controller.signal)
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
    // A failed grant can leave the session lingering on backoff, outside the
    // wake sweep of held sessions. Only bring forward a waiting retry.
    redialRemoteSessionsFor(chat.hostId, "active-chat");
    const unsubscribe = subscribeWakeSignals(runnerHost, (reason) => {
      redialRemoteSessionsFor(chat.hostId, reason);
    });
    return () => {
      unsubscribe();
      clearTimeout(timer);
      controller.abort();
    };
  }, [attempt, chat, row, runnerHost, userId]);
  return null;
}
