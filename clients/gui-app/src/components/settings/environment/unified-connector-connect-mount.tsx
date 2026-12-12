import { useEffect, useEffectEvent } from "react";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentCloud,
  EnvironmentCloudSource,
} from "@traycer-clients/shared/environment/environment-cloud";
import { teamGithubDashboardUrl } from "@/lib/sandboxes/secrets-dashboard";
import { useQueryClient } from "@tanstack/react-query";
import { registerUnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  invalidateBotConnectorSettings,
  readAttemptReturn,
} from "@/hooks/environment/use-direct-connector-action";
import {
  attemptWatch,
  endConnectorAttempt,
  liveAttemptSubject,
  startConnectorReturnAttempt,
  type ConnectorAttemptReturn,
  type ConnectorAttemptSubject,
  type ConnectorAttemptToken,
  type ConnectorOwedStep,
} from "@/hooks/environment/connector-attempt-owner";
import {
  captureConnectorServicesContinuation,
  connectorServicesScopeKey,
  type ConnectorServicesContinuation,
} from "@/hooks/environment/use-connector-services";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostBinding } from "@/lib/host";
import { useOpenLink } from "@/lib/links/open-link";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  bindUnifiedConnectorConnectRuntime,
  connectUnifiedConnectorService,
  isManagedElsewhere,
  type UnifiedConnectorConnectRuntime,
} from "./unified-connector-connect";

function teamHandleFor(
  listed: EnvironmentListResponseV11 | undefined,
  environmentId: string,
): string | null {
  const row = listed?.environments.find(
    (environment) => environment.environmentId === environmentId,
  );
  if (row === undefined || row.kind !== "team" || row.providerHandle === null) {
    return null;
  }
  return row.providerHandle;
}

function signInStillCurrent(
  cloud: EnvironmentCloud,
  viewerId: string,
  auth: { currentAuthEra: () => { readonly identity: string | null } } | null,
): boolean {
  const state = useAuthStore.getState();
  return (
    cloud.onOriginSignIn() &&
    auth?.currentAuthEra().identity === viewerId &&
    state.contextMetadata?.userId === viewerId &&
    authorizesCloudCapability(state.status)
  );
}

interface ConnectorReturnWatch {
  /** The attempt this watch belongs to; nothing it reads outlives that. */
  readonly token: ConnectorAttemptToken;
  /** The watch's own sign-in and view, captured where it was placed. */
  readonly watching: ConnectorServicesContinuation;
  readonly cloudSource: EnvironmentCloudSource | null;
  readonly onConnected: (returned: ConnectorAttemptReturn) => void;
}

/**
 * Watches for the return from a browser hand-off, and answers with the
 * function that retires it. An early focus - back in the app before the
 * vendor page is finished - leaves the watch in place; it is retired by the
 * return that reads the written part connected, by a return that reads the row
 * this attempt can no longer connect, by the watch's own sign-in or view
 * ending, or by a later press superseding the attempt.
 *
 * Eligibility is read at the moment an effect would run, never when the work
 * was issued: a combined read already in flight when a second press supersedes
 * this attempt resolves into a no-op, so no result depends on which of them
 * arrives first.
 */
function watchConnectorReturn(watch: ConnectorReturnWatch): () => void {
  let checking = false;
  const live = (): ConnectorAttemptSubject | null =>
    watch.watching.current() ? liveAttemptSubject(watch.token) : null;
  const stop = (): void => {
    window.removeEventListener("focus", returned);
  };
  const returned = (): void => {
    if (checking) return;
    const subject = live();
    if (subject === null) {
      stop();
      return;
    }
    const cloud = watch.cloudSource?.() ?? null;
    if (cloud === null) return;
    checking = true;
    void readAttemptReturn(cloud, subject, () => live() !== null).then(
      (answer) => {
        checking = false;
        const still = live();
        if (still === null) {
          stop();
          return;
        }
        if (answer.kind === "moved") {
          // The list's own answer that this attempt is not the one connecting
          // the part. Nothing was spent by the move, so the attempt is
          // released rather than retired, and it reads no further return.
          stop();
          void endConnectorAttempt(watch.token, "released");
          return;
        }
        if (answer.kind === "pending" || !cloud.onOriginSignIn()) return;
        stop();
        watch.onConnected({
          token: watch.token,
          subject: still,
          row: answer.row,
        });
      },
    );
  };
  window.addEventListener("focus", returned);
  return stop;
}

/** Binds the signed-in app's Connect so a chat card can run it. */
export function UnifiedConnectorConnectMount(): null {
  const queries = useQueryClient();
  const cloudSource = useEnvironmentCloud();
  const openLink = useOpenLink();
  const runner = useRunnerHostOrNull();
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const environments = useEnvironmentListQuery(authorized);
  /**
   * One attempt per service owns the return: minting it supersedes whatever
   * the earlier press left watching, and the watch it registers is retired in
   * that same step.
   */
  function placeWatch(subject: ConnectorAttemptSubject): void {
    const watching = captureConnectorServicesContinuation({
      environmentId: subject.environmentId,
      viewerId,
      auth,
      cloud: cloudSource?.() ?? null,
      authorized,
    });
    if (watching === null) return;
    const token = startConnectorReturnAttempt(subject);
    const stop = watchConnectorReturn({
      token,
      watching,
      cloudSource,
      onConnected: (returned) => {
        void endConnectorAttempt(returned.token, "released");
        void queries.invalidateQueries({
          queryKey: connectorServicesScopeKey(
            returned.subject.environmentId,
            viewerId,
          ),
        });
        void invalidateBotConnectorSettings(queries);
        startOwedStep(returned);
      },
    });
    attemptWatch(token, stop);
  }
  /**
   * The step the service still owes, started against the row this return read
   * and only while that row still owes it. The step opens a page of its own,
   * so it becomes the service's attempt and its own return is watched, on the
   * same press's lifetime.
   */
  function startOwedStep(returned: ConnectorAttemptReturn): void {
    const owed = returned.subject.owed;
    if (owed === null) return;
    const row = returned.row;
    const events = row.events;
    // Whatever the step, the part it would write must still be owed.
    if (events === null || events.status === "connected") return;
    // One start per owed kind: a further variant of the union needs an entry
    // here, which is a type-checked change rather than a silent fall-through.
    // Each start decides what its own events shape must be.
    const starts: Record<ConnectorOwedStep["kind"], () => void> = {
      "github-team": () => {
        const environmentId = returned.subject.environmentId;
        const handle = teamHandleFor(environments.data, environmentId);
        if (
          row.catalogueId !== "github" ||
          !isManagedElsewhere(events) ||
          handle === null ||
          runner === null
        ) {
          return;
        }
        placeWatch({
          environmentId,
          catalogueId: row.catalogueId,
          part: "events",
          serverId: null,
          owed: null,
          lifetime: returned.subject.lifetime,
        });
        void openLink(
          teamGithubDashboardUrl(runner.signInUrl, handle),
          "account",
          null,
        );
      },
    };
    starts[owed.kind]();
  }
  const runtime = useEffectEvent((): UnifiedConnectorConnectRuntime => ({
    cloud: () => cloudSource?.() ?? null,
    openLink: (url, kind) => openLink(url, kind, null),
    signInUrl: runner?.signInUrl ?? null,
    teamHandle: (environmentId) =>
      teamHandleFor(environments.data, environmentId),
    stillCurrent: (cloud) => signInStillCurrent(cloud, viewerId, auth),
    invalidate: (environmentId) => {
      invalidateConfigurationReads(queries, environmentId, [
        "environment.configuration.mcpServers.list",
        "environment.configuration.items",
      ]);
      void queries.invalidateQueries({
        queryKey: connectorServicesScopeKey(environmentId, viewerId),
      });
    },
    invalidateBotConnectorSettings: () => {
      void invalidateBotConnectorSettings(queries);
    },
    watchReturn: (subject) => {
      placeWatch(subject);
    },
  }));
  useEffect(() => {
    const unbind = bindUnifiedConnectorConnectRuntime(() => runtime());
    const unregister = registerUnifiedConnectorConnect((input) =>
      connectUnifiedConnectorService(input),
    );
    return () => {
      unregister();
      unbind();
    };
  }, []);
  return null;
}
