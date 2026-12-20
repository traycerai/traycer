import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { AuthService } from "@/lib/auth/auth-service";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { useEffect, useEffectEvent } from "react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { registerUnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateConfigurationReads } from "@/hooks/environment/environment-host-list-key";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { connectorServicesScopeKey } from "@/hooks/environment/use-connector-services";
import { useEnvironmentHandOver } from "@/hooks/environment/use-environment-cloud";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostBinding } from "@/lib/host";
import {
  subscribeSignInLifetime,
  verifiedSessionKey,
} from "@/lib/auth/sign-in-lifetime";
import { useOpenLink } from "@/lib/links/open-link";
import { useConnectorLauncher } from "@/lib/links/open-external-link";
import { teamGithubDashboardUrl } from "@/lib/sandboxes/secrets-dashboard";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  bindUnifiedConnectorConnectRuntime,
  connectUnifiedConnectorService,
} from "./unified-connector-connect";
import {
  restoreConnectorReturns,
  deliverConnectorReturn,
  ownedAttempts,
  refreshConnectorReturns,
  retireSignedOutConnections,
  subscribeReturns,
  type ConnectorRuntime,
} from "./connector-return-broker";

export function UnifiedConnectorConnectMount(): null {
  const client = useQueryClient();
  const runner = useRunnerHostOrNull();
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const environments = useEnvironmentListQuery(authorized);
  const openLink = useOpenLink();
  const launch = useConnectorLauncher();
  const handOver = useEnvironmentHandOver();
  const runtime = useEffectEvent((): ConnectorRuntime | null => {
    if (!runner?.connectorReturnStore || !auth || !authorized) return null;
    const chosen = auth.chosenSignIn();
    if (!chosen.userId || !chosen.sessionFamily || chosen.userId !== viewerId)
      return null;
    const scope = { userId: chosen.userId, familyId: chosen.sessionFamily };
    return {
      scope,
      store: runner.connectorReturnStore,
      client,
      scheme: runner.connectorReturnScheme,
      ...launch,
      handOver,
      stillCurrent: (cloud) => {
        const state = useAuthStore.getState();
        return (
          cloud.onOriginSignIn() &&
          auth.signInCurrent(chosen) &&
          auth.chosenSignIn().sessionFamily === scope.familyId &&
          auth.currentAuthEra().identity === viewerId &&
          state.contextMetadata?.userId === viewerId &&
          authorizesCloudCapability(state.status)
        );
      },
      openGithubTeam: async (environmentId) => {
        const team = environments.data?.environments.find(
          (row) => row.environmentId === environmentId && row.kind === "team",
        );
        if (!team?.providerHandle)
          throw new Error("Couldn't connect. Try again.");
        await openLink(
          teamGithubDashboardUrl(runner.signInUrl, team.providerHandle),
          "account",
          null,
        );
      },
      refresh: async (environmentId, connected) => {
        invalidateConfigurationReads(client, environmentId, [
          "environment.configuration.mcpServers.list",
          "environment.configuration.items",
        ]);
        await client.invalidateQueries({
          queryKey: connectorServicesScopeKey(environmentId, viewerId),
        });
        if (connected) await invalidateBotConnectorSettings(client);
      },
    };
  });
  useEffect(() => {
    if (!runner) return;
    return subscribeConnectorWindow(runner, auth, () => runtime());
  }, [runner, auth, authorized, viewerId]);
  return null;
}

function subscribeConnectorWindow(
  runner: IRunnerHost,
  auth: AuthService | null,
  runtime: () => ConnectorRuntime | null,
): () => void {
  let disposed = false;
  let published: string | undefined;
  let session: string | null | undefined;
  let ready = false;
  let subscription: Disposable | null = null;
  let generation = 0;
  const sync = () => {
    if (disposed || !ready) return;
    const attempts = ownedAttempts();
    const key = attempts.join(",");
    if (published === key) return;
    published = key;
    runner.setConnectorReturnOwners?.(attempts);
  };
  const restore = async () => {
    const app = runtime();
    if (app && auth)
      await restoreConnectorReturns(app, auth.environmentCloud());
  };
  const hydrate = () => {
    const status = useAuthStore.getState().status;
    const unsettled = status === "unverified" || status === "signing-in";
    let next: string | null = null;
    if (unsettled) next = "deferred";
    else if (auth) next = verifiedSessionKey(auth);
    if (session === next) return;
    session = next;
    ready = false;
    subscription?.dispose();
    subscription = null;
    published = undefined;
    retireSignedOutConnections();
    const version = ++generation;
    if (unsettled || (status === "signed-in" && !runtime())) return;
    // Mobile drains its cold delivery synchronously during subscription.
    // A discarded mount must never take it from the surviving one.
    void restore().then(() => {
      if (disposed || generation !== version) return;
      ready = true;
      subscription = runner.onConnectorReturn((delivery) => {
        if (deliverConnectorReturn(delivery)) return;
        // Desktop may have reassigned a closed window's orphan to this one.
        // Finish handling a delivery already taken, even across remount.
        const app = runtime();
        const cloud = auth?.environmentCloud();
        const recover =
          app && cloud
            ? restoreConnectorReturns(app, cloud)
            : Promise.resolve();
        void recover.then(() => {
          if (
            app &&
            cloud &&
            app.stillCurrent(cloud) &&
            deliverConnectorReturn(delivery)
          )
            return;
          toast.info(
            "We couldn't match this return. Open Traycer where you started the connection.",
          );
        });
      });
      sync();
    });
  };
  hydrate();
  const stop = subscribeReturns(sync);
  const unsubscribe = auth ? subscribeSignInLifetime(auth, hydrate) : null;
  window.addEventListener("focus", refreshConnectorReturns);
  const unbind = bindUnifiedConnectorConnectRuntime(() =>
    ready ? runtime() : null,
  );
  const unregister = registerUnifiedConnectorConnect(
    connectUnifiedConnectorService,
  );
  return () => {
    disposed = true;
    unregister();
    unbind();
    window.removeEventListener("focus", refreshConnectorReturns);
    stop();
    unsubscribe?.();
    subscription?.dispose();
  };
}
