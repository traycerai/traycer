import { useEffect, useEffectEvent, useRef } from "react";
import { connectorCatalogueProvider } from "@traycer/protocol/environment/connector-catalogue";
import { startConfigurationConnectorInstall } from "@traycer-clients/shared/environment/configuration-connectors";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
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
  readHandoffReturn,
  type ConnectorHandoff,
  type ConnectorOwedStep,
} from "@/hooks/environment/use-direct-connector-action";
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
  readonly environmentId: string;
  /** What the press wrote, with the press's own lifetime. */
  readonly handoff: ConnectorHandoff;
  /** The watch's sign-in and view, captured where it was placed. */
  readonly watching: ConnectorServicesContinuation;
  readonly cloudSource: EnvironmentCloudSource | null;
  readonly onConnected: (
    environmentId: string,
    handoff: ConnectorHandoff,
    row: EnvironmentConnectorSummary,
  ) => void;
}

/**
 * Watches for the return from a hand-off, and answers with the function that
 * retires it. An early focus - back in the app before the vendor page is
 * finished - leaves the watch in place; it is retired by the return that reads
 * the written part connected, by a return that reads the row moved off the
 * server this write was for, or by either lifetime ending: the watch's own
 * sign-in and view, and the press's, which for a chat card includes the
 * proposal it was pressed on. The watch holds no rendered answer, so the
 * write's own refresh does not end it.
 *
 * A moved row is terminal because this write can no longer be the one that
 * connects the part; leaving the watch in place would let a later read that
 * finds the first server connected again - by another press, or by the
 * selection moving back - run the step this hand-off owed.
 *
 * The row it answers with is freshly read, and is the only snapshot a step
 * owed after this return may be started against.
 */
function watchConnectorReturn(watch: ConnectorReturnWatch): () => void {
  let checking = false;
  const alive = (): boolean =>
    watch.watching.current() && watch.handoff.lifetime();
  const stop = (): void => {
    window.removeEventListener("focus", returned);
  };
  const returned = (): void => {
    if (checking) return;
    if (!alive()) {
      stop();
      return;
    }
    const cloud = watch.cloudSource?.() ?? null;
    if (cloud === null) return;
    checking = true;
    void readHandoffReturn(
      cloud,
      watch.environmentId,
      watch.handoff,
      alive,
    ).then((answer) => {
      checking = false;
      if (answer.kind === "moved") {
        stop();
        return;
      }
      if (answer.kind === "pending" || !alive() || !cloud.onOriginSignIn()) {
        return;
      }
      stop();
      watch.onConnected(watch.environmentId, watch.handoff, answer.row);
    });
  };
  window.addEventListener("focus", returned);
  return stop;
}

/** One watch per part of one service: a later attempt replaces the earlier one. */
function watchKey(environmentId: string, handoff: ConnectorHandoff): string {
  return [environmentId, handoff.catalogueId, handoff.part].join("\u0000");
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
  const watches = useRef(new Map<string, () => void>());
  function placeWatch(environmentId: string, handoff: ConnectorHandoff): void {
    const watching = captureConnectorServicesContinuation({
      environmentId,
      viewerId,
      auth,
      cloud: cloudSource?.() ?? null,
      authorized,
    });
    if (watching === null) return;
    const key = watchKey(environmentId, handoff);
    // A second attempt on the same part of the same service replaces the watch
    // the first one placed. Two live watches would read the same return - a
    // card's committed proposal outlives either press - and each would start
    // the step that return still owes.
    watches.current.get(key)?.();
    const stop = watchConnectorReturn({
      environmentId,
      handoff,
      watching,
      cloudSource,
      onConnected: (returnedEnvironmentId, press, row) => {
        watches.current.delete(key);
        void queries.invalidateQueries({
          queryKey: connectorServicesScopeKey(returnedEnvironmentId, viewerId),
        });
        void invalidateBotConnectorSettings(queries);
        startOwedStep(returnedEnvironmentId, press, row);
      },
    });
    watches.current.set(key, stop);
  }
  /**
   * The step the service still owes, started against the row this return read
   * and only while that row still owes it. The step opens a page of its own,
   * so its own return is watched too, on the same press's lifetime.
   */
  function startOwedStep(
    environmentId: string,
    press: ConnectorHandoff,
    row: EnvironmentConnectorSummary,
  ): void {
    const owed = press.owed;
    if (owed === null) return;
    const events = row.events;
    // Whatever the step, the part it would write must still be owed.
    if (events === null || events.status === "connected") return;
    // One start per owed kind: a further variant of the union needs an entry
    // here, which is a type-checked change rather than a silent fall-through.
    // Each start decides what its own events shape must be.
    const starts: Record<ConnectorOwedStep["kind"], () => void> = {
      "direct-start": () => {
        if (
          owed.kind !== "direct-start" ||
          events.status !== "disconnected" ||
          isManagedElsewhere(events) ||
          connectorCatalogueProvider(row.catalogueId) !== owed.provider
        )
          return;
        const cloud = cloudSource?.() ?? null;
        if (
          cloud === null ||
          !press.lifetime() ||
          !signInStillCurrent(cloud, viewerId, auth)
        )
          return;
        void startConfigurationConnectorInstall(
          cloud,
          environmentId,
          owed.provider,
          row.actionSnapshot,
        )
          .then((answer) => {
            if (!press.lifetime() || !signInStillCurrent(cloud, viewerId, auth))
              return;
            placeWatch(environmentId, {
              catalogueId: row.catalogueId,
              part: "events",
              serverId: null,
              owed: null,
              lifetime: press.lifetime,
            });
            if (!press.lifetime() || !signInStillCurrent(cloud, viewerId, auth))
              return;
            return openLink(answer.url, "auth", null);
          })
          .catch(() => {
            void queries.invalidateQueries({
              queryKey: connectorServicesScopeKey(environmentId, viewerId),
            });
          });
      },
      "github-team": () => {
        const handle = teamHandleFor(environments.data, environmentId);
        if (
          row.catalogueId !== "github" ||
          !isManagedElsewhere(events) ||
          handle === null ||
          runner === null
        ) {
          return;
        }
        placeWatch(environmentId, {
          catalogueId: row.catalogueId,
          part: "events",
          serverId: null,
          owed: null,
          lifetime: press.lifetime,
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
    watchReturn: (environmentId, handoff) => {
      placeWatch(environmentId, handoff);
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
