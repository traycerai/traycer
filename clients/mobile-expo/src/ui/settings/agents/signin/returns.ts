import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type { ConnectorReturnDelivery } from "@traycer-clients/shared/platform/connector-return";
import type { QueryFilters } from "@tanstack/react-query";
import { AppState } from "react-native";
import { connectRefusalLine } from "@/components/settings/environment/connector-refusal";
import {
  deliverConnectorReturn,
  refreshConnectorReturns,
  restoreConnectorReturns,
  retireSignedOutConnections,
  type ConnectorRuntime,
} from "@/components/settings/environment/connector-return-broker";
import { bindUnifiedConnectorConnectRuntime } from "@/components/settings/environment/unified-connector-connect";
import { readCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import {
  configurationReadMatches,
  invalidateConfigurationReads,
} from "@/hooks/environment/environment-host-list-key";
import {
  connectorServicesScopeKey,
  connectorServicesViewerFilter,
} from "@/hooks/environment/use-connector-services";
import { invalidateBotConnectorSettings } from "@/hooks/environment/use-direct-connector-action";
import { platformOriginFromSignInUrl } from "@/lib/auth/platform-base-url";
import {
  subscribeSignInLifetime,
  verifiedSessionKey,
} from "@/lib/auth/sign-in-lifetime";
import { queryClient } from "@/lib/query-client";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { call, type Remote } from "../../../../live/directory/rpc";
import { copyText } from "../../../../native/clipboard";
import { onAccountLeft } from "../../../auth/account-scope";
import {
  authService,
  openConnectorPage,
  runnerHost,
} from "../../../auth/session";
import { toast } from "../../../shell/toast";

const SERVERS = "environment.configuration.mcpServers.list";
const ITEMS = "environment.configuration.items";

/** The computer that is told to read a new connection at once. */
let computer: Remote | null = null;

function launchUrl(nonce: string): string {
  const origin = platformOriginFromSignInUrl(runnerHost.signInUrl);
  if (origin === null) throw new Error("Couldn’t open the sign-in page.");
  const launch = new URL("/connect/launch", origin);
  launch.hash = nonce;
  return launch.href;
}

/** Reads again whatever an open page shows of the environment's connectors. */
async function refresh(
  environmentId: string,
  connected: boolean,
  githubChanged: boolean,
  fresh: boolean,
): Promise<void> {
  const viewerId = readCloudChatViewerId();
  if (githubChanged) {
    const grants = { queryKey: ["auth", "sandbox-grants"] };
    await queryClient.cancelQueries(grants);
    await queryClient.invalidateQueries(grants);
  }
  invalidateConfigurationReads(queryClient, environmentId, [SERVERS, ITEMS]);
  const services: QueryFilters = githubChanged
    ? connectorServicesViewerFilter(viewerId)
    : { queryKey: connectorServicesScopeKey(environmentId, viewerId) };
  if (githubChanged) await queryClient.cancelQueries(services);
  await queryClient.invalidateQueries(services);
  const reads: readonly QueryFilters[] = [
    { ...services, type: "active" },
    {
      type: "active",
      predicate: ({ queryKey }) =>
        configurationReadMatches(queryKey, environmentId, [SERVERS]),
    },
  ];
  // Another refresh can replace a read this one waits on, so wait until none is left.
  while (fresh && reads.some((read) => queryClient.isFetching(read) > 0)) {
    await Promise.all(
      reads.map((read) =>
        queryClient.refetchQueries(
          { ...read, fetchStatus: "fetching" },
          { cancelRefetch: false },
        ),
      ),
    );
  }
  if (connected) await invalidateBotConnectorSettings(queryClient);
}

function connectorRuntime(): ConnectorRuntime | null {
  const viewerId = readCloudChatViewerId();
  const chosen = authService.chosenSignIn();
  if (
    !authorizesCloudCapability(useAuthStore.getState().status) ||
    chosen.userId === null ||
    chosen.sessionFamily === null ||
    chosen.userId !== viewerId
  )
    return null;
  const scope = { userId: chosen.userId, familyId: chosen.sessionFamily };
  return {
    client: queryClient,
    scope,
    store: runnerHost.connectorReturnStore,
    scheme: runnerHost.connectorReturnScheme,
    async openLaunch(nonce, current) {
      const url = launchUrl(nonce);
      if (!current()) return false;
      await openConnectorPage(url);
      // The page can be closed with the connection already made or refused.
      setTimeout(refreshConnectorReturns, 0);
      return true;
    },
    async copyLaunch(nonce) {
      const value = await nonce;
      if (value !== null) await copyText(launchUrl(value));
    },
    stillCurrent: (cloud) =>
      cloud.onOriginSignIn() &&
      authService.signInCurrent(chosen) &&
      authService.chosenSignIn().sessionFamily === scope.familyId &&
      authService.currentAuthEra().identity === viewerId &&
      readCloudChatViewerId() === viewerId &&
      authorizesCloudCapability(useAuthStore.getState().status),
    refresh,
    handOver(environmentId) {
      if (computer === null) return;
      // Without it the computer still reads the connection, later.
      void call(computer, "environment.readNow", { environmentId }, null).catch(
        () => undefined,
      );
    },
  };
}

function deliver(delivery: ConnectorReturnDelivery): void {
  if (deliverConnectorReturn(delivery) || delivery.receipt === null) return;
  toast({
    tone: "error",
    message: connectRefusalLine("connector_state_expired"),
  });
}

interface Running {
  /** Settles once the attempts this phone kept are known again. */
  ready: Promise<void>;
  readonly stop: () => void;
}

let running: Running | null = null;

function run(): Running {
  let session: string | null | undefined;
  let turn = 0;
  let restored = false;
  let returns: Disposable | null = null;
  const follow = () => {
    const { status } = useAuthStore.getState();
    const next =
      status === "unverified" || status === "signing-in"
        ? "undecided"
        : verifiedSessionKey(authService);
    if (next === session) return;
    session = next;
    restored = false;
    returns?.dispose();
    returns = null;
    retireSignedOutConnections();
    turn += 1;
    const own = turn;
    const app = connectorRuntime();
    if (app === null) return;
    held.ready = restoreConnectorReturns(app, authService.environmentCloud())
      .catch(() => undefined)
      .then(() => {
        if (own !== turn) return;
        restored = true;
        returns = runnerHost.onConnectorReturn(deliver);
      });
  };
  const unbind = bindUnifiedConnectorConnectRuntime(() =>
    restored ? connectorRuntime() : null,
  );
  const unfollow = subscribeSignInLifetime(authService, () => follow());
  const front = AppState.addEventListener("change", (state) => {
    if (state === "active") refreshConnectorReturns();
  });
  const held: Running = {
    ready: Promise.resolve(),
    stop() {
      turn += 1;
      restored = false;
      returns?.dispose();
      unbind();
      unfollow();
      front.remove();
      retireSignedOutConnections();
    },
  };
  follow();
  return held;
}

/**
 * Lets the reference's connector pages and `connectConnector` open a service's
 * sign-in page and take its answer. One per account: a second call only names
 * the computer in use now.
 */
export function startConnectorReturns(remote: Remote | null): Promise<void> {
  computer = remote;
  running ??= run();
  return running.ready;
}

onAccountLeft(() => {
  running?.stop();
  running = null;
  computer = null;
});
