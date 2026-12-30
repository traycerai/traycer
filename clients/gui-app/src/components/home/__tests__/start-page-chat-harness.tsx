/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
/**
 * The Start page with no computer on: the real surface, composer, editor,
 * host runtime and pending-send driver, over a mock runner host whose sandbox
 * becomes ready when the test says so.
 */
import "fake-indexeddb/auto";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { vi } from "vitest";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  SandboxCatalogueFetchResult,
  SandboxCreateFetchResult,
  SandboxLifecycleVerbFetchResult,
  SandboxListFetchResult,
  TraycerModelsFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type {
  SandboxCreateRequest,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ProviderCliState,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { AccountPreferencesGate } from "@/providers/account-preferences-gate";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { DraftSurfaceProvider } from "@/providers/draft-surface-provider";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { ThemeProvider } from "@/providers/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LandingDraftSurface } from "@/components/home/landing-draft-surface";
import { PendingSandboxSendsDriver } from "@/components/sandboxes/pending-sandbox-sends-driver";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { budgetCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import {
  harnessRow,
  opencodeProviderRow,
  PICKED_SETTINGS,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  sendableCodexHandlers,
  sendableCodexModel,
} from "@/__tests__/browser/landing-sendable-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  emptyLandingDraftWorkspaceSnapshot,
  resetLandingDraftsForTests,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import {
  landingDraftOwnSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { clearOpeningSends } from "@/stores/sandboxes/opening-send-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";

vi.mock("@/components/home/home-hero", () => ({
  HomeHero: () => <div data-testid="home-hero" />,
}));
vi.mock("@/components/home/current-tasks-section", () => ({
  CurrentTasksSection: () => <div data-testid="current-tasks-section" />,
}));
vi.mock("@/components/home/landing-appearance-wallpaper", () => ({
  LandingAppearanceWallpaper: () => <div data-testid="wallpaper" />,
}));

/** Past the stage's pause between two looks at its sandbox. */
const STAGE_POLL_MS = 2_000;
const SIGN_IN_TOKEN = "start-page-chat-token";
const API_ORIGIN = "http://127.0.0.1:9";
const SANDBOX_ID = "sbx_start_page_chat";
export const SANDBOX_HOST_ID = "start-page-chat-host";
export const OTHER_HOST_ID = "start-page-chat-other-host";
export const DRAFT_ID = "start-page-chat-draft";
export const SURFACE = landingDraftOwnSurfaceKey(DRAFT_ID);
export const MESSAGE = "fix the login bug";
export const REFUSAL = "The host could not create the task.";

const baseUser = createAuthenticatedUserFixture(undefined);
const user = createAuthenticatedUserFixture({
  user: baseUser.user,
  userSubscription: { ...baseUser.userSubscription, totalPlanCredits: 100 },
});
const MODEL: GuiAgentModelOption = {
  ...sendableCodexModel,
  harnessId: "traycer",
  slug: "traycer:start-page-model",
  label: "Start page model",
};

export type EpicCreateParams = RequestOfMethod<HostRpcRegistry, "epic.create">;

export interface StartPageHost {
  /** The host's answer to each `epic.create`, in the order they are sent. */
  readonly epicCreate: () => "accept" | "refuse" | "lose" | "hang";
  /**
   * Whether it records what a create meant to do. Then a create whose answer
   * was lost may still have made the task, and the draft says it is owed.
   */
  readonly recordsCreates: boolean;
  /** What the app mounts beside the page, under the same host runtime. */
  readonly beside: ReactNode;
  /** The sign-ins the connected host lists for the picked provider. */
  readonly traycerProfiles: () => ProviderCliState["profiles"];
  /** Whether the person chose the account the draft's settings run on. */
  readonly accountChosen: boolean;
  readonly codexLists: {
    readonly full: Promise<void>;
    readonly scoped: () => void;
  } | null;
}

export const ACCEPTING_HOST: StartPageHost = {
  epicCreate: () => "accept",
  recordsCreates: false,
  beside: null,
  traycerProfiles: () => [],
  accountChosen: true,
  codexLists: null,
};

export interface StartPageHarness {
  /** Every `epic.create` sent so far, with its params. */
  readonly epicCreates: () => ReadonlyArray<EpicCreateParams>;
  /** The computer each `epic.create` went to, in order. */
  readonly epicCreateHostIds: () => ReadonlyArray<string>;
  /** A second computer is listed beside the sandbox, and can be picked. */
  readonly otherComputerListed: () => Promise<void>;
  /** The sandbox is up and its host connected, with setup still to finish. */
  readonly sandboxAwake: () => Promise<void>;
  /** The sandbox finishes starting. */
  readonly sandboxReady: () => Promise<void>;
  /** The sandbox list reads it stopped. */
  readonly sandboxStopped: () => Promise<void>;
  /** The server answers the Stop it was asked for. */
  readonly answerStop: () => void;
}

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** As the draft's tab does, it follows a draft that was copied to a new id. */
function ActiveDraftPage(): ReactNode {
  const draftId = useLandingDraftStore((state) =>
    state.drafts.some(({ id }) => id === state.activeDraftId)
      ? state.activeDraftId
      : DRAFT_ID,
  );
  return (
    <DraftSurfaceProvider key={draftId} draftId={draftId ?? DRAFT_ID}>
      <LandingDraftSurface />
    </DraftSurfaceProvider>
  );
}

let webLocks: FakeWebLocks | null = null;

export function resetStartPageStores(): void {
  vi.useRealTimers();
  webLocks?.restore();
  webLocks = null;
  window.localStorage.clear();
  clearOpeningSends();
  useStagedSandboxStore.setState({ bySurface: {} });
  usePendingSandboxSendStore.setState({ sends: {} });
  useInitialChatHandoffStore.getState().resetForTests();
  useComposerDraftStore.setState({ drafts: {} });
  useEpicCanvasStore.setState({
    tabsById: {},
    openTabOrder: [],
    canvasByTabId: {},
    activeTabId: null,
  });
  draftRuntimeRegistry.resetForTesting();
  resetLandingDraftsForTests();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
}

export async function mountStartPage(
  host: StartPageHost,
): Promise<StartPageHarness> {
  // Runs at the real pace, and lets a test skip the stage's pauses.
  vi.useFakeTimers({
    shouldAdvanceTime: true,
    toFake: ["setTimeout", "clearTimeout"],
  });
  // Only a window that can lock its records asks a host to record a create.
  if (host.recordsCreates) webLocks = installFakeWebLocks();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: user.user.id, userName: "Fixture", email: "" },
    contextMetadata: { userId: user.user.id, username: "Fixture" },
  });
  let sandbox: SandboxSummary | null = null;
  let directory: readonly HostDirectoryEntry[] = [];
  let answerStop: (() => void) | null = null;
  const epicCreates: EpicCreateParams[] = [];
  const creating = sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST_ID,
    state: "creating",
    environmentId: "environment-1",
    os: "linux",
  });
  const { codexLists } = host;
  const harnessId = codexLists === null ? "traycer" : "codex";
  const providerAnswer = (): ProvidersListResponse => ({
    providers: [
      {
        ...providerRow(harnessId, { status: "installed" }),
        profiles: host.traycerProfiles(),
      },
      opencodeProviderRow({ status: "installed" }, {}),
    ],
    native: null,
  });

  class FixtureRunnerHost extends MockRunnerHost {
    override validateAuthTokenIdentity(bearer: string) {
      return Promise.resolve(
        bearer === SIGN_IN_TOKEN
          ? { kind: "valid" as const, user }
          : { kind: "rejected" as const },
      );
    }

    override getSandboxCatalogue(): Promise<SandboxCatalogueFetchResult> {
      return Promise.resolve({
        kind: "ok",
        catalogue: budgetCatalogue(480_000),
      });
    }

    override getTraycerModels(): Promise<TraycerModelsFetchResult> {
      return Promise.resolve({ kind: "ok", models: [MODEL] });
    }

    override listSandboxes(): Promise<SandboxListFetchResult> {
      return Promise.resolve({
        kind: "ok",
        response: { sandboxes: sandbox === null ? [] : [sandbox] },
      });
    }

    override createSandbox(
      _bearer: string,
      _request: SandboxCreateRequest,
    ): Promise<SandboxCreateFetchResult> {
      sandbox = creating;
      return Promise.resolve({
        kind: "ok",
        accepted: {
          sandboxId: SANDBOX_ID,
          hostId: SANDBOX_HOST_ID,
          sandbox: creating,
        },
      });
    }

    override runSandboxVerb(): Promise<SandboxLifecycleVerbFetchResult> {
      return new Promise((resolve) => {
        answerStop = () =>
          resolve({ kind: "ok", settled: true, state: "stopped" });
      });
    }
  }

  const runnerHost = new FixtureRunnerHost({
    signInUrl: API_ORIGIN,
    authnBaseUrl: API_ORIGIN,
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });

  const handlers: MockHandlerMap<HostRpcRegistry> = {
    ...sendableCodexHandlers,
    "host.notifications.indicatorState": () => ({
      epics: {},
      chats: {},
      complete: true,
    }),
    "agent.gui.listHarnesses": () => ({
      harnesses:
        codexLists === null
          ? [harnessRow("traycer", {})]
          : [harnessRow("codex", {}), harnessRow("traycer", {})],
    }),
    "agent.gui.listModels": (params) => ({
      harnessId: params.harnessId,
      models: [{ ...MODEL, harnessId: params.harnessId }],
    }),
    "providers.list": (params) => {
      if (codexLists === null) return providerAnswer();
      if ("onlyProvider" in params && params.onlyProvider === "codex") {
        codexLists.scoped();
        return providerAnswer();
      }
      return codexLists.full.then(providerAnswer);
    },
    "epic.create": (params) => {
      epicCreates.push(params);
      const answer = host.epicCreate();
      if (answer === "hang") return new Promise<never>(() => undefined);
      if (answer !== "accept")
        return Promise.reject(
          new HostRpcError({
            code: answer === "lose" ? "RPC_ERROR" : "FORBIDDEN",
            message: REFUSAL,
            requestId: "start-page-create",
            method: "epic.create",
            fatalDetails: null,
          }),
        );
      const task = {
        epic: {
          light: params.epic,
          permission: null,
          repos: [],
          workspaces: [],
          roomInfo: null,
        },
      };
      return {
        roomInfo: null,
        initialTurnStarted: true,
        ...(host.recordsCreates ? { task } : {}),
      };
    },
    "epic.getTaskContexts": () => ({ tasks: {} }),
  };
  let requests = 0;
  const messengers: MockHostMessenger<HostRpcRegistry>[] = [];
  const messengerFactory: MessengerFactory<HostRpcRegistry> = ({
    registry,
  }) => {
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry,
      requestId: () => `start-page-${String(++requests)}`,
      handlers,
    });
    messengers.push(messenger);
    return messenger;
  };

  const installed = useLandingDraftStore.getState().installLandingDraft({
    id: DRAFT_ID,
    content: doc(MESSAGE),
    selection: null,
    lastTouchedAt: Date.now(),
    settings: {
      ...PICKED_SETTINGS,
      harnessId,
      model: MODEL.slug,
    },
    ...(host.accountChosen ? {} : { accountFollowsDefault: true as const }),
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: false,
    returnedSandbox: null,
    namedHostId: null,
    sandboxSetupFixFile: undefined,
    durability: "saved",
  });
  if (!installed) throw new Error("the draft did not install");
  useLandingDraftStore.getState().setActiveDraft(DRAFT_ID);
  useStagedSandboxStore.getState().stage(SURFACE, STAGED_NEW_TARGET);
  await runnerHost.tokenStore.signIn(
    { token: SIGN_IN_TOKEN, refreshToken: "refresh" },
    credentialsIdentityFromAuthenticatedUser(user),
  );
  recordNegotiatedHostManifest(SANDBOX_HOST_ID, {
    "environment.status": { major: 1, minor: 4 },
    "drafts.putBlob": { major: 1, minor: 2 },
    "epic.create": { major: 1, minor: host.recordsCreates ? 7 : 2 },
  });

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
    },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: directory })
            }
            fallback={null}
          >
            <ThemeProvider>
              <TooltipProvider>
                <PendingSandboxSendsDriver />
                {host.beside}
                <AccountPreferencesGate>
                  <ActiveDraftPage />
                </AccountPreferencesGate>
              </TooltipProvider>
            </ThemeProvider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  render(
    <RouterProvider
      router={createRouter({
        routeTree: rootRoute,
        history: createMemoryHistory({ initialEntries: ["/"] }),
      })}
    />,
  );
  await screen.findByTestId("landing-composer-place");

  const stageLooksAgain = async (): Promise<void> => {
    await queryClient.invalidateQueries();
    await vi.advanceTimersByTimeAsync(STAGE_POLL_MS);
  };
  const list = async (change: Partial<SandboxSummary>): Promise<void> => {
    sandbox = { ...creating, ...change };
    const row = sandboxHostListItemFixture(SANDBOX_HOST_ID, "awake", false);
    directory = [
      hostListItemToDirectoryEntry(
        // Older than the app's minimum, a host is never dialled.
        { ...row, status: { ...row.status, appVersion: "2.0.0-fixture" } },
        "wss://relay.example.test",
      ),
    ];
    runnerHost.setHosts(directory);
    await stageLooksAgain();
  };
  return {
    epicCreates: () => epicCreates,
    epicCreateHostIds: () =>
      messengers.flatMap(({ calls }) =>
        calls
          .filter(({ method }) => method === "epic.create")
          .map(({ authority }) => authority.endpoint.hostId),
      ),
    otherComputerListed: async () => {
      recordNegotiatedHostManifest(OTHER_HOST_ID, {
        "environment.status": { major: 1, minor: 4 },
        "drafts.putBlob": { major: 1, minor: 2 },
        "epic.create": { major: 1, minor: host.recordsCreates ? 7 : 2 },
      });
      const row = sandboxHostListItemFixture(OTHER_HOST_ID, "awake", false);
      directory = [
        ...directory,
        hostListItemToDirectoryEntry(
          { ...row, status: { ...row.status, appVersion: "2.0.0-fixture" } },
          "wss://relay.example.test",
        ),
      ];
      runnerHost.setHosts(directory);
      await stageLooksAgain();
    },
    sandboxAwake: () => list({ state: "awake" }),
    sandboxReady: () => {
      if (codexLists !== null) {
        recordNegotiatedHostManifest(SANDBOX_HOST_ID, {
          "providers.list": { major: 10, minor: 23 },
          "epic.create": { major: 1, minor: 4 },
        });
      }
      return list({ state: "awake", guestConfigured: true, phase: "ready" });
    },
    sandboxStopped: async () => {
      sandbox = { ...creating, state: "stopped" };
      await stageLooksAgain();
    },
    answerStop: () => {
      if (answerStop === null) throw new Error("no Stop was asked for");
      answerStop();
    },
  };
}
