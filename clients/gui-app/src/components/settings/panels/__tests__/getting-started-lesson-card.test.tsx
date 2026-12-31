import { GettingStartedSettingsPanel } from "@/components/settings/panels/getting-started-settings-panel";
import { GeneralSettingsPanel } from "@/components/settings/panels/general-settings-panel";
import { CloseMigrationWindowRow } from "@/components/settings/close-migration-window-row";
import { toast } from "sonner";
import type {
  MigrationLessonSettingsRequest,
  MigrationLessonSettingsResponse,
} from "@traycer/protocol/host/epic/migration-lesson";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { epicMutationKeys } from "@/lib/query-keys/epic-mutation-keys";
import {
  COMPUTER_HOST_ID,
  manifestOf,
  mountAccountWidePeers,
  resetAccountWidePeerFixture,
  type AccountWidePeers,
  type AccountWidePeerOptions,
} from "./account-wide-peer-fixture";

const METHOD = "epic.migrationLessonSettings";
const METHODS = [METHOD] as const;
const OTHER_COMPUTER_HOST_ID = "other-computer";
const harness = vi.hoisted(() => ({
  viewerUserId: "user-a",
  stepsDone: false,
  requestHostId: "",
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => harness.viewerUserId,
}));
vi.mock(
  "@/components/onboarding/getting-started-checklist",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/components/onboarding/getting-started-checklist")
      >();
    return {
      ...actual,
      useGettingStartedFacts: () => ({
        providerSetUp: true,
        hasTask: harness.stepsDone,
        hasSecret: true,
        hasSecondHost: false,
        sandboxStaged: false,
        creditsAboveZero: false,
        thisComputersMove: harness.stepsDone ? "moved" : "not_moved",
      }),
    };
  },
);
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => ({ data: { providers: [] } }),
}));
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({
    environmentId: "env-personal",
    resolved: true,
    local: false,
  }),
}));
vi.mock("@/hooks/environment/use-addressed-environment", () => ({
  usePersonalEnvironment: () => ({
    environmentId: "env-personal",
    resolved: true,
    local: false,
  }),
}));
vi.mock("@/hooks/environment/use-live-secrets-query", () => ({
  useLiveSecretsQuery: () => ({ data: [{ secretId: "secret-a" }] }),
}));
vi.mock("@/hooks/epics/use-cloud-epic-tasks-query", () => ({
  useCloudEpicTasksQuery: () => ({
    tasks: harness.stepsDone ? [{ id: "task-a" }] : [],
  }),
}));
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: harness.stepsDone
        ? [
            { hostId: "host-a", kind: "personal" },
            { hostId: "host-b", kind: "personal" },
          ]
        : [],
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRows: () => ({ data: [] }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: null }),
  useAuthUserWhen: () => ({ data: null }),
}));
vi.mock("@/lib/sandboxes/staged-sandbox-in-window", () => ({
  sandboxIsStagedInThisWindow: () => false,
  useStagedSandboxInThisWindow: () => null,
}));
vi.mock("@/components/onboarding/set-up-personal", () => ({
  providerSetUp: () => true,
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  const { useEffectiveHostId } =
    await import("@/hooks/host/use-effective-host-id");
  const fixture = await import("./account-wide-peer-binding");
  return {
    ...actual,
    getHostBindingSnapshot: fixture.runtimeBinding,
    useHostBinding: fixture.runtimeBinding,
    useHostClient: () =>
      fixture.requesterForEffectiveHost(useEffectiveHostId()),
  };
});
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  const fixture = await import("./account-wide-peer-binding");
  return {
    ...actual,
    useOptionalHostClient: () =>
      harness.requestHostId.length === 0
        ? null
        : fixture.requesterForEffectiveHost(harness.requestHostId),
  };
});
vi.mock("@/hooks/host/use-addressable-host-id", async () => {
  const fixture = await import("./account-wide-peer-binding");
  return { useAddressableHostId: () => fixture.bindingMock.addressableHostId };
});
vi.mock("@/components/settings/move/this-computer", () => ({
  useThisComputer: () => ({
    hostId: COMPUTER_HOST_ID,
    hostName: "this computer",
    client: null,
  }),
}));
vi.mock("@/components/settings/move/use-this-computers-move", () => ({
  useThisComputersMove: () => "unknown",
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(() => Promise.resolve()),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useNavigate: () => vi.fn() };
});

beforeAll(() => settleProcessHostRpcTierPlan(poolEntry));

function answered(
  hasMigratedTask: boolean,
  hideForOtherTasks: "on" | "off" | "unset",
): MigrationLessonSettingsResponse {
  return { outcome: "answered", hasMigratedTask, hideForOtherTasks };
}

function migrated(hasMigratedTask: boolean): MigrationLessonSettingsResponse {
  return answered(hasMigratedTask, "unset");
}

function mockRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function renderPanel(peers: AccountWidePeers) {
  peers.queryClient.setDefaultOptions({
    queries: { retry: false, staleTime: 60_000 },
    mutations: { retry: false },
  });
  const runnerHost = mockRunnerHost();
  function App() {
    return (
      <QueryClientProvider client={peers.queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <GettingStartedSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
  }
  const view = render(<App />);
  return { ...view, rerenderApp: () => view.rerender(<App />) };
}

function renderCloseMigrationRow(peers: AccountWidePeers) {
  return render(
    <QueryClientProvider client={peers.queryClient}>
      <CloseMigrationWindowRow />
    </QueryClientProvider>,
  );
}

function mountScenario(
  answer:
    | MigrationLessonSettingsResponse
    | Promise<MigrationLessonSettingsResponse>,
  computerMethods: readonly string[] | null,
  computerServes: boolean,
) {
  harness.requestHostId = computerServes ? COMPUTER_HOST_ID : "";
  const peers = mountAccountWidePeers({
    computerServes,
    computerManifest:
      computerMethods === null ? null : manifestOf(computerMethods, {}),
    poolManifest: manifestOf(computerServes ? METHODS : [], {}),
    handlers: { [METHOD]: () => answer },
  });
  const view = renderPanel(peers);
  return { peers, ...view };
}

function mount(
  answer:
    | MigrationLessonSettingsResponse
    | Promise<MigrationLessonSettingsResponse>,
) {
  return mountScenario(answer, METHODS, true);
}

function mountLessonHost(
  host: Pick<LessonHost, "handler">,
  additionalComputers:
    | AccountWidePeerOptions["additionalComputers"]
    | undefined,
) {
  harness.requestHostId = COMPUTER_HOST_ID;
  const peers = mountAccountWidePeers({
    computerServes: true,
    computerManifest: manifestOf(METHODS, {}),
    poolManifest: manifestOf(METHODS, {}),
    additionalComputers,
    handlers: { [METHOD]: (request) => host.handler(request) },
  });
  return { peers, ...renderPanel(peers) };
}

function exactMethods(
  peers: AccountWidePeers,
  methods: readonly string[],
): void {
  expect(peers.sentMethods()).toEqual(methods);
  expect(peers.sentMethods()).not.toContain("epic.closeMigrationLesson");
}

function hasCachedAnswer(
  peers: AccountWidePeers,
  answer: MigrationLessonSettingsResponse,
): boolean {
  return peers.queryClient
    .getQueryCache()
    .getAll()
    .some(
      ({ state }) =>
        state.status === "success" &&
        JSON.stringify(state.data) === JSON.stringify(answer),
    );
}

type HostAnswer =
  | MigrationLessonSettingsResponse
  | Promise<MigrationLessonSettingsResponse>;

interface LessonHost {
  handler(request: MigrationLessonSettingsRequest): HostAnswer;
  queueRead(answer: HostAnswer): void;
  queueSet(answer: HostAnswer): void;
}

function createLessonHost(
  initial: MigrationLessonSettingsResponse,
): LessonHost {
  let saved = initial;
  const reads: HostAnswer[] = [];
  const sets: HostAnswer[] = [];
  return {
    handler(request: MigrationLessonSettingsRequest): HostAnswer {
      if (request.action === "read") return reads.shift() ?? saved;
      const nextSet = sets.shift();
      if (nextSet !== undefined) return nextSet;
      if (saved.outcome === "answered") {
        saved = answered(saved.hasMigratedTask, request.hideForOtherTasks);
      }
      return saved;
    },
    queueRead(answer: HostAnswer): void {
      reads.push(answer);
    },
    queueSet(answer: HostAnswer): void {
      sets.push(answer);
    },
  };
}

function deferredAnswer() {
  let resolve!: (answer: MigrationLessonSettingsResponse) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<MigrationLessonSettingsResponse>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function readKey(
  peers: AccountWidePeers,
  viewerId: string,
  hostId: string | undefined,
) {
  const entry = peers.queryClient
    .getQueryCache()
    .getAll()
    .find(({ queryKey }) => {
      const methodIndex = queryKey.indexOf(METHOD);
      return (
        methodIndex >= 0 &&
        JSON.stringify(queryKey[methodIndex + 1]) ===
          JSON.stringify({ action: "read" }) &&
        queryKey.at(-1) === viewerId &&
        (hostId === undefined || queryKey[1] === hostId)
      );
    });
  if (entry === undefined) {
    throw new Error(`No migration settings read entry for ${viewerId}`);
  }
  return entry.queryKey;
}

function pendingSaves(peers: AccountWidePeers) {
  return peers.queryClient.getMutationCache().findAll({
    mutationKey: epicMutationKeys.saveMigrationLessonTick(),
    status: "pending",
  });
}

function expectReadNotStarted(
  peers: AccountWidePeers,
  hostId: string | undefined,
): void {
  const queryKey = readKey(peers, "user-a", hostId);
  const entry = peers.queryClient.getQueryCache().find({
    queryKey,
    exact: true,
  });
  expect(entry?.state).toMatchObject({
    status: "pending",
    fetchStatus: "idle",
  });
}

beforeEach(() => {
  harness.viewerUserId = "user-a";
  harness.stepsDone = false;
  harness.requestHostId = "";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetNegotiatedManifests();
  resetAccountWidePeerFixture();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

describe("Getting started migration lesson card", () => {
  it("shows the card for a migrated task while steps are open, without changing their count", async () => {
    const { peers } = mount(migrated(true));
    await waitFor(() => expect(peers.sentMethods()).toEqual([METHOD]));
    await screen.findByTestId("getting-started-card-lesson");
    expect(screen.getByRole("status").textContent).toBe("2 of 4 complete");
    expect(
      screen.getByRole("button", { name: "What changed in old tasks" })
        .textContent,
    ).toContain("Show me");
    expect(
      screen.getByTestId("getting-started-card-lesson").textContent,
    ).not.toMatch(/Complete|Not started/);
    await waitFor(() => exactMethods(peers, [METHOD]));
  });

  it("shows the card after the finished steps", async () => {
    harness.stepsDone = true;
    const { peers } = mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    expect(screen.getByRole("status").textContent).toBe("4 of 4 complete");
    await waitFor(() => exactMethods(peers, [METHOD]));
  });

  it("changes from the identical true-card setup to no card when the answer is false", async () => {
    harness.stepsDone = true;
    const shown = mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    expect(shown.peers.sentMethods()).toEqual([METHOD]);
    cleanup();
    resetNegotiatedManifests();
    resetAccountWidePeerFixture();
    const answer = migrated(false);
    const hidden = mount(answer);
    await waitFor(() => expect(hidden.peers.sentMethods()).toEqual([METHOD]));
    await waitFor(() => {
      expect(hasCachedAnswer(hidden.peers, answer)).toBe(true);
    });
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
  });

  it("hides the card for a refused answer", async () => {
    harness.stepsDone = true;
    mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    cleanup();
    resetNegotiatedManifests();
    resetAccountWidePeerFixture();
    const { peers } = mount({ outcome: "refused", reason: "not-known-yet" });
    await waitFor(() => expect(peers.sentMethods()).toEqual([METHOD]));
    const answer = { outcome: "refused", reason: "not-known-yet" } as const;
    await waitFor(() => expect(hasCachedAnswer(peers, answer)).toBe(true));
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    exactMethods(peers, [METHOD]);
  });

  it("hides the card when the question fails", async () => {
    harness.stepsDone = true;
    mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    cleanup();
    resetNegotiatedManifests();
    resetAccountWidePeerFixture();
    const { peers } = mountScenario(
      Promise.reject(new Error("question failed")),
      METHODS,
      true,
    );
    await waitFor(() => {
      expect(
        peers.queryClient
          .getQueryCache()
          .getAll()
          .some(({ state }) => state.status === "error"),
      ).toBe(true);
    });
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    exactMethods(peers, [METHOD]);
  });

  it("hides the card until the question is answered", async () => {
    harness.stepsDone = true;
    mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    cleanup();
    resetNegotiatedManifests();
    resetAccountWidePeerFixture();
    let resolve!: (value: MigrationLessonSettingsResponse) => void;
    const pending = new Promise<MigrationLessonSettingsResponse>((done) => {
      resolve = done;
    });
    const { peers } = mount(pending);
    await waitFor(() => expect(peers.sentMethods()).toEqual([METHOD]));
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    resolve(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    exactMethods(peers, [METHOD]);
  });

  it("hides the card when the computer does not have the method", async () => {
    harness.stepsDone = true;
    mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    cleanup();
    resetNegotiatedManifests();
    resetAccountWidePeerFixture();
    const { peers } = mountScenario(migrated(true), [], true);
    expectReadNotStarted(peers, COMPUTER_HOST_ID);
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    exactMethods(peers, []);
  });

  it("hides the card when there is no computer to ask", async () => {
    harness.stepsDone = true;
    mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    cleanup();
    resetNegotiatedManifests();
    resetAccountWidePeerFixture();
    const { peers } = mountScenario(migrated(true), null, false);
    expectReadNotStarted(peers, undefined);
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    exactMethods(peers, []);
  });

  it("sends the question once", async () => {
    const { peers } = mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    exactMethods(peers, [METHOD]);
    expect(peers.sentTo(METHOD)).toEqual([COMPUTER_HOST_ID]);
  });

  it.each([
    { end: "fails", outcome: "error" },
    { end: "runs out of time", outcome: "timeout" },
    { end: "answers no", outcome: "no" },
  ] as const)(
    "keeps the yes while the refreshed question is pending, then hides the example when it $end",
    async ({ outcome }) => {
      harness.stepsDone = true;
      const host = createLessonHost(answered(true, "on"));
      const refreshAnswer = deferredAnswer();
      const { peers } = mountLessonHost(host, undefined);
      await screen.findByTestId("getting-started-card-lesson");
      fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
      expect(screen.getByRole("dialog")).toBeTruthy();
      host.queueRead(refreshAnswer.promise);
      const key = readKey(peers, "user-a", COMPUTER_HOST_ID);
      const refresh = peers.queryClient.invalidateQueries({ queryKey: key });
      await waitFor(() =>
        expect(peers.sentMethods()).toEqual([METHOD, METHOD]),
      );
      expect(screen.getByTestId("getting-started-card-lesson")).toBeTruthy();
      expect(screen.getByRole("dialog")).toBeTruthy();

      if (outcome === "error") {
        refreshAnswer.reject(new Error("question failed"));
      } else if (outcome === "timeout") {
        refreshAnswer.reject(
          new RetryableTransportError({
            code: "RPC_ERROR",
            message: "Request timed out after transport retries",
            requestId: "migration-lesson-timeout",
            method: METHOD,
            fatalDetails: null,
            replaySafetyFromKey: false,
          }),
        );
      } else {
        refreshAnswer.resolve(answered(false, "on"));
      }

      await waitFor(() =>
        expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull(),
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      await refresh;
      expect(peers.sentMethods()).toEqual([METHOD, METHOD]);

      host.queueRead(answered(true, "on"));
      await peers.queryClient.invalidateQueries({ queryKey: key });
      await screen.findByTestId("getting-started-card-lesson");
      expect(screen.queryByRole("dialog")).toBeNull();
      exactMethods(peers, [METHOD, METHOD, METHOD]);
    },
  );

  it("starts unticked from saved unset and sends off on Done", async () => {
    const host = createLessonHost(answered(true, "unset"));
    const refresh = deferredAnswer();
    const { peers } = mountLessonHost(host, undefined);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    host.queueRead(refresh.promise);
    const box = await screen.findByRole("checkbox", {
      name: "Auto-close on done in the future",
    });
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(peers.sentMethods()).toEqual([METHOD, METHOD, METHOD]),
    );
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "read" },
    ]);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Done" }).getAttribute("disabled"),
    ).not.toBeNull();
    refresh.resolve(answered(true, "off"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    exactMethods(peers, [METHOD, METHOD, METHOD]);
  });

  it("writes the saved on value for an untouched box", async () => {
    const { peers } = mount(answered(true, "on"));
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Auto-close on done in the future",
        })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "on" },
      { action: "read" },
    ]);
  });

  it("writes the saved off value for an untouched box", async () => {
    const { peers } = mount(answered(true, "off"));
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Auto-close on done in the future",
        })
      ).getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "read" },
    ]);
  });

  it("saves off, closes, and reads the empty tick when opened again", async () => {
    const { peers } = mountLessonHost(
      createLessonHost(answered(true, "on")),
      undefined,
    );
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Auto-close on done in the future",
        })
      ).getAttribute("aria-checked"),
    ).toBe("false");
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "read" },
    ]);
    exactMethods(peers, [METHOD, METHOD, METHOD]);
  });

  it("shows the host's saved answer after reopening instead of the sent tick", async () => {
    const host = createLessonHost(answered(true, "on"));
    host.queueSet(answered(true, "on"));
    const { peers } = mountLessonHost(host, undefined);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Auto-close on done in the future",
        })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "read" },
    ]);
    exactMethods(peers, [METHOD, METHOD, METHOD]);
  });

  it("writes the refreshed off tick from an untouched box", async () => {
    const host = createLessonHost(answered(true, "on"));
    const { peers } = mountLessonHost(host, undefined);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    const box = await screen.findByRole("checkbox", {
      name: "Auto-close on done in the future",
    });
    expect(box.getAttribute("aria-checked")).toBe("true");

    host.queueRead(answered(true, "off"));
    const key = readKey(peers, "user-a", COMPUTER_HOST_ID);
    await peers.queryClient.invalidateQueries({
      queryKey: key,
    });
    await waitFor(() =>
      expect(peers.queryClient.getQueryData(key)).toEqual(
        answered(true, "off"),
      ),
    );
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "read" },
    ]);
  });

  it("keeps a changed box through a re-read and disables it during a save", async () => {
    const host = createLessonHost(answered(true, "unset"));
    const saveAnswer = deferredAnswer();
    host.queueSet(saveAnswer.promise);
    const { peers } = mountLessonHost(host, undefined);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    const box = await screen.findByRole("checkbox", {
      name: "Auto-close on done in the future",
    });
    fireEvent.click(box);
    host.queueRead(answered(true, "off"));
    await peers.queryClient.invalidateQueries({
      queryKey: readKey(peers, "user-a", COMPUTER_HOST_ID),
    });
    expect(box.getAttribute("aria-checked")).toBe("true");

    host.queueRead(answered(true, "off"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(peers.sentMethods()).toEqual([METHOD, METHOD, METHOD]),
    );
    expect(box.getAttribute("disabled")).not.toBeNull();
    expect(box.getAttribute("aria-checked")).toBe("true");
    saveAnswer.resolve(answered(true, "off"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "read" },
      { action: "set", hideForOtherTasks: "on" },
      { action: "read" },
    ]);
  });

  it("keeps a thrown save error open with its draft and permits retry", async () => {
    const host = createLessonHost(answered(true, "on"));
    const failedSave = deferredAnswer();
    host.queueSet(failedSave.promise);
    const { peers } = mountLessonHost(host, undefined);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    const box = await screen.findByRole("checkbox", {
      name: "Auto-close on done in the future",
    });
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(peers.sentMethods()).toEqual([METHOD, METHOD]));
    failedSave.reject(
      new RetryableTransportError({
        code: "RPC_ERROR",
        message: "Request timed out after transport retries",
        requestId: "migration-lesson-save-timeout",
        method: METHOD,
        fatalDetails: null,
        replaySafetyFromKey: false,
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't save. Try again.",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "read" },
    ]);
  });

  it.each(["same window", "Escape and reopen"] as const)(
    "writes on after an off save was stored but its reply was lost (%s)",
    async (retryHow) => {
      const lostReply = deferredAnswer();
      let computerSaved = answered(true, "on");
      const host: Pick<LessonHost, "handler"> = {
        handler(request) {
          if (request.action === "read") return computerSaved;
          computerSaved = answered(true, request.hideForOtherTasks);
          return request.hideForOtherTasks === "off"
            ? lostReply.promise
            : computerSaved;
        },
      };
      const { peers } = mountLessonHost(host, undefined);
      await screen.findByTestId("getting-started-card-lesson");
      const card = screen.getByTestId("getting-started-card-lesson");
      fireEvent.click(card);
      let box = await screen.findByRole("checkbox", {
        name: "Auto-close on done in the future",
      });
      expect(box.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(box);
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() =>
        expect(peers.sentMethods()).toEqual([METHOD, METHOD]),
      );
      expect(computerSaved).toEqual(answered(true, "off"));
      lostReply.reject(
        new RetryableTransportError({
          code: "RPC_ERROR",
          message: "Request timed out after transport retries",
          requestId: "migration-lesson-save-timeout",
          method: METHOD,
          fatalDetails: null,
          replaySafetyFromKey: false,
        }),
      );
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Couldn't save. Try again.",
      );
      expect(screen.getByRole("dialog")).toBeTruthy();

      if (retryHow === "same window") {
        fireEvent.click(box);
      } else {
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        fireEvent.click(card);
        box = await screen.findByRole("checkbox", {
          name: "Auto-close on done in the future",
        });
        expect(box.getAttribute("aria-checked")).toBe("true");
      }

      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() => expect(peers.queryClient.isMutating()).toBe(0));
      expect(computerSaved).toEqual(answered(true, "on"));
      expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
        { action: "read" },
        { action: "set", hideForOtherTasks: "off" },
        { action: "set", hideForOtherTasks: "on" },
        { action: "read" },
      ]);
    },
  );

  it.each(["is answered", "fails"] as const)(
    "queues Done pressed after reopening while the first save %s",
    async (firstEnd) => {
      const firstSave = deferredAnswer();
      const secondSave = deferredAnswer();
      let computerSaved = answered(true, "on");
      let setCount = 0;
      const host: Pick<LessonHost, "handler"> = {
        handler(request) {
          if (request.action === "read") return computerSaved;
          computerSaved = answered(true, request.hideForOtherTasks);
          const pending =
            setCount === 0 ? firstSave.promise : secondSave.promise;
          setCount += 1;
          return pending;
        },
      };
      const { peers } = mountLessonHost(host, undefined);
      const key = readKey(peers, "user-a", COMPUTER_HOST_ID);
      await screen.findByTestId("getting-started-card-lesson");
      const card = screen.getByTestId("getting-started-card-lesson");
      fireEvent.click(card);
      const firstBox = await screen.findByRole("checkbox", {
        name: "Auto-close on done in the future",
      });
      expect(firstBox.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(firstBox);
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() =>
        expect(peers.sentMethods()).toEqual([METHOD, METHOD]),
      );

      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fireEvent.click(card);
      const secondBox = await screen.findByRole("checkbox", {
        name: "Auto-close on done in the future",
      });
      expect(secondBox.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Done" }));

      await waitFor(() => {
        const pending = pendingSaves(peers);
        expect(pending).toHaveLength(2);
        expect(pending.map(({ state }) => state.isPaused)).toEqual([
          false,
          true,
        ]);
      });
      expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
        { action: "read" },
        { action: "set", hideForOtherTasks: "off" },
      ]);
      expect(secondBox.getAttribute("aria-checked")).toBe("true");

      if (firstEnd === "is answered") {
        firstSave.resolve(answered(true, "off"));
        await waitFor(() =>
          expect(peers.queryClient.getQueryData(key)).toEqual(
            answered(true, "off"),
          ),
        );
        expect(secondBox.getAttribute("aria-checked")).toBe("true");
        await waitFor(() =>
          expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
            { action: "read" },
            { action: "set", hideForOtherTasks: "off" },
            { action: "read" },
            { action: "set", hideForOtherTasks: "on" },
          ]),
        );
      } else {
        firstSave.reject(
          new RetryableTransportError({
            code: "RPC_ERROR",
            message: "Request timed out after transport retries",
            requestId: "migration-lesson-first-save-timeout",
            method: METHOD,
            fatalDetails: null,
            replaySafetyFromKey: false,
          }),
        );
        await waitFor(() =>
          expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
            { action: "read" },
            { action: "set", hideForOtherTasks: "off" },
            { action: "set", hideForOtherTasks: "on" },
          ]),
        );
      }

      expect(secondBox.getAttribute("aria-checked")).toBe("true");
      secondSave.resolve(answered(true, "on"));
      await waitFor(() => expect(peers.queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(computerSaved).toEqual(answered(true, "on"));
      await waitFor(() =>
        expect(peers.queryClient.getQueryData(key)).toEqual(
          answered(true, "on"),
        ),
      );
      expect(peers.messenger.calls.map(({ params }) => params)).toEqual(
        firstEnd === "is answered"
          ? [
              { action: "read" },
              { action: "set", hideForOtherTasks: "off" },
              { action: "read" },
              { action: "set", hideForOtherTasks: "on" },
              { action: "read" },
            ]
          : [
              { action: "read" },
              { action: "set", hideForOtherTasks: "off" },
              { action: "set", hideForOtherTasks: "on" },
              { action: "read" },
            ],
      );

      fireEvent.click(card);
      expect(
        (
          await screen.findByRole("checkbox", {
            name: "Auto-close on done in the future",
          })
        ).getAttribute("aria-checked"),
      ).toBe("true");
    },
  );

  it("keeps the changed box open on refusal and closes after a successful retry", async () => {
    const answers: MigrationLessonSettingsResponse[] = [
      { outcome: "refused", reason: "not-saved" },
      answered(true, "on"),
    ];
    const peers = mountAccountWidePeers({
      computerServes: true,
      computerManifest: manifestOf(METHODS, {}),
      poolManifest: manifestOf(METHODS, {}),
      handlers: {
        [METHOD]: (request) =>
          request.action === "read"
            ? migrated(true)
            : (answers.shift() ?? answered(true, "on")),
      },
    });
    harness.requestHostId = COMPUTER_HOST_ID;
    renderPanel(peers);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    const box = await screen.findByRole("checkbox", {
      name: "Auto-close on done in the future",
    });
    const toastError = vi.spyOn(toast, "error");
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't save. Try again.",
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(box.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "on" },
      { action: "set", hideForOtherTasks: "on" },
      { action: "read" },
    ]);
    exactMethods(peers, [METHOD, METHOD, METHOD, METHOD]);
  });

  it("throws away a changed tick on Escape", async () => {
    const { peers } = mount(answered(true, "on"));
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Auto-close on done in the future",
      }),
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    exactMethods(peers, [METHOD]);
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Auto-close on done in the future",
        })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    exactMethods(peers, [METHOD]);
  });

  it("returns focus to the card after Escape even when clicking it did not focus it", async () => {
    const { peers } = mount(answered(true, "on"));
    await screen.findByTestId("getting-started-card-lesson");
    const card = screen.getByTestId("getting-started-card-lesson");
    fireEvent.click(card);
    expect(document.activeElement).not.toBe(card);
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(card));
    expect(screen.queryByRole("dialog")).toBeNull();
    exactMethods(peers, [METHOD]);
  });

  it.each(["person", "computer"] as const)(
    "keeps a newer A answer after an older held save arrives when switching by %s",
    async (switchOn) => {
      harness.stepsDone = true;
      const oldSave = deferredAnswer();
      const host = createLessonHost(answered(true, "on"));
      host.queueSet(oldSave.promise);
      const { peers, rerenderApp } = mountLessonHost(host, [
        {
          hostId: OTHER_COMPUTER_HOST_ID,
          manifest: manifestOf(METHODS, {}),
        },
      ]);
      await screen.findByTestId("getting-started-card-lesson");
      const keyA = readKey(peers, "user-a", COMPUTER_HOST_ID);
      fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
      const firstBox = await screen.findByRole("checkbox", {
        name: "Auto-close on done in the future",
      });
      fireEvent.click(firstBox);
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => expect(peers.queryClient.isMutating()).toBe(1));

      if (switchOn === "person") harness.viewerUserId = "user-b";
      else harness.requestHostId = OTHER_COMPUTER_HOST_ID;
      rerenderApp();
      const viewerB = switchOn === "person" ? "user-b" : "user-a";
      const hostB =
        switchOn === "person" ? COMPUTER_HOST_ID : OTHER_COMPUTER_HOST_ID;
      await waitFor(() =>
        expect(
          peers.queryClient
            .getQueryCache()
            .getAll()
            .some(
              ({ queryKey }) =>
                queryKey[1] === hostB && queryKey.at(-1) === viewerB,
            ),
        ).toBe(true),
      );
      const keyB = readKey(peers, viewerB, hostB);
      await waitFor(() =>
        expect(peers.queryClient.getQueryData(keyB)).toEqual(
          answered(true, "on"),
        ),
      );
      const bAnswer = peers.queryClient.getQueryData(keyB);
      expect(screen.queryByRole("dialog")).toBeNull();

      if (switchOn === "person") harness.viewerUserId = "user-a";
      else harness.requestHostId = COMPUTER_HOST_ID;
      rerenderApp();
      host.queueRead(answered(true, "off"));
      await peers.queryClient.invalidateQueries({ queryKey: keyA });
      fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
      const secondBox = await screen.findByRole("checkbox", {
        name: "Auto-close on done in the future",
      });
      expect(secondBox.getAttribute("aria-checked")).toBe("false");
      fireEvent.click(secondBox);
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      await waitFor(() => {
        const saves = pendingSaves(peers);
        expect(saves).toHaveLength(2);
        expect(saves.map(({ state }) => state.isPaused)).toEqual([false, true]);
      });
      expect(screen.getByRole("dialog")).toBeTruthy();
      expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
        { action: "read" },
        { action: "set", hideForOtherTasks: "off" },
        { action: "read" },
        { action: "read" },
      ]);
      expect(peers.queryClient.getQueryData(keyB)).toBe(bAnswer);

      oldSave.resolve(answered(true, "off"));
      await waitFor(() => expect(peers.queryClient.isMutating()).toBe(0));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() =>
        expect(peers.queryClient.getQueryData(keyA)).toEqual(
          answered(true, "on"),
        ),
      );
      expect(peers.queryClient.getQueryData(keyB)).toBe(bAnswer);
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
      expect(
        (
          await screen.findByRole("checkbox", {
            name: "Auto-close on done in the future",
          })
        ).getAttribute("aria-checked"),
      ).toBe("true");
      expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
        { action: "read" },
        { action: "set", hideForOtherTasks: "off" },
        { action: "read" },
        { action: "read" },
        { action: "read" },
        { action: "set", hideForOtherTasks: "on" },
        { action: "read" },
      ]);
    },
  );
});

describe("Close migration window setting", () => {
  it("appears after the first migrated task when remounted with the same query client", async () => {
    const host = createLessonHost(answered(false, "off"));
    const { peers } = mountLessonHost(host, undefined);
    await waitFor(() => expect(peers.sentMethods()).toEqual([METHOD]));
    expect(screen.queryByRole("switch")).toBeNull();

    cleanup();
    host.queueRead(answered(true, "off"));
    renderCloseMigrationRow(peers);
    const control = await screen.findByRole("switch", {
      name: "Close the migration window when done",
    });
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "read" },
    ]);
  });

  it("is absent without a migrated task and reflects the saved tick", async () => {
    const absent = mount(migrated(false));
    await waitFor(() => expect(absent.peers.sentMethods()).toEqual([METHOD]));
    cleanup();
    renderCloseMigrationRow(absent.peers);
    expect(screen.queryByRole("switch")).toBeNull();
    cleanup();
    resetNegotiatedManifests();
    resetAccountWidePeerFixture();

    for (const tick of ["on", "off", "unset"] as const) {
      const { peers } = mount(answered(true, tick));
      await screen.findByTestId("getting-started-card-lesson");
      cleanup();
      renderCloseMigrationRow(peers);
      const switchControl = await screen.findByRole("switch", {
        name: "Close the migration window when done",
      });
      expect(switchControl.getAttribute("aria-checked")).toBe(
        tick === "on" ? "true" : "false",
      );
      cleanup();
      resetNegotiatedManifests();
      resetAccountWidePeerFixture();
    }
  });

  it("stands in the Agents group of General with the saved tick, and shows a spinner while it saves", async () => {
    const host = createLessonHost(answered(true, "on"));
    const { peers } = mountLessonHost(host, undefined);
    await screen.findByTestId("getting-started-card-lesson");
    cleanup();
    render(
      <QueryClientProvider client={peers.queryClient}>
        <RunnerHostProvider runnerHost={mockRunnerHost()}>
          <GeneralSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    const agents = within(screen.getByTestId("settings-general-agents"));
    const control = await agents.findByRole("switch", {
      name: "Close the migration window when done",
    });
    expect(control.getAttribute("aria-checked")).toBe("true");
    // The first frame of the spinner's dots.
    expect(agents.queryByText("⠋")).toBeNull();
    const reread = deferredAnswer();
    host.queueRead(reread.promise);
    fireEvent.click(control);
    await agents.findByText("⠋");
    expect(control.hasAttribute("disabled")).toBe(true);
    await waitFor(() =>
      expect(peers.messenger.calls.map(({ params }) => params)).toContainEqual({
        action: "set",
        hideForOtherTasks: "off",
      }),
    );
    reread.resolve(answered(true, "off"));
    await waitFor(() => expect(agents.queryByText("⠋")).toBeNull());
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("sends switch changes and keeps the saved value after a refused save", async () => {
    const host = createLessonHost(answered(true, "off"));
    const { peers } = mountLessonHost(host, undefined);
    await screen.findByTestId("getting-started-card-lesson");
    cleanup();
    renderCloseMigrationRow(peers);
    let control = await screen.findByRole("switch", {
      name: "Close the migration window when done",
    });
    fireEvent.click(control);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Close the migration window when done" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "read" },
      { action: "set", hideForOtherTasks: "on" },
      { action: "read" },
    ]);

    fireEvent.click(control);
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Close the migration window when done" })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
    expect(peers.messenger.calls.map(({ params }) => params).slice(-2)).toEqual(
      [{ action: "set", hideForOtherTasks: "off" }, { action: "read" }],
    );

    host.queueSet({ outcome: "refused", reason: "not-saved" });
    const toastError = vi.spyOn(toast, "error");
    control = screen.getByRole("switch", {
      name: "Close the migration window when done",
    });
    fireEvent.click(control);
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't save. Try again."),
    );
    control = screen.getByRole("switch", {
      name: "Close the migration window when done",
    });
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it.each(["refused", "rejected"] as const)(
    "shows one error after a %s save finishes after the row unmounts",
    async (outcome) => {
      const host = createLessonHost(answered(true, "off"));
      const { peers } = mountLessonHost(host, undefined);
      await screen.findByTestId("getting-started-card-lesson");
      cleanup();
      renderCloseMigrationRow(peers);
      const control = await screen.findByRole("switch", {
        name: "Close the migration window when done",
      });
      const save = deferredAnswer();
      host.queueSet(save.promise);
      const toastError = vi.spyOn(toast, "error");
      fireEvent.click(control);
      await waitFor(() => expect(peers.sentMethods()).toHaveLength(2));
      cleanup();
      if (outcome === "refused")
        save.resolve({ outcome: "refused", reason: "not-saved" });
      else save.reject(new Error("request failed"));
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith("Couldn't save. Try again."),
      );
      expect(toastError).toHaveBeenCalledTimes(1);
    },
  );
});
