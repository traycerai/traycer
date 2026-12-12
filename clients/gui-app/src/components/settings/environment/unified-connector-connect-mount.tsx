import { useEffect, useEffectEvent } from "react";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useQueryClient } from "@tanstack/react-query";
import { registerUnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import {
  invalidateBotConnectorSettings,
  returnedServiceConnected,
} from "@/hooks/environment/use-direct-connector-action";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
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
    watchReturn: (environmentId, catalogueId, current) => {
      const returned = (): void => {
        window.removeEventListener("focus", returned);
        const cloud = cloudSource?.() ?? null;
        if (cloud === null) return;
        void returnedServiceConnected(
          cloud,
          environmentId,
          catalogueId,
          current,
        ).then((connected) => {
          if (!connected || !current() || !cloud.onOriginSignIn()) return;
          void queries.invalidateQueries({
            queryKey: connectorServicesScopeKey(environmentId, viewerId),
          });
          void invalidateBotConnectorSettings(queries);
        });
      };
      window.addEventListener("focus", returned);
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
