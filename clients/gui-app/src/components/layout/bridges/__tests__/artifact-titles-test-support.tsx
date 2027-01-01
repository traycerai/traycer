import { vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { ArtifactTitlesBridge } from "@/components/layout/bridges/artifact-titles-bridge";
import { NotificationRow } from "@/components/notifications/notification-row";
import { AuthService } from "@/lib/auth/auth-service";
import { BASE_COMPUTER_METHODS } from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createAppQueryClient } from "@/lib/query-client";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";

const COMPUTER = "computer-a";
export const VIEWER = {
  userId: "viewer-1",
  userName: "viewer-1",
  email: "viewer-1@example.com",
};
export const VIEWER_CONTEXT = { userId: "viewer-1", username: "viewer-1" };

export const OWN_COMPUTER: RemoteHostDirectoryEntry = {
  ...remoteEntry(COMPUTER, null),
  owner: { kind: "user", id: "viewer-1" },
};
export const UNKNOWN_OWNER_COMPUTER = remoteEntry(COMPUTER, null);
export const TEAM_COMPUTER: RemoteHostDirectoryEntry = {
  ...remoteEntry(COMPUTER, null),
  owner: { kind: "team", id: "team-1", name: "Team" },
};
export const WITH_TITLES = [...BASE_COMPUTER_METHODS, "epic.getArtifactTitles"];

/** What the computer answers, for every artifact it is asked about. */
export const serverTitle =
  vi.fn<() => string | null | Promise<string | null>>();

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function requestContextOf(userId: string) {
  return createRequestContextFixture({
    origin: "renderer",
    bearerToken: "token",
    identity: { userId, username: userId, providerHandle: userId },
  });
}

export interface AppInput {
  readonly computer: RemoteHostDirectoryEntry;
  readonly methods: ReadonlyArray<string>;
}

/**
 * The app's runtime over one computer, with the messenger as the only fake,
 * and the bridge beside one comment row whose list is open.
 */
export async function mountTitlesApp(
  { computer, methods }: AppInput,
  row: MergedNotificationRow,
) {
  signIn("viewer-1");
  const queryClient = createAppQueryClient();
  let requestSeq = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `titles-${++requestSeq}`,
    handlers: {
      "epic.getArtifactTitles": async ({ artifacts }) => {
        const title = await serverTitle();
        return {
          titles: artifacts.map((artifact) => ({ ...artifact, title })),
        };
      },
    },
  });
  let listed = computer;
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [computer],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () => Promise.resolve({ kind: "hosts", entries: [listed] }),
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
  await directory.start();
  await directory.refresh();
  mountTestSelectionAuthority({
    hosts: [
      { hostId: COMPUTER, kind: "remote", route: "relay", teamOwned: false },
    ],
    readyComputers: [COMPUTER],
    pool: "disabled",
  });
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => undefined,
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: null,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    connectionRegistry: null,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => useSelectionAuthorityStore.getState().effectiveHostId,
    servingDecision: () =>
      readHostServingDecision((hostId) => directory.findById(hostId)),
  });
  runtime.start();
  runtime.hostClient.setRequestContext(requestContextOf("viewer-1"));
  recordNegotiatedHostMethods(COMPUTER, methods);
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  const app = (listOpen: boolean) => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        <ArtifactTitlesBridge />
        {listOpen ? (
          <ul>
            <NotificationRow
              feedId={row.feedId}
              highlightRelocation={false}
              onActivate={vi.fn()}
              onAcknowledge={vi.fn()}
              virtual={undefined}
            />
          </ul>
        ) : null}
      </QueryClientProvider>
    </HostRuntimeContext.Provider>
  );
  vi.useFakeTimers();
  const view = render(app(true));
  return {
    /** Unmounts and ends the app, on the test's fake clock. */
    dispose: async () => {
      cleanup();
      // A title's timer outlives the views; it runs out on this test's clock.
      await vi.advanceTimersByTimeAsync(60_000);
      runtime.dispose();
      directory.dispose();
      auth.dispose();
      queryClient.clear();
      resetNegotiatedManifests();
    },
    closeList: () => view.rerender(app(false)),
    openList: () => view.rerender(app(true)),
    relist: (next: RemoteHostDirectoryEntry) =>
      act(async () => {
        listed = next;
        await directory.refresh();
      }),
    switchAccount: (userId: string) =>
      act(() => {
        runtime.hostClient.setRequestContext(requestContextOf(userId));
        signIn(userId);
      }),
    titleCalls: () =>
      messenger.calls.filter(
        (call) => call.method === "epic.getArtifactTitles",
      ),
  };
}
