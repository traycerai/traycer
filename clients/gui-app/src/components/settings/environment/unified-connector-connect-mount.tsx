import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { AuthService } from "@/lib/auth/auth-service";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import { useEffect, useEffectEvent } from "react";
import { toast } from "sonner";
import {
  notifyManager,
  useQueryClient,
  type QueryFilters,
} from "@tanstack/react-query";
import { registerUnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  configurationReadMatches,
  invalidateConfigurationReads,
} from "@/hooks/environment/environment-host-list-key";
import {
  invalidateBotConnectorSettings,
  startBotConnectorReread,
} from "@/hooks/environment/use-direct-connector-action";
import {
  connectorServicesScopeKey,
  connectorServicesViewerFilter,
} from "@/hooks/environment/use-connector-services";
import { useEnvironmentHandOver } from "@/hooks/environment/use-environment-cloud";
import { useHostBinding } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  subscribeSignInLifetime,
  verifiedSessionKey,
} from "@/lib/auth/sign-in-lifetime";
import { useConnectorLauncher } from "@/lib/links/open-external-link";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  closeAnsweredGithubLists,
  githubInView,
  noteGithubReturn,
  openGithubAccountList,
  retireGithubAccounts,
  wantGithubPage,
} from "@/stores/settings/github-accounts-store";
import {
  bindUnifiedConnectorConnectRuntime,
  connectUnifiedConnectorService,
} from "./unified-connector-connect";
import { useWantedGithubPage } from "./use-wanted-github-page";
import {
  connectorKey,
  restoreConnectorReturns,
  returnView,
  deliverConnectorReturn,
  ownedAttempts,
  refreshConnectorReturns,
  retireSignedOutConnections,
  subscribeReturns,
  waitsForGithub,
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
  const launch = useConnectorLauncher();
  const handOver = useEnvironmentHandOver();
  useWantedGithubPage();
  const runtime = useEffectEvent((): ConnectorRuntime | null => {
    if (!runner?.connectorReturnStore || !auth || !authorized) return null;
    const chosen = auth.chosenSignIn();
    if (!chosen.userId || !chosen.sessionFamily || chosen.userId !== viewerId)
      return null;
    const scope = { userId: chosen.userId, familyId: chosen.sessionFamily };
    const showGithub = (environmentId: string): void => {
      if (!githubInView(environmentId)) wantGithubPage(environmentId);
    };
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
      openGithubAccounts: (environmentId, cloud, askers) => {
        openGithubAccountList(environmentId, cloud, askers);
        showGithub(environmentId);
      },
      showGithub,
      githubReturned: noteGithubReturn,
      refresh: async (environmentId, bots, githubChanged, fresh) => {
        if (githubChanged) {
          const grants = { queryKey: ["auth", "sandbox-grants"] };
          await client.cancelQueries(grants);
          await client.invalidateQueries(grants);
        }
        invalidateConfigurationReads(client, environmentId, [
          "environment.configuration.mcpServers.list",
          "environment.configuration.items",
        ]);
        const services = githubChanged
          ? connectorServicesViewerFilter(viewerId)
          : { queryKey: connectorServicesScopeKey(environmentId, viewerId) };
        if (githubChanged) await client.cancelQueries(services);
        await client.invalidateQueries(services);
        // Another refresh can replace a read this one waits on, so wait until none is left.
        const reads = [
          { ...services, type: "active" },
          {
            type: "active",
            predicate: ({ queryKey }) =>
              hostQueryKeys.matchesMethodOnAnyHost(
                queryKey,
                "environment.configuration.mcpServers.list",
              ) &&
              configurationReadMatches(queryKey, environmentId, [
                "environment.configuration.mcpServers.list",
              ]),
          },
        ] satisfies QueryFilters[];
        while (fresh && reads.some((read) => client.isFetching(read) > 0)) {
          await Promise.all(
            reads.map((read) =>
              client.refetchQueries(
                { ...read, fetchStatus: "fetching" },
                { cancelRefetch: false },
              ),
            ),
          );
        }
        if (bots === "awaited") await invalidateBotConnectorSettings(client);
        // The connectors list says "Connected" before it says who uses it. That
        // read has to be on its way by then, or the answer from before the
        // connection would pass for one about it.
        if (bots === "started") await startBotConnectorReread(client);
        // The page hears of an answer in a later turn. A new connection's row
        // must be there before its attempt ends, or a tile takes its place.
        await new Promise<void>((heard) => notifyManager.schedule(heard));
      },
    };
  });
  useEffect(() => {
    if (!runner) return;
    return subscribeConnectorWindow(runner, auth, () => runtime());
  }, [runner, auth, authorized, viewerId]);
  return null;
}

function githubTripWaits(environmentId: string): boolean {
  const trip = returnView(connectorKey(environmentId, "github", null));
  return trip !== null && waitsForGithub(trip);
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
  let unregister: (() => void) | null = null;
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
    unregister?.();
    unregister = null;
    subscription?.dispose();
    subscription = null;
    published = undefined;
    retireSignedOutConnections();
    retireGithubAccounts();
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
          // Any page can ask for a new attempt, so an unknown one says nothing.
          if (delivery.receipt === null) return;
          toast.info(
            "We couldn't match this return. Open Traycer where you started the connection.",
          );
        });
      });
      sync();
      if (runtime()) {
        unregister = registerUnifiedConnectorConnect((input) =>
          connectUnifiedConnectorService(input),
        );
      }
    });
  };
  hydrate();
  const stop = subscribeReturns(() => {
    sync();
    closeAnsweredGithubLists(githubTripWaits);
  });
  const unsubscribe = auth ? subscribeSignInLifetime(auth, hydrate) : null;
  window.addEventListener("focus", refreshConnectorReturns);
  const resumed = runner.onSystemResumed((event) => {
    if (!event.screenLocked) refreshConnectorReturns();
  });
  const unbind = bindUnifiedConnectorConnectRuntime(() =>
    ready ? runtime() : null,
  );

  return () => {
    disposed = true;
    unregister?.();
    unbind();
    resumed.dispose();
    window.removeEventListener("focus", refreshConnectorReturns);
    stop();
    unsubscribe?.();
    subscription?.dispose();
  };
}
