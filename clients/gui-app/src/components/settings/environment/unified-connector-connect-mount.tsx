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
  returnedServiceConnected,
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
  readonly catalogueId: string;
  readonly next: "github" | null;
  readonly handoff: ConnectorServicesContinuation;
  readonly cloudSource: EnvironmentCloudSource | null;
  readonly onConnected: (environmentId: string, next: "github" | null) => void;
}

/**
 * Watches for the return from a hand-off. An early focus - back in the app
 * before the vendor page is finished - leaves the watch in place; it is
 * retired by the return that reads connected, or by the sign-in it captured
 * ending. The watch holds no rendered answer, so the write's own refresh does
 * not end it.
 */
function watchConnectorReturn(watch: ConnectorReturnWatch): void {
  let checking = false;
  const returned = (): void => {
    if (checking) return;
    if (!watch.handoff.current()) {
      window.removeEventListener("focus", returned);
      return;
    }
    const cloud = watch.cloudSource?.() ?? null;
    if (cloud === null) return;
    checking = true;
    void returnedServiceConnected(
      cloud,
      watch.environmentId,
      watch.catalogueId,
      watch.handoff.current,
    ).then((connected) => {
      checking = false;
      if (!connected || !watch.handoff.current() || !cloud.onOriginSignIn()) {
        return;
      }
      window.removeEventListener("focus", returned);
      watch.onConnected(watch.environmentId, watch.next);
    });
  };
  window.addEventListener("focus", returned);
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
    watchReturn: (environmentId, catalogueId, next) => {
      const handoff = captureConnectorServicesContinuation({
        environmentId,
        viewerId,
        auth,
        cloud: cloudSource?.() ?? null,
        authorized,
      });
      if (handoff === null) return;
      watchConnectorReturn({
        environmentId,
        catalogueId,
        next,
        handoff,
        cloudSource,
        onConnected: (returnedEnvironmentId, owed) => {
          void queries.invalidateQueries({
            queryKey: connectorServicesScopeKey(
              returnedEnvironmentId,
              viewerId,
            ),
          });
          void invalidateBotConnectorSettings(queries);
          const handle = teamHandleFor(
            environments.data,
            returnedEnvironmentId,
          );
          if (owed !== "github" || handle === null || runner === null) return;
          void openLink(
            teamGithubDashboardUrl(runner.signInUrl, handle),
            "account",
            null,
          );
        },
      });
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
