import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { ArtifactTitleReaderBridge } from "@/components/layout/bridges/artifact-title-reader-bridge";
import {
  commentEntry,
  withoutTitles,
} from "@/components/notifications/__tests__/collaboration-feed-fixture";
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
import {
  rowFromCloudFeedRow,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";

interface RowState {
  row: MergedNotificationRow | null;
}

const mocks = vi.hoisted(() => {
  const state: RowState = { row: null };
  return { state };
});

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return {
    ...actual,
    useMergedNotificationRow: () => mocks.state.row,
  };
});
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () => null,
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useRemoteSessionPollReadiness: () => false,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

import { NotificationRow } from "@/components/notifications/notification-row";

const COMPUTER = "computer-a";
const SENTENCE = "Alice replied to a comment";

const serverTitle = vi.fn<() => string | null | Promise<string | null>>();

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

/**
 * The app's runtime over one computer that advertised `methods`, with the
 * messenger as the only fake, and the bridge beside one comment row.
 */
async function mountApp(methods: ReadonlyArray<string>) {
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
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [remoteEntry(COMPUTER, null)],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({
        kind: "hosts",
        entries: [remoteEntry(COMPUTER, null)],
      }),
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
  onTestFinished(() => {
    cleanup();
    runtime.dispose();
    directory.dispose();
    auth.dispose();
    queryClient.clear();
    resetNegotiatedManifests();
  });
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  const row = rowFromCloudFeedRow(
    withoutTitles(
      commentEntry({
        id: "comment-1",
        updatedAt: 2,
        epicId: "epic-1",
        artifactId: "artifact-1",
        threadId: "thread-1",
      }),
    ),
  );
  mocks.state.row = row;
  const app = (listOpen: boolean) => (
    <HostRuntimeContext.Provider value={binding}>
      <QueryClientProvider client={queryClient}>
        <ArtifactTitleReaderBridge />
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
    closeList: () => view.rerender(app(false)),
    openList: () => view.rerender(app(true)),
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

async function elapse(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

const WITH_TITLES = [...BASE_COMPUTER_METHODS, "epic.getArtifactTitles"];

beforeEach(() => {
  useSelectionAuthorityStore.getState().reset();
  serverTitle.mockReset();
});

afterEach(() => {
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("<ArtifactTitleReaderBridge />", () => {
  it("asks a computer that has the method and shows the title", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp(WITH_TITLES);

    await elapse(1_000);

    expect(screen.getByText("Winter menu")).toBeDefined();
    expect(app.titleCalls().map((call) => call.params)).toEqual([
      { artifacts: [{ epicId: "epic-1", artifactId: "artifact-1" }] },
    ]);
  });

  it("never asks a computer whose handshake lacked the method", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp(BASE_COMPUTER_METHODS);

    await elapse(1_000);

    expect(screen.getByText("Collaboration")).toBeDefined();
    expect(screen.getByText(SENTENCE)).toBeDefined();
    expect(app.titleCalls()).toEqual([]);
  });

  it("drops one account's title at a switch and asks again for the next", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp(WITH_TITLES);
    await elapse(1_000);
    expect(screen.getByText("Winter menu")).toBeDefined();
    const answer = Promise.withResolvers<string | null>();
    serverTitle.mockReturnValue(answer.promise);

    app.switchAccount("viewer-2");
    await elapse(1_000);

    expect(screen.queryByText("Winter menu")).toBeNull();
    expect(screen.getByText("Collaboration")).toBeDefined();

    answer.resolve("Spring menu");
    await elapse(1_000);

    expect(screen.getByText("Spring menu")).toBeDefined();
    expect(app.titleCalls()).toHaveLength(2);
  });

  it("asks again for a stale title and takes the name away when there is none", async () => {
    serverTitle.mockReturnValue("Winter menu");
    const app = await mountApp(WITH_TITLES);
    await elapse(1_000);
    expect(screen.getByText("Winter menu")).toBeDefined();
    app.closeList();
    serverTitle.mockReturnValue(null);
    await elapse(60_000);

    app.openList();
    await elapse(1_000);

    expect(app.titleCalls()).toHaveLength(2);
    expect(screen.queryByText("Winter menu")).toBeNull();
    expect(screen.getByText("Collaboration")).toBeDefined();
  });
});
