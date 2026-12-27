import { useGettingStartedGuideIsComplete } from "@/components/onboarding/getting-started-checklist";
import { GettingStartedSettingsPanel } from "@/components/settings/panels/getting-started-settings-panel";
import type { MigrationLessonSettingsResponse } from "@traycer/protocol/host/epic/migration-lesson";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  COMPUTER_HOST_ID,
  manifestOf,
  mountAccountWidePeers,
  resetAccountWidePeerFixture,
  type AccountWidePeers,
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
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ signInUrl: "https://traycer.ai/sign-in" }),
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

function renderPanel(peers: AccountWidePeers) {
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  function Probe() {
    return (
      <span data-testid="guide-complete">
        {String(useGettingStartedGuideIsComplete())}
      </span>
    );
  }
  function App() {
    return (
      <QueryClientProvider client={peers.queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <GettingStartedSettingsPanel />
          <Probe />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
  }
  const view = render(<App />);
  return { ...view, rerenderApp: () => view.rerender(<App />) };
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

beforeEach(() => {
  harness.viewerUserId = "user-a";
  harness.stepsDone = false;
  harness.requestHostId = "";
});

afterEach(() => {
  cleanup();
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
    expect(screen.getByTestId("guide-complete").textContent).toBe("false");
    await waitFor(() => exactMethods(peers, [METHOD]));
  });

  it("keeps the sidebar guide entry and shows only the card when all steps are done", async () => {
    harness.stepsDone = true;
    const { peers } = mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("getting-started-card-lesson")).toBeTruthy();
    expect(screen.getAllByTestId(/^getting-started-card-/)).toHaveLength(1);
    expect(screen.getByTestId("guide-complete").textContent).toBe("false");
    await waitFor(() => exactMethods(peers, [METHOD]));
  });

  it("changes from the identical true-card setup to no card and a hidden sidebar entry when the answer is false", async () => {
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
    expect(screen.getByTestId("guide-complete").textContent).toBe("true");
  });

  it("hides the card and guide entry for a refused answer", async () => {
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
    expect(screen.getByTestId("guide-complete").textContent).toBe("true");
    exactMethods(peers, [METHOD]);
  });

  it("hides the card and the guide entry when the question fails", async () => {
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
    expect(screen.getByTestId("guide-complete").textContent).toBe("true");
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
    await waitFor(() => expect(peers.sentMethods()).toEqual([]));
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    expect(screen.getByTestId("guide-complete").textContent).toBe("true");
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
    await waitFor(() => expect(peers.sentMethods()).toEqual([]));
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    expect(screen.getByTestId("guide-complete").textContent).toBe("true");
    exactMethods(peers, []);
  });

  it("sends the question once when Settings and the guide-complete probe mount together", async () => {
    const { peers } = mount(migrated(true));
    await screen.findByTestId("getting-started-card-lesson");
    exactMethods(peers, [METHOD]);
    expect(peers.sentTo(METHOD)).toEqual([COMPUTER_HOST_ID]);
  });

  it("starts the tick from saved unset, sends on, and closes after the host answers", async () => {
    const { peers } = mount(answered(true, "unset"));
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    const box = await screen.findByRole("checkbox", {
      name: "Don't show for migrated tasks",
    });
    expect(box.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(peers.sentMethods()).toEqual([METHOD, METHOD]));
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "on" },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    exactMethods(peers, [METHOD, METHOD]);
  });

  it("leaves saved on untouched and closes without a write", async () => {
    const { peers } = mount(answered(true, "on"));
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Don't show for migrated tasks",
        })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    exactMethods(peers, [METHOD]);
  });

  it("leaves saved off untouched and closes without a write", async () => {
    const { peers } = mount(answered(true, "off"));
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Don't show for migrated tasks",
        })
      ).getAttribute("aria-checked"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    exactMethods(peers, [METHOD]);
  });

  it("saves off, closes, and reads the empty tick when opened again", async () => {
    const reads = [answered(true, "on"), answered(true, "off")];
    const peers = mountAccountWidePeers({
      computerServes: true,
      computerManifest: manifestOf(METHODS, {}),
      poolManifest: manifestOf(METHODS, {}),
      handlers: {
        [METHOD]: (request) =>
          request.action === "read"
            ? (reads.shift() ?? answered(true, "off"))
            : answered(true, "off"),
      },
    });
    harness.requestHostId = COMPUTER_HOST_ID;
    renderPanel(peers);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Don't show for migrated tasks",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Don't show for migrated tasks",
        })
      ).getAttribute("aria-checked"),
    ).toBe("false");
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
    ]);
    exactMethods(peers, [METHOD, METHOD]);
  });

  it("shows the host's saved answer after reopening instead of the sent tick", async () => {
    const peers = mountAccountWidePeers({
      computerServes: true,
      computerManifest: manifestOf(METHODS, {}),
      poolManifest: manifestOf(METHODS, {}),
      handlers: {
        [METHOD]: () => answered(true, "on"),
      },
    });
    harness.requestHostId = COMPUTER_HOST_ID;
    renderPanel(peers);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Don't show for migrated tasks",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Don't show for migrated tasks",
        })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
    ]);
    exactMethods(peers, [METHOD, METHOD]);
  });

  it("keeps the changed box open on refusal and closes after a successful retry", async () => {
    const answers: MigrationLessonSettingsResponse[] = [
      { outcome: "refused", reason: "not-saved" },
      answered(true, "off"),
    ];
    const peers = mountAccountWidePeers({
      computerServes: true,
      computerManifest: manifestOf(METHODS, {}),
      poolManifest: manifestOf(METHODS, {}),
      handlers: {
        [METHOD]: (request) =>
          request.action === "read"
            ? migrated(true)
            : (answers.shift() ?? answered(true, "off")),
      },
    });
    harness.requestHostId = COMPUTER_HOST_ID;
    renderPanel(peers);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    const box = await screen.findByRole("checkbox", {
      name: "Don't show for migrated tasks",
    });
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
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
    ]);
    exactMethods(peers, [METHOD, METHOD, METHOD]);
  });

  it("throws away a changed tick on Escape", async () => {
    const { peers } = mount(answered(true, "on"));
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Don't show for migrated tasks",
      }),
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    exactMethods(peers, [METHOD]);
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    expect(
      (
        await screen.findByRole("checkbox", {
          name: "Don't show for migrated tasks",
        })
      ).getAttribute("aria-checked"),
    ).toBe("true");
    exactMethods(peers, [METHOD]);
  });

  it("closes on a person change while saving and drops the late answer from the new person", async () => {
    harness.stepsDone = true;
    let resolveNewPersonRead!: (value: MigrationLessonSettingsResponse) => void;
    let resolveOldPersonSave!: (value: MigrationLessonSettingsResponse) => void;
    let readCount = 0;
    const newPersonRead = new Promise<MigrationLessonSettingsResponse>(
      (done) => {
        resolveNewPersonRead = done;
      },
    );
    const oldPersonSave = new Promise<MigrationLessonSettingsResponse>(
      (done) => {
        resolveOldPersonSave = done;
      },
    );
    harness.requestHostId = COMPUTER_HOST_ID;
    const peers = mountAccountWidePeers({
      computerServes: true,
      computerManifest: manifestOf(METHODS, {}),
      poolManifest: manifestOf(METHODS, {}),
      handlers: {
        [METHOD]: (request) => {
          if (request.action === "set") return oldPersonSave;
          readCount += 1;
          return readCount === 1 || readCount === 3
            ? migrated(true)
            : newPersonRead;
        },
      },
    });
    const view = renderPanel(peers);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Don't show for migrated tasks",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(peers.sentMethods()).toEqual([METHOD, METHOD]));
    expect(screen.getByRole("dialog")).toBeTruthy();

    harness.viewerUserId = "user-b";
    view.rerenderApp();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(peers.sentMethods()).toEqual([METHOD, METHOD, METHOD]),
    );
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();

    resolveNewPersonRead(migrated(false));
    await waitFor(() =>
      expect(screen.getByTestId("guide-complete").textContent).toBe("true"),
    );
    const latePersonAnswer = answered(true, "off");
    resolveOldPersonSave(latePersonAnswer);
    await waitFor(() =>
      expect(hasCachedAnswer(peers, latePersonAnswer)).toBe(true),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    expect(hasCachedAnswer(peers, migrated(false))).toBe(true);

    harness.viewerUserId = "user-a";
    view.rerenderApp();
    await screen.findByTestId("getting-started-card-lesson");
    await waitFor(() =>
      expect(peers.sentMethods()).toEqual([METHOD, METHOD, METHOD, METHOD]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "read" },
      { action: "read" },
    ]);
    exactMethods(peers, [METHOD, METHOD, METHOD, METHOD]);
  });

  it("closes when this window changes host during a save and keeps the late answer with the old host", async () => {
    harness.stepsDone = true;
    let resolveNewHostRead!: (value: MigrationLessonSettingsResponse) => void;
    let resolveOldHostSave!: (value: MigrationLessonSettingsResponse) => void;
    let readCount = 0;
    const newHostRead = new Promise<MigrationLessonSettingsResponse>((done) => {
      resolveNewHostRead = done;
    });
    const oldHostSave = new Promise<MigrationLessonSettingsResponse>((done) => {
      resolveOldHostSave = done;
    });
    harness.requestHostId = COMPUTER_HOST_ID;
    const peers = mountAccountWidePeers({
      computerServes: true,
      computerManifest: manifestOf(METHODS, {}),
      poolManifest: manifestOf(METHODS, {}),
      additionalComputers: [
        {
          hostId: OTHER_COMPUTER_HOST_ID,
          manifest: manifestOf(METHODS, {}),
        },
      ],
      handlers: {
        [METHOD]: (request) => {
          if (request.action === "set") return oldHostSave;
          readCount += 1;
          if (readCount === 1 || readCount === 3) return migrated(true);
          return newHostRead;
        },
      },
    });
    const view = renderPanel(peers);
    await screen.findByTestId("getting-started-card-lesson");
    fireEvent.click(screen.getByTestId("getting-started-card-lesson"));
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Don't show for migrated tasks",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(peers.sentMethods()).toEqual([METHOD, METHOD]));

    harness.requestHostId = OTHER_COMPUTER_HOST_ID;
    view.rerenderApp();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(peers.sentMethods()).toEqual([METHOD, METHOD, METHOD]),
    );
    expect(peers.sentTo(METHOD)).toEqual([
      COMPUTER_HOST_ID,
      COMPUTER_HOST_ID,
      OTHER_COMPUTER_HOST_ID,
    ]);
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();

    resolveNewHostRead(migrated(false));
    await waitFor(() =>
      expect(screen.getByTestId("guide-complete").textContent).toBe("true"),
    );
    const lateHostAnswer = answered(true, "off");
    resolveOldHostSave(lateHostAnswer);
    await waitFor(() =>
      expect(hasCachedAnswer(peers, lateHostAnswer)).toBe(true),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("getting-started-card-lesson")).toBeNull();
    expect(hasCachedAnswer(peers, migrated(false))).toBe(true);

    harness.requestHostId = COMPUTER_HOST_ID;
    view.rerenderApp();
    await screen.findByTestId("getting-started-card-lesson");
    await waitFor(() =>
      expect(peers.sentMethods()).toEqual([METHOD, METHOD, METHOD, METHOD]),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(peers.messenger.calls.map(({ params }) => params)).toEqual([
      { action: "read" },
      { action: "set", hideForOtherTasks: "off" },
      { action: "read" },
      { action: "read" },
    ]);
    exactMethods(peers, [METHOD, METHOD, METHOD, METHOD]);
  });
});
